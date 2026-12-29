import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/client/sync-manager', () => ({ syncManager: { trackSettingChange: vi.fn() } }));

import { language } from './language.svelte';

const entry = (text: string) => ({ 'app.beta': { text, translationContext: '' } });
const ko = entry('베타');
const en = entry('BETA');

type Reply = { ok: boolean; locale?: string; strings?: typeof ko };

describe('language.initStrings', () => {
	let replies: Array<{ url: string; resolve: (reply: Reply) => void; reject: () => void }>;
	let stop: () => void;

	beforeEach(() => {
		replies = [];
		vi.mocked(fetch).mockReset();
		vi.mocked(fetch).mockImplementation(
			(url) =>
				new Promise((resolve, reject) => {
					replies.push({
						url: String(url),
						resolve: ({ ok, ...body }) => resolve({ ok, json: async () => body } as Response),
						reject: () => reject(new TypeError('fetch failed')),
					});
				}),
		);
	});

	afterEach(() => {
		stop();
		vi.restoreAllMocks();
	});

	/** What the root layout does on mount, for a visitor who saved this language. */
	function start(saved: string) {
		vi.mocked(localStorage.getItem).mockReturnValue(saved);
		language.init();
		stop = $effect.root(() => language.initStrings(ko));
		flushSync();
	}

	async function settle(action: () => void) {
		action();
		await new Promise((resolve) => setTimeout(resolve));
		flushSync();
	}

	function select(lang: 'ko' | 'en') {
		language.set(lang);
		flushSync();
	}

	const requested = () => replies.map(({ url }) => url);

	it.each(['ko', 'default'])('uses the given strings without a request for %s', (saved) => {
		start(saved);
		expect(requested()).toEqual([]);
		expect(language.currentStrings).toEqual(ko);
		expect(language.currentLocale).toBe('ko');
	});

	it('requests another language exactly once', async () => {
		start('en');
		await settle(() => replies[0].resolve({ ok: true, locale: 'en', strings: en }));
		expect(requested()).toEqual(['/api/locale/en']);
		expect(language.currentStrings).toEqual(en);
		expect(language.currentLocale).toBe('en');
	});

	it('asks once even when the reply names a different locale', async () => {
		start('en');
		await settle(() => replies[0].resolve({ ok: true, locale: 'en-US', strings: en }));
		expect(requested()).toEqual(['/api/locale/en']);
		expect(language.currentLocale).toBe('en-US');
	});

	it('goes back to Korean without a request', async () => {
		start('en');
		await settle(() => replies[0].resolve({ ok: true, locale: 'en', strings: en }));
		select('ko');
		expect(requested()).toEqual(['/api/locale/en']);
		expect(language.currentStrings).toEqual(ko);
		expect(language.currentLocale).toBe('ko');
	});

	it('ignores a response for a language that is no longer selected', async () => {
		start('en');
		select('ko');
		await settle(() => {
			for (const { resolve } of replies) resolve({ ok: true, locale: 'en', strings: en });
		});
		expect(language.currentStrings).toEqual(ko);
		expect(language.currentLocale).toBe('ko');
	});

	it.each([
		['is an error', () => replies[0].resolve({ ok: false })],
		['never arrives', () => replies[0].reject()],
	])('keeps the Korean strings when the response %s', async (_name, fail) => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		start('en');
		await settle(fail);
		expect(language.currentStrings).toEqual(ko);
		expect(language.currentLocale).toBe('ko');
	});
});
