import React, { useEffect, useMemo, useState } from "react";
import { collapseDiff, diffLines, relativeTime } from "./history-diff.mjs";

const REASON_LABELS = { "before-overwrite": "Before a save", "before-restore": "Before a restore", restore: "Restored version",
	"pre-reload": "Before a reload", "pre-restore": "Before a browser copy restore" };

function deltaLabel(snapshot) {
	if (!snapshot.wordDelta) return "";
	return `${snapshot.wordDelta > 0 ? "+" : "−"}${Math.abs(snapshot.wordDelta)}`;
}

function DiffView({ current, snapshot }) {
	const lines = useMemo(() => collapseDiff(diffLines(current, snapshot)), [current, snapshot]);
	if (!lines.some((line) => line.type === "add" || line.type === "remove")) {
		return React.createElement("p", { className: "editor-history-same" }, "This version matches your current writing.");
	}
	return React.createElement("div", { className: "editor-history-diff", role: "group",
		"aria-label": "Changes restoring this version would make", tabIndex: 0 },
		lines.map((line, index) => line.type === "gap"
			? React.createElement("div", { key: index, className: "editor-history-gap" }, `${line.count} unchanged lines`)
			: React.createElement("div", { key: index, className: `editor-history-line editor-history-line--${line.type}` },
				React.createElement("span", { className: "editor-history-mark", "aria-hidden": "true" },
					line.type === "add" ? "+" : line.type === "remove" ? "−" : ""),
				React.createElement("span", { className: "editor-history-text" }, line.text || " "),
				line.type !== "same" && React.createElement("span", { className: "editor-dock-sr-only" },
					line.type === "add" ? " (added by restoring)" : " (removed by restoring)"))));
}

/** Saved versions of this document, with a diff against the current text and a reversible restore. */
export function HistoryPanel({ history, getCurrentSource, beforeRestore, onRestored, panelRef }) {
	const [snapshots, setSnapshots] = useState(null);
	const [error, setError] = useState(null);
	const [selectedId, setSelectedId] = useState(null);
	const [selected, setSelected] = useState(null);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState(null);
	const [currentSource, setCurrentSource] = useState(() => getCurrentSource());

	useEffect(() => {
		let cancelled = false;
		history.list().then((result) => { if (!cancelled) setSnapshots(result.snapshots); },
			(failure) => { if (!cancelled) setError(failure.message); });
		return () => { cancelled = true; };
	}, [history]);

	function choose(snapshot) {
		setNotice(null);
		setError(null);
		if (selectedId === snapshot.id) { setSelectedId(null); setSelected(null); return; }
		setSelectedId(snapshot.id);
		setSelected(null);
		setCurrentSource(getCurrentSource());
		history.read(snapshot.id).then(setSelected, (failure) => setError(failure.message));
	}

	async function copyRaw() {
		try {
			await navigator.clipboard.writeText(selected.source);
			setNotice("Copied raw MDX.");
		} catch { setNotice("Couldn’t copy. Select the text in the diff instead."); }
	}

	async function restore() {
		setBusy(true);
		setError(null);
		try {
			const ready = await beforeRestore();
			if (!ready) throw new Error("Your latest changes haven’t saved yet. Save them, then restore.");
			await history.restore(selected.id);
			onRestored();
		} catch (failure) {
			setError(failure.message);
			setBusy(false);
		}
	}

	const now = Date.now();
	return React.createElement("div", { id: "editor-history-panel", ref: panelRef,
		className: "editor-dock-panel editor-history-panel", role: "region", "aria-label": "Version history" },
		React.createElement("h2", null, "Version history"),
		React.createElement("p", { className: "editor-history-hint" },
			"Every save is kept. Restoring first saves your current writing as a version, so you can undo it."),
		error && React.createElement("p", { className: "editor-history-error", role: "alert" }, error),
		!snapshots && !error && React.createElement("p", null, "Loading versions…"),
		snapshots?.length === 0 && React.createElement("p", null, "No saved versions yet. They appear after the next save."),
		snapshots?.length > 0 && React.createElement("div", { className: "editor-history-list", role: "list" },
			snapshots.map((snapshot, index) => React.createElement("div", { key: snapshot.id, role: "listitem" },
				React.createElement("button", { type: "button", className: "editor-history-item",
					"aria-expanded": selectedId === snapshot.id, onClick: () => choose(snapshot) },
					React.createElement("span", { className: "editor-history-when" },
						relativeTime(snapshot.timestamp, now), index === 0 ? " · latest" : ""),
					React.createElement("span", { className: "editor-history-meta" },
						`${snapshot.words.toLocaleString()} words`,
						deltaLabel(snapshot) && ` (${deltaLabel(snapshot)})`,
						REASON_LABELS[snapshot.reason] && ` · ${REASON_LABELS[snapshot.reason]}`)),
				selectedId === snapshot.id && React.createElement("div", { className: "editor-history-preview" },
					!selected && React.createElement("p", null, "Loading…"),
					selected && React.createElement(React.Fragment, null,
						React.createElement("p", { className: "editor-history-hint" },
							new Date(snapshot.timestamp).toLocaleString(),
							" · Red lines would be removed, green lines added."),
						React.createElement(DiffView, { current: currentSource, snapshot: selected.source }),
						React.createElement("div", { className: "editor-dock-actions" },
							React.createElement("button", { type: "button", disabled: busy, onClick: restore },
								busy ? "Restoring…" : "Restore this version"),
							React.createElement("button", { type: "button", onClick: copyRaw }, "Copy raw MDX")),
						notice && React.createElement("p", { role: "status" }, notice)))))));
}
