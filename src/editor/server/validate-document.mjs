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


function protectedSource(document) {
	const regions = [];
	function visit(node) {
		if (isProtected(node)) {
			regions.push([node.type, document.source.slice(node.position.start.offset, node.position.end.offset)]);
			return;
		}
		for (const child of node.children ?? []) visit(child);
	}
	visit(document.body);
	return regions;
}

function componentWrappers(document) {
	const wrappers = [];
	function visit(node) {
		if (isWritingComponent(node)) {
			wrappers.push(JSON.stringify([node.name, ...componentShell(node, document.source)]));
		}
		for (const child of node.children ?? []) visit(child);
	}
	visit(document.body);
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
	if (JSON.stringify(protectedSource(original)) !== JSON.stringify(protectedSource(candidate))) {
		invalid("Protected MDX source changed");
	}
	assertComponentWrappers(componentWrappers(original), componentWrappers(candidate));
}

/**
 * Writing component shells are read-only, with one exception: the editor may
 * remove an authored Footnote, or add one in its own `<Footnote idName={N}>`
 * shape with a number no authored Footnote uses. Authored ones keep their order.
 */
function assertComponentWrappers(original, candidate) {
	const isFootnote = (wrapper) => JSON.parse(wrapper)[0] === FOOTNOTE;
	const others = (wrappers) => JSON.stringify(wrappers.filter((wrapper) => !isFootnote(wrapper)));
	if (others(original) !== others(candidate)) invalid("A writing component wrapper or its attributes changed");
	const authored = original.filter(isFootnote);
	const authoredIds = new Set(authored.map((wrapper) => footnoteIdsInSource(JSON.parse(wrapper)[1])[0]));
	let next = 0;
	for (const wrapper of candidate.filter(isFootnote)) {
		const found = authored.indexOf(wrapper, next);
		if (found !== -1) { next = found + 1; continue; }
		const [, opening, closing] = JSON.parse(wrapper);
		if (!isNewFootnoteOpening(opening) || closing !== FOOTNOTE_CLOSING
			|| authoredIds.has(footnoteIdsInSource(opening)[0])) {
			invalid("A writing component wrapper or its attributes changed");
		}
	}
}
