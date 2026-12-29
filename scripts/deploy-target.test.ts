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

	it('passes the Clarity variables to the build', () => {
		const build = read('deploy-cloudflare.yml')
			.split(/^ {6}- /m)
			.find((step) => step.includes('build:cloudflare'));
		expect(build).toContain('VITE_CLARITY_ENABLED: ${{ vars.VITE_CLARITY_ENABLED }}');
		expect(build).toContain('VITE_CLARITY_PROJECT_ID: ${{ vars.VITE_CLARITY_PROJECT_ID }}');
	});

	it('deploys translation commits unless the run was cancelled', () => {
		const deploy = job(read('translate.yml'), 'deploy-cloudflare');
		expect(deploy).toContain('uses: ./.github/workflows/deploy-cloudflare.yml');
		expect(deploy).toContain('!cancelled()');
		expect(deploy).toContain("needs.translate.outputs.pushed == 'true'");
		expect(deploy).not.toContain('always()');
		expect(deploy).not.toContain('secrets: inherit');
	});
});
