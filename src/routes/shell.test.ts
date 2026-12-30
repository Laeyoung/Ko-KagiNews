import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import ko from '$lib/locales/ko.json';

// This module pulls all 17 languages into the browser bundle, so the layout must not load it.
vi.mock('$lib/locales', () => {
	throw new Error('$lib/locales was imported');
});

const routeFiles = readdirSync('src/routes', { recursive: true, encoding: 'utf8' });

// Pages are an empty shell: see docs/superpowers/specs/2026-12-29-html-shell-design.md.
describe('HTML shell', () => {
	it('turns server rendering off for every page', async () => {
		expect((await import('./+layout')).ssr).toBe(false);
	});

	it('turns it back on for the short links only', () => {
		const rendered = routeFiles.filter(
			(file) =>
				/\+(layout|page)(\.server)?\.ts$/.test(file) &&
				/export const ssr\s*=(?!\s*false\b)/.test(readFileSync(`src/routes/${file}`, 'utf8')),
		);
		expect(rendered).toEqual(['s/[code]/+page.server.ts']);
	});

	it('gives the app its Korean strings', async () => {
		const { load } = await import('./+layout');
		expect(await load({} as Parameters<typeof load>[0])).toEqual({ locale: 'ko', strings: ko });
	});

	it('answers missing data files with a short 404', async () => {
		const { GET } = await import('./[file=dataFile]/+server');
		const response = await GET({} as Parameters<typeof GET>[0]);
		expect(response.status).toBe(404);
		expect(response.headers.get('content-type')).toContain('text/plain');
		expect(await response.text()).toBe('Not found');
	});

	// With one, the browser would fetch __data.json before showing the page.
	it('has no server load besides the short links', () => {
		expect(routeFiles.filter((file) => /\+(layout|page)\.server\.ts$/.test(file))).toEqual([
			's/[code]/+page.server.ts',
		]);
	});

	it('uses the data file route for top-level paths only', () => {
		expect(routeFiles.filter((file) => /=dataFile\]$/.test(file))).toEqual(['[file=dataFile]']);
	});
});
