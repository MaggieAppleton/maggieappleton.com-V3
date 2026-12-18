import { unified } from "unified";
import remarkSmartypants from "remark-smartypants";
import { STATIC_PAGE_PREVIEWS } from "../../data/static-page-previews.js";
import { isWritableWikiTarget } from "../source/wiki-token.mjs";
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

const smartypants = unified().use(remarkSmartypants);

/**
 * The text src/plugins/remark-wiki-link.js looks up for a `[[name]]` token:
 * Astro runs smartypants first (quotes curl, `--` and `...` become dashes and
 * ellipses), then the plugin straightens quotes, but not the index it searches.
 * So a title spelled with a curly apostrophe can never be reached by name.
 */
export function siteLookupText(name) {
	const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: `[[${name}]]` }] }] };
	smartypants.runSync(tree);
	const text = tree.children[0].children.map((node) => node.value ?? "").join("");
	const linkText = /\[\[(.*?)\]\]/u.exec(text)?.[1] ?? name;
	return linkText.replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"');
}

/** The pathname the site links `[[name]]` to, or null. */
function sitePathname(name, previews) {
	return previews ? findInternalLinkPreviewByText(siteLookupText(name), previews)?.pathname ?? null : null;
}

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
 * page claims every name. Drafts are checked as if they were published, but
 * only keep names no published page answers to yet.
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
		// A name must survive the site's lookup and land here. A draft may not
		// take a name that already reaches a published or static page.
		const linkNames = names.filter((name) => isWritableWikiTarget(name)
			&& sitePathname(name, previews) === `/${slug}`
			&& (!isDraft(entry) || sitePathname(name, publishedPreviews) === null));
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
