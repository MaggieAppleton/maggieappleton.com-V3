import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { WORDS_PER_MINUTE, readingMetrics } from "../source/reading-metrics.mjs";

const idle = globalThis.requestIdleCallback
	? (callback) => globalThis.requestIdleCallback(callback, { timeout: 500 })
	: (callback) => globalThis.setTimeout(callback, 0);
const cancelIdle = globalThis.cancelIdleCallback ?? globalThis.clearTimeout;

/**
 * Word count and reading time for the source on screen. The editor exports
 * source in idle moments (never per keystroke), and counting waits for a
 * further idle slot, so typing is never held up.
 */
export function useReadingMetrics(source) {
	const [metrics, setMetrics] = useState(() => readingMetrics(source));
	useEffect(() => {
		const handle = idle(() => setMetrics(readingMetrics(source)));
		return () => cancelIdle(handle);
	}, [source]);
	return metrics;
}

const number = new Intl.NumberFormat("en-GB");

/** A quiet pill in the top-right corner: “1,842 words · 8 min”. */
export function ReadingMetrics({ source }) {
	const { words, minutes } = useReadingMetrics(source);
	const pillRef = useRef(null);
	useLayoutEffect(() => {
		const pill = pillRef.current;
		const chrome = [...document.querySelectorAll(".navbar, .editor-test-copy")];
		let frame = 0;
		const place = () => {
			frame = 0;
			const clearance = Math.max(0, ...chrome.map((element) => element.getBoundingClientRect().bottom));
			pill.style.setProperty("--editor-metrics-clearance", `${clearance}px`);
		};
		const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
		// Follow the visible navigation edge; a fixed notice keeps its clearance after scrolling.
		const observer = new ResizeObserver(schedule);
		chrome.forEach((element) => observer.observe(element));
		window.addEventListener("scroll", schedule, { passive: true });
		window.addEventListener("resize", schedule);
		place();
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
			window.removeEventListener("scroll", schedule);
			window.removeEventListener("resize", schedule);
		};
	}, []);
	const reading = minutes === 0 ? "No reading time" : `about ${minutes} ${minutes === 1 ? "minute" : "minutes"} to read`;
	return createPortal(React.createElement("div", { className: "editor-reading-metrics", ref: pillRef,
		title: `${number.format(words)} words of prose, ${reading} at ${WORDS_PER_MINUTE} words a minute`,
		"aria-label": `${number.format(words)} ${words === 1 ? "word" : "words"}, ${reading}` },
	React.createElement("span", { "aria-hidden": "true" },
		React.createElement("strong", { "data-metric": "words" }, number.format(words)), words === 1 ? " word" : " words"),
	React.createElement("span", { className: "editor-reading-metrics-dot", "aria-hidden": "true" }, "·"),
	React.createElement("span", { "aria-hidden": "true" },
		React.createElement("strong", { "data-metric": "minutes" }, minutes), " min")), document.body);
}
