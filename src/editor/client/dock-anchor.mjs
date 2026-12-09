import { useEffect, useLayoutEffect, useState } from "react";

/** Where the rail can rest on the right edge. Each stays clear of Astro's bottom-centre toolbar. */
export const DOCK_ANCHORS = ["top", "middle", "bottom"];
const STORAGE_KEY = "local-editor-dock-anchor";
const DRAG_THRESHOLD = 4;
const SNAP_MS = 420;

function storedAnchor() {
	try {
		const value = localStorage.getItem(STORAGE_KEY);
		return DOCK_ANCHORS.includes(value) ? value : "middle";
	} catch { return "middle"; }
}

/** The anchor whose resting centre is closest to where the rail was dropped. */
export function nearestAnchor(centerY, height, viewportHeight, edge = 12) {
	const centres = { top: edge + height / 2, middle: viewportHeight / 2, bottom: viewportHeight - edge - height / 2 };
	return DOCK_ANCHORS.reduce((best, anchor) =>
		Math.abs(centres[anchor] - centerY) < Math.abs(centres[best] - centerY) ? anchor : best, "middle");
}

/**
 * Drag the rail by its grip (anything in it that isn't a control) and drop it on the
 * nearest anchor. The snap animates from the drop point using the `translate` property,
 * which leaves `transform` free for each anchor's own placement.
 */
export function useDockAnchor(dockRef, gripRef) {
	const [anchor, setAnchor] = useState(() => typeof localStorage === "undefined" ? "middle" : storedAnchor());
	// Each drop is a new object, so dropping onto the same anchor still animates home.
	const [drop, setDrop] = useState(null);

	useEffect(() => {
		const grip = gripRef.current;
		const dock = dockRef.current;
		if (!grip || !dock) return undefined;
		let drag = null;
		const down = (event) => {
			if (event.button !== 0 || event.target.closest("a, button, input")) return;
			// Keeps the press from starting a text selection across the tooltips.
			event.preventDefault();
			drag = { y: event.clientY, x: event.clientX, active: false, pointerId: event.pointerId };
		};
		const move = (event) => {
			if (!drag) return;
			const dy = event.clientY - drag.y;
			const dx = event.clientX - drag.x;
			if (!drag.active) {
				if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
				drag.active = true;
				grip.setPointerCapture(drag.pointerId);
				dock.dataset.dragging = "true";
			}
			// The rail stays on the right edge, so it follows the pointer vertically and only leans sideways.
			dock.style.translate = `${Math.min(0, dx) * 0.15}px ${dy}px`;
		};
		const up = () => {
			if (!drag) return;
			const { active } = drag;
			drag = null;
			if (!active) return;
			const rect = dock.getBoundingClientRect();
			delete dock.dataset.dragging;
			const next = nearestAnchor(rect.top + rect.height / 2, rect.height, window.innerHeight);
			setDrop({ top: rect.top, left: rect.left });
			setAnchor(next);
			try { localStorage.setItem(STORAGE_KEY, next); } catch { /* The position just won't persist. */ }
		};
		grip.addEventListener("pointerdown", down);
		grip.addEventListener("pointermove", move);
		grip.addEventListener("pointerup", up);
		grip.addEventListener("pointercancel", up);
		return () => {
			grip.removeEventListener("pointerdown", down);
			grip.removeEventListener("pointermove", move);
			grip.removeEventListener("pointerup", up);
			grip.removeEventListener("pointercancel", up);
		};
	}, [dockRef, gripRef]);

	// FLIP: start at the drop point, then ease into the anchor.
	useLayoutEffect(() => {
		const dock = dockRef.current;
		if (!drop || !dock) return undefined;
		dock.style.transition = "none";
		dock.style.translate = "0 0";
		const rest = dock.getBoundingClientRect();
		dock.style.translate = `${drop.left - rest.left}px ${drop.top - rest.top}px`;
		dock.getBoundingClientRect();
		dock.style.transition = "";
		dock.dataset.snapping = "true";
		dock.style.translate = "0 0";
		const timer = setTimeout(() => { delete dock.dataset.snapping; dock.style.translate = ""; }, SNAP_MS);
		return () => clearTimeout(timer);
	}, [drop, dockRef]);

	return anchor;
}
