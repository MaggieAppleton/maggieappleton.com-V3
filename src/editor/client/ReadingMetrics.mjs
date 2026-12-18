import React, { useEffect, useState } from "react";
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
	const reading = minutes === 0 ? "No reading time" : `about ${minutes} ${minutes === 1 ? "minute" : "minutes"} to read`;
	return createPortal(React.createElement("div", { className: "editor-reading-metrics",
		title: `${number.format(words)} words of prose, ${reading} at ${WORDS_PER_MINUTE} words a minute`,
		"aria-label": `${number.format(words)} ${words === 1 ? "word" : "words"}, ${reading}` },
	React.createElement("span", { "aria-hidden": "true" },
		React.createElement("strong", { "data-metric": "words" }, number.format(words)), words === 1 ? " word" : " words"),
	React.createElement("span", { className: "editor-reading-metrics-dot", "aria-hidden": "true" }, "·"),
	React.createElement("span", { "aria-hidden": "true" },
		React.createElement("strong", { "data-metric": "minutes" }, minutes), " min")), document.body);
}
