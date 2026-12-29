import type { CachePolicy } from './cachePolicy';

// Cache headers for Cloudflare, applied in src/hooks.server.ts. The Vercel-style
// `Cache-Control` from cachePolicy.ts is unsafe there, for four reasons:
//
// 1. Workers Cache stores any 200 with `max-age`, and even one without
//    `Cache-Control` (for 2 hours), under a key that ignores cookies. So every
//    response without a policy must say `no-store` explicitly.
// 2. `s-maxage` and `must-revalidate` switch off `stale-while-revalidate`. So the
//    edge lifetime goes in `Cloudflare-CDN-Cache-Control`, as plain `max-age`.
// 3. An expired entry is revalidated with its stored ETag, and SvelteKit's 304
//    drops `Cloudflare-CDN-Cache-Control`. SvelteKit strips `W/` from the
//    request's ETag before comparing, so a weak response ETag never matches and
//    the edge always gets a full 200.
// 4. The adapter's worker also stores responses in `caches.default`, keyed by URL
//    without a version, so entries outlive deploys. It skips responses whose
//    `Cache-Control` has `no-cache`, `private` or `no-store`.
//
// Cloudflare strips `Cloudflare-CDN-Cache-Control` before answering the visitor.

const CDN_CACHE_CONTROL = 'cloudflare-cdn-cache-control';

/** Only the Cloudflare adapter provides `caches` on the platform object. */
export function isCloudflare(platform: Readonly<App.Platform> | undefined): boolean {
	return platform !== undefined && 'caches' in platform;
}

/** Rewrites a `Cache-Control` value so that no shared cache may store the response. */
export function toPrivateCacheControl(value: string | null): string {
	if (!value) return 'private, no-cache';
	if (/\b(private|no-store)\b/i.test(value)) return value;
	const directives = value
		.split(',')
		.map((directive) => directive.trim())
		.filter((directive) => directive && !/^(public$|s-maxage\b)/i.test(directive));
	return ['private', ...directives].join(', ');
}

/**
 * Returns a copy of `response` with Cloudflare cache headers. With a policy the
 * edge stores it; with `null` no shared cache does. The copy is needed because
 * some responses (redirects, passed-through fetches) have immutable headers.
 */
export function applyCloudflareCacheHeaders(
	response: Response,
	policy: CachePolicy | null,
): Response {
	const result = new Response(response.body, response);
	const { headers } = result;

	if (!policy) {
		headers.set(CDN_CACHE_CONTROL, 'no-store');
		headers.set('cache-control', toPrivateCacheControl(headers.get('cache-control')));
		return result;
	}

	// Without an explicit `stale-if-error`, Cloudflare serves the stale copy for as
	// long as the Worker keeps failing.
	headers.set(
		CDN_CACHE_CONTROL,
		`public, max-age=${policy.edgeTtl}, stale-while-revalidate=${policy.swr}, stale-if-error=${policy.swr}`,
	);
	headers.set(
		'cache-control',
		policy.browserMaxAge > 0 ? `public, max-age=${policy.browserMaxAge}` : 'public, no-cache',
	);
	const etag = headers.get('etag');
	if (etag?.startsWith('"')) headers.set('etag', `W/${etag}`);
	return result;
}
