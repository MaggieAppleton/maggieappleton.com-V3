import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "@phosphor-icons/react";

const EXIT_MS = 420;
const SWIPE_CLOSE_RATIO = 0.35;
const SWIPE_CLOSE_VELOCITY = 0.11;

/** Keeps the drawer mounted through its exit transition. */
function usePresence(open) {
	const [mounted, setMounted] = useState(open);
	const [shown, setShown] = useState(false);
	useEffect(() => {
		if (open) {
			setMounted(true);
			const frame = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
			return () => cancelAnimationFrame(frame);
		}
		setShown(false);
		const timer = setTimeout(() => setMounted(false), EXIT_MS);
		return () => clearTimeout(timer);
	}, [open]);
	return [mounted, shown];
}

/** Drag the drawer to the right to dismiss it, as in Vaul. */
function useSwipeToClose(ref, onClose) {
	useEffect(() => {
		const element = ref.current;
		if (!element) return undefined;
		let drag = null;
		const down = (event) => {
			// Text in a diff or field stays selectable; only the drawer's chrome and rows drag.
			if (event.button !== 0 || event.target.closest("a, input, textarea, [data-drawer-no-swipe]")) return;
			drag = { x: event.clientX, y: event.clientY, time: event.timeStamp, active: false, dx: 0 };
		};
		const move = (event) => {
			if (!drag) return;
			const dx = event.clientX - drag.x;
			if (!drag.active) {
				if (Math.abs(event.clientY - drag.y) > 6) { drag = null; return; }
				if (Math.abs(dx) < 6) return;
				drag.active = true;
				element.setPointerCapture(event.pointerId);
				element.style.transition = "none";
			}
			// Dragging against the open direction resists, like pulling past an edge.
			drag.dx = dx > 0 ? dx : dx * 0.1;
			element.style.transform = `translateX(${drag.dx}px)`;
		};
		const up = (event) => {
			if (!drag) return;
			const { active, dx, time } = drag;
			drag = null;
			if (!active) return;
			element.style.transition = "";
			element.style.transform = "";
			const velocity = dx / Math.max(1, event.timeStamp - time);
			if (dx > element.offsetWidth * SWIPE_CLOSE_RATIO || velocity > SWIPE_CLOSE_VELOCITY) onClose();
		};
		element.addEventListener("pointerdown", down);
		element.addEventListener("pointermove", move);
		element.addEventListener("pointerup", up);
		element.addEventListener("pointercancel", up);
		return () => {
			element.removeEventListener("pointerdown", down);
			element.removeEventListener("pointermove", move);
			element.removeEventListener("pointerup", up);
			element.removeEventListener("pointercancel", up);
		};
	});
}

/**
 * The right-hand drawer chrome shared by TODOs and History: slide in, swipe to close,
 * a header row with the drawer's own controls and a close button, then a scrolling body.
 * Only one drawer is open at a time; the dock rail rides its left edge while it is.
 */
export function SideDrawer({ id, open, label, onClose, panelRef, header, className = "", children }) {
	const [mounted, shown] = usePresence(open);
	const localRef = useRef(null);
	const ref = panelRef ?? localRef;
	useSwipeToClose(ref, onClose);
	useEffect(() => {
		if (!open) return undefined;
		document.documentElement.dataset.editorDrawerOpen = "true";
		return () => { delete document.documentElement.dataset.editorDrawerOpen; };
	}, [open]);
	if (!mounted) return null;
	return createPortal(React.createElement("aside", { id, ref,
		className: `editor-drawer ${className}${shown ? " is-open" : ""}`, "aria-label": label, "aria-hidden": !open },
	React.createElement("header", { className: "editor-drawer-header" },
		React.createElement("div", { className: "editor-drawer-header-controls" }, header),
		React.createElement("button", { type: "button", className: "editor-drawer-close", "aria-label": `Close ${label}`,
			onClick: onClose }, React.createElement(XIcon, { size: 16, "aria-hidden": "true" }))),
	React.createElement("div", { className: "editor-drawer-body" }, children)), document.body);
}
