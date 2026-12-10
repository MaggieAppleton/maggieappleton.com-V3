import { calendarDay } from "../source/frontmatter.mjs";

const MAX_SUGGESTIONS = 6;

/** Today in the writer's own time zone, as the site writes dates. */
export function todayISO(now = new Date()) {
	const pad = (value) => String(value).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Up to MAX_SUGGESTIONS known topics for the query: prefix matches on any word
 * first, then anywhere, each by how often the site uses them. Already-chosen
 * topics are left out.
 */
export function suggestTopics(query, known, chosen = []) {
	const taken = new Set(chosen.map((topic) => topic.toLowerCase()));
	const needle = query.trim().toLowerCase();
	const open = known.filter(({ name }) => !taken.has(name.toLowerCase()));
	if (!needle) return open.slice(0, MAX_SUGGESTIONS);
	const rank = ({ name }) => {
		const lower = name.toLowerCase();
		if (lower.startsWith(needle)) return 0;
		if (lower.split(/\s+/u).some((word) => word.startsWith(needle))) return 1;
		return lower.includes(needle) ? 2 : -1;
	};
	return open.map((topic) => ({ topic, score: rank(topic) })).filter(({ score }) => score >= 0)
		.sort((a, b) => a.score - b.score || b.topic.count - a.topic.count)
		.slice(0, MAX_SUGGESTIONS).map(({ topic }) => topic);
}

/** Drawer fields: everything patchable except the title and description edited in place. */
export const DRAWER_FIELDS = ["draft", "growthStage", "topics", "startDate", "updated", "toc"];
const REMOVABLE = new Set(["draft", "toc"]);
const DATES = new Set(["startDate", "updated"]);

/**
 * Restate the drawer fields of a restored browser copy as the editor's
 * metadata patch. A field the copy doesn't have stays omitted, except the
 * switches, whose absence means "off" and so removes the line.
 */
export function applyRecoveredFields(metadata, recovered) {
	for (const key of DRAWER_FIELDS) {
		const value = recovered[key];
		if (value === undefined || value === null) {
			if (REMOVABLE.has(key)) metadata[key] = null;
			else delete metadata[key];
		} else metadata[key] = DATES.has(key) ? calendarDay(value) : value;
	}
	return metadata;
}

/**
 * The drawer's change handler. A tab without the document's write lock is
 * read-only: its changes are refused before they touch the metadata patch.
 */
export function createFieldChanger({ metadata, canWrite, onChanged }) {
	return function change(key, value) {
		if (!DRAWER_FIELDS.includes(key) || !canWrite()) return false;
		metadata[key] = value;
		onChanged(key, value);
		return true;
	};
}
