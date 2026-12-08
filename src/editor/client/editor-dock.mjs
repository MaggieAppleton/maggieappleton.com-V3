import React, { useEffect, useRef, useState } from "react";
import { CheckCircleIcon, ClockCounterClockwiseIcon, SpinnerGapIcon, SparkleIcon, TreeStructureIcon, XCircleIcon, XIcon } from "@phosphor-icons/react";
import { AssistPanel } from "../assist/client/AssistPanel.mjs";
import { HistoryPanel } from "./HistoryPanel.mjs";
import { MarkerButton, MarkerDrawer } from "./marker-drawer.mjs";

function copyWriting(source) {
	return navigator.clipboard.writeText(source);
}

function DetailsIcon() {
	return React.createElement("svg", { viewBox: "0 0 24 24", width: "18", height: "18", fill: "none",
		stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" },
		React.createElement("circle", { cx: "12", cy: "12", r: "8.5" }),
		React.createElement("path", { d: "M12 10.5v5" }),
		React.createElement("path", { d: "M12 7.5h.01" }));
}

function downloadBackup(source) {
	const blob = new Blob([source], { type: "text/markdown;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = "unsaved-writing.mdx";
	link.click();
	URL.revokeObjectURL(url);
}

function TechnicalDetails({ error }) {
	if (!error?.message) return null;
	return React.createElement("details", { className: "editor-dock-technical-details" },
		React.createElement("summary", null, "Technical details"),
		React.createElement("p", null, error.message),
	);
}

function savedAgo(timestamp, now = Date.now()) {
	if (!Number.isFinite(timestamp)) return "an earlier session";
	const minutes = Math.round((now - timestamp) / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} hr ago`;
	return new Date(timestamp).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function saveFailureCopy(state) {
	if (state.uncertain) return "Save couldn’t be confirmed. Your writing is still open here.";
	if (state.error?.code === "document_missing") {
		return "This file was moved or deleted on disk. Your writing is still open here. Save a backup.";
	}
	if (state.error?.code === "invalid_document") {
		return `This version can’t be saved: ${state.error.message}. Your writing is still open here.`;
	}
	if (state.error?.code === "MDX_STRUCTURE_MISMATCH") {
		return "We couldn’t convert your last edit. Your writing is still here. Undo the last change or save a backup.";
	}
	return "Your latest changes couldn’t be saved. They’re still open here.";
}

function saveStatusKind(state) {
	if (state.resolving || state.status === "Updating from disk") return "saving";
	const failed = Boolean(state.error || state.conflict)
		|| state.status === "Couldn't save"
		|| state.status === "File changed elsewhere";
	return failed ? "error" : state.status === "Saved" ? "saved" : "saving";
}

function SaveStatusIcon({ state }) {
	const kind = saveStatusKind(state);
	const StatusIcon = kind === "error" ? XCircleIcon : kind === "saved" ? CheckCircleIcon : SpinnerGapIcon;
	return React.createElement("span", {
		className: `editor-dock-save-status editor-dock-save-status--${kind}`,
		"aria-hidden": "true",
	},
		React.createElement(StatusIcon, { className: kind === "saving" ? "editor-dock-status-icon--spinning" : undefined,
			size: 20, weight: kind === "saved" ? "fill" : "regular", "aria-hidden": "true" }),
	);
}

function SaveLiveStatus({ state }) {
	return React.createElement("span", { className: "editor-dock-sr-only editor-dock-save-live-status",
		role: "status", "aria-live": "polite", "aria-atomic": "true" }, state.status);
}

function BackupActions({ source, backupKey, onCopy, onDownload = downloadBackup, retry, canRetry = true, copyLabel = "Copy writing" }) {
	return React.createElement("div", { className: "editor-dock-actions" },
		React.createElement("button", { type: "button", onClick: () => onCopy(source, backupKey) }, copyLabel),
		React.createElement("button", { type: "button", onClick: () => onDownload(source, backupKey) }, "Download backup"),
		canRetry && React.createElement("button", { type: "button", onClick: retry }, "Retry save"),
	);
}

function PanelSection({ title, children, alert = false }) {
	return React.createElement("section", { className: "editor-dock-section", ...(alert ? { role: "alert" } : {}) },
		React.createElement("h2", null, title), children,
	);
}

/** A fixed, quiet writing dock that expands only when there is something to resolve. */
export function EditorDock({ previewUrl, state, recovery, discarded, protectedWarning,
	onRestoreRecovery, onClearDiscarded, onAcceptDisk, onKeepMine = () => {}, onRetry, sourceForBackup,
	onBackupPrepared = () => {},
	assistOpen = false, onAssistToggle = () => {}, assistPanelProps = {},
	mapOpen = false, onMapToggle = () => {}, hasDrawerViews = false, mapAvailable = true, mapReason = "",
	historyProps = null, markers = [] }) {
	const [open, setOpen] = useState(false);
	const [historyOpen, setHistoryOpen] = useState(false);
	const historyPanelRef = useRef(null);
	const historyButtonRef = useRef(null);
	const [markersOpen, setMarkersOpen] = useState(false);
	const markersPanelRef = useRef(null);
	const markersButtonRef = useRef(null);
	const [copyError, setCopyError] = useState(null);
	const [preparedBackupKey, setPreparedBackupKey] = useState(null);
	const buttonRef = useRef(null);
	const assistButtonRef = useRef(null);
	const assistPanelRef = useRef(null);
	const saveButtonRef = useRef(null);
	const panelRef = useRef(null);
	const previousIssues = useRef(new Set());
	const copiesAnnounced = useRef(false);
	const restoreFocusAfterRetry = useRef(false);
	const hasSaveFailure = Boolean(state.error) && !state.conflict;
	const hasStorageWarning = Boolean(state.storageError);
	const hasActions = recovery.length > 0 || discarded.length > 0 || Boolean(state.conflict)
		|| hasSaveFailure || hasStorageWarning || Boolean(protectedWarning) || Boolean(copyError);
	const issues = [
		state.conflict && `conflict:${state.conflict.revision}`,
		hasSaveFailure && `save:${state.error.code ?? state.error.name ?? "error"}`,
		hasStorageWarning && `storage:${state.storageError.name ?? "error"}`,
		protectedWarning && `protected:${protectedWarning}`,
		copyError && `copy:${copyError}`,
	].filter(Boolean);
	const issueKey = JSON.stringify(issues);
	const conflictBackupKey = state.conflict && `${state.generation}:${sourceForBackup(state)}`;
	function copy(source, backupKey) {
		void copyWriting(source).then(() => {
			setCopyError(null);
			setPreparedBackupKey(backupKey ?? null);
			onBackupPrepared(source);
		}, () =>
			setCopyError("Couldn’t copy writing. Download a backup instead."));
	}
	function download(source, backupKey) {
		try {
			downloadBackup(source);
			setCopyError(null);
			setPreparedBackupKey(backupKey ?? null);
			onBackupPrepared(source);
		} catch {
			setCopyError("Couldn’t download a backup. Try copying the writing instead.");
		}
	}
	useEffect(() => {
		const newIssue = issues.some((issue) => !previousIssues.current.has(issue));
		const announceCopies = !copiesAnnounced.current && (recovery.length > 0 || discarded.length > 0);
		if (newIssue || announceCopies) {
			setOpen(true);
			closeAssist();
		}
		if (announceCopies) copiesAnnounced.current = true;
		previousIssues.current = new Set(issues);
	}, [issueKey, recovery.length, discarded.length, onAssistToggle]);
	useEffect(() => {
		if (!hasSaveFailure && restoreFocusAfterRetry.current) {
			restoreFocusAfterRetry.current = false;
			requestAnimationFrame(() => saveButtonRef.current?.focus());
		}
	}, [hasSaveFailure]);
	function retrySave() {
		restoreFocusAfterRetry.current = Boolean(panelRef.current?.contains(document.activeElement));
		onRetry();
	}

	function toggleHistory() {
		const next = !historyOpen;
		setHistoryOpen(next);
		if (next) { setOpen(false); onAssistToggle(false); setMarkersOpen(false); }
	}

	useEffect(() => {
		if (!historyOpen) return;
		function onKeyDown(event) {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			setHistoryOpen(false);
			requestAnimationFrame(() => historyButtonRef.current?.focus());
		}
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [historyOpen]);

	function toggleAssist() {
		const nextOpen = !assistOpen;
		if (nextOpen) { setOpen(false); setHistoryOpen(false); setMarkersOpen(false); }
		onAssistToggle(nextOpen);
	}

	function closeAssist() {
		const hadFocus = assistPanelRef.current?.contains(document.activeElement);
		onAssistToggle(false);
		if (hadFocus) requestAnimationFrame(() => assistButtonRef.current?.focus());
	}

	function closePanel() {
		const hadFocus = panelRef.current?.contains(document.activeElement);
		setOpen(false);
		if (hadFocus) requestAnimationFrame(() => buttonRef.current?.focus());
	}

	useEffect(() => { if (mapOpen) setMarkersOpen(false); }, [mapOpen]);
	useEffect(() => {
		if (!markersOpen) return;
		function onKeyDown(event) {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			const hadFocus = markersPanelRef.current?.contains(document.activeElement);
			setMarkersOpen(false);
			if (hadFocus) requestAnimationFrame(() => markersButtonRef.current?.focus());
		}
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [markersOpen]);

	useEffect(() => {
		if (!open || !hasActions) return;
		function onKeyDown(event) {
			if (event.key === "Escape" && !event.defaultPrevented) {
				event.preventDefault();
				// Dismiss before the editor's own Escape shortcut blurs the writing field.
				event.stopPropagation();
				closePanel();
			}
		}
		function onPointerDown(event) {
			if (panelRef.current?.contains(event.target) || buttonRef.current?.contains(event.target)) return;
			// Let the clicked control or writing field receive focus naturally.
			setOpen(false);
		}
		document.addEventListener("keydown", onKeyDown, true);
		document.addEventListener("pointerdown", onPointerDown, true);
		return () => {
			document.removeEventListener("keydown", onKeyDown, true);
			document.removeEventListener("pointerdown", onPointerDown, true);
		};
	}, [open, hasActions]);

	return React.createElement("div", { className: "editor-dock" },
		assistOpen && React.createElement(AssistPanel, {
			...assistPanelProps,
			open: true,
			panelRef: assistPanelRef,
			onClose: closeAssist,
		}),
		historyOpen && historyProps && React.createElement(HistoryPanel, { ...historyProps, panelRef: historyPanelRef }),
		React.createElement(MarkerDrawer, { open: markersOpen, items: markers, panelRef: markersPanelRef,
			onClose: () => setMarkersOpen(false) }),
		open && hasActions && React.createElement("div", { id: "editor-dock-panel", ref: panelRef,
			className: "editor-dock-panel", role: "region", "aria-label": "Writing editor details" },
			protectedWarning && React.createElement(PanelSection, { title: "Writing notice", alert: true },
				React.createElement("p", null, protectedWarning)),
			copyError && React.createElement(PanelSection, { title: "Copy unavailable", alert: true },
				React.createElement("p", null, copyError)),
			recovery.length > 0 && React.createElement(PanelSection, { title: "Unsaved writing found" },
				React.createElement("p", null, recovery.length === 1
					? "This browser kept writing that never reached the file. Recovering it merges it with the file on disk."
					: "This browser kept writing from earlier sessions that never reached the file. Recovering one merges it with the file on disk."),
				React.createElement("div", { className: "editor-dock-actions" },
					recovery.map((candidate) => React.createElement("button", {
						key: `${candidate.writerId}:${candidate.generation}`, type: "button",
						onClick: () => onRestoreRecovery(candidate),
					}, recovery.length === 1 ? "Recover browser version"
						: `Recover version from ${savedAgo(candidate.updatedAt)}`)),
					React.createElement("button", { type: "button", onClick: closePanel }, "Not now"))),
			discarded.length > 0 && React.createElement(PanelSection, { title: "Previous browser version" },
				React.createElement("p", null, discarded.length === 1
					? `A version set aside ${savedAgo(discarded[0].updatedAt)} is still available.`
					: `${discarded.length} versions set aside while resolving changes are still available.`),
				discarded.map((candidate) => React.createElement("div", { className: "editor-dock-actions", key: candidate.storageKey },
					React.createElement("button", { type: "button", onClick: () => copy(sourceForBackup(candidate)) }, "Copy discarded version"),
					React.createElement("button", { type: "button", onClick: () => download(sourceForBackup(candidate)) }, "Download backup"),
					React.createElement("button", { type: "button", onClick: () => onClearDiscarded(candidate) }, "Forget discarded version")))),
			state.conflict && React.createElement(PanelSection, { title: "File changed elsewhere", alert: true },
				React.createElement("p", null, state.conflict.base === null
					? "This browser version was written against an older copy of the file, so it can’t be merged automatically."
					: "The file on disk and this browser both changed the same passage."),
				React.createElement("p", null, state.conversionError
					? "Undo your last change to keep your edits, or use the file on disk. Your version is set aside first."
					: "Keep my edits saves your version of that passage and keeps every other change from disk. Either way, the version you don’t keep is set aside here."),
				React.createElement("div", { className: "editor-dock-actions" },
					!state.conversionError && React.createElement("button", { type: "button", onClick: onKeepMine }, "Keep my edits"),
					React.createElement("button", { type: "button", onClick: () =>
						onAcceptDisk(preparedBackupKey === conflictBackupKey) }, "Use file on disk")),
				React.createElement(BackupActions, { source: sourceForBackup(state), backupKey: conflictBackupKey, onCopy: copy, onDownload: download,
					retry: onRetry, canRetry: false, copyLabel: "Copy my version" }),
				React.createElement(TechnicalDetails, { error: state.error })),
			hasSaveFailure && React.createElement(PanelSection, { title: "Save issue", alert: true },
				React.createElement("p", null, saveFailureCopy(state)),
				React.createElement(BackupActions, { source: sourceForBackup(state), onCopy: copy, onDownload: download, retry: retrySave,
					canRetry: !state.conversionError }),
				React.createElement(TechnicalDetails, { error: state.error })),
			hasStorageWarning && React.createElement(PanelSection, { title: "Browser recovery unavailable", alert: true },
				React.createElement("p", null, state.conflict
					? "Browser recovery storage is unavailable. Copy or download your version above before using the file on disk."
					: "Autosave can continue, but browser recovery storage is unavailable. Copy or download a backup."),
				!state.conflict && React.createElement(BackupActions, { source: sourceForBackup(state), onCopy: copy, onDownload: download,
					retry: onRetry, canRetry: false, copyLabel: "Copy browser version" }),
				React.createElement(TechnicalDetails, { error: state.storageError })),
		),
		React.createElement("div", { className: "editor-dock-pill" },
			React.createElement("a", { className: "editor-dock-icon editor-dock-exit", href: previewUrl, "aria-label": "Exit editor" },
				React.createElement(XIcon, { size: 20, "aria-hidden": "true" })),
			React.createElement("span", { className: "editor-dock-tooltip", "aria-hidden": "true" }, "Exit editor"),
			React.createElement("button", { type: "button", className: "editor-dock-save-button", ref: saveButtonRef, onClick: onRetry,
				disabled: Boolean(state.conflict || state.conversionError || state.resolving) },
				React.createElement(SaveStatusIcon, { state }), "Save"),
			React.createElement(SaveLiveStatus, { state }),
			hasActions && React.createElement("button", { className: "editor-dock-icon", type: "button", ref: buttonRef,
				"aria-controls": "editor-dock-panel", "aria-expanded": open,
				"aria-label": open ? "Close details" : "Details", title: open ? "Close details" : "Details",
				onClick: () => {
					onAssistToggle(false);
					setHistoryOpen(false);
					setMarkersOpen(false);
					setOpen((current) => !current);
				} }, React.createElement(DetailsIcon)),
			React.createElement("span", { className: "editor-dock-divider", "aria-hidden": "true" }),
			historyProps && React.createElement("button", { type: "button", className: `editor-dock-tool-button${historyOpen ? " is-open" : ""}`,
				ref: historyButtonRef, "aria-controls": "editor-history-panel", "aria-expanded": historyOpen,
				"aria-label": "History", title: "Version history", onClick: toggleHistory },
				React.createElement(ClockCounterClockwiseIcon, { size: 18, "aria-hidden": "true" }), "History"),
			(markers.length > 0 || markersOpen) && React.createElement(MarkerButton, { count: markers.length, open: markersOpen,
				buttonRef: markersButtonRef,
				onToggle: () => {
					const next = !markersOpen;
					if (next) { setOpen(false); setHistoryOpen(false); onAssistToggle(false); onMapToggle(false); }
					setMarkersOpen(next);
				} }),
			React.createElement("button", { type: "button", className: `editor-dock-tool-button${assistOpen ? " is-open" : ""}`,
				ref: assistButtonRef,
				"aria-controls": "editor-assist-panel", "aria-expanded": assistOpen,
				"aria-label": "Assist", title: "Assist", onClick: toggleAssist },
				React.createElement(SparkleIcon, { size: 18, "aria-hidden": "true" }), "Assist"),
			React.createElement("button", { type: "button", className: `editor-dock-tool-button${mapOpen ? " is-open" : ""}`,
				"aria-controls": "editor-assist-drawer", "aria-expanded": mapOpen,
				"aria-label": "Map", "aria-describedby": !mapAvailable ? "editor-map-unavailable" : undefined,
				title: !mapAvailable ? mapReason : "Map", disabled: !hasDrawerViews || !mapAvailable,
				onClick: () => onMapToggle(!mapOpen) },
				React.createElement(TreeStructureIcon, { size: 18, "aria-hidden": "true" }), "Map"),
			!mapAvailable && React.createElement("span", { id: "editor-map-unavailable", className: "editor-dock-sr-only" }, mapReason),
		),
	);
}

export function MountFailureDock({ message, previewUrl }) {
	return React.createElement("div", { className: "editor-dock" },
		React.createElement("div", { className: "editor-dock-panel editor-dock-panel--static", role: "alert" },
			React.createElement(PanelSection, { title: "Editor unavailable" },
				React.createElement("p", null, "The editor couldn’t start. Reload this page or return to the preview."),
				React.createElement(TechnicalDetails, { error: message ? { message } : null }))),
		React.createElement("div", { className: "editor-dock-pill" },
			React.createElement("a", { href: previewUrl || "/" }, "Back to preview")),
	);
}
