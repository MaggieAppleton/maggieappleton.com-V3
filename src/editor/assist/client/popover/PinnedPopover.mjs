import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { TrashIcon, XIcon } from "@phosphor-icons/react";
import { ChatThread } from "./ChatThread.mjs";
import { createChatSession, useChatSnapshot } from "./chat-session.mjs";

const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function position(anchor, height = 240, width = 340) {
	if (!anchor) return {};
	const { rect: anchorRect, scrollX, scrollY } = anchor;
	const viewportWidth = typeof window === "undefined" ? Infinity : window.innerWidth;
	const viewportHeight = typeof window === "undefined" ? Infinity : window.innerHeight;
	const dock = typeof document === "undefined" ? null : document.querySelector(".editor-dock")?.getBoundingClientRect();
	// The dock is a rail on the right edge, so popovers stop short of it rather than covering it.
	const rightEdge = dock ? Math.min(viewportWidth - 24, dock.left - 8) : viewportWidth - 24;
	const left = Math.max(12, Math.min(anchorRect.left, rightEdge - width));
	const overlapsDock = dock && left < dock.right && left + width > dock.left;
	const bottomEdge = overlapsDock ? Math.min(viewportHeight, dock.top - 8) : viewportHeight;
	const belowSpace = Math.max(0, bottomEdge - anchorRect.bottom - 8);
	const aboveSpace = Math.max(0, anchorRect.top - 20);
	const above = height > belowSpace && aboveSpace > belowSpace;
	const maxHeight = Math.floor(above ? aboveSpace : belowSpace);
	return {
		left: left + scrollX,
		top: (above ? Math.max(12, anchorRect.top - 8) : anchorRect.bottom + 8) + scrollY,
		transform: above ? "translateY(-100%)" : undefined,
		...(Number.isFinite(maxHeight) ? { maxHeight } : {}),
	};
}

/** Tool-neutral pinned popover. The parent applies text and persists dismissals. */
export function PinnedPopover({ open = false, title, icon, children, triggerRef, fallbackFocus, anchorRect, anchorRectFor,
	onClose = () => {}, onDismiss, applyValue, onApply, chat, useChatRewrite = true, className = "", popoverWidth = 340 }) {
	const titleId = useId();
	const panel = useRef(null);
	const applied = useRef(false);
	const localChatSession = useRef(null);
	if (!localChatSession.current) localChatSession.current = createChatSession();
	const chatSession = chat?.session ?? localChatSession.current;
	const { rewrite } = useChatSnapshot(chatSession);
	useEffect(() => () => localChatSession.current?.dispose(), []);
	const [placement, setPlacement] = useState(null);
	const initialAnchor = anchorRect ? {
		rect: anchorRect,
		scrollX: typeof window === "undefined" ? 0 : window.scrollX,
		scrollY: typeof window === "undefined" ? 0 : window.scrollY,
	} : null;
	useBrowserLayoutEffect(() => {
		if (!open || !panel.current || (!anchorRect && !anchorRectFor)) return undefined;
		const element = panel.current;
		const content = element.firstElementChild;
		const root = fallbackFocus?.current ?? fallbackFocus;
		const trigger = triggerRef?.current ?? triggerRef;
		let frame;
		const update = () => {
			const rect = anchorRectFor?.() ?? anchorRect;
			if (!rect) return;
			const anchor = { rect, scrollX: window.scrollX, scrollY: window.scrollY };
			const next = position(anchor, element.scrollHeight, popoverWidth);
			setPlacement((previous) => previous && Object.keys(previous).length === Object.keys(next).length
				&& Object.keys(next).every((key) => previous[key] === next[key])
				? previous : next);
		};
		const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
		update();
		const resize = new ResizeObserver(schedule);
		resize.observe(content);
		if (root) resize.observe(root);
		const mutation = new MutationObserver(schedule);
		if (root) mutation.observe(root, { childList: true, subtree: true, characterData: true });
		const markerLayer = trigger?.closest?.(".writing-assist-marker-layer");
		if (markerLayer) mutation.observe(markerLayer, { childList: true, subtree: true,
			attributes: true, attributeFilter: ["style"] });
		window.addEventListener("resize", schedule);
		return () => {
			cancelAnimationFrame(frame);
			resize.disconnect();
			mutation.disconnect();
			window.removeEventListener("resize", schedule);
		};
	}, [open, anchorRect, anchorRectFor, fallbackFocus, triggerRef, popoverWidth]);
	useEffect(() => {
		if (!open) return undefined;
		const trigger = triggerRef?.current ?? triggerRef;
		const element = panel.current;
		element?.querySelector("button")?.focus({ preventScroll: true });
		return () => {
			// Focus already moved on (e.g. a click placed the caret in the prose): leave it there.
			const active = element?.ownerDocument.activeElement;
			if (active && active !== element.ownerDocument.body && !element.contains(active)) return;
			const fallback = fallbackFocus?.current ?? fallbackFocus;
			const target = !applied.current && trigger?.isConnected ? trigger : fallback;
			if (target?.isConnected) target.focus?.({ preventScroll: true });
		};
	}, [open, triggerRef, fallbackFocus]);
	if (!open) return null;
	const value = useChatRewrite ? rewrite ?? applyValue : applyValue;
	return React.createElement("div", {
		ref: panel,
		className: `wa-pinned-popover ${className}`.trim(),
		role: "dialog", "aria-modal": "false", "aria-labelledby": titleId,
		style: { ...(placement ?? position(initialAnchor, 240, popoverWidth)), "--wa-popover-width": `${popoverWidth}px` },
		onKeyDown: (event) => {
			if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
		},
	},
		React.createElement("div", { className: "wa-popover-content" },
		React.createElement("header", { className: "wa-popover-header" },
			icon && React.createElement("span", { className: "wa-popover-icon", "aria-hidden": "true" }, icon),
			React.createElement("h3", { id: titleId }, title),
			onDismiss && React.createElement("button", {
				type: "button", className: "wa-popover-icon-button", title: "Dismiss",
				"aria-label": "Dismiss",
				onClick: () => { onDismiss(); onClose(); },
			}, React.createElement(TrashIcon, { size: 16, "aria-hidden": "true" })),
			React.createElement("button", {
				type: "button", className: "wa-popover-icon-button", "aria-label": "Close",
				onClick: onClose,
			}, React.createElement(XIcon, { size: 16, "aria-hidden": "true" })),
		),
		React.Children.toArray(children).length > 0 && React.createElement("div", { className: "wa-popover-body" }, children),
		chat?.streamReply && React.createElement(ChatThread, {
			streamReply: chat.streamReply,
			placeholder: chat.placeholder,
			session: chatSession,
		}),
		value != null && value !== "" && onApply && React.createElement("footer", { className: "wa-popover-footer" },
			React.createElement("button", {
				type: "button", className: "wa-popover-apply",
				onClick: () => { applied.current = true; onApply(value); onClose(); },
			}, "Apply")),
		),
	);
}
