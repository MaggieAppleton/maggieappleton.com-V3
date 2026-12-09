import { createDocumentIndex } from "./document-index.mjs";
import { createHistoryStore } from "./history-store.mjs";
import { createCheckpointStore } from "./checkpoint-store.mjs";
import { createFileStore } from "./file-store.mjs";
import { assertPermittedSourceChange } from "./validate-document.mjs";
import { assertCopyWritable, detectEditorCopy } from "./editor-copy.mjs";

let servicesPromise;
let copyPromise;

/** Which checkout this server serves; a test copy shows a banner and refuses saves. */
export function getEditorCopy() {
	copyPromise ??= detectEditorCopy({ projectRoot: process.cwd() });
	return copyPromise;
}

export function editorServerConfig() {
	const origin = process.env.LOCAL_WRITING_EDITOR_ORIGIN;
	const token = process.env.LOCAL_WRITING_EDITOR_TOKEN;
	if (!origin || !token) throw new Error("Local writing editor is not running on a loopback dev server");
	return { origin, token };
}

export async function getEditorServices(loadEntries) {
	if (!servicesPromise) {
		if (typeof loadEntries !== "function") throw new TypeError("Editor services need Astro content entries");
		servicesPromise = (async () => {
			const index = createDocumentIndex({ projectRoot: process.cwd(), loadEntries });
			await index.refresh();
			const history = createHistoryStore({ projectRoot: index.projectRoot });
			const copy = await getEditorCopy();
			return { index, history, copy, checkpoints: createCheckpointStore({ index }),
				store: createFileStore({ index, history, validateCandidate: assertPermittedSourceChange,
					assertWritable: () => assertCopyWritable(copy) }) };
		})();
		servicesPromise.catch(() => { servicesPromise = undefined; });
	}
	return servicesPromise;
}

export function editorJson(value, status = 200) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
	});
}

export function editorError(error) {
	const status = Number.isInteger(error?.status) ? error.status : 500;
	const code = typeof error?.code === "string" ? error.code : "editor_error";
	const message = status === 500 ? "The local editor could not complete this request" : error.message;
	return editorJson({ error: { code, message, ...(error?.details ? { details: error.details } : {}) } }, status);
}
