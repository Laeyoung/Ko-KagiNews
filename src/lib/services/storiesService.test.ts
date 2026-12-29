import { afterEach, expect, it, vi } from 'vitest';

// Tests run with `dev` on, which would hide anything that only runs in production.
vi.mock('$app/environment', () => ({ dev: false, browser: true, building: false }));
vi.mock('./staticStories', () => ({ loadStaticStories: vi.fn() }));

import { loadStaticStories } from './staticStories';
import { storiesService } from './storiesService';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});
const data = { stories: [], readCount: 3, timestamp: 123 };
it('does not invoke story API when a snapshot exists', async () => {
	vi.mocked(loadStaticStories).mockResolvedValue(data as any);
	const fetcher = vi.fn();
	vi.stubGlobal('fetch', fetcher);
	expect(await storiesService.loadStories('batch', 'category', 12, 'ko')).toEqual(data);
	expect(fetcher).not.toHaveBeenCalled();
});
it('falls back to the live API with same-origin credentials when snapshot is unavailable', async () => {
	vi.mocked(loadStaticStories).mockResolvedValue(null);
	const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(data)));
	vi.stubGlobal('fetch', fetcher);
	expect(await storiesService.loadStories('batch', 'category', 12, 'ko')).toEqual(data);
	expect(fetcher).toHaveBeenCalledWith(
		'/api/batches/batch/categories/category/stories?limit=12&lang=ko',
		{ credentials: 'same-origin' },
	);
});
// Icons only show inside an open story, and every story lists dozens of sources.
it('leaves the icons of story sources to the components that show them', async () => {
	const stories = [{ articles: [{ link: 'https://www.reuters.com/a' }] }];
	vi.mocked(loadStaticStories).mockResolvedValue({ ...data, stories } as any);
	const requested: string[] = [];
	vi.stubGlobal(
		'Image',
		class {
			set src(url: string) {
				requested.push(url);
			}
		},
	);
	expect((await storiesService.loadStories('batch', 'category')).stories).toEqual(stories);
	expect(requested).toEqual([]);
});
