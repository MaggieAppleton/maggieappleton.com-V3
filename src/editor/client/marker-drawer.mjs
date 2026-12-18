import React, { useEffect, useState } from "react";
import {
	ArrowCounterClockwiseIcon, ChatTeardropTextIcon, CheckIcon, CheckSquareIcon, FileMagnifyingGlassIcon, ImageIcon,
	LinkBreakIcon, LinkSimpleIcon, ListChecksIcon, QuotesIcon, TextSuperscriptIcon,
} from "@phosphor-icons/react";
import { countMarkersByKind, markerActions } from "../source/writing-markers.mjs";
import { jumpToMarker, useJumpStatus } from "./marker-jump.mjs";
import { SideDrawer } from "./side-drawer.mjs";

const h = React.createElement;

const KINDS = {
	visual: { label: "Visuals", Icon: ImageIcon },
	note: { label: "Notes", Icon: ChatTeardropTextIcon },
	citation: { label: "Citations", Icon: QuotesIcon },
	emptyLink: { label: "Links", Icon: LinkBreakIcon },
	todo: { label: "TODOs", Icon: CheckSquareIcon },
};

const ACTIONS = {
	addUrl: { label: "Add URL", Icon: LinkSimpleIcon, closes: true },
	findSources: { label: "Find sources", Icon: FileMagnifyingGlassIcon, closes: true },
	toFootnote: { label: "To footnote", Icon: TextSuperscriptIcon, done: "Turned into a footnote" },
	resolve: { label: "Resolve", Icon: CheckIcon, done: "Resolved" },
};

export function MarkerButton({ count, open, onToggle, buttonRef }) {
	return h("button", { type: "button", ref: buttonRef,
		className: `editor-dock-tool-button${open ? " is-open" : ""}`,
		"aria-controls": "editor-marker-drawer", "aria-expanded": open,
		"aria-label": `TODOs, ${count} unresolved`, onClick: onToggle },
	h(ListChecksIcon, { size: 18, "aria-hidden": "true" }),
	h("span", { className: "editor-marker-count", "aria-hidden": "true" }, count),
	h("span", { className: "editor-dock-tooltip", "aria-hidden": "true" }, "TODOs"));
}

function unavailableReason(action, actions) {
	if (!actions?.[action]) return action === "findSources" ? "Writing Assist isn’t available" : "The editor isn’t ready";
	return null;
}

function MarkerCard({ item, actions, missing, failure, onJump, onAction }) {
	const { Icon, label } = KINDS[item.kind];
	const available = markerActions(item);
	return h("div", { className: `editor-marker-card editor-marker-item--${item.kind}`, "data-marker-kind": item.kind },
		h("button", { type: "button",
			className: `editor-drawer-item editor-marker-item editor-marker-item--${item.kind}`, "data-marker-kind": item.kind,
			title: missing ? "Not found on the page" : `Jump to this ${label.toLowerCase().replace(/s$/u, "")}`,
			"aria-label": `${label}: ${item.snippet}`, onClick: onJump },
		h("span", { className: "editor-drawer-icon" }, h(Icon, { size: 15, weight: "bold", "aria-hidden": "true" })),
		h("span", { className: "editor-marker-snippet" }, item.snippet || "(empty)"),
		missing && h("span", { className: "editor-marker-missing", role: "status" }, "Not found on the page")),
		available.length > 0 && h("div", { className: "editor-marker-actions", role: "group",
			"aria-label": `Actions for ${item.snippet || label}` },
		available.map((action) => {
			const { label: actionLabel, Icon: ActionIcon } = ACTIONS[action];
			const reason = unavailableReason(action, actions);
			return h("button", { key: action, type: "button",
				className: `editor-marker-action editor-marker-action--${action}`, "data-action": action,
				disabled: Boolean(reason), title: reason ?? undefined,
				onClick: () => onAction(action) },
			h(ActionIcon, { size: 13, weight: "bold", "aria-hidden": "true" }), actionLabel);
		})),
		failure && h("p", { className: "editor-marker-failure", role: "alert" }, failure));
}

/** Right-hand drawer of unresolved markers. Each row jumps to its place; its actions resolve it in one click. */
export function MarkerDrawer({ open, items, panelRef, onClose, actions = null }) {
	const [filter, setFilter] = useState("all");
	const [missing, setMissing] = useJumpStatus();
	// Markers acted on stay hidden until the next scan settles, which reports them gone.
	const [hidden, setHidden] = useState(() => new Set());
	const [failure, setFailure] = useState(null);
	const [done, setDone] = useState(null);
	useEffect(() => { setHidden(new Set()); setFailure(null); }, [items]);
	useEffect(() => { if (!open) setDone(null); }, [open]);
	const shown = items.filter((item) => !hidden.has(item.id));
	const counts = countMarkersByKind(shown);
	const active = counts[filter] === 0 ? "all" : filter;
	const visible = active === "all" ? shown : shown.filter((item) => item.kind === active);

	function act(item, action) {
		setFailure(null);
		try {
			actions[action](item);
		} catch (error) {
			setFailure({ id: item.id, message: error?.message || "That didn’t work" });
			return;
		}
		if (ACTIONS[action].closes) { onClose(); return; }
		setHidden((current) => new Set(current).add(item.id));
		setDone({ id: item.id, text: `${ACTIONS[action].done}: ${item.snippet || KINDS[item.kind].label}` });
	}
	function undo() {
		try { actions?.undo?.(); } catch { /* Undo is a convenience; Cmd/Ctrl+Z works too. */ }
		if (done) setHidden((current) => { const next = new Set(current); next.delete(done.id); return next; });
		setDone(null);
	}

	return h(SideDrawer, { id: "editor-marker-drawer", open, label: "TODOs", onClose, panelRef,
		className: "editor-marker-drawer",
		header: h("div", { className: "editor-marker-filters", role: "group", "aria-label": "Filter by type" },
			h("button", { type: "button", "aria-pressed": active === "all", onClick: () => setFilter("all") }, "All"),
			Object.entries(KINDS).filter(([key]) => counts[key] > 0).map(([key, { label, Icon }]) =>
				h("button", { key, type: "button", "aria-pressed": active === key,
					title: label, "aria-label": `${label} (${counts[key]})`, onClick: () => setFilter(key) },
				h(Icon, { size: 14, "aria-hidden": "true" }),
				h("span", { className: "editor-marker-filter-label" }, label)))) },
	h("div", { className: "editor-marker-done", role: "status", "aria-live": "polite" },
		done && h(React.Fragment, null,
			h("span", { className: "editor-marker-done-text" }, done.text),
			actions?.undo && h("button", { type: "button", className: "editor-marker-undo", onClick: undo },
				h(ArrowCounterClockwiseIcon, { size: 13, weight: "bold", "aria-hidden": "true" }), "Undo"))),
	visible.length === 0
		? h("p", { className: "editor-marker-empty" }, "Nothing left to resolve.")
		: visible.map((item) => h(MarkerCard, { key: item.id, item, actions,
			missing: missing === item.id,
			failure: failure?.id === item.id ? failure.message : null,
			onJump: () => setMissing(jumpToMarker(item) ? null : item.id),
			onAction: (action) => act(item, action) })));
}
