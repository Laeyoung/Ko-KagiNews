import { describe, expect, it } from 'vitest';
import { cachePolicyFor } from './cachePolicy';
import {
	applyCloudflareCacheHeaders,
	isCloudflare,
	toPrivateCacheControl,
} from './cloudflareCache';

const CDN = 'cloudflare-cdn-cache-control';
const FIVE_MIN = { browserMaxAge: 0, edgeTtl: 300, swr: 3600 };
const PROXIED_ASSET = { browserMaxAge: 86400, edgeTtl: 604800, swr: 604800 };

describe('cachePolicyFor', () => {
	it.each([
		['/', FIVE_MIN],
		['/api/batches/latest', FIVE_MIN],
		['/api/batches/2026-12-29.1/categories', { browserMaxAge: 0, edgeTtl: 3600, swr: 86400 }],
		['/api/image-proxy', PROXIED_ASSET],
		['/api/search', null],
		['/_app/immutable/x.js', null],
	])('GET %s', (pathname, expected) => {
		expect(cachePolicyFor('GET', pathname)).toEqual(expected);
	});

	it('has no policy for other methods', () => {
		expect(cachePolicyFor('HEAD', '/')).toBeNull();
		expect(cachePolicyFor('POST', '/api/batches/latest')).toBeNull();
	});
});

describe('isCloudflare', () => {
	it('is true only when the adapter provides caches', () => {
		expect(isCloudflare({ caches: {} } as unknown as App.Platform)).toBe(true);
		expect(isCloudflare({ req: {} } as unknown as App.Platform)).toBe(false);
		expect(isCloudflare(undefined)).toBe(false);
	});
});

describe('toPrivateCacheControl', () => {
	it.each([
		[null, 'private, no-cache'],
		['', 'private, no-cache'],
		['public, max-age=300', 'private, max-age=300'],
		['Public, Max-Age=300, public, s-maxage=600', 'private, Max-Age=300'],
		['max-age=60', 'private, max-age=60'],
		['no-store', 'no-store'],
		['private, max-age=60', 'private, max-age=60'],
		['no-cache, no-store', 'no-cache, no-store'],
	])('%j becomes %j', (input, expected) => {
		expect(toPrivateCacheControl(input)).toBe(expected);
	});
});

describe('applyCloudflareCacheHeaders', () => {
	it('stores policy responses at the edge only, with a finite stale-if-error', () => {
		const res = applyCloudflareCacheHeaders(
			new Response('page', { headers: { etag: '"abc"', 'cache-control': 'no-store' } }),
			FIVE_MIN,
		);
		expect(res.headers.get(CDN)).toBe(
			'public, max-age=300, stale-while-revalidate=3600, stale-if-error=3600',
		);
		expect(res.headers.get('cache-control')).toBe('public, no-cache');
		expect(res.headers.get('etag')).toBe('W/"abc"');
	});

	it('lets browsers keep proxied images for a day', () => {
		const res = applyCloudflareCacheHeaders(new Response('img'), PROXIED_ASSET);
		expect(res.headers.get(CDN)).toBe(
			'public, max-age=604800, stale-while-revalidate=604800, stale-if-error=604800',
		);
		expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
	});

	it('keeps responses without a policy out of every shared cache', () => {
		const res = applyCloudflareCacheHeaders(
			new Response('{}', { headers: { etag: '"abc"', 'cache-control': 'public, max-age=300' } }),
			null,
		);
		expect(res.headers.get(CDN)).toBe('no-store');
		expect(res.headers.get('cache-control')).toBe('private, max-age=300');
		expect(res.headers.get('etag')).toBe('"abc"');
	});

	it('does not weaken an ETag twice or invent one', () => {
		const weak = applyCloudflareCacheHeaders(
			new Response('x', { headers: { etag: 'W/"abc"' } }),
			FIVE_MIN,
		);
		expect(weak.headers.get('etag')).toBe('W/"abc"');
		const none = applyCloudflareCacheHeaders(new Response('x'), FIVE_MIN);
		expect(none.headers.has('etag')).toBe(false);
	});

	it('handles responses whose headers are immutable', () => {
		const redirect = Response.redirect('https://x.test/next', 302);
		expect(() => redirect.headers.set('x', 'y')).toThrow(TypeError);
		const res = applyCloudflareCacheHeaders(redirect, null);
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe('https://x.test/next');
		expect(res.headers.get(CDN)).toBe('no-store');
	});

	it('preserves status and body', async () => {
		const res = applyCloudflareCacheHeaders(new Response('hello', { status: 404 }), null);
		expect(res.status).toBe(404);
		expect(await res.text()).toBe('hello');
	});
});
