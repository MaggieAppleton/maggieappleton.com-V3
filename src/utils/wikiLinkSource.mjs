/**
 * The visible target of a raw `[[...]]` token as MDX source spells it: undo
 * backslash escapes (`\*`) and numeric character references (`&#46;`), which
 * the local editor writes so a target parses back as plain text.
 *
 * @param {string} raw
 * @returns {string}
 */
export function decodeWikiSource(raw) {
	return raw.replace(/\\([!-/:-@[-`{-~])|&#(\d{1,7});|&#[xX]([0-9a-fA-F]{1,6});/gu,
		(match, escaped, decimal, hex) => {
			if (escaped) return escaped;
			const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
		});
}
