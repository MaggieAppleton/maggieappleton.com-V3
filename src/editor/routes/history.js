import { assertEditorRequest, readEditorJson } from "../server/request-guards.mjs";
import { editorError, editorJson, editorServerConfig, getEditorServices } from "../server/runtime.mjs";
import { loadEditorEntries } from "./content-entries.mjs";
import { keepOnScreenText } from "../server/history-store.mjs";

export const prerender = false;

/**
 * GET lists a document's versions (or one version's source). POST restores one,
 * or with `action: "keep"` stores the editor's on-screen text before the page
 * replaces it. Keeping writes only to history, so test copies may do it too.
 */
export async function ALL({ request }) {
	try {
		const { origin, token } = editorServerConfig();
		await assertEditorRequest(request, { origin, token, methods: ["POST"] });
		const { index, history, store } = await getEditorServices(loadEditorEntries);
		if (request.method === "GET") {
			const params = new URL(request.url).searchParams;
			const documentId = params.get("documentId");
			await index.resolve(documentId);
			const snapshotId = params.get("snapshotId");
			if (snapshotId) return editorJson(await history.read(documentId, snapshotId));
			return editorJson({ documentId, snapshots: await history.list(documentId) });
		}
		if (request.method === "POST") {
			const body = await readEditorJson(request);
			if (body?.action !== "keep") return editorJson(await store.restoreSnapshot(body));
			return editorJson(await keepOnScreenText({ index, history, documentId: body.documentId,
				source: body.source, reason: body.reason }));
		}
		return editorJson({ error: { code: "method_not_allowed", message: "Editor method is not allowed" } }, 405);
	} catch (error) { return editorError(error); }
}
