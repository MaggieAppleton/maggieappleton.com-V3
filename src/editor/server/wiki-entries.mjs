import { STATIC_PAGE_PREVIEWS } from "../../data/static-page-previews.js";
import { buildInternalLinkPreviews } from "../../utils/buildInternalLinkPreviews.js";
import { findInternalLinkPreviewByText } from "../../utils/internalLinkPreview.js";
import {
	getPublicationBaseSlug, getPublicationVersion, isVersionedPublicationEntry,
} from "../../utils/publication.mjs";
import { getPublicRouteSlug } from "../../utils/publicationRoutes.mjs";

/** Collections a `[[wiki link]]` can point at from the local editor. */
export const WIKI_LINK_COLLECTIONS = ["notes", "essays", "patterns", "talks"];

const text = (value) => typeof value === "string" ? value.trim() : "";
const isDraft = (entry) => entry.data?.draft === true;
const folded = (value) => value.toLocaleLowerCase("en-GB");

/** One entry per page: the newest published version, else the newest draft. */
function latestEntries(entries) {
	const latest = new Map();
	for (const entry of entries ?? []) {
		if (!WIKI_LINK_COLLECTIONS.includes(entry?.collection) || typeof entry.id !== "string") continue;
		if (!text(entry.data?.title)) continue;
		const key = isVersionedPublicationEntry(entry)
			? `${entry.collection}:${getPublicationBaseSlug(entry)}` : `${entry.collection}:${entry.id}`;
		const current = latest.get(key);
		const better = !current
			|| (isDraft(current) && !isDraft(entry))
			|| (isDraft(current) === isDraft(entry) && getPublicationVersion(entry) > getPublicationVersion(current));
		if (better) latest.set(key, entry);
	}
	return [...latest.values()];
}

/** The record generate-links.js feeds to buildInternalLinkPreviews for a page. */
const previewPost = (entry) => ({
	ids: [entry.data.title, ...(Array.isArray(entry.data.aliases) ? entry.data.aliases : [])],
	slug: getPublicRouteSlug(entry),
	description: entry.data.description,
});

function previewsFor(entries, staticPages) {
	try { return buildInternalLinkPreviews(entries.map(previewPost), staticPages); }
	catch { return null; }
}

/**
 * Reduce Astro entries to the fields the `[[` picker shows, with the names that
 * actually link to each page. The site resolves `[[Text]]` to the first page,
 * by pathname, whose title or alias matches, so a shared title (an essay and
 * its talk) links to only one of them. `linkNames` lists the names that reach
 * this page, best first; `linkText` is the one to write, or null when another
 * page claims every name. Drafts are checked as if they were published.
 */
export function buildWikiEntries(entries, { staticPages = STATIC_PAGE_PREVIEWS } = {}) {
	const pages = latestEntries(entries);
	const published = pages.filter((entry) => !isDraft(entry));
	const publishedPreviews = previewsFor(published, staticPages);
	return pages.map((entry) => {
		const slug = getPublicRouteSlug(entry);
		const previews = isDraft(entry) ? previewsFor([...published, entry], staticPages) : publishedPreviews;
		const names = [];
		for (const name of [entry.data.title, ...(Array.isArray(entry.data.aliases) ? entry.data.aliases : [])].map(text)) {
			if (!name || /[\[\]\n\r]/u.test(name) || names.some((kept) => folded(kept) === folded(name))) continue;
			names.push(name);
		}
		const linkNames = previews
			? names.filter((name) => findInternalLinkPreviewByText(name, previews)?.pathname === `/${slug}`) : [];
		return {
			title: text(entry.data.title),
			slug,
			collection: entry.collection,
			growthStage: text(entry.data.growthStage) || null,
			description: text(entry.data.description),
			aliases: names.slice(1),
			draft: isDraft(entry),
			linkText: linkNames[0] ?? null,
			linkNames,
		};
	}).filter((entry) => !/[\[\]\n\r]/u.test(entry.title))
		.sort((left, right) => left.title.localeCompare(right.title, "en-GB"));
}
