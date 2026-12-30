/**
 * The static loading screen in `src/app.html`. It shows until the app mounts,
 * because pages are not rendered on the server (`src/routes/+layout.ts`).
 */
const splash = () => document.getElementById('boot-splash');

const spins = (root: HTMLElement | null) =>
	(root?.getAnimations?.({ subtree: true }) ?? []) as CSSAnimation[];

/** Starts the animations under `root` at the angle the boot splash has reached. */
export function continueBootSplash(root: HTMLElement): void {
	const started = new Map(spins(splash()).map((spin) => [spin.animationName, spin.startTime]));
	for (const spin of spins(root)) {
		const startTime = started.get(spin.animationName);
		if (startTime != null) spin.startTime = startTime;
	}
}

export function removeBootSplash(): void {
	splash()?.remove();
}
