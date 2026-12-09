import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChatTeardropTextIcon, CheckSquareIcon, ImageIcon, LinkBreakIcon, ListChecksIcon, QuotesIcon, XIcon }
	from "@phosphor-icons/react";
import { countMarkersByKind } from "../source/writing-markers.mjs";
import { jumpToMarker, useJumpStatus } from "./marker-jump.mjs";

const KINDS = {
	visual: { label: "Visuals", Icon: ImageIcon },
	note: { label: "Notes", Icon: ChatTeardropTextIcon },
	citation: { label: "Citations", Icon: QuotesIcon },
	emptyLink: { label: "Links", Icon: LinkBreakIcon },
	todo: { label: "TODOs", Icon: CheckSquareIcon },
};

export function MarkerButton({ count, open, onToggle, buttonRef }) {
	return React.createElement("button", { type: "button", ref: buttonRef,
		className: `editor-dock-tool-button${open ? " is-open" : ""}`,
		"aria-controls": "editor-marker-drawer", "aria-expanded": open,
		"aria-label": `TODOs, ${count} unresolved`, onClick: onToggle },
	React.createElement(ListChecksIcon, { size: 18, "aria-hidden": "true" }),
	React.createElement("span", { className: "editor-marker-count", "aria-hidden": "true" }, count),
	React.createElement("span", { className: "editor-dock-tooltip", "aria-hidden": "true" }, "TODOs"));
}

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
			if (event.button !== 0 || event.target.closest("a")) return;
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

/** Right-hand drawer of unresolved markers. Each row jumps to its place in the editor. */
export function MarkerDrawer({ open, items, panelRef, onClose }) {
	const [filter, setFilter] = useState("all");
	const [missing, setMissing] = useJumpStatus();
	const [mounted, shown] = usePresence(open);
	const localRef = useRef(null);
	const ref = panelRef ?? localRef;
	useSwipeToClose(ref, onClose);
	// Lets the dock slide clear of the drawer while it is open.
	useEffect(() => {
		if (!open) return undefined;
		document.documentElement.dataset.markerDrawerOpen = "true";
		return () => { delete document.documentElement.dataset.markerDrawerOpen; };
	}, [open]);
	if (!mounted) return null;
	const counts = countMarkersByKind(items);
	const active = counts[filter] === 0 ? "all" : filter;
	const visible = active === "all" ? items : items.filter((item) => item.kind === active);
	return createPortal(React.createElement("aside", { id: "editor-marker-drawer", ref,
		className: `editor-marker-drawer${shown ? " is-open" : ""}`, "aria-label": "TODOs", "aria-hidden": !open },
	React.createElement("header", { className: "editor-marker-header" },
		React.createElement("div", { className: "editor-marker-filters", role: "group", "aria-label": "Filter by type" },
			React.createElement("button", { type: "button", "aria-pressed": active === "all",
				onClick: () => setFilter("all") }, "All"),
			Object.entries(KINDS).filter(([key]) => counts[key] > 0).map(([key, { label, Icon }]) =>
				React.createElement("button", { key, type: "button", "aria-pressed": active === key,
					title: label, "aria-label": `${label} (${counts[key]})`, onClick: () => setFilter(key) },
				React.createElement(Icon, { size: 14, "aria-hidden": "true" }),
				React.createElement("span", { className: "editor-marker-filter-label" }, label)))),
		React.createElement("button", { type: "button", className: "editor-marker-close", "aria-label": "Close TODOs",
			title: "Close", onClick: onClose }, React.createElement(XIcon, { size: 16, "aria-hidden": "true" }))),
	React.createElement("div", { className: "editor-marker-list" },
		visible.length === 0
			? React.createElement("p", { className: "editor-marker-empty" }, "Nothing left to resolve.")
			: visible.map((item) => {
				const { Icon, label } = KINDS[item.kind];
				return React.createElement("button", { key: item.id, type: "button",
					className: `editor-marker-item editor-marker-item--${item.kind}`, "data-marker-kind": item.kind,
					title: missing === item.id ? "Not found on the page" : label,
					"aria-label": `${label}: ${item.snippet}`,
					onClick: () => setMissing(jumpToMarker(item) ? null : item.id) },
				React.createElement("span", { className: "editor-marker-icon" },
					React.createElement(Icon, { size: 15, weight: "bold", "aria-hidden": "true" })),
				React.createElement("span", { className: "editor-marker-snippet" }, item.snippet || "(empty)"),
				missing === item.id && React.createElement("span", { className: "editor-marker-missing", role: "status" },
					"Not found on the page"));
			}))), document.body);
}
