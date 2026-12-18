import * as RadixPopover from "@radix-ui/react-popover";
import {
	activeEditor$, cancelLinkEdit$, contentEditableWrapperElement$, editorRootElementRef$,
	linkDialogState$, onClickLinkCallback$, onWindowChange$, removeLink$,
	showLinkTitleField$, switchFromPreviewToLinkEdit$, updateLink$,
	useCellValues, usePublisher, useTranslation,
} from "@mdxeditor/editor";
import { $isLinkNode } from "@lexical/link";
import { $getNodeByKey, $isTextNode } from "lexical";
import { ArrowSquareOut, Check, Copy, LinkBreak, LinkSimple, PencilSimple } from "@phosphor-icons/react";
import React, { useEffect, useRef, useState } from "react";

import { isEmptyLinkUrl } from "../../source/writing-markers.mjs";
import { Button, ButtonGroup } from "./link-menu-controls.mjs";

const h = React.createElement;

function LinkEditForm({ state, showLinkTitleField, onSubmit, onCancel, t }) {
	// Filling in a `[text]()` placeholder; a brand-new link keeps the plain "Save".
	const adding = Boolean(state.linkNodeKey) && isEmptyLinkUrl(state.initialUrl);
	const [url, setUrl] = useState(state.url);
	const [text, setText] = useState(state.text);
	const [title, setTitle] = useState(state.title);
	const field = (id, label, value, setValue, props = {}) => h("div", { className: "local-link-field" },
		h("label", { htmlFor: id }, label),
		h("input", { id, name: id, value, onChange: (event) => setValue(event.target.value), ...props }));
	return h("form", {
		className: "local-link-form",
		onSubmit: (event) => {
			event.preventDefault();
			event.stopPropagation();
			onSubmit({ url, text, title });
		},
		onReset: (event) => {
			event.preventDefault();
			event.stopPropagation();
			onCancel();
		},
		onKeyDown: (event) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				onCancel();
			}
		},
	},
	field("local-link-url", t("createLink.url", "URL"), url, setUrl, {
		type: "text", inputMode: "url", autoFocus: true,
		placeholder: t("createLink.urlPlaceholder", "Paste a URL"),
		"data-editor-dialog": true,
		onFocus: (event) => event.target.select(),
	}),
	state.withAnchorText && field("local-link-text", t("createLink.text", "Anchor text"), text, setText),
	showLinkTitleField && field("local-link-title", t("createLink.title", "Link title"), title, setTitle),
	h("div", { className: "local-link-form-actions" },
		h(Button, { type: "reset", variant: "ghost", size: "sm" }, t("dialogControls.cancel", "Cancel")),
		h(Button, { type: "submit", variant: "default", size: "sm" },
			adding ? "Add link" : t("dialogControls.save", "Save"))));
}

function LinkPreview({ state, onClickLink, edit, remove, t }) {
	const [copied, setCopied] = useState(false);
	const copyTimer = useRef(null);
	useEffect(() => () => clearTimeout(copyTimer.current), []);
	const external = state.url.startsWith("http");
	const openLabel = external
		? t("linkPreview.open", `Open {{url}} in new window`, { url: state.url })
		: state.url;
	const retainSelection = (event) => event.preventDefault();
	const unlink = h(Button, {
		variant: "ghost", size: "icon", title: t("linkPreview.remove", "Remove link"),
		"aria-label": t("linkPreview.remove", "Remove link"),
		onMouseDown: retainSelection, onClick: remove,
	}, h(LinkBreak, { size: 17, "aria-hidden": true }));
	if (isEmptyLinkUrl(state.url)) {
		return h("div", { className: "local-link-preview local-link-preview--empty" },
			h("span", { className: "local-link-preview-missing", "data-testid": "link-dialog-empty" }, "No URL yet"),
			h(ButtonGroup, { "aria-label": "Link actions" },
				h(Button, { variant: "default", size: "sm", className: "local-link-add-url",
					onMouseDown: retainSelection, onClick: edit },
				h(LinkSimple, { size: 15, weight: "bold", "aria-hidden": true }), "Add URL"),
				unlink));
	}
	async function copy() {
		try {
			await navigator.clipboard.writeText(state.url);
			setCopied(true);
			clearTimeout(copyTimer.current);
			copyTimer.current = setTimeout(() => setCopied(false), 1000);
		} catch {
			setCopied(false);
		}
	}
	return h("div", { className: "local-link-preview" },
		h("a", {
			className: "local-link-preview-url",
			"data-testid": "link-dialog-preview",
			href: state.href ?? "about:blank",
			...(external ? { target: "_blank", rel: "noreferrer" } : {}),
			title: openLabel,
			"aria-label": openLabel,
			onClick: (event) => {
				if (onClickLink !== null) {
					event.preventDefault();
					onClickLink(state.url);
				}
			},
		}, h("span", { className: "local-link-preview-text" }, state.url),
		external && h(ArrowSquareOut, { size: 16, weight: "bold", "aria-hidden": true })),
		h(ButtonGroup, { "aria-label": "Link actions" },
			h(Button, {
				variant: "ghost", size: "icon", title: "Edit link URL and text",
				"aria-label": t("linkPreview.edit", "Edit link URL"),
				onMouseDown: retainSelection, onClick: edit,
			}, h(PencilSimple, { size: 17, "aria-hidden": true })),
			h(Button, {
				variant: "ghost", size: "icon", title: t("linkPreview.copyToClipboard", "Copy to clipboard"),
				"aria-label": t("linkPreview.copyToClipboard", "Copy to clipboard"),
				onMouseDown: retainSelection, onClick: copy,
			}, h(copied ? Check : Copy, { size: 17, "aria-hidden": true })),
			unlink),
		h("span", { className: "editor-dock-sr-only", role: "status" },
			copied ? t("linkPreview.copied", "Copied!") : ""));
}

/**
 * Save an edit to a known link node by key. MDXEditor's own update follows the
 * editor's tracked selection, which a drawer or click may have moved; a key
 * can't drift. Returns false when the node is gone.
 */
function applyToLink(editor, key, { url, text, title }, withAnchorText) {
	let applied = false;
	editor?.update(() => {
		const node = $getNodeByKey(key);
		if (!$isLinkNode(node)) return;
		node.setURL(url);
		node.setTitle(title || null);
		const first = node.getFirstChild();
		if (withAnchorText && text && $isTextNode(first) && node.getChildrenSize() === 1
			&& first.getTextContent() !== text) first.setTextContent(text);
		node.selectEnd();
		applied = true;
	}, { discrete: true });
	return applied;
}

/** Render MDXEditor's link state without replacing its link mutation signals. */
export function LocalLinkDialog() {
	const [editorRoot, wrapper, editor, state, onClickLink, showLinkTitleField] = useCellValues(
		editorRootElementRef$, contentEditableWrapperElement$, activeEditor$,
		linkDialogState$, onClickLinkCallback$, showLinkTitleField$);
	const publishWindowChange = usePublisher(onWindowChange$);
	const publishState = usePublisher(linkDialogState$);
	const updateLink = usePublisher(updateLink$);
	const cancelEdit = usePublisher(cancelLinkEdit$);
	const edit = usePublisher(switchFromPreviewToLinkEdit$);
	const remove = usePublisher(removeLink$);
	const t = useTranslation();
	const stateRef = useRef(state);
	stateRef.current = state;
	// Set when the writer clicks an empty link, so its preview opens straight into URL entry.
	const editOnPreview = useRef(false);

	useEffect(() => {
		const scrollContainer = wrapper?.closest(".mdxeditor-root-contenteditable");
		const update = () => {
			const current = stateRef.current;
			// Re-deriving from the selection would drop an open form back to the preview,
			// so an edit only follows its link on screen.
			if (current.type === "edit") {
				const element = current.linkNodeKey ? editor?.getElementByKey(current.linkNodeKey) : null;
				const box = element?.getBoundingClientRect();
				if (box) publishState({ ...current, rectangle: { top: box.top, left: box.left, width: box.width, height: box.height } });
				return;
			}
			// A dismissed preview stays closed while the page scrolls under the caret.
			if (current.type === "preview") reopen();
		};
		const reopen = () => editor?.getEditorState().read(() => publishWindowChange(true));
		const linkAt = (event) => event.target.closest?.("a")?.closest('[contenteditable="true"]')
			? event.target.closest("a") : null;
		const notePress = (event) => {
			const link = linkAt(event);
			editOnPreview.current = Boolean(link && event.button === 0 && isEmptyLinkUrl(link.getAttribute("href")));
		};
		// The preview follows selection changes, so clicking a link whose preview was
		// just dismissed (the caret is already there) would otherwise leave it closed.
		const reopenOnLinkClick = (event) => {
			if (!linkAt(event)) return;
			if (stateRef.current.type !== "edit") reopen();
		};
		window.addEventListener("resize", update);
		window.addEventListener("scroll", update);
		scrollContainer?.addEventListener("scroll", update);
		wrapper?.addEventListener("pointerdown", notePress, true);
		wrapper?.addEventListener("click", reopenOnLinkClick);
		return () => {
			window.removeEventListener("resize", update);
			window.removeEventListener("scroll", update);
			scrollContainer?.removeEventListener("scroll", update);
			wrapper?.removeEventListener("pointerdown", notePress, true);
			wrapper?.removeEventListener("click", reopenOnLinkClick);
		};
	}, [editor, wrapper, publishWindowChange, publishState]);

	useEffect(() => {
		if (state.type !== "preview" || !editOnPreview.current) return;
		editOnPreview.current = false;
		if (isEmptyLinkUrl(state.url)) edit();
	}, [state, edit]);

	if (state.type === "inactive") return null;
	const rect = state.rectangle;
	const empty = state.type === "preview" && isEmptyLinkUrl(state.url);
	return h(RadixPopover.Root, { open: true },
		h(RadixPopover.Anchor, {
			className: "local-link-anchor",
			"data-visible": state.type === "edit",
			style: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
		}),
		h(RadixPopover.Portal, { container: editorRoot?.current },
			h(RadixPopover.Content, {
				className: "local-link-dialog",
				"data-mode": state.type,
				"data-empty": empty || undefined,
				sideOffset: 6,
				collisionPadding: 12,
				updatePositionStrategy: "always",
				onOpenAutoFocus: (event) => event.preventDefault(),
				onCloseAutoFocus: (event) => event.preventDefault(),
				onEscapeKeyDown: (event) => {
					event.preventDefault();
					if (state.type === "edit") cancelEdit();
					else publishState({ type: "inactive" });
				},
				onInteractOutside: () => publishState({ type: "inactive" }),
				key: state.linkNodeKey,
			},
			state.type === "edit"
				? h(LinkEditForm, { key: `${state.linkNodeKey}:${state.initialUrl}`,
					state, showLinkTitleField, onSubmit: (payload) => {
						const url = (payload.url ?? "").trim();
						const fields = { url, text: (payload.text ?? "").trim(), title: (payload.title ?? "").trim() };
						if (url && state.linkNodeKey && applyToLink(editor, state.linkNodeKey, fields, state.withAnchorText)) {
							publishState({ type: "preview", linkNodeKey: state.linkNodeKey, rectangle: state.rectangle,
								title: fields.title, url, href: url });
						} else updateLink(payload);
						editor?.focus();
					}, onCancel: cancelEdit, t })
				: h(LinkPreview, { state, onClickLink, edit, remove: () => {
					remove();
					editor?.focus();
				}, t }))));
}
