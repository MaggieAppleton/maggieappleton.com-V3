/**
 * Matching for the `[[` picker and wiki-link card. Resolution follows the site:
 * `[[Text]]` links to the entry whose title or alias equals the text, ignoring
 * case and curly quotes (src/utils/internalLinkPreview.js).
 */
const normalize = (value) => String(value ?? "").replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"')
	.toLocaleLowerCase("en-GB").replace(/\s+/gu, " ").trim();

const isWordStart = (text, index) => index === 0 || /[\s\-–—:/'"(]/u.test(text[index - 1]);

function subsequenceScore(name, query) {
	const letters = query.replace(/ /gu, "");
	let at = 0;
	let score = 0;
	let previous = -2;
	for (const letter of letters) {
		const found = name.indexOf(letter, at);
		if (found === -1) return 0;
		score += (isWordStart(name, found) ? 8 : 0) + (found === previous + 1 ? 4 : 0) - Math.min(found - at, 6) * 0.5;
		previous = found;
		at = found + 1;
	}
	return Math.max(1, 100 + score);
}

/** How well a single title or alias matches a query; 0 is no match. */
export function scoreName(rawName, rawQuery) {
	const name = normalize(rawName);
	const query = normalize(rawQuery);
	if (!query) return 1;
	if (name === query) return 1000;
	if (name.startsWith(query)) return 900 - Math.min(name.length - query.length, 100);
	const index = name.indexOf(query);
	if (index > 0 && isWordStart(name, index)) return 700 - Math.min(index, 100);
	if (index > 0) return 500 - Math.min(index, 100);
	const tokens = query.split(" ");
	if (tokens.length > 1 && tokens.every((token) => name.includes(token))) return 400;
	return subsequenceScore(name, query);
}

/**
 * Ranked `{ entry, matched, score }` for a query; drafts sort after published
 * entries. Pages no name can link to (another page claims them all) are left out.
 */
export function searchWikiEntries(entries, query, limit = 8) {
	const results = [];
	for (const entry of entries ?? []) {
		if (!entry.linkText) continue;
		let best = { score: 0, matched: entry.title };
		for (const name of [entry.title, ...(entry.aliases ?? [])]) {
			// An alias must beat the title clearly to be named as the match.
			const score = scoreName(name, query) - (name === entry.title ? 0 : 1);
			if (score > best.score) best = { score, matched: name };
		}
		if (best.score > 0) results.push({ entry, matched: best.matched, score: best.score });
	}
	results.sort((left, right) => right.score - left.score
		|| Number(left.entry.draft) - Number(right.entry.draft)
		|| left.entry.title.localeCompare(right.entry.title, "en-GB"));
	return results.slice(0, limit);
}

/** The entry a `[[target]]` links to on the site, or null. Published pages win over drafts. */
export function resolveWikiTarget(entries, target) {
	const wanted = normalize(target);
	if (!wanted) return null;
	const reaches = (entry) => (entry.linkNames ?? []).some((name) => normalize(name) === wanted);
	return (entries ?? []).find((entry) => !entry.draft && reaches(entry))
		?? (entries ?? []).find(reaches) ?? null;
}

let cached = null;

/** Fetch linkable entries once per page; a failure is retried on the next call. */
export function loadWikiEntries() {
	cached ??= (async () => {
		const boot = JSON.parse(document.getElementById("local-editor-bootstrap")?.textContent ?? "null");
		const response = await fetch("/_editor/api/wiki-entries", { cache: "no-store", credentials: "same-origin",
			headers: { "X-Local-Editor-Token": boot?.token ?? "" } });
		if (!response.ok) throw new Error("Garden entries are unavailable");
		const { entries } = await response.json();
		return Array.isArray(entries) ? entries : [];
	})();
	cached.catch(() => { cached = null; });
	return cached;
}
