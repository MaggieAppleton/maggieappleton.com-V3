/** Average adult silent reading speed for prose, in words per minute. */
export const WORDS_PER_MINUTE = 230;

const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}'’.-]*[\p{L}\p{N}])?/gu;

/**
 * The prose a reader actually reads, from MDX source: no frontmatter, imports
 * or exports, code, JSX tags and expressions, comments, URLs, footnote
 * references, or bracketed writing markers like [TODO: …] and [visual: …].
 * Text inside writing components (<IntroParagraph>, <Footnote>) still counts.
 * Regex passes rather than a parse keep this cheap enough to run on every export.
 */
export function readableProse(source) {
	return String(source ?? "")
		.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, "")
		// Fences may be indented, as inside list items and components.
		.replace(/^[^\S\n]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[^\S\n]*\1[^\S\n]*$|(?![\s\S]))/gmu, " ")
		.replace(/^(?:import|export)\s[^\n]*(?:\n(?![^\S\n]*\n)[^\n]*)*/gmu, " ")
		.replace(/\{\/\*[\s\S]*?\*\/\}|<!--[\s\S]*?-->/gu, " ")
		.replace(/\{[^{}]*\}/gu, " ")
		.replace(/<\/?[A-Za-z][\w.:-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/gu, " ")
		.replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
		.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu, (_, target, label) => ` ${label ?? target} `)
		.replace(/\[([^\]]*)\]\([^)]*\)/gu, " $1 ")
		// Reference links read as their text; their definitions aren't prose.
		.replace(/^[^\S\n]*\[(?!\^)[^\]\n]+\]:[^\S\n]+\S[^\n]*$/gmu, " ")
		.replace(/\[([^\]\n]+)\]\[[^\]\n]*\]/gu, " $1 ")
		.replace(/\[\^[^\]]*\]:?/gu, " ")
		.replace(/\[[^\]\n]*\]/gu, " ")
		.replace(/`[^`\n]*`/gu, " ")
		.replace(/\b(?:https?:\/\/|www\.)\S+/gu, " ");
}

export function countWords(source) {
	return readableProse(source).match(WORD)?.length ?? 0;
}

/** Word count and whole-minute reading time; anything readable takes at least a minute. */
export function readingMetrics(source, wordsPerMinute = WORDS_PER_MINUTE) {
	const words = countWords(source);
	return { words, minutes: words === 0 ? 0 : Math.max(1, Math.round(words / wordsPerMinute)) };
}
