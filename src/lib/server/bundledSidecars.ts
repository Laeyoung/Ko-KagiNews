// Vercel functions and Cloudflare Workers don't have data/translations on their
// filesystem — only what the build references statically is shipped. This glob
// forces the committed sidecars into the server bundle as lazy chunks. Kept in
// its own module so tests can vi.mock the map.
export const bundledSidecars = import.meta.glob('/data/translations/*/*.json', {
	import: 'default',
}) as Record<string, () => Promise<unknown>>;
