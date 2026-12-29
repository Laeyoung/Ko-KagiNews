import type { BatchStoriesResponse, Story } from '$lib/types';
import { loadStaticStories } from './staticStories';

/**
 * Service for loading story data
 */
class StoriesService {
	private baseUrl = '/api';

	/**
	 * Load stories for a specific category from a batch
	 */
	async loadStories(
		batchId: string,
		categoryUuid: string,
		limit: number = 12, // Max 12 stories per category from UI
		lang: string = 'default',
	): Promise<{ stories: Story[]; readCount: number; timestamp: number }> {
		try {
			let data = await loadStaticStories(batchId, categoryUuid, limit, lang);
			if (!data) {
				const response = await fetch(
					`${this.baseUrl}/batches/${batchId}/categories/${categoryUuid}/stories?limit=${limit}&lang=${lang}`,
					{ credentials: 'same-origin' },
				);
				if (!response.ok) throw new Error(`Failed to load stories: ${response.statusText}`);
				data = (await response.json()) as BatchStoriesResponse;
			}

			return {
				stories: data.stories,
				readCount: data.readCount,
				timestamp: data.timestamp,
			};
		} catch (error) {
			console.error('Error loading stories:', error);
			throw error;
		}
	}
}

// Export singleton instance
export const storiesService = new StoriesService();
