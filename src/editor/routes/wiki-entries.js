import { getCollection } from "astro:content";
import { assertEditorRequest } from "../server/request-guards.mjs";
import { editorError, editorJson, editorServerConfig } from "../server/runtime.mjs";
import { buildWikiEntries, WIKI_LINK_COLLECTIONS } from "../server/wiki-entries.mjs";

export const prerender = false;

/** Garden entries the `[[` picker can link to, read from Astro's live collections. */
export async function GET({ request }) {
	try {
		await assertEditorRequest(request, editorServerConfig());
		const collections = await Promise.allSettled(WIKI_LINK_COLLECTIONS.map((name) => getCollection(name)));
		const entries = collections.flatMap((result) => result.status === "fulfilled" ? result.value : []);
		return editorJson({ entries: buildWikiEntries(entries) });
	} catch (error) { return editorError(error); }
}
