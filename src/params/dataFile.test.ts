import { describe, expect, it } from 'vitest';
import { match } from './dataFile';

describe('dataFile matcher', () => {
	it.each(['feed.xml', 'missing.json', 'a.b.xml'])('matches %s', (param) => {
		expect(match(param)).toBe(true);
	});

	it.each([
		'world',
		'2026-12-28.1',
		'2026-12-28',
		'xml',
		'feed.xml.html',
		'',
	])('does not match "%s"', (param) => {
		expect(match(param)).toBe(false);
	});
});
