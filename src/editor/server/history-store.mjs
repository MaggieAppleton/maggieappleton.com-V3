import * as defaultFs from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { EditorServiceError } from "./errors.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");
const SNAPSHOT_ID = /^\d{13}-[a-f0-9]{12}(?:-\d+)?$/;
const REASONS = new Set(["save", "before-overwrite", "before-restore", "restore", "pre-reload", "pre-restore"]);
/** Reasons the editor page may record itself, before it replaces what is on screen. */
export const CLIENT_REASONS = new Set(["pre-reload", "pre-restore"]);
export const DEFAULT_MAX_SNAPSHOTS = 100;

function serviceError(status, code, message) {
	return new EditorServiceError(status, code, message);
}

/**
 * Keep the editor's on-screen text before the page replaces it (a reload, a
 * browser-copy restore). Writes only to history, so test copies may do it too.
 */
export async function keepOnScreenText({ index, history, documentId, source, reason }) {
	if (typeof source !== "string" || !CLIENT_REASONS.has(reason)) {
		throw serviceError(400, "invalid_history_entry", "Invalid history entry");
	}
	await index.resolve(documentId);
	const kept = await history.record({ documentId, source, reason, skipIfKnown: true });
	return { documentId, kept: Boolean(kept), snapshotId: kept?.id ?? null };
}

export function countWords(source) {
	const body = source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
	return body.split(/\s+/).filter(Boolean).length;
}

function documentDirectory(documentId) {
	const slug = documentId.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
	return `${slug}-${sha(documentId).slice(0, 8)}`;
}

/**
 * Timestamped snapshots of each document under the dev-ignored
 * `.local-writing-editor/history/` folder. Every method is safe to call from a
 * save path: `record` never throws.
 */
export function createHistoryStore({ projectRoot, fs = defaultFs, maxSnapshots = DEFAULT_MAX_SNAPSHOTS,
	now = () => Date.now() } = {}) {
	if (!projectRoot) throw new TypeError("History store needs a project root");
	const root = join(projectRoot, ".local-writing-editor", "history");
	const queues = new Map();

	const directoryFor = (documentId) => join(root, documentDirectory(documentId));

	function serialize(documentId, task) {
		const pending = queues.get(documentId) ?? Promise.resolve();
		const result = pending.catch(() => {}).then(task);
		queues.set(documentId, result);
		const clear = () => { if (queues.get(documentId) === result) queues.delete(documentId); };
		result.then(clear, clear);
		return result;
	}

	async function readAll(directory) {
		let names;
		try { names = await fs.readdir(directory); }
		catch (error) { if (error?.code === "ENOENT") return []; throw error; }
		const entries = [];
		for (const name of names.filter((item) => item.endsWith(".json")).sort()) {
			try {
				const meta = JSON.parse(await fs.readFile(join(directory, name), "utf8"));
				if (SNAPSHOT_ID.test(meta.id)) entries.push(meta);
			} catch { /* A half-written entry is skipped, never fatal. */ }
		}
		return entries.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
	}

	async function write(path, text) {
		const temp = `${path}.${process.pid}.tmp`;
		await fs.writeFile(temp, text, "utf8");
		await fs.rename(temp, path);
	}

	async function prune(directory, entries) {
		const excess = entries.length - maxSnapshots;
		if (excess <= 0) return entries;
		for (const entry of entries.slice(0, excess)) {
			await fs.unlink(join(directory, `${entry.id}.mdx`)).catch(() => {});
			await fs.unlink(join(directory, `${entry.id}.json`)).catch(() => {});
		}
		return entries.slice(excess);
	}

	/**
	 * Returns the new snapshot's metadata, or null when it duplicated the latest
	 * one (or, with `skipIfKnown`, any kept version).
	 */
	function record({ documentId, source, reason = "save", skipIfKnown = false }) {
		return serialize(documentId, async () => {
			try {
				if (typeof source !== "string" || !REASONS.has(reason)) return null;
				const directory = directoryFor(documentId);
				await fs.mkdir(directory, { recursive: true });
				const entries = await readAll(directory);
				const contentHash = sha(source);
				const latest = entries.at(-1);
				if (latest?.hash === contentHash) return null;
				if (skipIfKnown && entries.some((entry) => entry.hash === contentHash)) return null;
				const timestamp = Math.max(now(), (latest?.timestamp ?? 0));
				let id = `${timestamp}-${contentHash.slice(0, 12)}`;
				for (let n = 1; entries.some((entry) => entry.id === id); n++) id = `${timestamp}-${contentHash.slice(0, 12)}-${n}`;
				const words = countWords(source);
				const meta = { id, documentId, timestamp, hash: contentHash, reason,
					bytes: Buffer.byteLength(source, "utf8"), words, wordDelta: words - (latest?.words ?? words) };
				await write(join(directory, `${id}.mdx`), source);
				await write(join(directory, `${id}.json`), JSON.stringify(meta));
				await prune(directory, [...entries, meta]);
				return meta;
			} catch { return null; }
		});
	}

	/** Newest first. */
	async function list(documentId) {
		const entries = await serialize(documentId, () => readAll(directoryFor(documentId))
			.catch(() => { throw serviceError(500, "history_io_error", "Version history could not be read"); }));
		return entries.reverse();
	}

	async function read(documentId, snapshotId) {
		if (typeof snapshotId !== "string" || !SNAPSHOT_ID.test(snapshotId)) {
			throw serviceError(400, "invalid_snapshot", "Invalid version id");
		}
		const directory = directoryFor(documentId);
		try {
			const [meta, source] = await Promise.all([
				fs.readFile(join(directory, `${snapshotId}.json`), "utf8").then(JSON.parse),
				fs.readFile(join(directory, `${snapshotId}.mdx`), "utf8"),
			]);
			return { ...meta, source };
		} catch (error) {
			if (error?.code === "ENOENT") throw serviceError(404, "snapshot_missing", "That version no longer exists");
			throw serviceError(500, "history_io_error", "Version history could not be read");
		}
	}

	return { record, list, read, directoryFor };
}
