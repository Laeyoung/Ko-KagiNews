import { describe, expect, it } from 'vitest';
import { handle } from './hooks.server';

const CDN = 'cloudflare-cdn-cache-control';
const FIVE_MIN = 'public, max-age=300, stale-while-revalidate=3600, stale-if-error=3600';

const run = (
	path: string,
	response: Response,
	init: { method?: string; headers?: Record<string, string>; platform?: unknown } = {},
): Promise<Response> => {
	const url = new URL(path, 'https://x.test');
	return Promise.resolve(
		handle({
			event: {
				request: new Request(url, { method: init.method ?? 'GET', headers: init.headers }),
				url,
				platform: 'platform' in init ? init.platform : { caches: {} },
			} as any,
			resolve: async () => response,
		} as any),
	);
};

describe('hooks.server handle on Cloudflare', () => {
	it('stores anonymous SSR pages at the edge', async () => {
		const res = await run('/', new Response('page'));
		expect(res.headers.get(CDN)).toBe(FIVE_MIN);
		expect(res.headers.get('cache-control')).toBe('public, no-cache');
	});

	it('ignores Clarity cookies on public batch reads', async () => {
		const res = await run('/api/batches/latest', new Response('{}'), {
			headers: { cookie: '_clck=a' },
		});
		expect(res.headers.get(CDN)).toBe(FIVE_MIN);
	});

	it.each([
		['a session cookie', { cookie: 'session=x' }],
		['an Authorization header', { authorization: 'Bearer x' }],
	])('never stores a response to a request with %s', async (_name, headers) => {
		const res = await run('/api/batches/latest', new Response('{}'), { headers });
		expect(res.headers.get(CDN)).toBe('no-store');
		expect(res.headers.get('cache-control')).toContain('private');
	});

	it('never stores a response that sets a cookie', async () => {
		const res = await run(
			'/api/batches/latest',
			new Response('{}', { headers: { 'set-cookie': 'session=x' } }),
		);
		expect(res.headers.get(CDN)).toBe('no-store');
		expect(res.headers.get('set-cookie')).toBe('session=x');
	});

	it('never stores an error, even when upstream marks it public', async () => {
		const res = await run(
			'/api/batches/latest',
			new Response('slow down', {
				status: 429,
				headers: { 'cache-control': 'public, max-age=300' },
			}),
		);
		expect(res.status).toBe(429);
		expect(res.headers.get(CDN)).toBe('no-store');
		expect(res.headers.get('cache-control')).toBe('private, max-age=300');
	});

	it('never stores HEAD responses', async () => {
		const res = await run('/', new Response(null), { method: 'HEAD' });
		expect(res.headers.get(CDN)).toBe('no-store');
	});

	it.each([
		['/api/search', 'public, max-age=300', 'private, max-age=300'],
		['/api/sync', null, 'private, no-cache'],
	])('never stores %s, which has no policy', async (path, upstream, expected) => {
		const res = await run(
			path,
			new Response('{}', { headers: upstream ? { 'cache-control': upstream } : {} }),
		);
		expect(res.headers.get(CDN)).toBe('no-store');
		expect(res.headers.get('cache-control')).toBe(expected);
	});

	it.each([
		[undefined],
		[{ req: {} }],
	])('keeps the Vercel/node output when platform is %j', async (platform) => {
		const res = await run('/', new Response('page'), { platform });
		expect(res.headers.has(CDN)).toBe(false);
		expect(res.headers.get('cache-control')).toBe(
			'public, max-age=0, must-revalidate, s-maxage=300, stale-while-revalidate=3600',
		);
	});
});
