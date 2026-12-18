import { z } from "zod";
import { realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import sharp from "sharp";
import { createContentDate, createEssaySchema, createNoteSchema, createPatternSchema, createTalkSchema } from "../../content/publication-schemas.mjs";
import { createSourceDocument } from "../source/document.mjs";
import { PATCHABLE_FIELDS, applyFrontmatterPatches, calendarDay, frontmatterPatches } from "../source/frontmatter.mjs";
import { componentShell } from "../source/jsx-shell.mjs";
import { isProtected } from "../source/source-ledger.mjs";
import { isWritingComponent } from "../source/writing-components.mjs";
import { FOOTNOTE, FOOTNOTE_CLOSING, footnoteIdsInSource, isNewFootnoteOpening } from "../source/footnotes.mjs";
import {
	academicImportSpecifier, containsAcademicReference, contentPathOf, hasAcademicImport, withoutAcademicImport,
} from "../source/academic-reference.mjs";
import { EditorServiceError } from "./errors.mjs";

const DATE_FIELDS = new Set(["updated", "startDate"]);
const contentDate = createContentDate(z);
const schemas = {
	notes: createNoteSchema({ z, contentDate }),
	essays: createEssaySchema({ z, contentDate, image: () => z.string().min(1) }),
	patterns: createPatternSchema({ z, contentDate }),
	talks: createTalkSchema({ z, contentDate, image: () => z.string().min(1) }),
};
const checkedCovers = new Map();

function invalid(message) {
	throw new EditorServiceError(422, "invalid_document", message);
}


function protectedSource(document, { withoutImport = null } = {}) {
	const regions = [];
	function visit(node) {
		if (isProtected(node)) {
			let text = document.source.slice(node.position.start.offset, node.position.end.offset);
			if (withoutImport && node.type === "mdxjsEsm") {
				text = withoutAcademicImport(text, withoutImport);
				if (!text.trim()) return;
			}
			regions.push([node.type, text]);
			return;
		}
		for (const child of node.children ?? []) visit(child);
	}
	visit(document.body);
	return regions;
}

/** Every heading in document order, with the index of the top-level block it sits in. */
function headingsOf(document) {
	const headings = [];
	function visit(node, top) {
		if (node.type === "heading") headings.push({ node, top });
		for (const child of node.children ?? []) visit(child, top);
	}
	document.body.children.forEach((child, index) => visit(child, index));
	return headings;
}

/**
 * Where each heading sits, comparably across the original and the edited
 * document, without trusting heading text (a rename is a normal edit, and two
 * swapped titles must not hide a footnote moved between sections).
 * Unchanged non-heading blocks, matched in order, anchor the two documents; a
 * heading is known by the gap between anchors it falls in and by its position
 * among that gap's headings, counted from either end, so headings added or
 * removed elsewhere don't move it.
 */
function headingPlaces(original, candidate) {
	const sources = (document) => document.body.children.map((node) => (node.type === "heading" ? null
		: document.source.slice(node.position.start.offset, node.position.end.offset)));
	const a = sources(original);
	const b = sources(candidate);
	// Longest common subsequence of the non-heading blocks.
	const lengths = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			lengths[i][j] = a[i] !== null && a[i] === b[j] ? lengths[i + 1][j + 1] + 1
				: Math.max(lengths[i + 1][j], lengths[i][j + 1]);
		}
	}
	const anchoredA = new Uint8Array(a.length);
	const anchoredB = new Uint8Array(b.length);
	for (let i = 0, j = 0; i < a.length && j < b.length;) {
		if (a[i] !== null && a[i] === b[j]) { anchoredA[i++] = 1; anchoredB[j++] = 1; }
		else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
		else j++;
	}
	const places = (document, anchored) => {
		const headings = headingsOf(document);
		const gapBefore = [];
		let gap = 0;
		for (let index = 0; index < anchored.length; index++) {
			gapBefore.push(gap);
			if (anchored[index]) gap++;
		}
		const gaps = headings.map(({ top }) => gapBefore[top]);
		return new Map(headings.map(({ node }, index) => {
			const sameGap = gaps.filter((each) => each === gaps[index]).length;
			const fromStart = gaps.slice(0, index).filter((each) => each === gaps[index]).length;
			return [node, { gap: gaps[index], fromStart, fromEnd: sameGap - 1 - fromStart }];
		}));
	};
	return { original: places(original, anchoredA), candidate: places(candidate, anchoredB) };
}

const sameHeadingPlace = (a, b) => Boolean(a && b) && a.gap === b.gap
	&& (a.fromStart === b.fromStart || a.fromEnd === b.fromEnd);

/**
 * The editor may add exactly one import, to this document's own path of
 * src/components/mdx/AcademicReference.astro, when it gains its first
 * citation, and drop that import again when the document goes from citing
 * to citing nothing (an undo after autosave). Any other ESM change is rejected.
 */
function academicImportChange(original, candidate, record) {
	const specifier = academicImportSpecifier(contentPathOf(record?.path));
	if (!specifier) return { original: null, candidate: null };
	const before = hasAcademicImport(original, specifier);
	const after = hasAcademicImport(candidate, specifier);
	if (!before && after && containsAcademicReference(candidate.body) && !hasAcademicImport(original)) {
		return { original: null, candidate: specifier };
	}
	// Only an import that served citations may go, and only once the last one has.
	if (before && !after && containsAcademicReference(original.body) && !containsAcademicReference(candidate.body)) {
		return { original: specifier, candidate: null };
	}
	return { original: null, candidate: null };
}

function componentWrappers(document, places) {
	const wrappers = [];
	function visit(node, context) {
		let inside = context;
		if (isWritingComponent(node)) {
			// Where it sits, so a new footnote can be held to the editor's rules.
			wrappers.push({ name: node.name, shell: componentShell(node, document.source), ...context });
			if (node.name === FOOTNOTE) inside = { ...inside, inFootnote: true };
		}
		// `inHeading` places the heading, so an authored footnote can stay in its own.
		if (node.type === "heading") inside = { ...inside, inHeading: places.get(node) };
		for (const child of node.children ?? []) visit(child, inside);
	}
	visit(document.body, { inFootnote: false, inHeading: false });
	return wrappers;
}

async function assertEssayCover(metadata, record) {
	if (!record?.path || typeof metadata.cover !== "string") invalid("Essay cover is invalid");
	const sourceFolder = dirname(record.path);
	const projectRoot = record.projectRoot ?? record.path.split(`${sep}src${sep}content${sep}essays${sep}`)[0];
	try {
		const coverRoot = realpathSync(join(projectRoot, "src/images/covers"));
		const cover = realpathSync(resolve(sourceFolder, metadata.cover));
		const file = statSync(cover);
		if (!cover.startsWith(`${coverRoot}${sep}`) || !file.isFile()) invalid("Essay cover is invalid");
		const fingerprint = `${file.dev}:${file.ino}:${file.size}:${file.mtimeMs}`;
		if (checkedCovers.get(cover) === fingerprint) return;
		const imageMetadata = await sharp(cover).metadata();
		if (!["png", "jpeg"].includes(imageMetadata.format) || !imageMetadata.width || !imageMetadata.height) invalid("Essay cover is invalid");
		await sharp(cover).resize(1, 1).toBuffer();
		checkedCovers.set(cover, fingerprint);
	} catch { invalid("Essay cover is invalid"); }
}

/** Reject raw client source changes outside the approved writing transformations. */
export async function assertPermittedSourceChange({ originalSource, candidateSource, record }) {
	let original;
	let candidate;
	try {
		original = createSourceDocument(originalSource);
		candidate = createSourceDocument(candidateSource);
	} catch { invalid("The document contains invalid MDX or frontmatter"); }
	const schema = schemas[record?.collection];
	if (!schema || !schema.safeParse(candidate.metadata).success) invalid("Document metadata is invalid");
	if (record.collection === "essays") await assertEssayCover(candidate.metadata, record);
	if (!candidate.metadata.title?.trim()
		|| (["essays", "patterns", "talks"].includes(record.collection) && !candidate.metadata.description?.trim())) {
		invalid("Required document metadata cannot be blank");
	}
	const metadataPatch = {};
	for (const key of new Set([...Object.keys(original.metadata), ...Object.keys(candidate.metadata)])) {
		if (JSON.stringify(original.metadata[key]) === JSON.stringify(candidate.metadata[key])) continue;
		if (!PATCHABLE_FIELDS.has(key)) invalid("A read-only metadata field changed");
		const value = candidate.metadata[key];
		metadataPatch[key] = value === undefined ? null : DATE_FIELDS.has(key) ? calendarDay(value) : value;
	}
	let expectedFrontmatter;
	try { expectedFrontmatter = applyFrontmatterPatches(originalSource, frontmatterPatches(original.frontmatter, metadataPatch)); }
	catch (failure) { invalid(`Metadata change not allowed: ${failure.message}`); }
	const expectedEnd = original.frontmatter.region.closingStart + 3
		+ (expectedFrontmatter.length - originalSource.length);
	const candidateEnd = candidate.frontmatter.region.closingStart + 3;
	if (expectedFrontmatter.slice(0, expectedEnd) !== candidateSource.slice(0, candidateEnd)) {
		invalid("Frontmatter syntax outside the editable fields changed");
	}
	const importChange = academicImportChange(original, candidate, record);
	if (JSON.stringify(protectedSource(original, { withoutImport: importChange.original }))
		!== JSON.stringify(protectedSource(candidate, { withoutImport: importChange.candidate }))) {
		invalid("Protected MDX source changed");
	}
	const places = headingPlaces(original, candidate);
	assertComponentWrappers(componentWrappers(original, places.original), componentWrappers(candidate, places.candidate));
}

/**
 * Writing component shells are read-only, with one exception: the editor may
 * remove an authored Footnote, or add one in its own `<Footnote idName={N}>`
 * shape with a number no other footnote uses. Authored ones keep their order.
 * No footnote may newly sit inside a heading or another footnote.
 */
function assertComponentWrappers(original, candidate) {
	const key = (wrapper) => JSON.stringify([wrapper.name, ...wrapper.shell]);
	const others = (wrappers) => JSON.stringify(wrappers.filter((wrapper) => wrapper.name !== FOOTNOTE).map(key));
	if (others(original) !== others(candidate)) invalid("A writing component wrapper or its attributes changed");
	const authored = original.filter((wrapper) => wrapper.name === FOOTNOTE);
	const authoredKeys = authored.map(key);
	const usedIds = new Set(authored.map((wrapper) => footnoteIdsInSource(wrapper.shell[0])[0]));
	let next = 0;
	for (const wrapper of candidate.filter((item) => item.name === FOOTNOTE)) {
		const found = authoredKeys.indexOf(key(wrapper), next);
		if (found !== -1) {
			// An authored footnote may stay where it was written, but not move
			// into a heading (or a different heading) or another footnote.
			if ((wrapper.inFootnote && !authored[found].inFootnote)
				|| (wrapper.inHeading && !sameHeadingPlace(wrapper.inHeading, authored[found].inHeading))) {
				invalid("A footnote cannot go inside a heading or another footnote");
			}
			next = found + 1;
			continue;
		}
		const [opening, closing] = wrapper.shell;
		const id = footnoteIdsInSource(opening)[0];
		if (!isNewFootnoteOpening(opening) || closing !== FOOTNOTE_CLOSING || usedIds.has(id)) {
			invalid("A writing component wrapper or its attributes changed");
		}
		if (wrapper.inFootnote || wrapper.inHeading) invalid("A footnote cannot go inside a heading or another footnote");
		usedIds.add(id);
	}
}
