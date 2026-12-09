import React, { useState } from "react";
import { ChatTeardropTextIcon, CheckSquareIcon, ImageIcon, LinkBreakIcon, ListChecksIcon, QuotesIcon }
	from "@phosphor-icons/react";
import { countMarkersByKind } from "../source/writing-markers.mjs";
import { jumpToMarker, useJumpStatus } from "./marker-jump.mjs";
import { SideDrawer } from "./side-drawer.mjs";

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

/** Right-hand drawer of unresolved markers. Each row jumps to its place in the editor. */
export function MarkerDrawer({ open, items, panelRef, onClose }) {
	const [filter, setFilter] = useState("all");
	const [missing, setMissing] = useJumpStatus();
	const counts = countMarkersByKind(items);
	const active = counts[filter] === 0 ? "all" : filter;
	const visible = active === "all" ? items : items.filter((item) => item.kind === active);
	return React.createElement(SideDrawer, { id: "editor-marker-drawer", open, label: "TODOs", onClose, panelRef,
		className: "editor-marker-drawer",
		header: React.createElement("div", { className: "editor-marker-filters", role: "group", "aria-label": "Filter by type" },
			React.createElement("button", { type: "button", "aria-pressed": active === "all",
				onClick: () => setFilter("all") }, "All"),
			Object.entries(KINDS).filter(([key]) => counts[key] > 0).map(([key, { label, Icon }]) =>
				React.createElement("button", { key, type: "button", "aria-pressed": active === key,
					title: label, "aria-label": `${label} (${counts[key]})`, onClick: () => setFilter(key) },
				React.createElement(Icon, { size: 14, "aria-hidden": "true" }),
				React.createElement("span", { className: "editor-marker-filter-label" }, label)))) },
	visible.length === 0
		? React.createElement("p", { className: "editor-marker-empty" }, "Nothing left to resolve.")
		: visible.map((item) => {
			const { Icon, label } = KINDS[item.kind];
			return React.createElement("button", { key: item.id, type: "button",
				className: `editor-drawer-item editor-marker-item editor-marker-item--${item.kind}`, "data-marker-kind": item.kind,
				title: missing === item.id ? "Not found on the page" : label,
				"aria-label": `${label}: ${item.snippet}`,
				onClick: () => setMissing(jumpToMarker(item) ? null : item.id) },
			React.createElement("span", { className: "editor-drawer-icon" },
				React.createElement(Icon, { size: 15, weight: "bold", "aria-hidden": "true" })),
			React.createElement("span", { className: "editor-marker-snippet" }, item.snippet || "(empty)"),
			missing === item.id && React.createElement("span", { className: "editor-marker-missing", role: "status" },
				"Not found on the page"));
		}));
}
