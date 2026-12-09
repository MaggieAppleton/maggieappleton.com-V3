import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { EditorServiceError } from "./errors.mjs";

/** Set to 1 to let a test copy (a lane or other worktree, or a plain folder) write content. */
export const ALLOW_COPY_SAVES_ENV = "EDITOR_ALLOW_WORKTREE_SAVES";

function git(cwd, args) {
	return new Promise((resolve, reject) => {
		execFile("git", args, { cwd, timeout: 5000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
	});
}

async function canonical(path) {
	try { return await realpath(path); } catch { return path; }
}

/** The lane name for `.lane/trees/<name>`, else the folder name. */
function copyName(root) {
	const marker = `${sep}.lane${sep}trees${sep}`;
	const at = root.lastIndexOf(marker);
	if (at === -1) return { lane: null, name: basename(root) };
	const lane = root.slice(at + marker.length).split(sep)[0];
	return { lane, name: lane };
}

/**
 * Which checkout this dev server serves. Only the repository's main worktree is
 * Maggie's real writing; any other worktree, or a folder outside git, is a test copy.
 */
export async function detectEditorCopy({ projectRoot, run = git, env = process.env } = {}) {
	const root = await canonical(projectRoot);
	const savesAllowedByFlag = env[ALLOW_COPY_SAVES_ENV] === "1";
	let topLevel;
	let mainRoot;
	try {
		topLevel = await canonical((await run(root, ["rev-parse", "--show-toplevel"])).trim());
		const list = await run(root, ["worktree", "list", "--porcelain"]);
		const first = list.split("\n").find((line) => line.startsWith("worktree "));
		mainRoot = first ? await canonical(first.slice("worktree ".length).trim()) : null;
	} catch {
		// Without a git answer, a .git folder marks the main checkout (linked
		// worktrees have a .git file). A slow git must never stop her real saves.
		const dotGit = await stat(join(root, ".git")).catch(() => null);
		topLevel = dotGit ? root : null;
		mainRoot = dotGit?.isDirectory() ? root : null;
	}
	if (topLevel && mainRoot && topLevel === mainRoot) {
		return { kind: "main", root, lane: null, name: basename(root), savesAllowed: true };
	}
	return { kind: topLevel ? "worktree" : "copy", root: topLevel ?? root, ...copyName(topLevel ?? root),
		savesAllowed: savesAllowedByFlag };
}

/** The writer-facing banner text for a test copy, or null for the main checkout. */
export function copyBannerText(copy) {
	if (!copy || copy.kind === "main") return null;
	return copy.lane ? `Test copy from lane ${copy.lane}. This is not your essay.`
		: `Test copy in ${copy.name}. This is not your essay.`;
}

/** Throws before any content write on a test copy unless the flag allowed it. */
export function assertCopyWritable(copy) {
	if (!copy || copy.kind === "main" || copy.savesAllowed) return;
	throw new EditorServiceError(423, "test_copy_read_only",
		`${copyBannerText(copy)} Saving is off here, so nothing was written. Set ${ALLOW_COPY_SAVES_ENV}=1 to allow it.`);
}
