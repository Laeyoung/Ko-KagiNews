// Wraps adapter-cloudflare so that a missing /_app/immutable/* file is `no-store`.
//
// `_headers` rules apply whatever the status, so the adapter answers these requests
// with a 404 that browsers keep for a year. They happen on every deploy: while it
// spreads, a page from the new version can ask a location still on the old one.
//
// Newer adapters do this themselves, but need SvelteKit 3. Remove this file then.
import { readFileSync, writeFileSync } from 'node:fs';

const ASSET_LOOKUP = 'res = await env2.ASSETS.fetch(req);';
const NEVER_STORE_ERRORS = `
      if (res.status >= 400) {
        res = new Response(res.body, res);
        res.headers.set('cache-control', 'no-store');
      }`;

/** @param {string} source */
export function patchWorker(source) {
	const parts = source.split(ASSET_LOOKUP);
	if (parts.length !== 2) {
		throw new Error(
			'adapter-cloudflare changed its worker: check whether scripts/uncached-missing-assets.mjs is still needed, then update or remove it',
		);
	}
	return parts.join(ASSET_LOOKUP + NEVER_STORE_ERRORS);
}

/**
 * @param {import('@sveltejs/kit').Adapter} adapter
 * @returns {import('@sveltejs/kit').Adapter}
 */
export function uncachedMissingAssets(adapter) {
	return {
		...adapter,
		async adapt(builder) {
			await adapter.adapt(builder);
			// `main` in wrangler.jsonc
			const worker = `${builder.getBuildDirectory('cloudflare')}/_worker.js`;
			writeFileSync(worker, patchWorker(readFileSync(worker, 'utf8')));
		},
	};
}
