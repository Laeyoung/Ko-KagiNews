// Smoke test for the Cloudflare Worker, run against `wrangler dev` or a deploy:
//   node scripts/smoke-cloudflare.mjs <baseUrl> [--local]
//
// `--local` reads the edge cache headers directly, because `wrangler dev` does not
// emulate Workers Cache. Against a real deploy, Cloudflare strips those headers,
// so the test looks at `CF-Cache-Status` instead.
//
// Requests run one at a time: the upstream Kagi API rate-limits bursts.
import { pathToFileURL } from 'node:url';

const FIVE_MIN = 'public, max-age=300, stale-while-revalidate=3600, stale-if-error=3600';
const REQUEST_TIMEOUT_MS = 30_000;
const RATE_LIMIT_WAITS_MS = [5_000, 15_000];
const EDGE_CACHE_ATTEMPTS = 6;
const EDGE_CACHE_WAIT_MS = 5_000;
const SHELL_MAX_BYTES = 20 * 1024;

/** @param {number} ms */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {unknown} condition
 * @param {string} message
 * @returns {asserts condition}
 */
function assert(condition, message) {
	if (!condition) throw new Error(message);
}

/**
 * @param {{
 *   baseUrl: string;
 *   local?: boolean;
 *   translationsEnabled?: boolean;
 *   fetch?: typeof globalThis.fetch;
 *   sleep?: (ms: number) => Promise<void>;
 * }} options
 * @returns {Promise<{ failures: string[]; warnings: string[] }>}
 */
export async function runSmoke({
	baseUrl,
	local = false,
	translationsEnabled = true,
	fetch = globalThis.fetch,
	sleep = wait,
}) {
	const origin = baseUrl.replace(/\/+$/, '');
	/** @type {string[]} */
	const failures = [];
	/** @type {string[]} */
	const warnings = [];

	/**
	 * @param {string} path
	 * @param {Record<string, string>} [headers]
	 */
	async function get(path, headers = {}) {
		for (let attempt = 0; ; attempt++) {
			const response = await fetch(`${origin}${path}`, {
				headers,
				redirect: 'manual',
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
			const body = await response.text();
			if (response.status !== 429 || attempt >= RATE_LIMIT_WAITS_MS.length) {
				return { status: response.status, headers: response.headers, body };
			}
			await sleep(RATE_LIMIT_WAITS_MS[attempt]);
		}
	}

	/**
	 * @param {string} path
	 * @param {Record<string, string>} [headers]
	 */
	async function getOk(path, headers) {
		const response = await get(path, headers);
		assert(response.status === 200, `expected 200, got ${response.status}`);
		return response;
	}

	/**
	 * Runs one check; whatever goes wrong becomes a failure and the next check still runs.
	 *
	 * @template T
	 * @param {string} name
	 * @param {() => Promise<T>} run
	 * @returns {Promise<T | undefined>}
	 */
	async function check(name, run) {
		try {
			return await run();
		} catch (error) {
			failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	}

	const home = await check('home', async () => {
		const { headers, body } = await getOk('/');
		const etag = headers.get('etag');
		assert(headers.get('content-type')?.includes('text/html'), 'not an HTML response');
		assert(headers.has('content-security-policy'), 'no Content-Security-Policy header');
		assert(etag?.startsWith('W/'), `expected a weak ETag, got ${etag}`);
		if (local) {
			const policy = headers.get('cloudflare-cdn-cache-control');
			assert(policy === FIVE_MIN, `unexpected cloudflare-cdn-cache-control: ${policy}`);
		}
		return { etag, body };
	});

	// Rendering pages here again would exceed the free plan's 10 ms of CPU.
	if (home) {
		await check('shell', async () => {
			const bytes = Buffer.byteLength(home.body);
			assert(home.body.includes('id="boot-splash"'), 'no #boot-splash loading screen');
			// SvelteKit adds these hydration options only to pages it has rendered.
			assert(!home.body.includes('node_ids'), 'the page was rendered on the server');
			assert(bytes <= SHELL_MAX_BYTES, `${bytes} bytes of HTML, expected ${SHELL_MAX_BYTES} at most`);
		});
	}

	if (local) {
		// Kept apart from the conditional request below: Node's fetch adds
		// `cache-control: no-cache` to those, which makes the adapter skip its cache.
		await check('adapter-cache', async () => {
			const { headers } = await getOk('/');
			assert(
				headers.get('cf-cache-status') !== 'HIT',
				'the adapter stored the page in caches.default, where it outlives deploys',
			);
		});
		const etag = home?.etag;
		if (etag) {
			await check('conditional', () => getOk('/', { 'if-none-match': etag }));
		}
	} else {
		await check('edge-cache', async () => {
			// Right after a deploy the first responses can be MISS or BYPASS.
			let status = null;
			for (let attempt = 0; attempt < EDGE_CACHE_ATTEMPTS; attempt++) {
				if (attempt > 0) await sleep(EDGE_CACHE_WAIT_MS);
				status = (await getOk('/')).headers.get('cf-cache-status');
				if (status === 'HIT' || status === 'UPDATING') return;
			}
			throw new Error(`no cache hit in ${EDGE_CACHE_ATTEMPTS} requests, last status ${status}`);
		});
	}

	// Browsers ask for chunks this version lacks while a deploy spreads or after a
	// rollback. If they stored the 404, the page would stay broken for them.
	await check('missing-asset', async () => {
		const { status, headers } = await get('/_app/immutable/smoke-test-missing.js');
		const cacheControl = headers.get('cache-control');
		assert(status === 404, `expected 404, got ${status}`);
		assert(cacheControl === 'no-store', `cacheable 404: ${cacheControl}`);
	});

	await check('missing-data-file', async () => {
		const { status, headers } = await get('/smoke-test-missing.xml');
		const contentType = headers.get('content-type');
		assert(status === 404, `expected 404, got ${status}`);
		assert(!contentType?.includes('text/html'), `expected a short text, got ${contentType}`);
	});

	await check('short-link', async () => {
		const { status, headers } = await get('/s/smoke-test-missing');
		const location = headers.get('location');
		assert(status >= 300 && status < 400, `expected a redirect, got ${status}`);
		assert(
			location !== null && new URL(location, origin).href === new URL('/', origin).href,
			`expected a redirect to the home page, got ${location}`,
		);
	});

	await check('latest-batch', async () => {
		const { id } = JSON.parse((await getOk('/api/batches/latest?lang=ko')).body);
		assert(typeof id === 'string' && id !== '', 'the response has no batch id');
	});

	const snapshot = await check('news-manifest', async () => {
		const manifest = JSON.parse((await getOk('/news/manifest.json')).body);
		assert(
			manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest),
			'not a JSON object',
		);
		const [entry] = Object.entries(manifest);
		if (!entry && translationsEnabled) {
			warnings.push('news-manifest: empty, so stories load through the API');
		}
		return entry;
	});

	if (snapshot) {
		const [key, asset] = snapshot;
		const [batchId, categoryId] = key.split('/');
		await check('static-news', async () => {
			const { headers } = await getOk(asset);
			const cacheControl = headers.get('cache-control');
			assert(cacheControl?.includes('immutable'), `not immutable: ${cacheControl}`);
		});
		await check('translated-stories', async () => {
			const path = `/api/batches/${batchId}/categories/${categoryId}/stories?lang=ko`;
			assert(/[가-힣]/.test((await getOk(path)).body), 'no Korean text in the response');
		});
	}

	// Has no cache policy, so it stands for every route that must never be shared.
	// Only a 200 proves that: errors are never stored, whatever the route.
	await check('health', async () => {
		const { headers } = await getOk('/api/health');
		const cacheControl = headers.get('cache-control');
		assert(!/\bpublic\b/i.test(cacheControl ?? ''), `publicly cacheable: ${cacheControl}`);
		if (local) {
			const policy = headers.get('cloudflare-cdn-cache-control');
			assert(policy === 'no-store', `unexpected cloudflare-cdn-cache-control: ${policy}`);
		}
	});

	return { failures, warnings };
}

/** @param {string[]} args */
async function main(args) {
	const baseUrl = args.find((arg) => !arg.startsWith('--'));
	if (!baseUrl) {
		console.error('Usage: node scripts/smoke-cloudflare.mjs <baseUrl> [--local]');
		return 1;
	}
	const { failures, warnings } = await runSmoke({
		baseUrl,
		local: args.includes('--local'),
		translationsEnabled: process.env.TRANSLATIONS_ENABLED !== 'false',
	});
	for (const warning of warnings) console.warn(`WARN ${warning}`);
	for (const failure of failures) console.error(`FAIL ${failure}`);
	if (failures.length > 0) return 1;
	console.log(`Smoke test passed: ${baseUrl}`);
	return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2));
}
