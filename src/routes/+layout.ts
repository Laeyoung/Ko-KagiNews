// Import ko.json itself: '$lib/locales' would put all 17 languages in the browser bundle.
import strings from '$lib/locales/ko.json';
import type { LayoutLoad } from './$types';

// Pages are sent as an empty shell (app.html). Stories always load in the browser,
// so rendering here only produced a loading screen, at 24 ms of CPU per page where
// Cloudflare's free plan allows 10. The loading screen is static HTML instead.
// See docs/superpowers/specs/2026-12-29-html-shell-design.md.
export const ssr = false;

export const load: LayoutLoad = () => ({ locale: 'ko', strings });
