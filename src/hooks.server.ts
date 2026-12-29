import type { Handle } from '@sveltejs/kit';
import { cacheControlFor, cachePolicyFor } from '$lib/server/cachePolicy';
import { applyCloudflareCacheHeaders, isCloudflare } from '$lib/server/cloudflareCache';
import { publicRequestHeaders } from '$lib/server/publicRequestHeaders';

// Only clean 200s without cookies may be stored by a shared cache. createProxy
// strips known Clarity cookies on public batch reads. Other credentials may get
// a personalized response back (session-cookie requests usually do NOT re-issue
// set-cookie). Never make those shared-cacheable.
function isShareable(request: Request, pathname: string, response: Response): boolean {
	if (response.status !== 200 || response.headers.has('set-cookie')) return false;
	const reqHeaders = publicRequestHeaders(request, pathname);
	return !reqHeaders.has('cookie') && !reqHeaders.has('authorization');
}

// Overrides the upstream `no-cache, no-store` (see cachePolicy.ts) so the CDN can
// serve repeat reads without invoking a function. On Vercel and `node build`,
// errors and personalized responses keep whatever headers the route produced; on
// Cloudflare they are marked as not storable (see cloudflareCache.ts).
export const handle: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	const { method } = event.request;
	const { pathname } = event.url;
	const shareable = isShareable(event.request, pathname, response);

	if (isCloudflare(event.platform)) {
		const policy = shareable ? cachePolicyFor(method, pathname) : null;
		return applyCloudflareCacheHeaders(response, policy);
	}

	const cacheControl = shareable ? cacheControlFor(method, pathname) : null;
	if (cacheControl) response.headers.set('cache-control', cacheControl);
	return response;
};
