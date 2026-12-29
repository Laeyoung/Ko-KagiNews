import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Adapter, Builder } from '@sveltejs/kit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { patchWorker, uncachedMissingAssets } from './uncached-missing-assets.mjs';

// The installed adapter's own file, so an update that changes it fails here first.
const WORKER = readFileSync('node_modules/@sveltejs/adapter-cloudflare/files/worker.js', 'utf8');

describe('uncachedMissingAssets', () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'worker-'));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true });
	});

	it('patches the worker that the adapter wrote', async () => {
		const adapter: Adapter = {
			name: 'fake',
			adapt: async () => writeFileSync(join(dir, '_worker.js'), WORKER),
		};
		const wrapped = uncachedMissingAssets(adapter);
		await wrapped.adapt({ getBuildDirectory: () => dir } as unknown as Builder);
		expect(wrapped.name).toBe('fake');
		expect(readFileSync(join(dir, '_worker.js'), 'utf8')).toBe(patchWorker(WORKER));
	});

	it('changes only what happens after the asset lookup', () => {
		const patched = patchWorker(WORKER);
		const [before, after] = WORKER.split('res = await env2.ASSETS.fetch(req);');
		expect(patched.startsWith(before)).toBe(true);
		expect(patched.endsWith(after)).toBe(true);
		expect(patched).toContain("res.headers.set('cache-control', 'no-store')");
	});

	it('stops the build when the adapter no longer has the expected code', () => {
		expect(() => patchWorker('export default {}')).toThrow(/adapter-cloudflare/);
		expect(() => patchWorker(WORKER + WORKER)).toThrow(/adapter-cloudflare/);
	});
});
