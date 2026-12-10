import {
	getPublicationBaseSlug, getPublicationVersion, isVersionedPublicationEntry,
} from "../../utils/publication.mjs";
import { getPublicRouteSlug } from "../../utils/publicationRoutes.mjs";

/** Collections a `[[wiki link]]` can point at from the local editor. */
export const WIKI_LINK_COLLECTIONS = ["notes", "essays", "patterns", "talks"];

const text = (value) => typeof value === "string" ? value.trim() : "";

/**
 * Reduce Astro entries to the fields the `[[` picker shows. Folder-versioned
 * publications appear once, under their newest version's title and route.
 */
export function buildWikiEntries(entries) {
	const latest = new Map();
	for (const entry of entries ?? []) {
		if (!WIKI_LINK_COLLECTIONS.includes(entry?.collection) || typeof entry.id !== "string") continue;
		const title = text(entry.data?.title);
		if (!title) continue;
		const key = isVersionedPublicationEntry(entry)
			? `${entry.collection}:${getPublicationBaseSlug(entry)}` : `${entry.collection}:${entry.id}`;
		const current = latest.get(key);
		if (current && getPublicationVersion(current) >= getPublicationVersion(entry)) continue;
		latest.set(key, entry);
	}
	return [...latest.values()].map((entry) => ({
		title: text(entry.data.title),
		slug: getPublicRouteSlug(entry),
		collection: entry.collection,
		growthStage: text(entry.data.growthStage) || null,
		description: text(entry.data.description),
		aliases: (Array.isArray(entry.data.aliases) ? entry.data.aliases : [])
			.map(text).filter((alias) => alias && !/[\[\]\n\r]/u.test(alias)),
		draft: entry.data.draft === true,
	})).filter((entry) => !/[\[\]\n\r]/u.test(entry.title))
		.sort((left, right) => left.title.localeCompare(right.title, "en-GB"));
}
