import { render } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { expect, it, vi } from 'vitest';

vi.mock('$lib/client/clarity', () => ({ initClarity: vi.fn() }));
vi.mock('$lib/client/sync-manager', () => ({ syncManager: { initialize: vi.fn() } }));
vi.mock('$lib/client/sync-settings-watcher.svelte', () => ({
	syncSettingsWatcher: { initialize: vi.fn() },
}));
vi.mock('$app/state', () => ({ page: { data: {} } }));
vi.mock('$lib/data/settings.svelte.js', () => {
	const init = { init: vi.fn() };
	return {
		categorySettings: init,
		displaySettings: {},
		experimentalSettings: {},
		languageSettings: { ui: 'ko' },
		loadAllSettings: vi.fn(),
		settings: {},
		themeSettings: {},
	};
});
vi.mock('$lib/stores/language.svelte.js', () => ({
	language: { init: vi.fn(), initStrings: vi.fn(), set: vi.fn(), current: 'ko' },
}));
vi.mock('$lib/stores/dataLanguage.svelte', () => ({ dataLanguage: { init: vi.fn() } }));
vi.mock('$lib/stores/experimental.svelte', () => ({ experimental: { init: vi.fn() } }));
vi.mock('overlayscrollbars-svelte', () => ({ useOverlayScrollbars: () => [vi.fn()] }));

import Layout from './+layout.svelte';

const children = createRawSnippet(() => ({ render: () => '<div>child</div>' }));

it('removes the boot splash once the app is mounted', async () => {
	const boot = document.createElement('div');
	boot.id = 'boot-splash';
	document.body.append(boot);

	render(Layout, { props: { data: {} as any, children } });
	await vi.waitFor(() => expect(boot.isConnected).toBe(false));
});
