/** Line diff of `from` -> `to` as [{ type: "same" | "add" | "remove", text }]. */
export function diffLines(from, to) {
	const a = from.split("\n");
	const b = to.split("\n");
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
	const head = a.slice(0, start).map((text) => ({ type: "same", text }));
	const tail = a.slice(endA).map((text) => ({ type: "same", text }));
	const midA = a.slice(start, endA);
	const midB = b.slice(start, endB);
	return [...head, ...diffMiddle(midA, midB), ...tail];
}

function diffMiddle(a, b) {
	// Past this size an exact LCS is too slow; show a plain replacement instead.
	if (a.length * b.length > 4_000_000) {
		return [...a.map((text) => ({ type: "remove", text })), ...b.map((text) => ({ type: "add", text }))];
	}
	const width = b.length + 1;
	const table = new Uint32Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1
				: Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
		}
	}
	const out = [];
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (a[i] === b[j]) { out.push({ type: "same", text: a[i] }); i++; j++; }
		else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) out.push({ type: "remove", text: a[i++] });
		else out.push({ type: "add", text: b[j++] });
	}
	while (i < a.length) out.push({ type: "remove", text: a[i++] });
	while (j < b.length) out.push({ type: "add", text: b[j++] });
	return out;
}

/** Collapse long unchanged runs, keeping `context` lines around each change. */
export function collapseDiff(lines, context = 2) {
	const keep = new Array(lines.length).fill(false);
	lines.forEach((line, index) => {
		if (line.type === "same") return;
		for (let n = Math.max(0, index - context); n <= Math.min(lines.length - 1, index + context); n++) keep[n] = true;
	});
	const out = [];
	let hidden = 0;
	lines.forEach((line, index) => {
		if (keep[index]) {
			if (hidden) out.push({ type: "gap", count: hidden });
			hidden = 0;
			out.push(line);
		} else hidden++;
	});
	if (hidden) out.push({ type: "gap", count: hidden });
	return out;
}

export function relativeTime(timestamp, now = Date.now()) {
	const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
	if (seconds < 45) return "just now";
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} hr ago`;
	const days = Math.round(hours / 24);
	if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
	return new Date(timestamp).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
