import { readFileSync } from 'node:fs';
import adapterNode from '@sveltejs/adapter-node';
import adapterVercel from '@sveltejs/adapter-vercel';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { uncachedMissingAssets } from './scripts/uncached-missing-assets.mjs';
import { buildCspDirectives } from './src/lib/server/csp.js';

// `npm run build:cloudflare` sets DEPLOY_TARGET, and it wins over VERCEL. Vercel
// sets VERCEL=1 at build time; everywhere else (local, CI smoke test via
// `node build`) keep the node adapter.
async function deployAdapter() {
	if (process.env.DEPLOY_TARGET === 'cloudflare') {
		// Imported on demand: it pulls in wrangler, which no other build needs.
		const { default: adapterCloudflare } = await import('@sveltejs/adapter-cloudflare');
		return uncachedMissingAssets(adapterCloudflare());
	}
	return process.env.VERCEL ? adapterVercel() : adapterNode();
}

/** @type {import('@sveltejs/kit').Config} */
const config = {
	// Consult https://svelte.dev/docs/kit/integrations
	// for more information about preprocessors
	preprocess: vitePreprocess(),

	kit: {
		adapter: await deployAdapter(),
		csrf: {
			trustedOrigins: ['*'],
		},
		// See src/lib/server/csp.js for the rationale behind each directive.
		csp: {
			mode: 'hash',
			directives: buildCspDirectives(
				readFileSync(new URL('./src/app.html', import.meta.url), 'utf8'),
			),
		},
	},
};

export default config;
