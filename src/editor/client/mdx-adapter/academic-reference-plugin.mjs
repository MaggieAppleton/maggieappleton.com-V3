import * as RadixPopover from "@radix-ui/react-popover";
import {
	addComposerChild$, addExportVisitor$, addImportVisitor$, editorRootElementRef$,
	getSelectionRectangle, readOnly$, realmPlugin, useCellValues,
} from "@mdxeditor/editor";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext.js";
import { $getNodeByKey, $getSelection, $isRangeSelection, $setSelection, COMMAND_PRIORITY_LOW, KEY_DOWN_COMMAND } from "lexical";
import React, { useContext, useEffect, useState } from "react";
import {
	displayFields,
	isEditableAcademicReference,
	mergeAcademicEdit,
} from "../../source/academic-reference.mjs";
import {
	$academicReferenceFromMdast,
	$citationAtCaret,
	$createAcademicReferenceNode,
	$deleteAcademicReference,
	$isAcademicReferenceNode,
	$unwrapAcademicReference,
	academicInspectorFor,
	AcademicReferenceNode,
} from "./academic-reference-node.mjs";
import { AcademicLookupContext, AcademicReferenceForm } from "./academic-reference-form.mjs";

export { AcademicLookupContext };

const h = React.createElement;

/** Selected plain text can become a citation's inline label. */
function $selectionForCitation() {
	const selection = $getSelection();
	if (!$isRangeSelection(selection)) return null;
	const nodes = selection.getNodes();
	if (nodes.some((node) => $isAcademicReferenceNode(node) || node.getType() === "protected-source")) return null;
	for (const node of nodes) {
		for (let parent = node.getParent(); parent; parent = parent.getParent()) {
			if (parent.getType() === "code") return null;
		}
	}
	const text = selection.getTextContent();
	if (text.includes("\n")) return null;
	return { selection: selection.clone(), label: text.trim() };
}

/** Open the inspector to add a citation at the selection; returns false when there is no place for one. */
export function openAcademicReferenceCreator(editor) {
	let opening = null;
	editor.getEditorState().read(() => {
		const found = $selectionForCitation();
		if (!found) return;
		const rect = getSelectionRectangle(editor);
		opening = { mode: "create", selection: found.selection, initial: { label: found.label }, rect };
	});
	if (!opening) return false;
	academicInspectorFor(editor).set(opening);
	return true;
}

function rectFor(editor, state) {
	if (state.mode === "edit") {
		const element = editor.getElementByKey(state.key);
		const box = element?.getBoundingClientRect();
		return box ? { top: box.top, left: box.left, width: box.width, height: box.height } : null;
	}
	return state.rect ?? null;
}

function AcademicReferenceInspector() {
	const [editor] = useLexicalComposerContext();
	const [editorRoot, readOnly] = useCellValues(editorRootElementRef$, readOnly$);
	const lookup = useContext(AcademicLookupContext);
	const store = academicInspectorFor(editor);
	const [state, setState] = useState(store.get());
	const [, setTick] = useState(0);
	const [error, setError] = useState(null);
	useEffect(() => store.subscribe((next) => { setState(next); setError(null); }), [store]);
	useEffect(() => {
		if (!state) return undefined;
		const reposition = () => setTick((value) => value + 1);
		window.addEventListener("resize", reposition);
		window.addEventListener("scroll", reposition, true);
		return () => {
			window.removeEventListener("resize", reposition);
			window.removeEventListener("scroll", reposition, true);
		};
	}, [state]);
	// The node can vanish under an open inspector (undo, a reload from disk).
	useEffect(() => editor.registerUpdateListener(({ editorState }) => {
		const current = store.get();
		if (current?.mode !== "edit") return;
		const exists = editorState.read(() => $isAcademicReferenceNode($getNodeByKey(current.key)));
		if (!exists) store.set(null);
	}), [editor, store]);
	useEffect(() => editor.registerCommand(KEY_DOWN_COMMAND, (event) => {
		// Cmd/Ctrl+Shift+9 — "(" — adds a citation at the caret or selection.
		if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey || event.code !== "Digit9") return false;
		if (readOnly || !editor.isEditable()) return false;
		if (!openAcademicReferenceCreator(editor)) return false;
		event.preventDefault();
		return true;
	}, COMMAND_PRIORITY_LOW), [editor, readOnly]);

	if (!state || readOnly) return null;
	let fields = null;
	if (state.mode === "edit") {
		editor.getEditorState().read(() => {
			const node = $getNodeByKey(state.key);
			if ($isAcademicReferenceNode(node)) fields = node.getFields();
		});
		if (!fields) return null;
	}
	const rect = rectFor(editor, state);
	if (!rect) return null;
	const close = (refocus = true) => {
		store.set(null);
		if (refocus) editor.focus();
	};
	const apply = (fn) => {
		try {
			let done = false;
			editor.update(() => { done = fn(); }, { discrete: true });
			if (done === false) throw new Error("The citation is no longer in the article");
			close();
		} catch (failure) {
			setError(failure?.message ?? "Couldn't update the citation");
		}
	};
	const onSubmit = (submitted) => apply(() => {
		if (state.mode === "edit") {
			const node = $getNodeByKey(state.key);
			if (!$isAcademicReferenceNode(node)) return false;
			node.setFields(mergeAcademicEdit(node.getFields(), submitted));
			node.selectNext(0, 0);
			return true;
		}
		const selection = state.selection.clone();
		$setSelection(selection);
		const node = $createAcademicReferenceNode(submitted);
		selection.insertNodes($citationAtCaret(selection, node));
		node.selectNext(0, 0);
		return true;
	});
	return h(RadixPopover.Root, { open: true },
		h(RadixPopover.Anchor, {
			className: "local-link-anchor",
			style: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
		}),
		h(RadixPopover.Portal, { container: editorRoot?.current },
			h(RadixPopover.Content, {
				className: "academic-inspector",
				"data-testid": "academic-inspector",
				"aria-label": state.mode === "edit" ? "Edit citation" : "Add citation",
				role: "dialog",
				side: "bottom",
				align: "start",
				sideOffset: 8,
				collisionPadding: 12,
				updatePositionStrategy: "always",
				onOpenAutoFocus: (event) => event.preventDefault(),
				onCloseAutoFocus: (event) => event.preventDefault(),
				onEscapeKeyDown: (event) => { event.preventDefault(); close(); },
				onInteractOutside: (event) => {
					// A click on another citation switches the inspector to it.
					if (event.target?.closest?.(".editor-academic-ref")) return;
					close(false);
				},
				key: state.mode === "edit" ? state.key : "create",
			},
			h(AcademicReferenceForm, {
				key: state.mode === "edit" ? state.key : "create",
				mode: state.mode,
				initial: state.mode === "edit" ? displayFields(fields) : state.initial,
				lookup,
				idPrefix: "academic-inspector",
				onSubmit,
				onCancel: () => close(),
				onUnwrap: state.mode === "edit" ? () => apply(() => $unwrapAcademicReference(state.key)) : null,
				onDelete: state.mode === "edit" ? () => apply(() => $deleteAcademicReference(state.key)) : null,
			}),
			error && h("p", { className: "academic-form-error academic-inspector-error", role: "alert" }, error))));
}

/** Editable <AcademicReference> citations: import, export and the inspector. */
export function createAcademicReferencePlugin(owners) {
	return realmPlugin({
		init(realm) {
			realm.pub(addImportVisitor$, {
				priority: 955,
				testNode: isEditableAcademicReference,
				visitNode({ mdastNode, lexicalParent }) {
					const node = $academicReferenceFromMdast(mdastNode);
					const sourceId = mdastNode.data?.__editorId;
					if (sourceId) owners.set(sourceId, node.getKey());
					lexicalParent.append(node);
				},
			});
			realm.pub(addExportVisitor$, {
				priority: 955,
				testLexicalNode: (node) => node instanceof AcademicReferenceNode,
				visitLexicalNode({ lexicalNode, mdastParent, actions }) {
					const mdastNode = lexicalNode.exportMdast();
					const sourceId = lexicalNode.getSourceId();
					mdastNode.data = { ...mdastNode.data, __editorLexicalKey: lexicalNode.getKey(),
						...(sourceId ? { __editorId: sourceId } : {}) };
					actions.appendToParent(mdastParent, mdastNode);
				},
			});
			realm.pub(addComposerChild$, () => h(AcademicReferenceInspector));
		},
	})();
}
