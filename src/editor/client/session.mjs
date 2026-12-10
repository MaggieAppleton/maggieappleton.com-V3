const RECOVERY_VERSION = 1;
/** Autosave waits this long after the last keystroke; Cmd/Ctrl+S, blur, hiding and unload save at once. */
export const AUTOSAVE_IDLE_MS = 20_000;
const MAX_DISCARDED = 10;

function defaultClock() {
	return { now: () => Date.now(), setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
		clearTimeout: (id) => globalThis.clearTimeout(id) };
}

/** Browser-only write ordering and recovery; the server remains the file authority. */
export function createEditorSession({ documentId, worktreeId, revision, source, save,
	storage, clock = defaultClock(), writerId = globalThis.crypto.randomUUID(),
	autosaveIdleMs = AUTOSAVE_IDLE_MS, onState = () => {}, onAcknowledged = () => {} } = {}) {
	if (!documentId || !worktreeId || !revision || typeof source !== "string" || typeof save !== "function") {
		throw new TypeError("Editor session needs a read document and save function");
	}
	let initialStorageError = null;
	if (!storage) {
		try { storage = globalThis.localStorage; }
		catch (failure) { initialStorageError = failure; storage = null; }
	}
	const sessionId = globalThis.crypto.randomUUID();
	const recoveryPrefix = `local-writing-editor:v1:${worktreeId}:${documentId}:`;
	const recoveryKey = `${recoveryPrefix}${writerId}`;
	let buffer = source;
	let lastValidSource = source;
	let acknowledgedSource = source;
	let baseRevision = revision;
	let engineSnapshot;
	let metadataPatch;
	let renderedRegionKeys;
	let generation = 0;
	let acknowledgedGeneration = 0;
	let status = "Saved";
	let error = null;
	let storageError = initialStorageError;
	let conflict = null;
	let discardedCopy = null;
	let conversionError = null;
	let uncertain = null;
	let inFlight = null;
	let timer = null;
	let composing = false;
	let disposed = false;
	let authorityEpoch = 0;
	let needsAcknowledgement = false;
	let restoredFrom = null;
	let resolving = false;
	// Keystrokes the editor has not yet exported to source; the writer's text is unsaved already.
	let pendingExport = false;
	let lastActivityAt = clock.now();

	const dirty = () => Boolean(pendingExport || conversionError || needsAcknowledgement || buffer !== acknowledgedSource
		|| (inFlight && inFlight.request.source !== acknowledgedSource));
	function snapshot() {
		return { source: buffer, baseSource: acknowledgedSource, lastValidSource, revision: baseRevision,
			status, dirty: dirty(),
			generation, acknowledgedGeneration, conflict, error, storageError,
			recoveryAvailable: !storageError, discardedCopy, resolving,
			inFlight: inFlight ? { ...inFlight.request } : null, uncertain: Boolean(uncertain), composing,
			engineSnapshot, metadataPatch, renderedRegionKeys, conversionError };
	}
	function notify() { if (!disposed) onState(snapshot()); }
	function clearTimer() {
		if (timer !== null) clock.clearTimeout(timer);
		timer = null;
	}
	function recoveryRecord(extra = {}) {
		return { version: RECOVERY_VERSION, sessionId, writerId, documentId, worktreeId,
			// A restored copy that still conflicts keeps its own base, so a reload
			// cannot mistake it for writing based on the current disk revision.
			baseRevision: conflict?.baseRevision ?? baseRevision,
			baseSource: conflict?.base !== undefined ? conflict.base : acknowledgedSource,
			source: buffer, lastValidSource,
			engineSnapshot, metadataPatch, renderedRegionKeys,
			conversionFailed: Boolean(conversionError),
			updatedAt: clock.now(), generation, ...extra };
	}
	function persist(verify = false) {
		try {
			const serialized = JSON.stringify(recoveryRecord());
			storage.setItem(recoveryKey, serialized);
			if (verify && storage.getItem(recoveryKey) !== serialized) {
				throw new Error("Could not verify the latest browser recovery copy");
			}
			storageError = null;
			return true;
		} catch (failure) { storageError = failure; return false; }
	}
	function removeOwnRecovery(upToGeneration = generation) {
		try {
			const raw = storage.getItem(recoveryKey);
			if (!raw) return;
			const stored = JSON.parse(raw);
			if (stored.sessionId === sessionId && stored.generation <= upToGeneration) {
				storage.removeItem(recoveryKey);
			}
		} catch (failure) { storageError = failure; }
	}
	function retireRestoredRecovery() {
		if (!restoredFrom) return;
		try {
			const raw = storage.getItem(restoredFrom.key);
			const stored = raw && JSON.parse(raw);
			if (stored?.sessionId === restoredFrom.sessionId
				&& stored.generation === restoredFrom.generation) {
				storage.removeItem(restoredFrom.key);
			}
			restoredFrom = null;
		} catch (failure) { storageError = failure; }
	}
	function schedule() {
		clearTimer();
		if (disposed || composing || conflict || resolving || conversionError || uncertain || pendingExport
			|| !dirty()) return;
		const idleFor = clock.now() - lastActivityAt;
		timer = clock.setTimeout(() => { timer = null; void flush(); }, Math.max(0, autosaveIdleMs - idleFor));
	}
	function edit(nextSource, { engineSnapshot: nextEngineSnapshot,
		renderedRegionKeys: nextRenderedRegionKeys } = {}) {
		if (disposed) return;
		if (typeof nextSource !== "string") throw new TypeError("Editor source must be a string");
		// Typed edits count from the keystroke (markPending); direct edits count from now.
		if (!pendingExport) lastActivityAt = clock.now();
		pendingExport = false;
		buffer = nextSource;
		if (inFlight) needsAcknowledgement = true;
		lastValidSource = nextSource;
		if (nextEngineSnapshot !== undefined) engineSnapshot = nextEngineSnapshot;
		if (nextRenderedRegionKeys !== undefined) renderedRegionKeys = nextRenderedRegionKeys;
		conversionError = null;
		metadataPatch = undefined;
		generation++;
		error = null;
		status = conflict ? "File changed elsewhere" : dirty() ? "Unsaved" : "Saved";
		if (dirty() || conflict) persist();
		else removeOwnRecovery();
		schedule();
		notify();
	}
	/** Cheap per-keystroke signal; the full export follows once typing pauses. */
	function markPending() {
		if (disposed) return;
		lastActivityAt = clock.now();
		if (pendingExport) return;
		pendingExport = true;
		generation++;
		clearTimer();
		if (!conflict && !conversionError) status = "Unsaved";
		notify();
	}
	function compositionStart() {
		composing = true;
		clearTimer();
		notify();
	}
	function compositionEnd(nextSource, options) {
		composing = false;
		edit(nextSource, options);
	}
	function conversionFailed({ engineSnapshot: nextEngineSnapshot, metadataPatch: nextMetadataPatch,
		completedComposition = false, error: failure } = {}) {
		if (disposed) return;
		clearTimer();
		pendingExport = false;
		if (completedComposition) composing = false;
		engineSnapshot = nextEngineSnapshot;
		metadataPatch = nextMetadataPatch ? { ...nextMetadataPatch } : undefined;
		conversionError = failure ?? new Error("The current editor content cannot be saved");
		error = conversionError;
		generation++;
		status = "Couldn't save";
		persist();
		notify();
	}

	async function submit(request, submittedGeneration) {
		const submittedEpoch = authorityEpoch;
		status = "Saving";
		error = null;
		const promise = Promise.resolve().then(() => save(request));
		inFlight = { request, promise, generation: submittedGeneration };
		notify();
		try {
			const result = await promise;
			if (disposed) return result;
			if (submittedEpoch !== authorityEpoch) return result;
			baseRevision = result.revision;
			acknowledgedSource = request.source;
			acknowledgedGeneration = submittedGeneration;
			if (submittedGeneration === generation) needsAcknowledgement = false;
			uncertain = null;
			if (inFlight?.request === request) inFlight = null;
			// Writing exported while this save was in flight was patched against the
			// previous file. The editor re-exports it against the file just saved,
			// before anything else can be sent.
			if (dirty()) {
				try { onAcknowledged(); }
				catch { /* A failed re-export leaves the buffered candidate as it was. */ }
			}
			status = dirty() ? "Unsaved" : "Saved";
			if (!dirty()) removeOwnRecovery(submittedGeneration);
			else persist();
			if (!dirty()) retireRestoredRecovery();
			notify();
			return result;
		} catch (failure) {
			if (disposed) return;
			if (submittedEpoch !== authorityEpoch) return;
			error = failure;
			if (failure?.status === 409 || failure?.code === "document_conflict") {
				conflict = { base: conflict?.base, baseRevision: conflict?.baseRevision,
					source: failure.details?.source, revision: failure.details?.revision };
				uncertain = null;
				status = "File changed elsewhere";
			} else if (failure?.status >= 400 && failure.status < 500) {
				uncertain = null;
				status = "Couldn't save";
			} else {
				uncertain = { request, generation: submittedGeneration };
				status = "Couldn't save";
			}
			persist();
			notify();
		} finally {
			if (inFlight?.request === request) inFlight = null;
			if (!disposed) notify();
			const unchangedInvalidCandidate = error?.status >= 400 && error.status < 500
				&& submittedGeneration === generation;
			// Writing that continued during the save waits for the next pause.
			if (!disposed && !conflict && !uncertain && !conversionError
				&& !unchangedInvalidCandidate && dirty()) {
				schedule();
			}
		}
	}

	function flush() {
		clearTimer();
		if (disposed || composing || conflict || resolving || conversionError || uncertain || pendingExport
			|| !dirty()) {
			return Promise.resolve();
		}
		if (inFlight) return inFlight.promise;
		const request = { documentId, baseRevision, requestId: globalThis.crypto.randomUUID(), source: buffer };
		return submit(request, generation);
	}
	function retry() {
		if (disposed || composing || conflict || resolving || conversionError || pendingExport) return Promise.resolve();
		if (inFlight) return inFlight.promise;
		if (uncertain) {
			const pending = uncertain;
			uncertain = null;
			return submit(pending.request, pending.generation);
		}
		return flush();
	}
	function observeDisk({ source: diskSource, revision: diskRevision }) {
		if (disposed || resolving || diskRevision === baseRevision || conflict?.revision === diskRevision) return;
		if (inFlight?.request.source === diskSource || uncertain?.request.source === diskSource) return;
		clearTimer();
		authorityEpoch++;
		conflict = { base: conflict?.base, baseRevision: conflict?.baseRevision,
			source: diskSource, revision: diskRevision };
		status = "File changed elsewhere";
		persist();
		notify();
	}
	function acceptDisk({ source: diskSource, revision: diskRevision }, { requireArchive = false } = {}) {
		if (disposed) return;
		// Raw editor text that could not be exported is unsaved even when the last
		// valid source happens to match the disk.
		const unsaved = Boolean(conversionError) || (buffer !== diskSource && (dirty() || Boolean(uncertain)));
		const copy = recoveryRecord({ source: buffer });
		let archived = !unsaved;
		if (unsaved) try {
			storage.setItem(`${recoveryKey}:discarded:${clock.now()}:${globalThis.crypto.randomUUID()}`,
				JSON.stringify(copy));
			archived = true;
			pruneDiscardedCopies();
		} catch (failure) { storageError = failure; }
		if (!archived && requireArchive) {
			notify();
			throw new Error("Could not keep a browser copy before loading the disk version");
		}
		clearTimer();
		authorityEpoch++;
		if (unsaved) discardedCopy = copy;
		buffer = diskSource;
		pendingExport = false;
		needsAcknowledgement = false;
		lastValidSource = diskSource;
		acknowledgedSource = diskSource;
		baseRevision = diskRevision;
		conflict = null;
		uncertain = null;
		conversionError = null;
		metadataPatch = undefined;
		error = null;
		status = "Saved";
		generation++;
		acknowledgedGeneration = generation;
		if (archived) {
			removeOwnRecovery();
			retireRestoredRecovery();
		}
		notify();
		return unsaved ? copy : null;
	}
	/** Write a chosen resolution over the conflicting disk revision; state changes only once it lands. */
	async function resolveConflict(resolvedSource) {
		if (disposed) return null;
		if (!conflict || typeof resolvedSource !== "string") throw new TypeError("There is no conflict to resolve");
		if (inFlight || resolving) throw new Error("A save is already in progress");
		const target = conflict;
		const startedGeneration = generation;
		const startedSource = buffer;
		const request = { documentId, baseRevision: target.revision, requestId: globalThis.crypto.randomUUID(),
			source: resolvedSource };
		clearTimer();
		resolving = true;
		status = "Merging changes";
		error = null;
		notify();
		try {
			const result = await save(request);
			if (disposed) return result;
			if (conflict !== target) return result;
			if (generation !== startedGeneration) {
				// Writing continued while the merge was saving. Merge it again from
				// the version the resolution was built from.
				conflict = { source: resolvedSource, revision: result.revision, base: startedSource,
					baseRevision: target.baseRevision ?? baseRevision };
				status = "File changed elsewhere";
				persist();
				return { ...result, superseded: true };
			}
			buffer = resolvedSource;
			lastValidSource = resolvedSource;
			acknowledgedSource = resolvedSource;
			baseRevision = result.revision;
			conflict = null;
			uncertain = null;
			conversionError = null;
			metadataPatch = undefined;
			needsAcknowledgement = false;
			generation++;
			acknowledgedGeneration = generation;
			authorityEpoch++;
			status = "Saved";
			removeOwnRecovery();
			retireRestoredRecovery();
			return result;
		} catch (failure) {
			if (disposed || conflict !== target) throw failure;
			if (failure?.status === 409 || failure?.code === "document_conflict") {
				if (failure.details?.revision) conflict = { ...target, source: failure.details.source,
					revision: failure.details.revision };
			} else error = failure;
			status = "File changed elsewhere";
			persist();
			throw failure;
		} finally {
			resolving = false;
			notify();
		}
	}
	/** Set a source aside with the discarded browser copies, e.g. a disk version being overwritten. */
	function archiveCopy(copySource, extra = {}) {
		try {
			storage.setItem(`${recoveryKey}:discarded:${clock.now()}:${globalThis.crypto.randomUUID()}`,
				JSON.stringify(recoveryRecord({ source: copySource, lastValidSource: copySource,
					engineSnapshot: undefined, metadataPatch: undefined, conversionFailed: false, ...extra })));
			pruneDiscardedCopies();
			return true;
		} catch (failure) {
			storageError = failure;
			notify();
			return false;
		}
	}
	function pruneDiscardedCopies(keep = MAX_DISCARDED) {
		try {
			for (const stale of discardedCopies().slice(keep)) storage.removeItem(stale.storageKey);
		} catch (failure) { storageError = failure; }
	}
	/** Forget recovery records whose writing already matches the disk. */
	function pruneRecovery(diskSource) {
		try {
			for (let index = storage.length - 1; index >= 0; index--) {
				const key = storage.key(index);
				if (!key?.startsWith(recoveryPrefix) || key.includes(":discarded:") || key === recoveryKey) continue;
				const value = JSON.parse(storage.getItem(key));
				if (value?.documentId === documentId && value.worktreeId === worktreeId
					&& value.source === diskSource && !value.conversionFailed) storage.removeItem(key);
			}
		} catch (failure) { storageError = failure; notify(); }
	}
	function discardedCopies() {
		const found = [];
		try {
			for (let index = 0; index < storage.length; index++) {
				const key = storage.key(index);
				if (!key?.startsWith(`${recoveryPrefix}`) || !key.includes(":discarded:")) continue;
				const value = JSON.parse(storage.getItem(key));
				if (value?.documentId === documentId && value.worktreeId === worktreeId) {
					found.push({ ...value, storageKey: key });
				}
			}
		} catch (failure) { storageError = failure; notify(); }
		return found.sort((a, b) => b.updatedAt - a.updatedAt);
	}
	function clearDiscardedCopy(candidate) {
		if (!candidate?.storageKey?.startsWith(recoveryPrefix) || !candidate.storageKey.includes(":discarded:")) {
			throw new TypeError("Discarded copy belongs to another document");
		}
		try {
			const raw = storage.getItem(candidate.storageKey);
			const stored = raw && JSON.parse(raw);
			if (stored?.documentId === documentId && stored.worktreeId === worktreeId) {
				storage.removeItem(candidate.storageKey);
			}
		} catch (failure) { storageError = failure; notify(); }
	}
	function recoveryCandidates() {
		const found = [];
		try {
			for (let index = 0; index < storage.length; index++) {
				const key = storage.key(index);
				if (!key?.startsWith(recoveryPrefix) || key.includes(":discarded:")) continue;
				const value = JSON.parse(storage.getItem(key));
				if (value?.version === RECOVERY_VERSION && value.documentId === documentId
					&& value.worktreeId === worktreeId && value.source !== undefined) found.push(value);
			}
		} catch (failure) { storageError = failure; notify(); }
		return found.sort((a, b) => b.updatedAt - a.updatedAt);
	}
	function restoreRecovery(candidate) {
		if (disposed) return;
		if (candidate?.version !== RECOVERY_VERSION || candidate.documentId !== documentId
			|| candidate.worktreeId !== worktreeId) throw new TypeError("Recovery belongs to another document");
		if (dirty()) {
			const copy = recoveryRecord();
			try {
				storage.setItem(`${recoveryKey}:discarded:${clock.now()}:${globalThis.crypto.randomUUID()}`,
					JSON.stringify(copy));
				discardedCopy = copy;
				storageError = null;
			} catch (failure) {
				storageError = failure;
				notify();
				throw new Error("Could not preserve current writing before recovery", { cause: failure });
			}
		}
		restoredFrom = { key: `${recoveryPrefix}${candidate.writerId}`,
			sessionId: candidate.sessionId, generation: candidate.generation };
		buffer = candidate.source;
		pendingExport = false;
		authorityEpoch++;
		uncertain = null;
		conflict = null;
		needsAcknowledgement = false;
		error = null;
		lastValidSource = candidate.lastValidSource ?? candidate.source;
		engineSnapshot = candidate.engineSnapshot;
		metadataPatch = candidate.metadataPatch;
		renderedRegionKeys = candidate.renderedRegionKeys;
		conversionError = candidate.conversionFailed
			? new Error("Recovered editor content has newer unsaved changes") : null;
		generation++;
		if (candidate.baseRevision !== baseRevision) {
			conflict = { source: acknowledgedSource, revision: baseRevision,
				base: typeof candidate.baseSource === "string" ? candidate.baseSource : null,
				baseRevision: candidate.baseRevision };
			status = "File changed elsewhere";
		} else status = conversionError ? "Couldn't save" : dirty() ? "Unsaved" : "Saved";
		if (persist()) retireRestoredRecovery();
		schedule();
		notify();
	}
	function dispose() {
		clearTimer();
		disposed = true;
	}
	/** The caller verifies that any manual backup matches the complete current writing. */
	function prepareToLeave({ externalBackupVerified = false } = {}) {
		if (!dirty() && !inFlight) return true;
		if (composing || (conversionError && typeof engineSnapshot !== "string")) return false;
		const prepared = persist(true);
		if (!prepared) notify();
		return prepared || externalBackupVerified;
	}

	/** The save to attempt while the page is closing, or null when nothing can safely be sent. */
	function leaveRequest() {
		if (disposed || composing || conflict || resolving || conversionError || pendingExport
			|| inFlight || uncertain || buffer === acknowledgedSource) return null;
		return { documentId, baseRevision, requestId: globalThis.crypto.randomUUID(), source: buffer };
	}

	return { edit, markPending, leaveRequest, flush, retry, compositionStart, compositionEnd, conversionFailed, prepareToLeave,
		observeDisk, acceptDisk, resolveConflict, archiveCopy, recoveryCandidates, restoreRecovery, pruneRecovery,
		discardedCopies, clearDiscardedCopy, dispose, snapshot };
}
