const CLARITY_COOKIES = new Set(['_clck', '_clsk']);

/**
 * Clarity cookies don't affect public batch data. Drop only those known analytics
 * cookies before forwarding or deciding CDN eligibility; keep all auth/unknown
 * cookies, including Vercel's preview authentication cookie.
 */
export function publicRequestHeaders(request: Request, pathname: string): Headers {
	const headers = new Headers(request.headers);
	if (
		request.method !== 'GET' ||
		!(pathname === '/api/batches' || pathname.startsWith('/api/batches/'))
	)
		return headers;
	const cookie = headers.get('cookie');
	if (!cookie) return headers;
	const remaining = cookie
		.split(';')
		.map((part) => part.trim())
		.filter((part) => {
			if (!part) return false;
			const eq = part.indexOf('=');
			if (eq <= 0) return true;
			const name = part.slice(0, eq);
			const value = part.slice(eq + 1);
			// Comma/whitespace in a value may come from comma-joined Cookie headers; fail closed.
			if (/[,\s]/.test(value)) return true;
			return !CLARITY_COOKIES.has(name);
		})
		.join('; ');
	if (remaining) headers.set('cookie', remaining);
	else headers.delete('cookie');
	return headers;
}
