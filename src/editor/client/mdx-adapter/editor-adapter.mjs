import { headingsPlugin, jsxPlugin, linkDialogPlugin, linkPlugin, listsPlugin, markdownShortcutPlugin, quotePlugin } from "@mdxeditor/editor";
import { createSourceDocument, serializeSourceDocumentWithParse } from "../../source/document.mjs";
import { identityOf, isProtected, semanticFingerprint } from "../../source/source-ledger.mjs";
import { frontmatterPatches } from "../../source/frontmatter.mjs";
import { createRenderedRegionRegistry, sourceRegionKey } from "../../rendering/rendered-regions.mjs";
import { createIdentityAdapter } from "./identity-adapter.mjs";
import { createProtectedPlugin, ProtectedNode } from "./protected-node.mjs";
import { createWritingJsxPlugin, WritingJsxNode } from "./writing-jsx-node.mjs";
import { DropCapTextNode } from "./drop-cap-node.mjs";
import { createWikiLinkPlugin, LiteralWikiTextNode, WikiLinkTextNode } from "./wiki-link-node.mjs";
import { createListTabKeysPlugin } from "./list-tab-keys.mjs";
import { createInlineCodeKeyPlugin } from "./inline-code-key.mjs";
import { createPlainSpaceKeyPlugin } from "./space-key.mjs";
import { LocalLinkDialog } from "./link-dialog.mjs";
import { createKeyboardSelectionSyncPlugin } from "./selection-sync.mjs";
import { createSelectionMenuPlugin } from "./selection-menu.mjs";
import { createQuoteBackspacePlugin } from "./quote-blocks.mjs";
import { createFootnotePlugin } from "./footnotes.mjs";
import { createWikiLinkPickerPlugin } from "./wiki-link-picker.mjs";
import { createAcademicReferencePlugin } from "./academic-reference-plugin.mjs";
import { AcademicReferenceNode } from "./academic-reference-node.mjs";
import { createMarkerActionsPlugin } from "./marker-actions.mjs";

/** One production adapter for the live page and the actual-engine corpus harness. */
export function createEditorAdapter({ source, renderedRoot = null, renderedRegistry = null,
	renderedRegionKeys = null, academicImport = null }) {
	const sourceDocument = createSourceDocument(source);
	const bodyOffset = sourceDocument.body.children[0]?.position?.start?.offset ?? source.length;
	const identity = createIdentityAdapter(sourceDocument, bodyOffset);
	const wiki = createWikiLinkPlugin(sourceDocument, bodyOffset);
	const registry = renderedRegistry ?? (renderedRoot ? createRenderedRegionRegistry(renderedRoot) : null);
	let acknowledgedDocument = sourceDocument;
	let lastRecoveryRegionKeys = null;
	// Numbers saved since mount count too, so a re-added footnote never reuses one.
	const footnotes = createFootnotePlugin({
		sourceText: () => `${sourceDocument.source}\n${acknowledgedDocument.source}`,
	});
	const markerActions = createMarkerActionsPlugin({
		sourceText: () => `${sourceDocument.source}\n${acknowledgedDocument.source}`,
	});
	const original = new Map();
	const baseline = new Map();
	const originalFingerprints = new Map();
	const originalFingerprint = (id) => {
		if (!originalFingerprints.has(id)) originalFingerprints.set(id, semanticFingerprint(original.get(id)));
		return originalFingerprints.get(id);
	};
	function visit(node, fn) {
		fn(node);
		for (const child of node.children ?? []) visit(child, fn);
	}
	visit(sourceDocument.body, (node) => {
		const id = identityOf(node);
		if (id) original.set(id, node);
	});
	function captureBaseline() {
		if (baseline.size) return;
		const exported = identity.exportBody();
		const authoredTopLevelIds = new Set(sourceDocument.body.children
			.filter((node) => node.type !== "mdxjsEsm").map(identityOf));
		if (authoredTopLevelIds.size && !exported.children.some((node) =>
			authoredTopLevelIds.has(identityOf(node)))) {
			throw new Error("Editor baseline is not ready");
		}
		visit(exported, (node) => {
			const id = identityOf(node);
			if (id) baseline.set(id, semanticFingerprint(node));
		});
	}
	function exportBody(onBlocks) {
		if (!baseline.size) throw new Error("Editor baseline is not ready");
		const body = identity.exportBody();
		// Empty blocks hold the caret after Enter or clearing a paragraph. Keep
		// them in Lexical, but omit them from Markdown, including inside slides.
		function omitEmptyParagraphs(node) {
			if (!node.children || isProtected(node)) return;
			node.children = node.children.filter((child) => child.type !== "paragraph"
				|| child.children?.length !== 0);
			for (const child of node.children) omitEmptyParagraphs(child);
		}
		omitEmptyParagraphs(body);
		onBlocks?.(body.children);
		function restoreUnchanged(node) {
			const id = identityOf(node);
			if (id && original.has(id)) {
				const fingerprint = semanticFingerprint(node);
				if (fingerprint === originalFingerprint(id) || baseline.get(id) === fingerprint) {
					return structuredClone(original.get(id));
				}
			}
			if (node.children) node.children = node.children.map(restoreUnchanged);
			return node;
		}
		return restoreUnchanged(body);
	}
	function exportSource(metadataPatch = {}) {
		let editorBlocks;
		const body = exportBody((blocks) => { editorBlocks = blocks.filter((node) => node.type !== "mdxjsEsm"); });
		const { source: bodySource, parsed: bodyParse } = serializeSourceDocumentWithParse(sourceDocument,
			{ body, academicImportSpecifier: academicImport });
		let metadataSource = acknowledgedDocument.source;
		for (const patch of frontmatterPatches(acknowledgedDocument.frontmatter, metadataPatch)
			.sort((a, b) => b.start - a.start)) {
			metadataSource = metadataSource.slice(0, patch.start) + patch.text + metadataSource.slice(patch.end);
		}
		const metadataDocument = metadataSource === acknowledgedDocument.source
			? acknowledgedDocument : createSourceDocument(metadataSource);
		const currentFrontmatterEnd = metadataDocument.frontmatter.region.closingStart + 3;
		const initialFrontmatterEnd = sourceDocument.frontmatter.region.closingStart + 3;
		const candidate = metadataSource.slice(0, currentFrontmatterEnd) + bodySource.slice(initialFrontmatterEnd);
		const recovered = candidate === bodySource ? bodyParse : createSourceDocument(candidate);
		const authoredProtected = [];
		function collectProtected(node) {
			if (isProtected(node)) {
				if (node.type !== "mdxjsEsm") authoredProtected.push(node);
				return;
			}
			for (const child of node.children ?? []) collectProtected(child);
		}
		collectProtected(body);
		const recoveredProtected = [...recovered.ledger.nodes.values()].filter((entry) =>
			entry.protected && entry.type !== "mdxjsEsm");
		if (authoredProtected.length !== recoveredProtected.length) {
			throw new Error("Cannot match protected regions in the recovery source");
		}
		lastRecoveryRegionKeys = Object.fromEntries(recoveredProtected.map((entry, index) => {
			const originalEntry = sourceDocument.ledger.nodes.get(identityOf(authoredProtected[index]));
			if (!originalEntry) throw new Error("Cannot identify a protected recovery region");
			const localKey = sourceRegionKey(originalEntry);
			return [sourceRegionKey(entry), renderedRegionKeys?.[localKey] ?? localKey];
		}));
		showSourceLines(editorBlocks, recovered);
		return candidate;
	}
	function showSourceLines(editorBlocks, document) {
		const sourceBlocks = document.body.children.filter((node) => node.type !== "mdxjsEsm");
		const lines = [];
		if (editorBlocks.length === sourceBlocks.length &&
			editorBlocks.every((block, index) => block.type === sourceBlocks[index].type)) {
			for (const [index, block] of editorBlocks.entries()) {
				const key = block.data?.__editorLexicalKey
					?? identity.owners.get(identityOf(block));
				const line = sourceBlocks[index].position?.start.line;
				if (key && line) lines.push([key, line]);
			}
		}
		identity.showSourceLines(lines);
	}
	return {
		showInitialSourceLines() {
			exportBody((blocks) => showSourceLines(blocks.filter((node) => node.type !== "mdxjsEsm"), sourceDocument));
		},
		sourceDocument,
		registry,
		markdown: source.slice(bodyOffset),
		plugins: [
			headingsPlugin(), listsPlugin(), quotePlugin(), linkPlugin(), linkDialogPlugin({ LinkDialog: LocalLinkDialog }), jsxPlugin(),
			markdownShortcutPlugin(),
			createWritingJsxPlugin(identity.owners, registry?.talkLayouts?.forSource(sourceDocument)),
			createProtectedPlugin(sourceDocument, identity.owners),
			createAcademicReferencePlugin(identity.owners),
			wiki.plugin,
			createListTabKeysPlugin(),
			createInlineCodeKeyPlugin(),
			createPlainSpaceKeyPlugin(),
			createQuoteBackspacePlugin(),
			createKeyboardSelectionSyncPlugin(),
			createSelectionMenuPlugin({ insertFootnote: (options) => footnotes.insert(options) }),
			footnotes.plugin,
			markerActions.plugin,
			createWikiLinkPickerPlugin(),
			identity.plugin,
		],
		additionalLexicalNodes: [WritingJsxNode, ProtectedNode, DropCapTextNode, WikiLinkTextNode, LiteralWikiTextNode,
			AcademicReferenceNode],
		captureBaseline,
		baselineReady: () => baseline.size > 0,
		exportBody,
		exportSource,
		recoveryRegionKeys: () => lastRecoveryRegionKeys,
		wiki: { selectedTarget: wiki.selectedTarget, applyTarget: wiki.applyTarget },
		/** Editor commands other features can call, e.g. "Convert to footnote". */
		footnotes: { insert: footnotes.insert },
		/** TODO drawer actions: resolve, toFootnote, addUrl. */
		markers: markerActions.actions,
		acknowledgeSource(source) { acknowledgedDocument = createSourceDocument(source); },
	};
}
