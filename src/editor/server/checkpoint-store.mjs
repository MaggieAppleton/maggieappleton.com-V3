import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { EditorServiceError } from "./errors.mjs";

const execFileAsync = promisify(execFile);
const MAX_MESSAGE = 200;
const OPERATION_MARKERS = [
	["MERGE_HEAD", "merge"], ["rebase-merge", "rebase"], ["rebase-apply", "rebase"],
	["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"],
];

async function runGit(args, cwd) {
	try {
		const { stdout } = await execFileAsync("git", args, { cwd, maxBuffer: 1024 * 1024 });
		return stdout;
	} catch (error) {
		const detail = String(error.stderr || error.stdout || error.message).trim();
		throw new EditorServiceError(422, "git_failed", detail || "git failed");
	}
}

function cleanMessage(value) {
	// eslint-disable-next-line no-control-regex
	const message = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
	if (!message) throw new EditorServiceError(400, "invalid_message", "Write a short message for the checkpoint");
	if (message.length > MAX_MESSAGE) {
		throw new EditorServiceError(400, "invalid_message", `Keep the message under ${MAX_MESSAGE} characters`);
	}
	return message;
}

/** Commit only one indexed document to git; never pushes and never touches other paths. */
export function createCheckpointStore({ index }) {
	let running = false;

	async function inProgressOperation(cwd) {
		for (const [marker, name] of OPERATION_MARKERS) {
			const path = (await runGit(["rev-parse", "--git-path", marker], cwd)).trim();
			try { await access(resolve(cwd, path)); return name; } catch { /* Not in progress. */ }
		}
		return null;
	}

	async function aheadOfRemote(cwd) {
		for (const base of ["@{upstream}", "origin/main"]) {
			try { return Number((await runGit(["rev-list", "--count", `${base}..HEAD`], cwd)).trim()); }
			catch { /* Try the next base. */ }
		}
		return null;
	}

	async function untrackedImages(record, cwd) {
		const dirs = [...new Set([record.entryId, record.slug].filter(Boolean))].map((name) => `src/images/posts/${name}`);
		const listed = (await runGit(["ls-files", "--others", "--exclude-standard", "-z", "--", ...dirs], cwd))
			.split("\0").filter(Boolean);
		return listed;
	}

	return {
		async checkpoint({ documentId, message } = {}) {
			const text = cleanMessage(message);
			const record = await index.resolve(documentId);
			if (running) throw new EditorServiceError(409, "checkpoint_busy", "A checkpoint is already in progress");
			running = true;
			try {
				const cwd = index.projectRoot;
				const path = relative(cwd, resolve(record.path));
				if (!path || path.startsWith("..") || isAbsolute(path)) {
					throw new EditorServiceError(400, "invalid_document_path", "This document is outside the project");
				}
				const operation = await inProgressOperation(cwd);
				if (operation) {
					throw new EditorServiceError(409, "git_operation_in_progress",
						`A git ${operation} is in progress. Finish or abort it before making a checkpoint.`);
				}
				const images = await untrackedImages(record, cwd);
				const status = await runGit(["status", "--porcelain", "--", path], cwd);
				if (!status.trim()) return { committed: false, reason: "nothing_to_commit", untrackedImages: images };
				await runGit(["add", "--", path], cwd);
				await runGit(["commit", "-m", text, "--", path], cwd);
				const hash = (await runGit(["rev-parse", "--short", "HEAD"], cwd)).trim();
				return { committed: true, hash, message: text, path, ahead: await aheadOfRemote(cwd), untrackedImages: images };
			} finally { running = false; }
		},
	};
}
