import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProxy } from './proxy';

/** Runs the proxy once and returns the Request it sent upstream. */
async function capture(method: string, headers: Record<string, string>): Promise<Request> {
	const upstream = vi.fn(async (_request: Request) => new Response('{}', { status: 200 }));
	vi.stubGlobal('fetch', upstream);
	const url = new URL('https://x.test/api/batches/latest?lang=ko');
	await createProxy('/batches/latest')({
		request: new Request(url, { method, headers }),
		params: {},
		url,
	} as any);
	expect(upstream).toHaveBeenCalledOnce();
	return upstream.mock.calls[0][0];
}

describe('createProxy conditional headers', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each(['GET', 'HEAD'])('drops conditional headers on %s', async (method) => {
		const sent = await capture(method, {
			'if-none-match': 'W/"abc"',
			'if-modified-since': 'Tue, 29 Dec 2026 00:00:00 GMT',
			'accept-language': 'ko',
		});
		expect(sent.headers.has('if-none-match')).toBe(false);
		expect(sent.headers.has('if-modified-since')).toBe(false);
		expect(sent.headers.get('accept-language')).toBe('ko');
	});

	it('keeps conditional headers on writes', async () => {
		const sent = await capture('POST', { 'if-none-match': '*' });
		expect(sent.headers.get('if-none-match')).toBe('*');
	});
});
