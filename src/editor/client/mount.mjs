import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MDXEditor } from "@mdxeditor/editor";
import "@mdxeditor/editor/style.css";
import { createEditorAdapter } from "./mdx-adapter/editor-adapter.mjs";
import { createRecoveryAdapter } from "./mdx-adapter/recovery-adapter.mjs";
import { RenderedRegionContext } from "./mdx-adapter/protected-node.mjs";
import { AcademicLookupContext } from "./mdx-adapter/academic-reference-plugin.mjs";
import { createEditorSession } from "./session.mjs";
import { createSourceDocument } from "../source/document.mjs";
import { mergeSources } from "../source/merge.mjs";
import { createDocumentTransport } from "./document-transport.mjs";
import { createExportScheduler } from "./export-scheduler.mjs";
import { sourceForBrowserBackup } from "./backup-source.mjs";
import { EditorDock, MountFailureDock } from "./editor-dock.mjs";
import { useWritingMarkers } from "./marker-jump.mjs";
import { ReadingMetrics } from "./ReadingMetrics.mjs";
import { readFrontmatterValues, withMetadataPatch } from "../source/frontmatter.mjs";
import { DRAWER_FIELDS, applyRecoveredFields, createFieldChanger } from "./frontmatter-fields.mjs";
import { mountTalkSlides } from "./talk-slides.mjs";
import { createDocumentLock } from "./document-lock.mjs";
import { LockNotice, useLockState } from "./LockNotice.mjs";
import { useAssistWorkspace } from "../assist/client/useAssistWorkspace.mjs";
import "tippy.js/dist/tippy.css";
import "../../components/mdx/tooltip-theme.css";
import "./writing-editor.css";
import "./academic-reference.css";
import "../assist/client/assist.css";
import "../assist/client/word-finder.css";

/** Make a title or description editable in place. Returns a function that undoes it. */
function plainTextField(element, label, onChange) {
	const keydown = (event) => {
		if (event.key === "Enter") event.preventDefault();
	};
	const input = () => onChange(element.innerText);
	element.contentEditable = "plaintext-only";
	element.setAttribute("role", "textbox");
	element.setAttribute("aria-label", label);
	element.setAttribute("spellcheck", "true");
	element.addEventListener("keydown", keydown);
	element.addEventListener("input", input);
	return () => {
		element.removeEventListener("keydown", keydown);
		element.removeEventListener("input", input);
		element.removeAttribute("contenteditable");
		for (const name of ["role", "aria-label", "spellcheck"]) element.removeAttribute(name);
	};
}

const scrollKey = (documentId) => `local-writing-editor:scroll:${documentId}`;
const HISTORY_KEEP_TIMEOUT = 5000;

function parses(source) {
	try { createSourceDocument(source); return true; }
	catch { return false; }
}

function WritingEditor({ article, adapter: initialAdapter, boot, metadata, lock, control }) {
	const editorRef = useRef(null);
	const [adapterState, setAdapterState] = useState({ adapter: initialAdapter, key: "initial" });
	const adapter = adapterState.adapter;
	const adapterRef = useRef(adapter);
	adapterRef.current = adapter;
	const originalRegistry = useRef(initialAdapter.registry);
	const pendingRecoveryKey = useRef(null);
	const externalBackupRef = useRef(null);
	const [view, setView] = useState(null);
	const [recovery, setRecovery] = useState([]);
	const [discarded, setDiscarded] = useState([]);
	const [protectedWarning, setProtectedWarning] = useState(null);
	// The conflict revision that automatic reconciliation could not settle.
	const [settledConflict, setSettledConflict] = useState(null);
	const writerIdRef = useRef(null);
	const assist = useAssistWorkspace({ article, boot, adapterKey: adapterState.key });
	const sessionRef = useRef(null);
	const transportRef = useRef(null);
	if (!sessionRef.current) {
		// sessionStorage is copied into opener-created and duplicated tabs. A fresh
		// writer for each mount keeps their unsaved records independent; reloads
		// discover the previous record through recoveryCandidates().
		const writerId = crypto.randomUUID();
		writerIdRef.current = writerId;
		transportRef.current = createDocumentTransport({ boot,
			onDisk: (current) => sessionRef.current?.observeDisk(current),
			onReconnect: () => {
				const live = sessionRef.current;
				const state = live?.snapshot();
				if (state?.uncertain && !state.conversionError && !state.conflict
					&& (!state.error?.status || state.error.status >= 500)) void live.retry();
			},
		});
		sessionRef.current = createEditorSession({
			documentId: boot.documentId,
			worktreeId: boot.document.worktreeId,
			revision: boot.document.revision,
			source: boot.document.source,
			writerId,
			autosaveIdleMs: boot.autosaveIdleMs,
			onState: setView,
			// Metadata patches are relative to the last saved file. Once a save lands,
			// re-export, so a field toggled back during the save is patched against
			// the new file rather than the one before it.
			onAcknowledged() {
				const live = sessionRef.current?.snapshot();
				if (!live || live.conversionError || live.composing) return;
				if (Object.keys(metadata).length) changed();
			},
			async save(request) {
				const submittedAdapter = adapterRef.current;
				const result = await transportRef.current.save(request);
				if (adapterRef.current === submittedAdapter) submittedAdapter.acknowledgeSource(request.source);
				return result;
			},
		});
	}
	const session = sessionRef.current;
	const state = view ?? session.snapshot();
	const markers = useWritingMarkers(state.source);
	// Re-render when a drawer field changes; the patch itself lives in `metadata`.
	const [, setMetadataVersion] = useState(0);
	const savedValues = useMemo(() => readFrontmatterValues(state.baseSource ?? boot.document.source),
		[state.baseSource]);
	const frontmatterValues = withMetadataPatch(savedValues,
		Object.fromEntries(DRAWER_FIELDS.filter((key) => Object.hasOwn(metadata, key)).map((key) => [key, metadata[key]])));
	// Only the tab holding the write lock may change fields; the drawer sits
	// outside the article, so `inert` on the writing doesn't cover it.
	const writableRef = useRef(false);
	const changeFieldRef = useRef(null);
	changeFieldRef.current ??= createFieldChanger({ metadata, canWrite: () => writableRef.current,
		onChanged: () => {
			setMetadataVersion((version) => version + 1);
			// A discrete change: export now (marking the document unsaved) rather than at the next idle slot.
			window.dispatchEvent(new Event("local-editor-metadata-change"));
			flushExport();
		} });
	const changeField = changeFieldRef.current;
	function browserCopy(copy) {
		// Discarded records carry their own metadata; only the live snapshot gets
		// edits still present in the title and description fields.
		return sourceForBrowserBackup(copy, Object.hasOwn(copy, "conversionError") ? metadata : {});
	}

	// Typing only marks the document unsaved. The full-document export, which also
	// writes the browser recovery copy, runs in an idle moment within about two
	// seconds, never per keystroke. Autosave to disk waits longer (session.mjs).
	const exporterRef = useRef(null);
	exporterRef.current ??= createExportScheduler({ run: () => changed() });
	function changedSoon() {
		session.markPending();
		exporterRef.current.touch();
	}
	function flushExport() { exporterRef.current.flush(); }

	function changed(completedComposition = false) {
		exporterRef.current.clear();
		const currentAdapter = adapterRef.current;
		try {
			const candidate = currentAdapter.exportSource(metadata);
			const options = { engineSnapshot: editorRef.current?.getMarkdown(),
				renderedRegionKeys: currentAdapter.recoveryRegionKeys() };
			if (completedComposition) session.compositionEnd(candidate, options);
			else session.edit(candidate, options);
		} catch (failure) {
			session.conversionFailed({ engineSnapshot: editorRef.current?.getMarkdown(), metadataPatch: metadata,
				completedComposition, error: failure });
		}
	}
	useEffect(() => {
		transportRef.current.startObserving();
		const metadataChanged = () => changedSoon();
		let warningTimer;
		const blockedProtectedEdit = (event) => {
			setProtectedWarning(event.detail);
			clearTimeout(warningTimer);
			warningTimer = setTimeout(() => setProtectedWarning(null), 4000);
		};
		const composing = () => session.compositionStart();
		const composed = () => queueMicrotask(() => changed(true));
		// Some input methods never send compositionend when focus leaves mid-word,
		// which would otherwise suspend autosave indefinitely.
		const left = () => {
			if (session.snapshot().composing) queueMicrotask(() => changed(true));
			else flushExport();
		};
		// Leaving the window or tab saves straight away rather than at the next idle autosave.
		const saveNow = () => {
			// Mid-composition text still gets a browser recovery copy, but no disk save.
			if (session.snapshot().composing) { changed(); return; }
			flushExport();
			void session.flush();
		};
		const hidden = () => { if (document.visibilityState === "hidden") saveNow(); };
		// Edits typed inside the autosave window would otherwise die with the tab.
		const leave = ({ persisted = false } = {}) => {
			if (!session.snapshot().dirty) return;
			changed(true);
			if (!session.prepareToLeave()) return;
			const request = persisted ? null : session.leaveRequest();
			if (request) transportRef.current.saveOnLeave(request);
		};
		const pageHide = (event) => leave({ persisted: event.persisted });
		// The route's teardown saves the same way before it unmounts this editor,
		// whichever of the two pagehide listeners runs first.
		if (control) control.leave = () => leave();
		const beforeUnload = (event) => {
			if (!session.snapshot().dirty && !session.snapshot().inFlight) return;
			// Capture composition and metadata before checking the actual persisted
			// record. A failed conversion must not trap the writer in this tab.
			changed(true);
			// A manual copy covers only its exact contents, including metadata and
			// raw writing from a failed conversion. Further edits need a new backup.
			const externalBackupVerified = externalBackupRef.current !== null
				&& externalBackupRef.current === browserCopy(session.snapshot());
			if (!session.prepareToLeave({ externalBackupVerified })) {
				event.preventDefault();
				event.returnValue = "";
			}
		};
		const keyboardSave = (event) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
				event.preventDefault();
				flushExport();
				void session.retry();
			}
		};
		window.addEventListener("local-editor-metadata-change", metadataChanged);
		window.addEventListener("local-editor-protected-edit", blockedProtectedEdit);
		article.addEventListener("compositionstart", composing);
		article.addEventListener("compositionend", composed);
		article.addEventListener("focusout", left);
		window.addEventListener("beforeunload", beforeUnload);
		window.addEventListener("pagehide", pageHide);
		window.addEventListener("keydown", keyboardSave);
		window.addEventListener("blur", saveNow);
		document.addEventListener("visibilitychange", hidden);
		session.pruneRecovery(boot.document.source);
		const otherRecovery = () => session.recoveryCandidates().filter((candidate) =>
			candidate.writerId !== writerIdRef.current
			&& (candidate.conversionFailed || candidate.source !== session.snapshot().baseSource));
		setRecovery(otherRecovery());
		setDiscarded(session.discardedCopies());
		// Another tab saving its writing retires its record; drop it from this prompt too.
		const storageChanged = (event) => {
			if (event.key !== null && !event.key.startsWith("local-writing-editor:v1:")) return;
			setRecovery((current) => current.length ? otherRecovery() : current);
			setDiscarded(session.discardedCopies());
		};
		window.addEventListener("storage", storageChanged);
		return () => {
			if (control?.leave) control.leave = null;
			transportRef.current.stopObserving();
			window.removeEventListener("local-editor-metadata-change", metadataChanged);
			window.removeEventListener("local-editor-protected-edit", blockedProtectedEdit);
			clearTimeout(warningTimer);
			article.removeEventListener("compositionstart", composing);
			article.removeEventListener("compositionend", composed);
			article.removeEventListener("focusout", left);
			window.removeEventListener("storage", storageChanged);
			window.removeEventListener("beforeunload", beforeUnload);
			window.removeEventListener("pagehide", pageHide);
			exporterRef.current.dispose();
			window.removeEventListener("keydown", keyboardSave);
			window.removeEventListener("blur", saveNow);
			document.removeEventListener("visibilitychange", hidden);
			session.dispose();
		};
	}, []);
	useEffect(() => {
		let baselineFrame;
		const captureReadyBaseline = () => {
			const currentAdapter = adapterRef.current;
			if (currentAdapter.baselineReady()) {
				currentAdapter.showInitialSourceLines();
				restoreScroll();
				if (pendingRecoveryKey.current === adapterState.key) {
					pendingRecoveryKey.current = null;
					setRecovery([]);
					changed();
				}
				return;
			}
			if (article.querySelector('.editor-body[contenteditable="true"]')) {
				try { currentAdapter.captureBaseline(); } catch { /* The root is still importing. */ }
			}
			baselineFrame = requestAnimationFrame(captureReadyBaseline);
		};
		baselineFrame = requestAnimationFrame(captureReadyBaseline);
		return () => cancelAnimationFrame(baselineFrame);
	}, [adapterState.key]);

	article.dataset.editorLive = "true";
	async function restoreRecovery(candidate) {
		// The text on screen goes to History before a browser copy replaces it.
		await keepInHistory(browserCopy(session.snapshot()), "pre-restore");
		try {
			const recoveredAdapter = createRecoveryAdapter({ candidate,
				originalSource: boot.document.source, originalRegistry: originalRegistry.current,
				academicImport: boot.document.academicImport ?? null });
			const recovered = { ...createSourceDocument(candidate.source).metadata, ...candidate.metadataPatch };
			session.restoreRecovery(candidate);
			setDiscarded(session.discardedCopies());
			for (const [key, selector] of [["title", ".title-container h1"],
				["description", ".title-container p"]]) {
				metadata[key] = recovered[key] ?? "";
				const field = document.querySelector(selector);
				if (field) field.textContent = metadata[key];
			}
			// Patches equal to the file's own values are no-ops, so restating every field is safe.
			applyRecoveredFields(metadata, recovered);
			const key = crypto.randomUUID();
			pendingRecoveryKey.current = key;
			setAdapterState({ adapter: recoveredAdapter, key });
		} catch (failure) {
			setProtectedWarning(`Could not restore this browser version: ${failure.message}`);
		}
	}

	function restoreScroll() {
		try {
			const saved = sessionStorage.getItem(scrollKey(boot.documentId));
			if (saved === null) return;
			sessionStorage.removeItem(scrollKey(boot.documentId));
			window.scrollTo({ top: Number(saved) || 0, behavior: "instant" });
		} catch { /* Scroll position is a convenience. */ }
	}
	function reloadPage() {
		try { sessionStorage.setItem(scrollKey(boot.documentId), String(window.scrollY)); }
		catch { /* Scroll position is a convenience. */ }
		location.reload();
	}
	/**
	 * Before the page replaces what's on screen, History keeps that text (once:
	 * text already kept is skipped). Resolves false if History didn't answer.
	 */
	async function keepInHistory(source, reason = "pre-reload") {
		if (typeof source !== "string") return false;
		let timer;
		try {
			await Promise.race([transportRef.current.history.keep(source, reason), new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error("History did not answer")), HISTORY_KEEP_TIMEOUT);
			})]);
			return true;
		} catch { return false; }
		finally { clearTimeout(timer); }
	}
	function lockWriting(locked) {
		for (const element of [article, document.querySelector(".title-container")]) {
			element?.toggleAttribute("inert", locked);
		}
	}
	// One writable tab per document. Handing off saves first, or keeps a verified
	// browser copy that the next tab offers; otherwise this tab keeps writing.
	const lockState = useLockState(lock);
	useEffect(() => {
		lock.setHandoff(async () => {
			lockWriting(true);
			flushExport();
			if (await flushBeforeRestore() || session.prepareToLeave()) {
				transportRef.current.stopObserving();
				session.dispose();
				return { ok: true };
			}
			lockWriting(false);
			return { ok: false, reason: "The other tab couldn’t save its writing. Switch to it and save first." };
		});
		return () => lock.dispose();
	}, []);
	useEffect(() => {
		const writable = lockState.mode === "owner";
		writableRef.current = writable;
		lockWriting(!writable);
		if (writable) transportRef.current.startObserving();
		else transportRef.current.stopObserving();
	}, [lockState.mode]);

	async function saveResolution(source) {
		lockWriting(true);
		try {
			const result = await session.resolveConflict(source);
			if (result && !result.superseded) {
				reloadPage();
				return true;
			}
		} catch { /* The session keeps the conflict and its error for the dock. */ }
		lockWriting(false);
		return false;
	}

	// Disk changes resolve themselves wherever no writing can be lost: a clean
	// editor reloads, and edits to different passages merge and save. Only
	// overlapping edits ask the writer to choose.
	useEffect(() => {
		const conflict = state.conflict;
		// An unfinished save reports its own outcome first; this runs again after it.
		if (!conflict || state.resolving || state.inFlight || settledConflict === conflict.revision) return;
		const live = session.snapshot();
		const settle = () => setSettledConflict(conflict.revision);
		if (live.conversionError) return settle();
		if (!parses(conflict.source)) {
			setProtectedWarning("The file on disk has an MDX syntax error. Fix it there and the editor will catch up, or keep your edits here.");
			return settle();
		}
		const mergeOrSettle = (current) => {
			const base = conflict.base !== undefined ? conflict.base : current.baseSource;
			const merged = typeof base === "string" ? mergeSources(base, current.source, conflict.source) : null;
			if (!merged?.clean) return settle();
			void saveResolution(merged.source).then((saved) => { if (!saved) settle(); });
		};
		const clean = (current) => !current.dirty && !current.uncertain && conflict.base === undefined
			&& current.source === current.baseSource;
		if (!clean(live)) return mergeOrSettle(live);
		// Even saved text is kept in History before the disk version replaces it,
		// in case the outside change was a mistake (an older copy written back).
		void keepInHistory(live.source).then((kept) => {
			const current = session.snapshot();
			if (current.conflict !== conflict) return;
			if (!kept) {
				setProtectedWarning("The file changed on disk, but History couldn’t keep your text first, so the editor hasn’t reloaded. Copy your text, then reload.");
				return settle();
			}
			if (!clean(current)) return mergeOrSettle(current);
			session.acceptDisk(conflict);
			reloadPage();
		});
	}, [state.conflict, state.resolving, Boolean(state.inFlight), settledConflict]);

	function keepMine() {
		const live = session.snapshot();
		const conflict = live.conflict;
		if (!conflict || live.conversionError) return;
		const base = conflict.base !== undefined ? conflict.base : live.baseSource;
		const resolved = typeof base === "string"
			? mergeSources(base, live.source, conflict.source, { prefer: "mine" }).source
			: live.source;
		// The overwritten disk passages stay available beside earlier set-aside copies.
		session.archiveCopy(conflict.source, { baseRevision: conflict.revision });
		setDiscarded(session.discardedCopies());
		void saveResolution(resolved);
	}

	async function acceptDisk(backupPrepared) {
		const live = session.snapshot();
		if (!live.conflict) return;
		// The version not kept also goes to History, beside the browser copy.
		await keepInHistory(browserCopy(live));
		if (session.snapshot().conflict !== live.conflict) return;
		try {
			// A stored browser copy, or a copy the writer made, must exist first.
			session.acceptDisk(live.conflict, { requireArchive: !backupPrepared });
		} catch {
			setProtectedWarning("This browser can’t store a copy right now. Copy or download your version before using the file on disk.");
			return;
		}
		reloadPage();
	}

	// Restoring replaces the file, so every pending edit must reach the disk first.
	async function flushBeforeRestore() {
		const live = session.snapshot();
		if (live.conflict || live.conversionError) return false;
		if (live.dirty || live.inFlight || live.uncertain) {
			try { await session.retry(); } catch { return false; }
		}
		const after = session.snapshot();
		return !after.dirty && !after.inFlight && !after.uncertain && !after.conflict && !after.error;
	}

	// A save just started by typing can still be settling when the writer clicks Checkpoint.
	async function flushBeforeCheckpoint() {
		if (!(await flushBeforeRestore())) {
			const live = session.snapshot();
			if (live.conflict || live.conversionError || live.error) return false;
			for (let attempt = 0; attempt < 20; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 150));
				const after = session.snapshot();
				if (after.conflict || after.conversionError || after.error) return false;
				if (!after.dirty && !after.inFlight && !after.uncertain) return true;
			}
			return false;
		}
		return true;
	}

	const autoResolving = Boolean(state.conflict) && settledConflict !== state.conflict.revision;
	const dockState = autoResolving || state.resolving
		? { ...state, conflict: null, error: null, status: "Updating from disk" }
		: state;

	return React.createElement(RenderedRegionContext.Provider, { value: adapter.registry },
		React.createElement(LockNotice, { state: lockState, onTakeOver: () => lock.takeOver(() => location.reload()) }),
		React.createElement(ReadingMetrics, { source: state.source }),
		React.createElement(EditorDock, { previewUrl: boot.document.previewUrl, state: dockState, recovery, discarded,
			protectedWarning, onRestoreRecovery: restoreRecovery, markers,
			markerActions: lockState.mode === "owner" ? {
				resolve: (item) => adapterRef.current.markers.resolve(item),
				toFootnote: (item) => adapterRef.current.markers.toFootnote(item),
				addUrl: (item) => adapterRef.current.markers.addUrl(item),
				undo: () => adapterRef.current.markers.undo(),
				findSources: assist.findSourcesForMarker ? (item) => assist.findSourcesForMarker(item, {
					onInserted: () => adapterRef.current.markers.resolve(item),
				}) : null,
			} : null,
			...assist.dock,
			checkpointProps: {
				commit: (message) => transportRef.current.checkpoint(message),
				flush: flushBeforeCheckpoint,
				defaultMessage: () => `Checkpoint: ${metadata.title || document.querySelector(".title-container h1")?.textContent?.trim() || boot.documentId}`,
			},
			frontmatterProps: {
				values: frontmatterValues,
				collection: boot.collection,
				knownTopics: boot.topics ?? [],
				onChange: changeField,
				readOnly: lockState.mode !== "owner",
			},
			historyProps: {
				history: transportRef.current.history,
				getCurrentSource: () => session.snapshot().source,
				beforeRestore: flushBeforeRestore,
				onRestored: reloadPage,
			},
			onClearDiscarded: (candidate) => {
				session.clearDiscardedCopy(candidate);
				setDiscarded(session.discardedCopies());
			}, onAcceptDisk: acceptDisk, onKeepMine: keepMine, onRetry: () => session.retry(),
			sourceForBackup: browserCopy,
			onBackupPrepared: (source) => { externalBackupRef.current = source; } }),
		React.createElement(AcademicLookupContext.Provider, { value: assist.academicLookup },
		React.createElement(MDXEditor, {
			key: adapterState.key,
			ref: editorRef,
			markdown: adapter.markdown,
			plugins: [...adapter.plugins, assist.plugin],
			additionalLexicalNodes: adapter.additionalLexicalNodes,
			contentEditableClassName: "editor-body",
			onChange: (_markdown, initial) => {
				if (initial) {
					try { adapter.captureBaseline(); } catch { /* The root is still importing. */ }
				}
				else changedSoon();
			},
			onError: (failure) => session.conversionFailed({
				engineSnapshot: editorRef.current?.getMarkdown(), metadataPatch: metadata, error: failure,
			}),
		}),
		assist.surface),
	);
}

/** Mount the real adapter into the original Astro article after preserving its DOM. Returns a cleanup for the page-level listeners it adds. */
export function mountWritingEditor() {
	const bootElement = document.getElementById("local-editor-bootstrap");
	const original = document.querySelector("#local-editor-original .prose-wrapper");
	if (!bootElement || !original) return;
	const boot = JSON.parse(bootElement.textContent);
	let adapter;
	try {
		adapter = createEditorAdapter({ source: boot.document.source, renderedRoot: original,
			academicImport: boot.document.academicImport ?? null });
	} catch (failure) {
		const dockHost = document.createElement("div");
		dockHost.id = "local-editor-dock-fallback";
		document.body.append(dockHost);
		createRoot(dockHost).render(React.createElement(MountFailureDock, {
			message: failure.message, previewUrl: boot.document.previewUrl,
		}));
		return;
	}
	const metadata = {};
	const title = document.querySelector(".title-container h1");
	let description = document.querySelector(".title-container p");
	let addedDescription = null;
	if (!description) {
		const titleContainer = document.querySelector(".title-container");
		if (titleContainer) {
			description = document.createElement("p");
			description.className = "editor-empty-description";
			description.dataset.placeholder = "Add a description";
			description.setAttribute("aria-placeholder", "Add a description");
			titleContainer.append(description);
			addedDescription = description;
		}
	}
	const onMetadata = (key) => (value) => { metadata[key] = value; window.dispatchEvent(new Event("local-editor-metadata-change")); };
	const fieldCleanups = [];
	if (title) fieldCleanups.push(plainTextField(title, "Title", onMetadata("title")));
	if (description) fieldCleanups.push(plainTextField(description, "Description", onMetadata("description")));
	const staging = document.createElement("div");
	staging.hidden = true;
	staging.id = "local-editor-staging";
	while (original.firstChild) staging.append(original.firstChild);
	document.body.append(staging);
	// Only scrollytalks get slide labels and caret-to-slide sync.
	const unmountTalkSlides = staging.querySelector(".scrolly-section [data-slide]") ? mountTalkSlides(original) : null;
	// Claim the document before the editor appears, so a second tab is never briefly writable.
	const lock = createDocumentLock({ worktreeId: boot.document.worktreeId, documentId: boot.documentId });
	const control = { leave: null };
	let root = null;
	let disposed = false;
	void lock.start().then(() => {
		// Torn down while the lock was still being claimed: never mount, and let the lock go.
		if (disposed) { lock.dispose(); return; }
		root = createRoot(original);
		root.render(React.createElement(WritingEditor, { article: original, adapter, boot, metadata, lock, control }));
	});
	const body = () => original.querySelector('[contenteditable="true"], [contenteditable="plaintext-only"]');
	const observer = new MutationObserver(() => {
		const element = body();
		if (element) {
			if (element.getAttribute("role") !== "textbox") element.setAttribute("role", "textbox");
			if (element.getAttribute("aria-label") !== "Article body") {
				element.setAttribute("aria-label", "Article body");
			}
		}
	});
	observer.observe(original, { childList: true, subtree: true });
	return function unmount() {
		if (disposed) return;
		disposed = true;
		// Save (or keep a browser copy of) unsaved writing first: unmounting
		// removes the editor's own pagehide save.
		try { control.leave?.(); } catch (failure) { console.error(failure); }
		observer.disconnect();
		unmountTalkSlides?.();
		// Unmounting runs the editor's cleanups (its session, its lock), but only once
		// React has committed: a render still scheduled when this runs installed none.
		// So release the lock here too; dispose() is safe to call more than once.
		root?.unmount();
		root = null;
		lock.dispose();
		staging.remove();
		for (const cleanup of fieldCleanups) cleanup();
		addedDescription?.remove();
	};
}
