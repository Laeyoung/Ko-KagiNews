import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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
