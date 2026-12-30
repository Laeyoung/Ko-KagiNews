import { untrack } from 'svelte';
import { browser } from '$app/environment';
import { syncManager } from '$lib/client/sync-manager';

export type SupportedLanguage =
	| 'default'
	| 'source'
	| 'custom'
	| 'en'
	| 'pt'
	| 'it'
	| 'fr'
	| 'es'
	| 'de'
	| 'nl'
	| 'ja'
	| 'hi'
	| 'uk'
	| 'ar'
	| 'he'
	| 'pt-BR'
	| 'ca'
	| 'fi'
	| 'ko'
	| 'lb'
	| 'nb'
	| 'pl'
	| 'ru'
	| 'zh-Hans'
	| 'zh-Hant'
	| 'sv'
	| 'th'
	| 'tr'
	| 'et';

interface LocaleEntry {
	text: string;
	translationContext: string;
}

interface LanguageState {
	current: SupportedLanguage;
	currentStrings: Record<string, LocaleEntry>;
	currentLocale: string;
}

// Initialize language state
const languageState = $state<LanguageState>({
	current: 'default',
	currentStrings: {},
	currentLocale: 'en',
});

// Helper functions
function saveLanguage(language: SupportedLanguage) {
	if (!browser) return;

	// Store "kiteLanguage" for UI language
	localStorage.setItem('kiteLanguage', language);

	// Track change for sync
	if (syncManager) {
		syncManager.trackSettingChange('kiteLanguage', language);
	}
}

function loadLanguage(): SupportedLanguage {
	if (!browser) return 'ko';

	const stored = localStorage.getItem('kiteLanguage') as SupportedLanguage;

	// Return stored language or "ko" as fallback
	return stored || 'ko';
}

// Load locale data from API
async function loadLocaleData(lang: string) {
	if (!browser) return;

	try {
		const response = await fetch(`/api/locale/${lang}`);
		if (response.ok) {
			const data = await response.json();
			// The visitor may have picked another language while this one loaded.
			if (languageState.current !== lang) return;
			languageState.currentStrings = data.strings;
			languageState.currentLocale = data.locale;
		}
	} catch (error) {
		console.warn('Failed to load locale data:', error);
	}
}

function applyLanguage(language: SupportedLanguage) {
	if (!browser) return;

	// Set document language
	if (language !== 'default') {
		document.documentElement.lang = language;
	} else {
		// Use browser default (base language code only for HTML lang attribute)
		const browserLang = navigator.language.split('-')[0];
		document.documentElement.lang = browserLang;
	}

	// Dispatch language change event
	window.dispatchEvent(
		new CustomEvent('language-changed', {
			detail: { language },
		}),
	);
}

// Language store API
export const language = {
	get current() {
		return languageState.current;
	},

	get currentStrings() {
		return languageState.currentStrings;
	},

	get currentLocale() {
		return languageState.currentLocale;
	},

	set(language: SupportedLanguage) {
		// Only save if the language actually changed
		const changed = languageState.current !== language;
		languageState.current = language;
		applyLanguage(language);
		if (changed) {
			saveLanguage(language);
		}
	},

	init() {
		if (!browser) return;

		const storedLanguage = loadLanguage();
		languageState.current = storedLanguage;
		applyLanguage(storedLanguage);
	},

	/** `koreanStrings` ship with the app bundle; every other language is fetched. */
	initStrings(koreanStrings: Record<string, LocaleEntry>) {
		if (!browser) return;

		const useKorean = () => {
			languageState.currentStrings = koreanStrings;
			languageState.currentLocale = 'ko';
		};
		// Also the fallback while another language loads, or when it fails to.
		useKorean();

		$effect(() => {
			const lang = languageState.current;
			if (lang === 'default' || lang === 'ko') {
				useKorean();
				return;
			}
			// Untracked: a reply whose locale differs from `lang` must not trigger a refetch.
			if (lang !== untrack(() => languageState.currentLocale)) {
				loadLocaleData(lang);
			}
		});
	},
};
