import { $createRangeSelection, $createTextNode, $getNodeByKey, $getRoot, $isTextNode, $setSelection } from "lexical";
import { validateAcademicFields } from "../../source/academic-reference.mjs";
import { citationClaimFor, markerPattern } from "../../source/writing-markers.mjs";
import { $createAcademicReferenceNode } from "../../client/mdx-adapter/academic-reference-node.mjs";
import { $toggleLink } from "@lexical/link";
import { createAnnotationStore } from "./annotation-store.mjs";
import { validateClichePhrase } from "./check-phrase.mjs";
import { buildSentenceSnapshot, createSentenceModel } from "./sentence-model.mjs";
import { createAssistScheduler } from "./scheduler.mjs";
import { createHighlightOverlay } from "./overlay/highlights.mjs";
import { createRoleGradientOverlay, isMixedRole, withoutIntroDropCap } from "./overlay/role-gradients.mjs";
import { createMarkerOverlay } from "./overlay/markers.mjs";
import { annotationAtPoint, createHighlightHitTest } from "./overlay/hit-test.mjs";
import { getClientTool, getClientTools } from "./tools/index.mjs";

function plainTextSelection(selection) {
	const nodes = selection.getNodes();
	return nodes.length > 0 && nodes.every((node) => {
		if (!$isTextNode(node) || node.getType() !== "text" || node.hasFormat("code")) return false;
		for (let parent = node.getParent(); parent; parent = parent.getParent()) {
			if (parent.getType() === "link") return false;
		}
		return true;
	});
}

function markerFor(annotation, snapshot) {
	const match = sentenceFor(snapshot, annotation.target?.sentenceId);
	const targetText = annotation.target?.type === "span" && match
		? match.sentence.text.slice(annotation.target.start, annotation.target.end)
		: match?.sentence.text ?? snapshot.blocks.find((block) => block.id === annotation.target?.blockId)
			?.sentences.map((sentence) => sentence.text).join(" ") ?? "";
	return getClientTool(annotation.tool)?.markerPresenter?.(annotation, { targetText }) ?? null;
}

function sentenceFor(snapshot, id) {
	for (const block of snapshot.blocks) {
		const sentence = block.sentences.find((item) => item.id === id);
		if (sentence) return { sentence, block };
	}
	return null;
}

const CHECK_IDS = ["citation", "hedging", "objection", "cliche"];

function activeChecks(settings) {
	return CHECK_IDS.filter((id) => settings?.[id]);
}

function httpUrl(value) {
	if (typeof value !== "string" || value !== value.trim()) return null;
	try {
		const url = new URL(value);
		return ["http:", "https:"].includes(url.protocol) && url.hostname
			&& !url.username && !url.password ? url.href : null;
	} catch { return null; }
}

function pointAt(pieces, offset, end = false) {
	let position = 0;
	for (let index = 0; index < pieces.length; index++) {
		const piece = pieces[index];
		const next = position + piece.text.length;
		if (offset < next || (end && offset === next) || index === pieces.length - 1) {
			return { key: piece.key, offset: Math.max(0, Math.min(piece.text.length, offset - position)) };
		}
		position = next;
	}
	return null;
}

function pointsForSentenceSpan(snapshot, sentenceId, start, end) {
	const location = snapshot.blocks._locations?.get(sentenceId);
	if (!location || end > location.end - location.start) return null;
	const first = pointAt(location.pieces, location.start + start);
	const last = pointAt(location.pieces, location.start + end, true);
	return first && last ? { start: first, end: last } : null;
}

export function plainParagraphSelection(block, model) {
	if (block?.kind !== "paragraph" || !block.sentences.length) return null;
	const point = model.pointsForSpan(block.sentences[0].id)?.start;
	let paragraph = point ? $getNodeByKey(point.key) : null;
	while (paragraph && paragraph.getType() !== "paragraph") paragraph = paragraph.getParent();
	if (!paragraph) return null;
	const children = paragraph.getChildren();
	if (!children.length || !children.every((child) => $isTextNode(child)
		&& child.getType() === "text" && !child.hasFormat("code"))) return null;
	const selection = $createRangeSelection();
	selection.anchor.set(children[0].getKey(), 0, "text");
	selection.focus.set(children.at(-1).getKey(), children.at(-1).getTextContentSize(), "text");
	return plainTextSelection(selection) ? selection : null;
}

/** Keep the analysis, sidecar and visual overlays outside Lexical's document. */
export function createAssistController({ editor, wrapper, transport, documentId, pathname, title, config,
	enabledTools = {}, dismissals = [], onHover = () => {}, onPin = () => {} }) {
	const model = createSentenceModel(editor);
	let destroyed = false;
	let enabledChecks = activeChecks(enabledTools.checks);
	let jumpTimer;
	let jumpFrame;
	const store = createAnnotationStore({ dismissals,
		onDismiss(dismissal) { void transport.setDismissal("add", dismissal); } });
	const rangeForAnnotation = (annotation) => {
		const target = annotation.target;
		if (target?.type === "span") return model.rangeForSpan(target.sentenceId, target.start, target.end);
		if (target?.type === "sentence") return model.rangeFor(target.sentenceId);
		if (target?.type === "block") {
			const block = model.getSnapshot().blocks.find((item) => item.id === target.blockId);
			return block?.sentences[0] ? model.rangeFor(block.sentences[0].id) : null;
		}
		return null;
	};
	const roleMinShown = config.tools.roles?.thresholds?.minShown ?? 0.10;
	const roleVisualRange = (annotation) => withoutIntroDropCap(rangeForAnnotation(annotation));
	const highlights = createHighlightOverlay({
		rangeForAnnotation: (annotation) => annotation.tool === "roles" ? roleVisualRange(annotation) : rangeForAnnotation(annotation),
		classNameFor: (annotation) => annotation.tool === "debug" ? null
			: annotation.tool === "roles" ? isMixedRole(annotation, roleMinShown) ? "wa-role-gradient" : `wa-role-${annotation.kind}`
				: annotation.tool === "links" ? "wa-link"
				: `wa-${annotation.tool}-${annotation.kind}` });
	const root = editor.getRootElement();
	// Nothing Assist draws moves while the writer types; the model refreshes it all once they pause.
	const deferWhile = () => model.isSettling();
	const roleGradients = createRoleGradientOverlay({ wrapper, root, rangeForAnnotation: roleVisualRange,
		minShown: roleMinShown, deferWhile });
	const markers = createMarkerOverlay({ wrapper, deferWhile,
		rangeForAnnotation: (annotation) => annotation.tool === "checks" && annotation.kind === "cliche"
			&& annotation.target?.type === "span" ? model.rangeFor(annotation.target.sentenceId) : rangeForAnnotation(annotation),
		marginLeftForAnnotation: (annotation) => {
			const block = model.getSnapshot().blocks.find((item) => item.id === annotation.target?.blockId
				|| item.sentences.some((sentence) => sentence.id === annotation.target?.sentenceId));
			return block?.sentences[0] ? model.rangeFor(block.sentences[0].id)?.getClientRects?.()[0]?.left : null;
		},
		markerFor: (annotation) => markerFor(annotation, model.getSnapshot()),
		onActivate(annotation, button) {
			onHover(null);
			onPin({ annotation, trigger: button, anchorRect: button.getBoundingClientRect(),
				anchorRectFor: () => currentAnchorRect(annotation.id) });
		} });
	function currentAnchorRect(id) {
		const marker = markers.getButton(id);
		if (marker?.isConnected) return marker.getBoundingClientRect();
		const annotation = store.getAnnotations().find((item) => item.id === id);
		return annotation ? rangeForAnnotation(annotation)?.getBoundingClientRect() ?? null : null;
	}
	const hitTest = createHighlightHitTest({ root, rangeForAnnotation,
		onChange(annotation) {
			onHover(annotation ? { annotation, anchorRect: rangeForAnnotation(annotation)?.getBoundingClientRect(), active: true } : null);
		} });
	const markerOver = (event) => {
		const button = event.target.closest?.(".writing-assist-marker");
		if (!button || !markers.element.contains(button)) return;
		const annotation = store.getAnnotations().find((item) => item.id === button.dataset.annotationId);
		if (annotation) onHover({ annotation, anchorRect: button.getBoundingClientRect(), active: true });
	};
	const markerOut = (event) => {
		const button = event.target.closest?.(".writing-assist-marker");
		if (button && !button.contains(event.relatedTarget)) onHover(null);
	};
	// Popovers open only from margin markers. Pressing in the prose is for editing, so it closes
	// any open annotation popover and leaves the caret placement to the browser.
	const textPointerDown = () => onPin(null);
	markers.element.addEventListener("pointerover", markerOver);
	markers.element.addEventListener("pointerout", markerOut);
	root.addEventListener("pointerdown", textPointerDown);
	const unsubscribeStore = store.subscribe((annotations) => {
		highlights.update(annotations);
		roleGradients.update(annotations);
		markers.update(annotations);
		// Prose hover stays light: the passive role card, and links (which have no margin marker).
		// Marker tools show their hover card from the margin icon only.
		hitTest.update(annotations.filter((item) => item.tool === "links")
			.concat(annotations.filter((item) => item.tool === "roles")));
	});
	const scheduler = createAssistScheduler({ documentId, pathname, title, timing: config.timing,
		tools: getClientTools().filter(({ id }) => config.tools[id]).map(({ id, level }) => ({
			id, level, enabled: id === "checks" ? enabledChecks.length > 0
				: Boolean(config.tools[id].enabled && enabledTools[id]),
		})),
		judge: (request, options) => transport.judge(request.tools.includes("checks")
			? { ...request, enabledChecks: [...enabledChecks] } : request, options),
		// A result that lands mid-sentence waits for the pause rather than redrawing under the caret.
		onAnnotations: (annotations, meta) => model.whenSettled(() => {
			if (!destroyed && meta.tools.length) store.applyResult(annotations, meta);
		}),
		onClear: (toolId) => store.clearTool(toolId),
	});
	const unsubscribeModel = model.subscribe((snapshot) => {
		store.setModel(snapshot);
		markers.refresh();
		highlights.update(store.getAnnotations());
		roleGradients.refresh();
		scheduler.update(snapshot);
	});
	const initial = model.getSnapshot();
	store.setModel(initial);
	scheduler.start(initial);
	function textSelectionPoints(target) {
		const startId = target.startSentenceId ?? target.sentenceId;
		const endId = target.endSentenceId ?? startId;
		const startOffset = target.startOffset ?? target.start;
		const endOffset = target.endOffset ?? target.end;
		const first = model.pointsForSpan(startId, startOffset, startOffset)?.start;
		const last = model.pointsForSpan(endId, endOffset, endOffset)?.end;
		return first && last ? { start: first, end: last } : null;
	}
	function currentSelectionText(target) {
		const startId = target.startSentenceId ?? target.sentenceId;
		const endId = target.endSentenceId ?? startId;
		const first = model.rangeForSpan(startId, target.startOffset ?? target.start,
			target.startOffset ?? target.start);
		const last = model.rangeForSpan(endId, target.endOffset ?? target.end,
			target.endOffset ?? target.end);
		if (!first || !last) return null;
		const range = first.cloneRange();
		range.setEnd(last.endContainer, last.endOffset);
		return range.toString();
	}
	function currentCitation(snapshot, annotation, claim) {
		// A `[citation: …]` marker from the TODO drawer is not a judged annotation, so it isn't in the store.
		const current = store.getAnnotations().find((item) => item.id === annotation?.id)
			?? (annotation?.marker ? annotation : null);
		const sentenceId = current?.target?.sentenceId;
		if (current?.kind !== "citation" || !["sentence", "span"].includes(current.target?.type)
			|| !sentenceId || !Number.isInteger(claim?.start) || !Number.isInteger(claim?.end)
			|| claim.start < 0 || claim.end <= claim.start || typeof claim.text !== "string" || !claim.text
			|| typeof claim.sentence !== "string") return null;
		const sentence = sentenceFor(snapshot, sentenceId)?.sentence;
		if (!sentence || current.unitHash !== sentence.hash || claim.sentence !== sentence.text
			|| claim.end > sentence.text.length || sentence.text.slice(claim.start, claim.end) !== claim.text) return null;
		const points = pointsForSentenceSpan(snapshot, sentenceId, claim.start, claim.end);
		return points ? { current, sentence, points } : null;
	}

	function markerRect(sentenceId, text) {
		const sentence = sentenceFor(model.getSnapshot(), sentenceId)?.sentence;
		const start = sentence?.text.indexOf(text) ?? -1;
		return start === -1 ? null : model.rangeForSpan(sentenceId, start, start + text.length)?.getBoundingClientRect() ?? null;
	}

	return {
		model, store,
		anchorRectFor: currentAnchorRect,
		/**
		 * A citation check for a `[citation: question]` marker scanned from the source:
		 * the sentence holding it, and the claim beside it. Scrolls it into view.
		 * Returns `{ annotation, claim, sentence, anchorRect, anchorRectFor }` or null.
		 */
		citationMarkerTarget(item) {
			const matches = [];
			for (const block of model.getSnapshot().blocks) {
				for (const sentence of block.sentences) {
					for (const match of sentence.text.matchAll(markerPattern(item))) matches.push({ sentence, match });
				}
			}
			const found = matches[item.occurrence] ?? matches[0];
			if (!found) return null;
			const { sentence, match } = found;
			const close = sentence.text.indexOf("]", match.index);
			const end = close === -1 ? sentence.text.length : close + 1;
			const span = citationClaimFor(sentence.text, match.index, end);
			if (!span) return null;
			const question = (item.text ?? "").trim();
			const claim = { ...span,
				sourceType: (question ? `Source answering: ${question}` : "Source for this claim").slice(0, 100),
				query: (question ? `${span.text}. Question: ${question}` : span.text).slice(0, 500),
				question };
			const markerText = sentence.text.slice(match.index, end);
			const range = model.rangeForSpan(sentence.id, match.index, end);
			const element = range?.startContainer?.nodeType === 3 ? range.startContainer.parentElement : range?.startContainer;
			element?.scrollIntoView?.({ block: "center", behavior: "auto" });
			const annotation = { id: `marker:citation:${item.anchor}:${item.occurrence}`, tool: "checks", kind: "citation",
				marker: true, unitHash: sentence.hash, target: { type: "sentence", sentenceId: sentence.id },
				data: { reason: question ? `Your note asks: ${question}` : "You marked this claim for a citation." } };
			return { annotation, claim, sentence: sentence.text,
				anchorRect: range?.getBoundingClientRect() ?? null,
				anchorRectFor: () => markerRect(sentence.id, markerText) };
		},
		getRoleAtSelection() {
			const selection = root.ownerDocument.getSelection();
			if (!selection?.anchorNode || !selection.focusNode
				|| !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
			return annotationAtPoint(store.getAnnotations().filter((item) => item.tool === "roles"),
				rangeForAnnotation, selection.focusNode, selection.focusOffset);
		},
		setToolEnabled: (id, enabled) => scheduler.setToolEnabled(id, enabled),
		setChecksEnabled(settings) {
			const next = activeChecks(settings);
			if (next.join("|") === enabledChecks.join("|")) return;
			enabledChecks = next;
			scheduler.setToolEnabled("checks", false);
			if (next.length) scheduler.setToolEnabled("checks", true);
		},
		getSentence: (id) => sentenceFor(model.getSnapshot(), id),
		getAnnotation: (id) => store.getAnnotations().find((item) => item.id === id) ?? null,
		setClichePhrase(annotation, phrase) {
			const current = store.getAnnotations().find((item) => item.id === annotation.id);
			if (current?.tool !== "checks" || current.kind !== "cliche"
				|| !["sentence", "span"].includes(current.target?.type)) return false;
			const sentence = sentenceFor(model.getSnapshot(), current.target.sentenceId)?.sentence;
			const span = validateClichePhrase(sentence?.text, phrase);
			if (!span) return false;
			if (current.target.type === "span" && current.target.start === span.start && current.target.end === span.end) return true;
			return store.updateTarget(current.id,
				{ type: "span", sentenceId: current.target.sentenceId, ...span });
		},
		dismiss(annotation) { store.dismiss(annotation); },
		dismissRepetition(annotation) {
			for (const member of annotation.data?.members ?? []) {
				const match = sentenceFor(model.getSnapshot(), member);
				if (match) store.dismiss({ tool: "repetition", kind: "repeat", unitHash: match.sentence.hash });
			}
		},
		apply(annotation, value) {
			const current = store.getAnnotations().find((item) => item.id === annotation.id);
			const target = current?.target;
			if (!target || target.type === "block") return;
			if (current.tool === "checks" && current.kind === "cliche" && target.type !== "span") return;
			const points = model.pointsForSpan(target.sentenceId, target.start, target.end);
			if (!points) return;
			editor.update(() => {
				const selection = $createRangeSelection();
				selection.anchor.set(points.start.key, points.start.offset, "text");
				selection.focus.set(points.end.key, points.end.offset, "text");
				if (!plainTextSelection(selection)) return;
				$setSelection(selection);
				selection.insertText(value);
			});
		},
		link(annotation, pathname) {
			if (annotation.tool !== "links" || !annotation.data?.targets?.some((target) => target.pathname === pathname)
				|| !store.getAnnotations().some((item) => item.id === annotation.id) || !this.canApply(annotation)) return false;
			const { sentenceId, start, end } = annotation.target;
			const points = model.pointsForSpan(sentenceId, start, end);
			if (!points) return false;
			editor.update(() => {
				const selection = $createRangeSelection();
				selection.anchor.set(points.start.key, points.start.offset, "text");
				selection.focus.set(points.end.key, points.end.offset, "text");
				if (!plainTextSelection(selection)) return;
				$setSelection(selection);
				$toggleLink(pathname);
			});
			return true;
		},
		insertCitation(annotation, claim, url) {
			const destination = httpUrl(url);
			if (!destination) return false;
			const initial = currentCitation(model.getSnapshot(), annotation, claim);
			if (!initial || currentSelectionText({ sentenceId: initial.current.target.sentenceId,
				start: claim.start, end: claim.end }) !== claim.text) return false;
			let inserted = false;
			editor.update(() => {
				const before = currentCitation(buildSentenceSnapshot($getRoot()), annotation, claim);
				if (!before) return;
				const selection = $createRangeSelection();
				selection.anchor.set(before.points.start.key, before.points.start.offset, "text");
				selection.focus.set(before.points.end.key, before.points.end.offset, "text");
				if (!plainTextSelection(selection) || selection.getTextContent() !== claim.text) return;
				$setSelection(selection);
				const latest = currentCitation(buildSentenceSnapshot($getRoot()), annotation, claim);
				if (!latest || !plainTextSelection(selection) || selection.getTextContent() !== claim.text
					|| selection.anchor.key !== latest.points.start.key || selection.anchor.offset !== latest.points.start.offset
					|| selection.focus.key !== latest.points.end.key || selection.focus.offset !== latest.points.end.offset
					|| httpUrl(url) !== destination) return;
				$toggleLink(destination);
				inserted = true;
			}, { discrete: true });
			return inserted;
		},
		/** Cite the claim with " (<AcademicReference>Author, Year</AcademicReference>)" just after it. */
		insertAcademicReference(annotation, claim, fields) {
			if (!fields || Object.keys(validateAcademicFields(fields)).length) return false;
			const initial = currentCitation(model.getSnapshot(), annotation, claim);
			if (!initial || currentSelectionText({ sentenceId: initial.current.target.sentenceId,
				start: claim.start, end: claim.end }) !== claim.text) return false;
			let inserted = false;
			editor.update(() => {
				const latest = currentCitation(buildSentenceSnapshot($getRoot()), annotation, claim);
				if (!latest) return;
				const span = $createRangeSelection();
				span.anchor.set(latest.points.start.key, latest.points.start.offset, "text");
				span.focus.set(latest.points.end.key, latest.points.end.offset, "text");
				if (!plainTextSelection(span) || span.getTextContent() !== claim.text) return;
				const caret = $createRangeSelection();
				caret.anchor.set(latest.points.end.key, latest.points.end.offset, "text");
				caret.focus.set(latest.points.end.key, latest.points.end.offset, "text");
				$setSelection(caret);
				const citation = $createAcademicReferenceNode({
					label: fields.label, title: fields.title, href: fields.href,
					year: fields.year, authors: fields.authors, abstract: fields.abstract ?? "",
				});
				caret.insertNodes([$createTextNode(" ("), citation, $createTextNode(")")]);
				inserted = true;
			}, { discrete: true });
			return inserted;
		},
		canApply(annotation) {
			const current = store.getAnnotations().find((item) => item.id === annotation.id);
			const target = current?.target;
			if (!target || target.type === "block") return false;
			if (current.tool === "checks" && current.kind === "cliche" && target.type !== "span") return false;
			const points = model.pointsForSpan(target.sentenceId, target.start, target.end);
			if (!points) return false;
			let allowed = false;
			editor.getEditorState().read(() => {
				const selection = $createRangeSelection();
				selection.anchor.set(points.start.key, points.start.offset, "text");
				selection.focus.set(points.end.key, points.end.offset, "text");
				allowed = plainTextSelection(selection);
			});
			return allowed;
		},
		/** Apply an explicit, current sentence span for an on-demand assist tool. */
		applyTextSelection(target, value) {
			if (currentSelectionText(target) !== target.text) return false;
			const points = textSelectionPoints(target);
			if (!points || !value) return false;
			let applied = false;
			editor.update(() => {
				const selection = $createRangeSelection();
				selection.anchor.set(points.start.key, points.start.offset, "text");
				selection.focus.set(points.end.key, points.end.offset, "text");
				if (!plainTextSelection(selection)) return;
				$setSelection(selection);
				selection.insertText(value);
				applied = true;
			});
			return applied;
		},
		canApplyTextSelection(target) {
			if (currentSelectionText(target) !== target.text) return false;
			const points = textSelectionPoints(target);
			if (!points) return false;
			let allowed = false;
			editor.getEditorState().read(() => {
				const selection = $createRangeSelection();
				selection.anchor.set(points.start.key, points.start.offset, "text");
				selection.focus.set(points.end.key, points.end.offset, "text");
				allowed = plainTextSelection(selection);
			});
			return allowed;
		},
		canApplyBlock(annotation) {
			const current = store.getAnnotations().find((item) => item.id === annotation.id);
			if (current?.target?.type !== "block") return false;
			const block = model.getSnapshot().blocks.find((item) => item.id === current.target.blockId);
			let allowed = false;
			editor.getEditorState().read(() => { allowed = Boolean(plainParagraphSelection(block, model)); });
			return allowed;
		},
		applyBlock(annotation, value) {
			const current = store.getAnnotations().find((item) => item.id === annotation.id);
			if (current?.target?.type !== "block" || typeof value !== "string") return;
			const block = model.getSnapshot().blocks.find((item) => item.id === current.target.blockId);
			editor.update(() => {
				const selection = plainParagraphSelection(block, model);
				if (!selection) return;
				$setSelection(selection);
				selection.insertText(value);
			});
		},
		jumpTo(sentenceId) {
			const range = model.rangeFor(sentenceId);
			const point = model.pointsForSpan(sentenceId);
			if (!range || !point) return;
			const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			if (jumpTimer) clearTimeout(jumpTimer);
			CSS.highlights.delete("wa-jump");
			if (!reducedMotion) {
				CSS.highlights.set("wa-jump", new Highlight(range));
				jumpTimer = setTimeout(() => CSS.highlights.delete("wa-jump"), 600);
			}
			editor.update(() => {
				const selection = $createRangeSelection();
				selection.anchor.set(point.start.key, point.start.offset, "text");
				selection.focus.set(point.start.key, point.start.offset, "text");
				$setSelection(selection);
			});
			if (jumpFrame) cancelAnimationFrame(jumpFrame);
			jumpFrame = requestAnimationFrame(() => {
				const top = window.scrollY + range.getBoundingClientRect().top - window.innerHeight / 3;
				window.scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
			});
		},
		/** True while the writer is typing; callers should not measure Assist ranges then. */
		isSettling: () => model.isSettling(),
		destroy() {
			destroyed = true;
			if (jumpTimer) clearTimeout(jumpTimer);
			if (jumpFrame) cancelAnimationFrame(jumpFrame);
			CSS.highlights.delete("wa-jump");
			scheduler.destroy();
			unsubscribeModel();
			unsubscribeStore();
			root.removeEventListener("pointerdown", textPointerDown);
			markers.element.removeEventListener("pointerover", markerOver);
			markers.element.removeEventListener("pointerout", markerOut);
			hitTest.destroy();
			markers.destroy();
			roleGradients.destroy();
			highlights.destroy();
			model.destroy();
		},
	};
}
