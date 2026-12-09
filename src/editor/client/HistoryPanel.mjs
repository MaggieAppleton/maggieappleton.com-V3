import React, { useEffect, useMemo, useState } from "react";
import { ArrowCounterClockwiseIcon, ClockCounterClockwiseIcon, CopyIcon, FloppyDiskIcon } from "@phosphor-icons/react";
import { collapseDiff, diffLines, relativeTime } from "./history-diff.mjs";
import { SideDrawer } from "./side-drawer.mjs";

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
	return React.createElement("div", { className: "editor-history-diff", role: "group", "data-drawer-no-swipe": "",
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
function HistoryList({ history, getCurrentSource, beforeRestore, onRestored }) {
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
	return React.createElement(React.Fragment, null,
		React.createElement("p", { className: "editor-history-hint" },
			"Every save is kept. Restoring saves your current writing first, so you can undo it."),
		error && React.createElement("p", { className: "editor-history-error", role: "alert" }, error),
		!snapshots && !error && React.createElement("p", { className: "editor-history-hint" }, "Loading versions…"),
		snapshots?.length === 0 && React.createElement("p", { className: "editor-history-hint" },
			"No saved versions yet. They appear after the next save."),
		snapshots?.length > 0 && React.createElement("div", { className: "editor-history-list", role: "list" },
			snapshots.map((snapshot, index) => {
				const restored = snapshot.reason === "restore" || snapshot.reason === "before-restore";
				const Icon = restored ? ArrowCounterClockwiseIcon : FloppyDiskIcon;
				const delta = deltaLabel(snapshot);
				return React.createElement("div", { key: snapshot.id, role: "listitem" },
					React.createElement("button", { type: "button",
						className: `editor-drawer-item editor-history-item${restored ? " editor-history-item--restore" : ""}`,
						"aria-expanded": selectedId === snapshot.id, onClick: () => choose(snapshot) },
						React.createElement("span", { className: "editor-drawer-icon" },
							React.createElement(Icon, { size: 15, weight: "bold", "aria-hidden": "true" })),
						React.createElement("span", { className: "editor-history-text-block" },
							React.createElement("span", { className: "editor-history-row" },
								React.createElement("span", { className: "editor-history-when" },
									relativeTime(snapshot.timestamp, now), index === 0 ? ", latest" : ""),
								React.createElement("span", { className: "editor-history-meta" },
									`${snapshot.words.toLocaleString()} words`,
									delta && " ", delta && React.createElement("span", {
										className: snapshot.wordDelta > 0 ? "editor-history-delta--add" : "editor-history-delta--remove" }, delta))),
							REASON_LABELS[snapshot.reason] && React.createElement("span", { className: "editor-history-reason" },
								REASON_LABELS[snapshot.reason]))),
					selectedId === snapshot.id && React.createElement("div", { className: "editor-history-preview" },
						!selected && React.createElement("p", { className: "editor-history-hint" }, "Loading…"),
						selected && React.createElement(React.Fragment, null,
							React.createElement("p", { className: "editor-history-hint" },
								new Date(snapshot.timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
								". Red lines would go, green lines would come back."),
							React.createElement(DiffView, { current: currentSource, snapshot: selected.source }),
							React.createElement("div", { className: "editor-history-actions" },
								React.createElement("button", { type: "button", className: "editor-history-restore", disabled: busy, onClick: restore },
									React.createElement(ArrowCounterClockwiseIcon, { size: 14, "aria-hidden": "true" }),
									busy ? "Restoring…" : "Restore"),
								React.createElement("button", { type: "button", onClick: copyRaw },
									React.createElement(CopyIcon, { size: 14, "aria-hidden": "true" }), "Copy MDX")),
							notice && React.createElement("p", { className: "editor-history-hint", role: "status" }, notice))));
			})));
}

/** Version history in the same right-hand drawer as TODOs. */
export function HistoryPanel({ open, onClose, panelRef, ...listProps }) {
	return React.createElement(SideDrawer, { id: "editor-history-panel", open, label: "History", onClose, panelRef,
		className: "editor-history-drawer",
		header: React.createElement("span", { className: "editor-drawer-title" },
			React.createElement(ClockCounterClockwiseIcon, { size: 14, "aria-hidden": "true" }), "History") },
	React.createElement(HistoryList, listProps));
}
