import type { ParamMatcher } from '@sveltejs/kit';

/** Matches data files such as `feed.xml`, which `[batchId]` would take for a batch. */
export const match: ParamMatcher = (param) => /\.(xml|json)$/.test(param);
