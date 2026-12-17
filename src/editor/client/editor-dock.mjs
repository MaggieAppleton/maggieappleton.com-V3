import React, { useEffect, useRef, useState } from "react";
import { CheckCircleIcon, ClockCounterClockwiseIcon, GitCommitIcon, SpinnerGapIcon, SparkleIcon, XCircleIcon, XIcon } from "@phosphor-icons/react";
import { AssistPanel } from "../assist/client/AssistPanel.mjs";
import { HistoryPanel } from "./HistoryPanel.mjs";
import { useDockAnchor } from "./dock-anchor.mjs";
import { MarkerButton, MarkerDrawer } from "./marker-drawer.mjs";
import { FrontmatterButton, FrontmatterDrawer } from "./FrontmatterDrawer.mjs";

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
			size: 18, weight: kind === "saved" ? "fill" : "regular", "aria-hidden": "true" }),
	);
}

/** Visual-only label for a rail control; the control's aria-label carries its name. */
export function DockTip({ children }) {
	return React.createElement("span", { className: "editor-dock-tooltip", "aria-hidden": "true" }, children);
}

function saveTooltip(state) {
	if (state.status === "Unsaved") return "Unsaved. Click to save";
	if (state.status === "Couldn't save") return "Couldn’t save. Click to retry";
	return state.status;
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

export function checkpointSummary(result) {
	if (!result.committed) return "Nothing to commit. This file matches the last commit.";
	const images = result.untrackedImages?.length ?? 0;
	return [`Committed ${result.hash}`,
		result.ahead > 0 && `${result.ahead} ahead of origin`,
		images > 0 && `${images} untracked ${images === 1 ? "image" : "images"} not included`,
	].filter(Boolean).join(", ");
}

function CheckpointPanel({ panelRef, inputRef, message, setMessage, busy, status, onSubmit, onCancel }) {
	return React.createElement("div", { id: "editor-checkpoint-panel", ref: panelRef,
		className: "editor-dock-panel editor-checkpoint-panel", role: "region", "aria-label": "Checkpoint" },
		status ? React.createElement("p", { className: "editor-checkpoint-status", role: "status" }, status)
			: React.createElement("form", { className: "editor-checkpoint-form", onSubmit: (event) => { event.preventDefault(); onSubmit(); } },
				React.createElement("input", { ref: inputRef, type: "text", value: message, maxLength: 200, disabled: busy,
					"aria-label": "Checkpoint message", placeholder: "Checkpoint message",
					onChange: (event) => setMessage(event.target.value),
					onKeyDown: (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); } } }),
				React.createElement("button", { type: "submit", disabled: busy || !message.trim() }, busy ? "Committing…" : "Commit")));
}

/** A fixed, quiet writing dock that expands only when there is something to resolve. */
export function EditorDock({ previewUrl, state, recovery, discarded, protectedWarning,
	onRestoreRecovery, onClearDiscarded, onAcceptDisk, onKeepMine = () => {}, onRetry, sourceForBackup,
	onBackupPrepared = () => {},
	assistOpen = false, onAssistToggle = () => {}, assistPanelProps = {},
	historyProps = null, checkpointProps = null, frontmatterProps = null, markers = [], markerActions = null }) {
	const [open, setOpen] = useState(false);
	const [historyOpen, setHistoryOpen] = useState(false);
	const historyPanelRef = useRef(null);
	const historyButtonRef = useRef(null);
	const [markersOpen, setMarkersOpen] = useState(false);
	const markersPanelRef = useRef(null);
	const markersButtonRef = useRef(null);
	const [frontmatterOpen, setFrontmatterOpen] = useState(false);
	const frontmatterPanelRef = useRef(null);
	const frontmatterButtonRef = useRef(null);
	const [checkpointOpen, setCheckpointOpen] = useState(false);
	const [checkpointMessage, setCheckpointMessage] = useState("");
	const [checkpointBusy, setCheckpointBusy] = useState(false);
	const [checkpointStatus, setCheckpointStatus] = useState(null);
	const [checkpointError, setCheckpointError] = useState(null);
	const checkpointPanelRef = useRef(null);
	const checkpointButtonRef = useRef(null);
	const checkpointInputRef = useRef(null);
	const [copyError, setCopyError] = useState(null);
	const [preparedBackupKey, setPreparedBackupKey] = useState(null);
	const buttonRef = useRef(null);
	const assistButtonRef = useRef(null);
	const assistPanelRef = useRef(null);
	const saveButtonRef = useRef(null);
	const panelRef = useRef(null);
	const dockRef = useRef(null);
	const railRef = useRef(null);
	const anchor = useDockAnchor(dockRef, railRef);
	const previousIssues = useRef(new Set());
	const copiesAnnounced = useRef(false);
	const restoreFocusAfterRetry = useRef(false);
	const hasSaveFailure = Boolean(state.error) && !state.conflict;
	const hasStorageWarning = Boolean(state.storageError);
	const hasActions = recovery.length > 0 || discarded.length > 0 || Boolean(state.conflict)
		|| hasSaveFailure || hasStorageWarning || Boolean(protectedWarning) || Boolean(copyError) || Boolean(checkpointError);
	const issues = [
		state.conflict && `conflict:${state.conflict.revision}`,
		hasSaveFailure && `save:${state.error.code ?? state.error.name ?? "error"}`,
		hasStorageWarning && `storage:${state.storageError.name ?? "error"}`,
		protectedWarning && `protected:${protectedWarning}`,
		copyError && `copy:${copyError}`,
		checkpointError && `checkpoint:${checkpointError}`,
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

	function dismissCheckpoint() {
		setCheckpointOpen(false);
		setCheckpointStatus(null);
	}

	useEffect(() => {
		if (!checkpointStatus) return;
		const timer = setTimeout(dismissCheckpoint, 6000);
		return () => clearTimeout(timer);
	}, [checkpointStatus]);

	async function openCheckpoint() {
		if (checkpointOpen) { dismissCheckpoint(); return; }
		setOpen(false); setHistoryOpen(false); setMarkersOpen(false); setFrontmatterOpen(false); onAssistToggle(false);
		setCheckpointError(null);
		setCheckpointStatus(null);
		setCheckpointBusy(true);
		setCheckpointOpen(true);
		const saved = await checkpointProps.flush();
		setCheckpointBusy(false);
		if (!saved) {
			dismissCheckpoint();
			setCheckpointError("Your latest changes haven’t saved yet, so nothing was committed. Save them, then try again.");
			return;
		}
		setCheckpointMessage(checkpointProps.defaultMessage());
		requestAnimationFrame(() => checkpointInputRef.current?.focus());
	}

	async function submitCheckpoint() {
		setCheckpointBusy(true);
		try {
			const result = await checkpointProps.commit(checkpointMessage.trim());
			setCheckpointStatus(checkpointSummary(result));
		} catch (failure) {
			dismissCheckpoint();
			setCheckpointError(failure.message || "Git could not make this checkpoint.");
		} finally { setCheckpointBusy(false); }
	}

	useEffect(() => {
		if (!checkpointOpen) return;
		function onPointerDown(event) {
			if (checkpointPanelRef.current?.contains(event.target) || checkpointButtonRef.current?.contains(event.target)) return;
			if (!checkpointBusy) dismissCheckpoint();
		}
		document.addEventListener("pointerdown", onPointerDown, true);
		return () => document.removeEventListener("pointerdown", onPointerDown, true);
	}, [checkpointOpen, checkpointBusy]);

	function toggleHistory() {
		const next = !historyOpen;
		setHistoryOpen(next);
		if (next) { dismissCheckpoint(); setOpen(false); onAssistToggle(false); setMarkersOpen(false); setFrontmatterOpen(false); }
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
		if (nextOpen) { dismissCheckpoint(); setOpen(false); setHistoryOpen(false); setMarkersOpen(false); setFrontmatterOpen(false); }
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

	function toggleFrontmatter() {
		const next = !frontmatterOpen;
		if (next) { dismissCheckpoint(); setOpen(false); setHistoryOpen(false); setMarkersOpen(false); onAssistToggle(false); }
		setFrontmatterOpen(next);
	}

	useEffect(() => {
		if (!frontmatterOpen) return;
		function onKeyDown(event) {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			const hadFocus = frontmatterPanelRef.current?.contains(document.activeElement);
			setFrontmatterOpen(false);
			if (hadFocus) requestAnimationFrame(() => frontmatterButtonRef.current?.focus());
		}
		// Bubble phase, so the topic field can clear its query with Escape first.
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [frontmatterOpen]);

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

	return React.createElement("div", { className: "editor-dock", ref: dockRef, "data-anchor": anchor },
		assistOpen && React.createElement(AssistPanel, {
			...assistPanelProps,
			open: true,
			panelRef: assistPanelRef,
			onClose: closeAssist,
		}),
		historyProps && React.createElement(HistoryPanel, { ...historyProps, open: historyOpen, panelRef: historyPanelRef,
			onClose: () => setHistoryOpen(false) }),
		checkpointOpen && checkpointProps && React.createElement(CheckpointPanel, { panelRef: checkpointPanelRef,
			inputRef: checkpointInputRef, message: checkpointMessage, setMessage: setCheckpointMessage,
			busy: checkpointBusy, status: checkpointStatus, onSubmit: submitCheckpoint, onCancel: () => {
				dismissCheckpoint();
				requestAnimationFrame(() => checkpointButtonRef.current?.focus());
			} }),
		frontmatterProps && React.createElement(FrontmatterDrawer, { ...frontmatterProps, open: frontmatterOpen,
			panelRef: frontmatterPanelRef, onClose: () => setFrontmatterOpen(false) }),
		React.createElement(MarkerDrawer, { open: markersOpen, items: markers, panelRef: markersPanelRef,
			actions: markerActions, onClose: () => setMarkersOpen(false) }),
		open && hasActions && React.createElement("div", { id: "editor-dock-panel", ref: panelRef,
			className: "editor-dock-panel", role: "region", "aria-label": "Writing editor details" },
			protectedWarning && React.createElement(PanelSection, { title: "Writing notice", alert: true },
				React.createElement("p", null, protectedWarning)),
			copyError && React.createElement(PanelSection, { title: "Copy unavailable", alert: true },
				React.createElement("p", null, copyError)),
			checkpointError && React.createElement(PanelSection, { title: "Checkpoint issue", alert: true },
				React.createElement("p", null, checkpointError)),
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
		React.createElement("div", { className: "editor-dock-pill", ref: railRef, role: "toolbar", "aria-label": "Writing editor", "aria-orientation": "vertical" },
			React.createElement("button", { type: "button", className: "editor-dock-tool-button editor-dock-save-button", ref: saveButtonRef,
				onClick: onRetry, "aria-label": "Save",
				disabled: Boolean(state.conflict || state.conversionError || state.resolving) },
				React.createElement(SaveStatusIcon, { state }), React.createElement(DockTip, null, saveTooltip(state))),
			React.createElement(SaveLiveStatus, { state }),
			checkpointProps && React.createElement("button", { type: "button", className: `editor-dock-tool-button${checkpointOpen ? " is-open" : ""}`,
				ref: checkpointButtonRef, "aria-controls": "editor-checkpoint-panel", "aria-expanded": checkpointOpen,
				"aria-label": "Checkpoint", disabled: checkpointBusy || Boolean(state.conflict || state.conversionError || state.resolving),
				onClick: () => void openCheckpoint() },
				React.createElement(GitCommitIcon, { size: 18, "aria-hidden": "true" }),
				React.createElement(DockTip, null, "Checkpoint: commit to git")),
			hasActions && React.createElement("button", { className: `editor-dock-tool-button editor-dock-details-button${open ? " is-open" : ""}`,
				type: "button", ref: buttonRef,
				"aria-controls": "editor-dock-panel", "aria-expanded": open,
				"aria-label": open ? "Close details" : "Details",
				onClick: () => {
					dismissCheckpoint();
					onAssistToggle(false);
					setHistoryOpen(false);
					setMarkersOpen(false);
					setFrontmatterOpen(false);
					setOpen((current) => !current);
				} }, React.createElement(DetailsIcon), React.createElement(DockTip, null, open ? "Close details" : "Details")),
			React.createElement("span", { className: "editor-dock-divider", "aria-hidden": "true" }),
			frontmatterProps && React.createElement(FrontmatterButton, { open: frontmatterOpen, buttonRef: frontmatterButtonRef,
				onToggle: toggleFrontmatter }),
			historyProps && React.createElement("button", { type: "button", className: `editor-dock-tool-button${historyOpen ? " is-open" : ""}`,
				ref: historyButtonRef, "aria-controls": "editor-history-panel", "aria-expanded": historyOpen,
				"aria-label": "History", onClick: toggleHistory },
				React.createElement(ClockCounterClockwiseIcon, { size: 18, "aria-hidden": "true" }),
				React.createElement(DockTip, null, "History")),
			(markers.length > 0 || markersOpen) && React.createElement(MarkerButton, { count: markers.length, open: markersOpen,
				buttonRef: markersButtonRef,
				onToggle: () => {
					const next = !markersOpen;
					if (next) { setOpen(false); setHistoryOpen(false); setFrontmatterOpen(false); onAssistToggle(false); }
					setMarkersOpen(next);
				} }),
			React.createElement("button", { type: "button", className: `editor-dock-tool-button${assistOpen ? " is-open" : ""}`,
				ref: assistButtonRef,
				"aria-controls": "editor-assist-panel", "aria-expanded": assistOpen,
				"aria-label": "Assist", onClick: toggleAssist },
				React.createElement(SparkleIcon, { size: 18, "aria-hidden": "true" }),
				React.createElement(DockTip, null, "Assist")),
			React.createElement("span", { className: "editor-dock-divider", "aria-hidden": "true" }),
			React.createElement("a", { className: "editor-dock-tool-button editor-dock-exit", href: previewUrl, "aria-label": "Exit editor" },
				React.createElement(XIcon, { size: 18, "aria-hidden": "true" }),
				React.createElement(DockTip, null, "Exit editor")),
		),
	);
}

export function MountFailureDock({ message, previewUrl }) {
	return React.createElement("div", { className: "editor-dock editor-dock--fallback" },
		React.createElement("div", { className: "editor-dock-panel editor-dock-panel--static", role: "alert" },
			React.createElement(PanelSection, { title: "Editor unavailable" },
				React.createElement("p", null, "The editor couldn’t start. Reload this page or return to the preview."),
				React.createElement(TechnicalDetails, { error: message ? { message } : null }))),
		React.createElement("div", { className: "editor-dock-pill" },
			React.createElement("a", { href: previewUrl || "/" }, "Back to preview")),
	);
}
