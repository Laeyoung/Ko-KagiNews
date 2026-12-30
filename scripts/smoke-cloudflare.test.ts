import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { runSmoke } from './smoke-cloudflare.mjs';

type Reply = { status?: number; headers?: Record<string, string>; body?: string };
/** An array is replayed in order; its last entry repeats. */
type Routes = Record<string, Reply | Reply[]>;

const BATCH = '11111111-2222-3333-4444-555555555555';
const CATEGORY = '66666666-7777-8888-9999-000000000000';
const STORIES = `/api/batches/${BATCH}/categories/${CATEGORY}/stories`;
const MISSING_ASSET = '/_app/immutable/smoke-test-missing.js';
const MISSING_DATA_FILE = '/smoke-test-missing.xml';
const MISSING_SHORT_LINK = '/s/smoke-test-missing';
const HOME: Reply = {
	headers: {
		'content-type': 'text/html',
		'content-security-policy': "default-src 'self'",
		etag: 'W/"abc"',
		'cloudflare-cdn-cache-control':
			'public, max-age=300, stale-while-revalidate=3600, stale-if-error=3600',
	},
	body: '<!doctype html><div id="boot-splash"></div>',
};
const json = (value: unknown, headers: Record<string, string> = {}): Reply => ({
	headers: { 'content-type': 'application/json', ...headers },
	body: JSON.stringify(value),
});
const homeWith = (headers: Record<string, string>): Reply => ({
	...HOME,
	headers: { ...HOME.headers, ...headers },
});

const healthy = (overrides: Routes = {}): Routes => ({
	'/': HOME,
	[MISSING_ASSET]: { status: 404, headers: { 'cache-control': 'no-store' } },
	[MISSING_DATA_FILE]: { status: 404, headers: { 'content-type': 'text/plain' }, body: 'Not found' },
	[MISSING_SHORT_LINK]: { status: 302, headers: { location: '/' } },
	'/api/batches/latest': json({ id: BATCH }),
	'/news/manifest.json': json({ [`${BATCH}/${CATEGORY}`]: '/news/a.json' }),
	'/news/a.json': json({}, { 'cache-control': 'public, max-age=31536000, immutable' }),
	[STORIES]: json({ stories: [{ title: '한글 제목' }] }),
	'/api/health': json(
		{ ok: true },
		{ 'cache-control': 'private, no-cache', 'cloudflare-cdn-cache-control': 'no-store' },
	),
	...overrides,
});

/** What a visitor gets from a real deploy: Cloudflare strips its own cache header. */
const deployed = (routes: Routes): Routes => {
	const strip = (reply: Reply): Reply => {
		const { 'cloudflare-cdn-cache-control': _stripped, ...headers } = reply.headers ?? {};
		return { ...reply, headers };
	};
	return Object.fromEntries(
		Object.entries(routes).map(([path, route]) => [
			path,
			Array.isArray(route) ? route.map(strip) : strip(route),
		]),
	);
};

function replay(routes: Routes): (pathname: string) => Reply {
	const seen = new Map<string, number>();
	return (pathname) => {
		const route = routes[pathname] ?? { status: 404 };
		if (!Array.isArray(route)) return route;
		const index = seen.get(pathname) ?? 0;
		seen.set(pathname, index + 1);
		return route[Math.min(index, route.length - 1)];
	};
}

async function smoke(
	routes: Routes,
	options: { local?: boolean; translationsEnabled?: boolean; baseUrl?: string } = {},
) {
	const next = replay(routes);
	const requests: Request[] = [];
	const sleeps: number[] = [];
	const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		requests.push(request);
		const { status = 200, headers, body } = next(new URL(request.url).pathname);
		return new Response(body, { status, headers });
	};
	const result = await runSmoke({
		baseUrl: 'https://x.test',
		local: true,
		fetch: fakeFetch,
		sleep: async (ms: number) => {
			sleeps.push(ms);
		},
		...options,
	});
	return { ...result, requests, sleeps, paths: requests.map((r) => new URL(r.url).pathname) };
}

describe('runSmoke', () => {
	it('passes against a healthy local worker', async () => {
		const { failures, warnings } = await smoke(healthy());
		expect(failures).toEqual([]);
		expect(warnings).toEqual([]);
	});

	it('fails on a strong ETag', async () => {
		const { failures } = await smoke(healthy({ '/': homeWith({ etag: '"abc"' }) }));
		expect(failures).toEqual([expect.stringMatching(/^home: .*ETag/)]);
	});

	it('fails when the edge policy is missing locally', async () => {
		const { failures } = await smoke(
			healthy({ '/': homeWith({ 'cloudflare-cdn-cache-control': 'no-store' }) }),
		);
		expect(failures).toEqual([expect.stringMatching(/^home: .*cloudflare-cdn-cache-control/)]);
	});

	it('fails when the adapter cache stores the page', async () => {
		const { failures } = await smoke(
			healthy({ '/': [HOME, homeWith({ 'cf-cache-status': 'HIT' })] }),
		);
		expect(failures).toEqual([expect.stringMatching(/^adapter-cache: /)]);
	});

	it('sends the adapter cache probe without headers that would bypass the lookup', async () => {
		const { requests, paths } = await smoke(healthy());
		expect(paths.slice(0, 3)).toEqual(['/', '/', '/']);
		expect(requests[1].headers.has('if-none-match')).toBe(false);
		expect(requests[1].headers.has('cache-control')).toBe(false);
		expect(requests[2].headers.get('if-none-match')).toBe('W/"abc"');
	});

	it('fails when a conditional request gets a 304', async () => {
		const { failures } = await smoke(healthy({ '/': [HOME, HOME, { status: 304 }] }));
		expect(failures).toEqual([expect.stringMatching(/^conditional: .*304/)]);
	});

	it('waits for the remote edge cache to fill', async () => {
		const status = (value: string) => homeWith({ 'cf-cache-status': value });
		const { failures, sleeps } = await smoke(
			deployed(healthy({ '/': [HOME, status('MISS'), status('BYPASS'), status('HIT')] })),
			{ local: false },
		);
		expect(failures).toEqual([]);
		expect(sleeps).toEqual([5000, 5000]);
	});

	it('fails when the remote edge cache never hits', async () => {
		const { failures, paths } = await smoke(
			deployed(healthy({ '/': homeWith({ 'cf-cache-status': 'MISS' }) })),
			{ local: false },
		);
		expect(failures).toEqual([expect.stringMatching(/^edge-cache: .*MISS/)]);
		expect(paths.filter((path) => path === '/')).toHaveLength(7);
	});

	it.each([
		[true, 1],
		[false, 0],
	])('with translations %s, an empty manifest gives %i warnings', async (enabled, count) => {
		const { failures, warnings, paths } = await smoke(
			healthy({ '/news/manifest.json': json({}) }),
			{
				translationsEnabled: enabled,
			},
		);
		expect(failures).toEqual([]);
		expect(warnings).toHaveLength(count);
		expect(paths).not.toContain(STORIES);
	});

	it.each([
		['is cacheable', 404, 'public, immutable, max-age=31536000', /^missing-asset: .*immutable/],
		['is not a 404', 200, 'no-store', /^missing-asset: .*200/],
	])('fails when the response to a missing chunk %s', async (_name, status, cacheControl, error) => {
		const { failures } = await smoke(
			healthy({ [MISSING_ASSET]: { status, headers: { 'cache-control': cacheControl } } }),
		);
		expect(failures).toEqual([expect.stringMatching(error)]);
	});

	it.each([
		['has no loading screen', '<!doctype html>', /^shell: .*boot-splash/],
		[
			'was rendered on the server',
			`${HOME.body}<script>kit.start(app, element, { node_ids: [0, 2] });</script>`,
			/^shell: .*server/,
		],
		['is larger than 20 KB', HOME.body + 'x'.repeat(20 * 1024), /^shell: .*bytes/],
	])('fails when the home page %s', async (_name, body, error) => {
		const { failures } = await smoke(healthy({ '/': { ...HOME, body } }));
		expect(failures).toEqual([expect.stringMatching(error)]);
	});

	it.each([
		['is not a 404', 200, 'text/plain', /^missing-data-file: .*200/],
		['is a 404 page', 404, 'text/html', /^missing-data-file: .*text\/html/],
	])('fails when the response to a missing data file %s', async (_name, status, type, error) => {
		const { failures } = await smoke(
			healthy({ [MISSING_DATA_FILE]: { status, headers: { 'content-type': type } } }),
		);
		expect(failures).toEqual([expect.stringMatching(error)]);
	});

	it.each([
		['renders a page', { status: 200 }, /^short-link: .*200/],
		[
			'leads elsewhere',
			{ status: 302, headers: { location: 'https://elsewhere.test/' } },
			/^short-link: .*elsewhere/,
		],
		['names no target', { status: 302 }, /^short-link: .*null/],
	])('fails when an unknown short link %s', async (_name, reply: Reply, error) => {
		const { failures } = await smoke(healthy({ [MISSING_SHORT_LINK]: reply }));
		expect(failures).toEqual([expect.stringMatching(error)]);
	});

	it('accepts an absolute redirect to the home page', async () => {
		const { failures } = await smoke(
			healthy({ [MISSING_SHORT_LINK]: { status: 302, headers: { location: 'https://x.test/' } } }),
		);
		expect(failures).toEqual([]);
	});

	it('fails when stories come back without Korean', async () => {
		const { failures } = await smoke(healthy({ [STORIES]: json({ stories: [{ title: 'x' }] }) }));
		expect(failures).toEqual([expect.stringMatching(/^translated-stories: /)]);
	});

	it('fails when a snapshot is not immutable', async () => {
		const { failures } = await smoke(healthy({ '/news/a.json': json({}) }));
		expect(failures).toEqual([expect.stringMatching(/^static-news: .*immutable/)]);
	});

	it('fails when a route without a policy stays public', async () => {
		const { failures } = await smoke(
			healthy({ '/api/health': json({}, { 'cache-control': 'public, max-age=300' }) }),
		);
		expect(failures).toEqual([expect.stringMatching(/^health: .*public/)]);
	});

	it.each([
		['is missing', {}],
		['allows storing', { 'cloudflare-cdn-cache-control': 'public, max-age=300' }],
	])('fails when the edge policy of a route without a policy %s', async (_name, headers) => {
		const { failures } = await smoke(
			healthy({ '/api/health': json({}, { 'cache-control': 'private, no-cache', ...headers }) }),
		);
		expect(failures).toEqual([expect.stringMatching(/^health: .*cloudflare-cdn-cache-control/)]);
	});

	// Errors are always `no-store`, so the header checks alone would pass.
	it('fails when the health route returns an error', async () => {
		const { failures } = await smoke(
			healthy({
				'/api/health': {
					status: 503,
					headers: {
						'cache-control': 'private, no-cache',
						'cloudflare-cdn-cache-control': 'no-store',
					},
				},
			}),
		);
		expect(failures).toEqual([expect.stringMatching(/^health: .*503/)]);
	});

	it('records an upstream error and keeps going', async () => {
		const { failures, paths } = await smoke(
			healthy({ '/api/batches/latest': { status: 502, body: '<html>bad gateway</html>' } }),
		);
		expect(failures).toEqual([expect.stringMatching(/^latest-batch: .*502/)]);
		expect(paths).toContain('/api/health');
	});

	it('records a body that is not JSON', async () => {
		const { failures } = await smoke(healthy({ '/api/batches/latest': HOME }));
		expect(failures).toEqual([expect.stringMatching(/^latest-batch: .*JSON/)]);
	});

	it('retries a rate-limited request twice, then reports it', async () => {
		const limited = { status: 429 };
		const once = await smoke(healthy({ '/api/batches/latest': [limited, json({ id: BATCH })] }));
		expect(once.failures).toEqual([]);
		expect(once.sleeps).toEqual([5000]);

		const always = await smoke(healthy({ '/api/batches/latest': limited }));
		expect(always.failures).toEqual([expect.stringMatching(/^latest-batch: .*429/)]);
		expect(always.sleeps).toEqual([5000, 15000]);
	});

	it('accepts a base URL with a trailing slash', async () => {
		const { failures, paths } = await smoke(healthy(), { baseUrl: 'https://x.test/' });
		expect(failures).toEqual([]);
		expect(paths.filter((path) => path.includes('//'))).toEqual([]);
	});

	it('records network errors instead of throwing', async () => {
		const { failures } = await runSmoke({
			baseUrl: 'https://x.test',
			local: true,
			fetch: async () => {
				throw new TypeError('fetch failed');
			},
			sleep: async () => {},
		});
		expect(failures).toContain('home: fetch failed');
		expect(failures).toContain('health: fetch failed');
	});
});

describe('smoke-cloudflare CLI', () => {
	const run = (args: string[]) =>
		new Promise<{ code: number; output: string }>((resolve) => {
			execFile(
				process.execPath,
				['scripts/smoke-cloudflare.mjs', ...args],
				(error, stdout, stderr) =>
					resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr }),
			);
		});

	async function runAgainst(routes: Routes, flags = ['--local']) {
		const next = replay(routes);
		const server = createServer((req, res) => {
			const { status = 200, headers, body } = next(new URL(req.url ?? '/', 'http://x').pathname);
			res.writeHead(status, headers).end(body);
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		try {
			const { port } = server.address() as AddressInfo;
			return await run([`http://127.0.0.1:${port}`, ...flags]);
		} finally {
			server.closeAllConnections();
			server.close();
		}
	}

	it('exits 0 against a healthy server', async () => {
		const { code, output } = await runAgainst(healthy());
		expect(output).not.toContain('FAIL');
		expect(code).toBe(0);
	});

	it('checks a real deploy unless --local is given', async () => {
		const { code, output } = await runAgainst(
			deployed(healthy({ '/': homeWith({ 'cf-cache-status': 'HIT' }) })),
			[],
		);
		expect(output).not.toContain('FAIL');
		expect(code).toBe(0);
	});

	it('exits 1 and names the failed check', async () => {
		const { code, output } = await runAgainst(
			healthy({ '/api/health': json({}, { 'cache-control': 'public, max-age=300' }) }),
		);
		expect(code).toBe(1);
		expect(output).toMatch(/^FAIL health: /m);
	});

	it('exits 1 with usage when the URL is missing', async () => {
		const { code, output } = await run([]);
		expect(code).toBe(1);
		expect(output).toContain('Usage:');
	});
});
