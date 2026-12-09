import { assertEditorRequest, readEditorJson } from "../server/request-guards.mjs";
import { editorError, editorJson, editorServerConfig, getEditorServices } from "../server/runtime.mjs";
import { loadEditorEntries } from "./content-entries.mjs";
import { assertCopyWritable } from "../server/editor-copy.mjs";

export const prerender = false;

/** POST commits the open document's file only, with the writer's message. Never pushes. */
export async function ALL({ request }) {
	try {
		const { origin, token } = editorServerConfig();
		await assertEditorRequest(request, { origin, token, methods: ["POST"] });
		if (request.method !== "POST") {
			return editorJson({ error: { code: "method_not_allowed", message: "Editor method is not allowed" } }, 405);
		}
		const { checkpoints, copy } = await getEditorServices(loadEditorEntries);
		assertCopyWritable(copy);
		const { documentId, message } = await readEditorJson(request, { limit: 16 * 1024 });
		return editorJson(await checkpoints.checkpoint({ documentId, message }));
	} catch (error) { return editorError(error); }
}
