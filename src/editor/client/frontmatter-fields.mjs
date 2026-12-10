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
