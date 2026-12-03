export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export function isPlainRecord(value) {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @param {unknown} value */
function isNonnegativeNumber(value) {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Validate the fields needed to safely reuse/publish/render a public snapshot.
 * Optional story enrichments remain extensible; they are not a second API schema.
 * This module must stay framework-free: the offline Node build imports it too.
 * @param {unknown} value
 * @param {string} batchId
 * @param {string} categoryId
 * @returns {value is import('../types').BatchStoriesResponse}
 */
export function isNewsSnapshotBody(value, batchId, categoryId) {
	return (
		isPlainRecord(value) &&
		value.batchId === batchId &&
		value.categoryId === categoryId &&
		typeof value.categoryName === 'string' &&
		isNonnegativeNumber(value.timestamp) &&
		isNonnegativeNumber(value.readCount) &&
		isNonnegativeNumber(value.totalStories) &&
		Array.isArray(value.domains) &&
		Array.isArray(value.stories) &&
		value.stories.length > 0 &&
		value.stories.every(
			(story) =>
				isPlainRecord(story) &&
				typeof story.id === 'string' &&
				story.id.trim().length > 0 &&
				typeof story.category === 'string' &&
				typeof story.title === 'string' &&
				typeof story.short_summary === 'string' &&
				(story.domains === undefined || Array.isArray(story.domains)) &&
				Array.isArray(story.articles) &&
				story.articles.every(
					(article) =>
						isPlainRecord(article) &&
						typeof article.domain === 'string' &&
						typeof article.link === 'string',
				),
		)
	);
}
