import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Loads svelte.config.js in a clean process, so Vitest never transforms wrangler. */
function adapterName(env: Record<string, string>): string {
	const { VERCEL: _vercel, DEPLOY_TARGET: _target, ...inherited } = process.env;
	const script =
		"const { default: config } = await import('./svelte.config.js'); console.log(config.kit.adapter.name);";
	return execFileSync(process.execPath, ['--input-type=module', '-e', script], {
		env: { ...inherited, ...env },
		encoding: 'utf8',
	}).trim();
}

describe('deploy target', () => {
	it.each([
		[{}, '@sveltejs/adapter-node'],
		[{ VERCEL: '1' }, '@sveltejs/adapter-vercel'],
		[{ DEPLOY_TARGET: 'cloudflare' }, '@sveltejs/adapter-cloudflare'],
		[{ DEPLOY_TARGET: 'cloudflare', VERCEL: '1' }, '@sveltejs/adapter-cloudflare'],
	])('%j builds with %s', (env, expected) => {
		expect(adapterName(env as Record<string, string>)).toBe(expected);
	});
});

describe('Vercel redirect', () => {
	// `/:path*` looks right, but Vercel does not match it to `/`, the most visited address.
	const paths = ['/', '/world/latest', '/world/2026122912/%ED%91%B8', '/a/'];
	it.each(paths)('sends %s to Cloudflare', (path) => {
		const [{ source, destination }] = JSON.parse(readFileSync('vercel.json', 'utf8')).redirects;
		expect(path.replace(new RegExp(`^${source}$`), destination)).toBe(
			`https://ko-kaginews.laeyoung.workers.dev${path}`,
		);
	});
});

describe('Cloudflare _headers', () => {
	it('mirrors the cache rules in vercel.json', () => {
		const rules = Object.fromEntries(
			readFileSync('_headers', 'utf8')
				.split(/\n(?=\/)/)
				.map((block) => block.trim().split('\n'))
				.map(([path, ...headers]) => [path.trim(), headers.map((header) => header.trim())]),
		);
		expect(rules).toEqual({
			'/news/*': ['Cache-Control: public, max-age=31536000, immutable'],
			'/news/manifest.json': [
				'! Cache-Control',
				'Cache-Control: public, max-age=0, must-revalidate',
			],
		});
	});

	// adapter-cloudflare merges the root file with its own rules; one in static/
	// makes the build fail.
	it('lives at the project root only', () => {
		expect(existsSync('static/_headers')).toBe(false);
	});
});

// Read as text: the repository has no YAML parser, and actionlint covers the syntax.
describe('deploy workflows', () => {
	const read = (name: string) => readFileSync(`.github/workflows/${name}`, 'utf8');
	const jobNames = (workflow: string) =>
		[...workflow.split(/^jobs:$/m)[1].matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1]);
	/** The text of one job, up to the next one. */
	const job = (workflow: string, name: string) =>
		workflow.split(new RegExp(`^ {2}${name}:$`, 'm'))[1].split(/^ {2}[\w-]+:$/m)[0];

	it('deploys only from main, and only once the repository variable is on', () => {
		const workflow = read('deploy-cloudflare.yml');
		expect(jobNames(workflow)).toEqual(['deploy']);
		expect(job(workflow, 'deploy')).toMatch(
			/^ {4}if: vars\.CLOUDFLARE_DEPLOY_ENABLED == 'true' && github\.ref == 'refs\/heads\/main'$/m,
		);
	});

	it('has no other way to deploy', () => {
		const deploys = readdirSync('.github/workflows').flatMap((name) =>
			read(name)
				.split('\n')
				.filter((line) => /wrangler deploy|deploy:cloudflare/.test(line))
				.filter((line) => !line.includes('--dry-run') && !line.trim().startsWith('#'))
				.map(() => name),
		);
		expect(deploys).toEqual(['deploy-cloudflare.yml']);
	});

	/** The text of the step of deploy-cloudflare.yml that contains `marker`. */
	const deployStep = (marker: string) =>
		read('deploy-cloudflare.yml')
			.split(/^ {6}- /m)
			.find((step) => step.includes(marker));

	// Without this, a deploy called by translate.yml builds the commit before the
	// translations it was called for.
	it('builds the newest main', () => {
		expect(deployStep('actions/checkout')).toMatch(/^ {10}ref: main$/m);
	});

	it('gives the build and the Worker the same TRANSLATIONS_ENABLED', () => {
		expect(job(read('deploy-cloudflare.yml'), 'deploy')).toMatch(
			/^ {6}TRANSLATIONS_ENABLED: \$\{\{ vars\.TRANSLATIONS_ENABLED \|\| 'true' \}\}$/m,
		);
		expect(deployStep('wrangler deploy')).toContain(
			'--var "TRANSLATIONS_ENABLED:$TRANSLATIONS_ENABLED"',
		);
	});

	// A moved tag could otherwise run new code in the job that holds the API token.
	it('pins third-party actions to a commit', () => {
		const actions = [...read('deploy-cloudflare.yml').matchAll(/uses: (\S+)/g)].map((m) => m[1]);
		const thirdParty = actions.filter((action) => !action.startsWith('actions/'));
		expect(thirdParty).toEqual([expect.stringMatching(/^oven-sh\/setup-bun@[0-9a-f]{40}$/)]);
	});

	it('passes the Clarity variables to the build', () => {
		const build = deployStep('build:cloudflare');
		expect(build).toContain('VITE_CLARITY_ENABLED: ${{ vars.VITE_CLARITY_ENABLED }}');
		expect(build).toContain('VITE_CLARITY_PROJECT_ID: ${{ vars.VITE_CLARITY_PROJECT_ID }}');
	});

	// If any link is missing the deploy job is skipped without an error.
	it('tells the deploy job that sidecars were pushed', () => {
		const translate = job(read('translate.yml'), 'translate');
		const commit = translate
			.split(/^ {6}- /m)
			.find((step) => step.includes('Commit and push sidecars'));
		expect(translate).toMatch(
			/^ {4}outputs:\n {6}pushed: \$\{\{ steps\.commit\.outputs\.pushed \}\}$/m,
		);
		expect(commit).toMatch(/^ {8}id: commit$/m);
		expect(commit).toMatch(/git push origin .*\n\s+echo "pushed=true" >> "\$GITHUB_OUTPUT"\n/);
	});

	it('deploys translation commits unless the run was cancelled', () => {
		const deploy = job(read('translate.yml'), 'deploy-cloudflare');
		expect(deploy).toContain('uses: ./.github/workflows/deploy-cloudflare.yml');
		expect(deploy).toMatch(/^ {4}needs: translate$/m);
		expect(deploy).toContain('!cancelled()');
		expect(deploy).toContain("needs.translate.outputs.pushed == 'true'");
		expect(deploy).not.toContain('always()');
		expect(deploy).not.toContain('secrets: inherit');
	});
});
