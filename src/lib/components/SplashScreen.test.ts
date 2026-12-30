import { render } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('$lib/data/settings.svelte.js', () => ({ themeSettings: { isDark: false } }));
vi.mock('$lib/client/localization.svelte', () => ({ s: (key: string) => key }));

import SplashScreen from './SplashScreen.svelte';

afterEach(() => {
	document.getElementById('boot-splash')?.remove();
	Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
});

it('takes over the rotation of the boot splash', () => {
	const boot = document.createElement('div');
	boot.id = 'boot-splash';
	document.body.append(boot);

	const running = { animationName: 'spin-slow', startTime: 120 };
	const fresh = { animationName: 'spin-slow', startTime: 900 };
	HTMLElement.prototype.getAnimations = function (this: HTMLElement) {
		return [this === boot ? running : fresh] as unknown as Animation[];
	};

	render(SplashScreen);
	expect(fresh.startTime).toBe(120);
});
