import Mustache from 'mustache';
import { browser } from '$app/environment';
import { page } from '$app/state';
import { language } from '$lib/stores/language.svelte.js';

export function s(key: string, view?: Record<string, string>, strict?: false): string;
export function s(
	key: string,
	view: Record<string, string> | undefined,
	strict: true,
): string | undefined;
export function s(key: string, view?: Record<string, string>, strict = false): string | undefined {
	// Pages render in the browser only; page.data covers any code that runs elsewhere.
	const strings = browser ? language.currentStrings : page.data.strings;
	const value = strings?.[key]?.text;

	if (!value) return strict ? undefined : key;

	return view ? Mustache.render(value, view) : value;
}
