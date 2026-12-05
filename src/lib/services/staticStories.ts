import { browser } from '$app/environment';
import { isNewsSnapshotBody, isPlainRecord } from '$lib/translation/newsSnapshot.js';
import type { BatchStoriesResponse } from '$lib/types';

const MANIFEST_TTL_MS = 300_000;
const FETCH_TIMEOUT_MS = 3000;
const ASSET_URL = /^\/news\/[a-f0-9]{64}\.json$/;

let manifestPromise: Promise<Record<string, unknown>> | undefined;
let lastGoodManifest: Record<string, unknown> | undefined;
let expires = 0;

async function fetchWithTimeout(input: string, init: RequestInit): Promise<Response> {
	if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
		return fetch(input, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
	}
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
	try {
		return await fetch(input, { ...init, signal: controller.signal });
	} finally {
		clearTimeout(timer);
	}
}

/** Force the next static lookup to revalidate `/news/manifest.json`. */
export function invalidateStaticManifest(): void {
	manifestPromise = undefined;
	lastGoodManifest = undefined;
	expires = 0;
}

async function getManifest(
	forceRefresh = false,
): Promise<{ table: Record<string, unknown>; fromCache: boolean }> {
	if (!forceRefresh && manifestPromise && Date.now() < expires) {
		return { table: await manifestPromise, fromCache: true };
	}
	const pending = fetchWithTimeout('/news/manifest.json', {
		credentials: 'same-origin',
		cache: 'no-cache',
	})
		.then(async (response) => {
			if (!response.ok) throw new Error('Static manifest unavailable');
			const data: unknown = await response.json();
			if (!isPlainRecord(data)) throw new Error('Invalid static manifest');
			lastGoodManifest = data;
			expires = Date.now() + MANIFEST_TTL_MS;
			return data;
		})
		.catch(() => {
			if (manifestPromise === pending) {
				manifestPromise = undefined;
				expires = 0;
			}
			return lastGoodManifest ?? {};
		});
	manifestPromise = pending;
	// Dedupe concurrent callers while this manifest fetch is in flight.
	expires = Date.now() + MANIFEST_TTL_MS;
	return { table: await pending, fromCache: false };
}

/** Public, daily snapshot. Other languages/limits and any failure use the live API. */
export async function loadStaticStories(
	batchId: string,
	categoryId: string,
	limit: number,
	lang: string,
): Promise<BatchStoriesResponse | null> {
	if (!browser || lang !== 'ko' || limit !== 12) return null;
	const key = `${batchId}/${categoryId}`;
	try {
		let { table, fromCache } = await getManifest();
		for (let attempt = 0; attempt < 2; attempt++) {
			const url = Object.hasOwn(table, key) ? table[key] : undefined;
			if (typeof url !== 'string' || !ASSET_URL.test(url)) return null;
			const response = await fetchWithTimeout(url, { credentials: 'same-origin' });
			if (response.status === 404 && fromCache && attempt === 0) {
				invalidateStaticManifest();
				({ table, fromCache } = await getManifest(true));
				continue;
			}
			if (!response.ok) return null;
			const body = await response.json();
			return isNewsSnapshotBody(body, batchId, categoryId) ? body : null;
		}
		return null;
	} catch {
		return null;
	}
}
