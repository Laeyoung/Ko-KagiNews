import type { RequestHandler } from './$types';

/**
 * 404 for top-level data files that do not exist. The ones that do are static
 * files, which the platform serves before any route runs.
 */
export const GET: RequestHandler = () =>
	new Response('Not found', {
		status: 404,
		headers: { 'content-type': 'text/plain; charset=utf-8' },
	});
