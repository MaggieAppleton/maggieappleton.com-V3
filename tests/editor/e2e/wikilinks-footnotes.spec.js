import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

// Set EDITOR_PROOF_DIR to keep screenshots of the popovers for review.
const proofDir = process.env.EDITOR_PROOF_DIR;

const frontmatter = (title, type = "note") => `---\ntitle: ${title}\ndescription: ${title} description\nstartDate: 2026-09-25\nupdated: 2026-09-25\ntype: ${type}\ngrowthStage: seedling\ndraft: true\n---\n\n`;

test.describe("wiki links, footnotes and patterns", () => {
	let fixture;
	let server;
	const id = randomUUID().slice(0, 8);
	const docs = {
		pick: `wiki-pick-${id}`,
		card: `wiki-card-${id}`,
		footnote: `footnote-add-${id}`,
		remove: `footnote-remove-${id}`,
		pattern: `pattern-edit-${id}`,
		review: `wiki-review-${id}`,
		punct: `punctuated-${id}`,
		sharedA: `shared-a-${id}`,
		sharedB: `shared-b-${id}`,
		sharedC: `shared-c-${id}`,
		reference: `wiki-reference-${id}`,
	};
	const shared = `Shared Fixture Title ${id}`;
	const published = (title, extra = "") => `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(`${title} description`)}\nstartDate: 2026-09-25\nupdated: 2026-09-25\ntype: note\ngrowthStage: budding\n${extra}---\n\nBody.\n`;
	const notePath = (slug) => `src/content/notes/${slug}.mdx`;
	const read = (path) => readFile(fixture.resolve(path), "utf8");

	test.beforeAll(async () => {
		test.setTimeout(300_000);
		fixture = await createFixtureProject({ name: "editor-wikilinks-footnotes" });
		await fixture.write(notePath(docs.pick), `${frontmatter("Wiki picker test")}A paragraph about the web here.\n\nAnother paragraph.\n`);
		await fixture.write(notePath(docs.card), `${frontmatter("Wiki card test")}Read [[Cozy Web]] for context.\n\nAlso see [[Command K Bars]] today.\n\nUnlink [[dark forest theory]] here.\n`);
		await fixture.write(notePath(docs.footnote), `${frontmatter("Footnote add test")}The garden makes a bold claim about growth.\n\nA second paragraph.<Footnote idName={1}>An authored note.</Footnote> Then more.\n`);
		await fixture.write(notePath(docs.remove), `${frontmatter("Footnote remove test")}Keep this sentence.<Footnote idName={1}>Remove this note.</Footnote> And this one.\n\nShortcut paragraph here.\n`);
		await fixture.write(`src/content/patterns/${docs.pattern}.mdx`, `${frontmatter("Pattern edit test", "pattern")}Pattern prose to edit.<Footnote idName={1}>A pattern footnote.</Footnote>\n`);
		await fixture.write(notePath(docs.review), `${frontmatter("Wiki review test")}Escape paragraph here.\n\nPunctuation paragraph here.\n\nShared paragraph here.\n\nFootnote paragraph here.\n`);
		await fixture.write(notePath(docs.punct), published("A *Starred* {Curly} & Note"));
		// Pathnames sort shared-a first, so it owns the title; b has an alias of its own; c has nothing left.
		await fixture.write(notePath(docs.sharedA), published(shared));
		await fixture.write(notePath(docs.sharedB), published(shared, `aliases: [${JSON.stringify(`${shared} talk`)}]\n`));
		await fixture.write(notePath(docs.sharedC), published(shared));
		await fixture.write(notePath(docs.reference), `${frontmatter("Wiki reference test")}Authored [[Command K Bars]] link.\n\nPicker paragraph here.\n\n[Command K Bars]: https://example.com\n`);
		server = await startFixtureServer(fixture.root, { timeout: 150_000 });
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	async function openEditor(page, documentId) {
		await page.routeWebSocket("**", (socket) => socket.close());
		const destination = `${server.origin}/_editor?documentId=${documentId}`;
		await expect.poll(async () => {
			try {
				return (await page.goto(destination, { waitUntil: "domcontentloaded" }))?.status();
			} catch (error) {
				if (String(error).includes("net::ERR_ABORTED")) return 0;
				throw error;
			}
		}, { timeout: 60_000, intervals: [250, 500, 1_000] }).toBe(200);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
	}

	/** Put the caret (or a selection) at a phrase in the article body. */
	async function select(page, text, { collapseTo = "end", length = text.length, start = 0 } = {}) {
		await page.locator(".editor-body").getByText(text, { exact: false }).first().click();
		await page.evaluate(({ text, collapseTo, length, start }) => {
			const root = document.querySelector(".editor-body");
			const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				const index = walker.currentNode.textContent.indexOf(text);
				if (index === -1) continue;
				const range = document.createRange();
				const from = index + start;
				if (collapseTo === "end") range.setStart(walker.currentNode, from + length);
				else range.setStart(walker.currentNode, from);
				range.setEnd(walker.currentNode, collapseTo === "none" ? from + length
					: collapseTo === "end" ? from + length : from);
				const selection = window.getSelection();
				selection.removeAllRanges();
				selection.addRange(range);
				document.dispatchEvent(new Event("selectionchange"));
				return;
			}
			throw new Error(`Cannot find ${text}`);
		}, { text, collapseTo, length, start });
	}

	async function save(page) {
		const button = page.getByRole("button", { name: "Save" });
		await expect(button).toBeEnabled();
		await button.click();
		await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
	}

	/** Screenshot the area around the given elements, for the review card. */
	async function proof(page, name, ...locators) {
		if (!proofDir) return;
		await page.waitForTimeout(150);
		const boxes = (await Promise.all(locators.map((locator) => locator.first().boundingBox()))).filter(Boolean);
		const pad = 36;
		const left = Math.max(0, Math.min(...boxes.map((box) => box.x)) - pad);
		const top = Math.max(0, Math.min(...boxes.map((box) => box.y)) - pad);
		const right = Math.min(page.viewportSize().width, Math.max(...boxes.map((box) => box.x + box.width)) + pad);
		const bottom = Math.min(page.viewportSize().height, Math.max(...boxes.map((box) => box.y + box.height)) + pad);
		await page.screenshot({ path: join(proofDir, `${name}.png`),
			clip: { x: left, y: top, width: right - left, height: bottom - top } });
	}

	const paragraph = (page, text) => page.locator(".editor-body p", { hasText: text });

	test("typing [[ opens a fuzzy picker and inserts an exact wiki link", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, `notes:${docs.pick}`);
		await select(page, "about the web");
		await page.keyboard.type(" [[cozy");
		const picker = page.getByTestId("wiki-link-picker");
		await expect(picker).toBeVisible();
		await expect(picker.getByRole("option").first()).toContainText("The Dark Forest and the Cozy Web");
		await expect(picker.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
		await proof(page, "wiki-picker", paragraph(page, "about the web"), picker);
		await page.keyboard.type(" kbar");
		await expect(picker.getByRole("option")).toHaveCount(0);
		for (let index = 0; index < 5; index++) await page.keyboard.press("Backspace");
		await expect(picker.getByRole("option").first()).toContainText("The Dark Forest and the Cozy Web");
		// Arrow keys move the highlight; Escape dismisses without touching the text.
		await page.keyboard.press("Escape");
		await expect(picker).toBeHidden();
		await page.keyboard.type(" web");
		await expect(picker).toBeHidden();
		for (let index = 0; index < 4; index++) await page.keyboard.press("Backspace");
		// Typing again after a fresh [[ reopens it.
		for (let index = 0; index < 6; index++) await page.keyboard.press("Backspace");
		await page.keyboard.type("[[command k");
		await expect(picker).toBeVisible();
		await expect(picker.getByRole("option").first()).toContainText("Command K Bars");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("Enter");
		await expect(picker).toBeHidden();
		// The caret lands after the space that follows the link, as in other autocompletes.
		await page.keyboard.type("works ");
		await expect(page.locator(".editor-body .editor-wiki-link")).toHaveText("[[Command K Bars]]");
		await save(page);
		await expect.poll(() => read(notePath(docs.pick)))
			.toContain("A paragraph about the web [[Command K Bars]] works here.\n");

		// Tab inserts too, matching on an alias but writing the title.
		await select(page, "Another paragraph");
		await page.keyboard.type(" [[cozy web");
		await expect(picker.getByRole("option").first()).toContainText("“Cozy Web”");
		await page.keyboard.press("Tab");
		await save(page);
		await expect.poll(() => read(notePath(docs.pick)))
			.toContain("Another paragraph [[The Dark Forest and the Cozy Web]].\n");
	});

	test("a wiki link stays one beside a reference definition with its label", async ({ page }) => {
		await openEditor(page, `notes:${docs.reference}`);
		await expect(paragraph(page, "Authored").locator(".editor-wiki-link")).toHaveText("[[Command K Bars]]");
		await select(page, "Picker paragraph");
		await page.keyboard.type(" [[command k");
		const picker = page.getByTestId("wiki-link-picker");
		await expect(picker.getByRole("option").first()).toContainText("Command K Bars");
		await page.keyboard.press("Enter");
		await save(page);
		// The new token is spelled so the definition does not claim it; the definition stays.
		await expect.poll(() => read(notePath(docs.reference))).toContain("Picker paragraph [[&#67;ommand K Bars]] here.\n");
		const saved = await read(notePath(docs.reference));
		assert.ok(saved.includes("Authored [[Command K Bars]] link.\n") && saved.endsWith("[Command K Bars]: https://example.com\n"), saved);
		await page.reload();
		await expect(page.locator(".editor-body .editor-wiki-link")).toHaveText(["[[Command K Bars]]", "[[Command K Bars]]"]);
	});

	test("clicking a wiki link previews, retargets, switches alias and unlinks it", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, `notes:${docs.card}`);
		await page.locator(".editor-body .editor-wiki-link", { hasText: "[[Cozy Web]]" }).click();
		const card = page.getByTestId("wiki-link-card");
		await expect(card).toBeVisible();
		await expect(card.getByRole("link", { name: /The Dark Forest and the Cozy Web/u })).toHaveAttribute("href", "/cozy-web");
		await expect(card).toContainText("budding");
		await expect(card.getByRole("button", { name: "Cozy Web", exact: true })).toHaveAttribute("aria-pressed", "true");
		await proof(page, "wiki-card", paragraph(page, "for context"), card);
		await card.getByRole("button", { name: "dark forest theory", exact: true }).click();
		await expect(page.locator(".editor-body .editor-wiki-link").first()).toHaveText("[[dark forest theory]]");

		await card.getByRole("button", { name: "Change target" }).click();
		await card.getByRole("combobox", { name: "Search the garden" }).fill("garden history");
		await expect(card.getByRole("option").first()).toContainText("A Brief History & Ethos of the Digital Garden");
		await proof(page, "wiki-card-retarget", paragraph(page, "for context"), card);
		await page.keyboard.press("Enter");
		await expect(page.locator(".editor-body .editor-wiki-link").first())
			.toHaveText("[[A Brief History & Ethos of the Digital Garden]]");
		await page.keyboard.press("Escape");
		await expect(card).toBeHidden();

		await page.locator(".editor-body .editor-wiki-link", { hasText: "[[dark forest theory]]" }).click();
		await card.getByRole("button", { name: "Unlink" }).click();
		await expect(card).toBeHidden();
		await save(page);
		await expect.poll(() => read(notePath(docs.card))).toContain("Unlink dark forest theory here.\n");
		const saved = await read(notePath(docs.card));
		expect(saved).toContain("Read [[A Brief History & Ethos of the Digital Garden]] for context.\n");
		expect(saved).toContain("Also see [[Command K Bars]] today.\n");
	});

	test("adds a footnote after a selected phrase, formats it, saves and reloads", async ({ page }) => {
		// Below 1420px the site collapses footnotes behind their number.
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, `notes:${docs.footnote}`);
		await select(page, "bold claim", { collapseTo: "none" });
		const menu = page.getByTestId("selection-menu");
		await expect(menu).toBeVisible();
		await proof(page, "footnote-menu", paragraph(page, "bold claim"), menu);
		await menu.getByRole("button", { name: "Add footnote" }).click();
		const controls = page.getByTestId("footnote-controls");
		// The page counts footnotes in order; this one is first, with the next free idName.
		await expect(controls).toContainText("Footnote 1");
		await expect(controls).toHaveAttribute("data-id-name", "2");
		await page.keyboard.type("Says who? See the record and this.", { delay: 20 });
		await select(page, "the record", { collapseTo: "none" });
		await page.keyboard.press("ControlOrMeta+i");
		await select(page, "this.", { collapseTo: "none", length: 4 });
		await page.keyboard.press("ControlOrMeta+b");
		await select(page, "Says who?");
		await proof(page, "footnote-editing", paragraph(page, "bold claim"), page.getByTestId("footnote-controls"));
		await save(page);
		const expected = "The garden makes a bold claim<Footnote idName={2}>Says who? See *the record* and **this**.</Footnote> about growth.";
		await expect.poll(() => read(notePath(docs.footnote))).toContain(expected);

		// Editing an authored footnote in place, after opening it from its number.
		await page.locator(".editor-body .footnote-number").nth(1).click();
		await select(page, "An authored note");
		await page.keyboard.type(", revised");
		await save(page);
		await expect.poll(() => read(notePath(docs.footnote))).toContain("<Footnote idName={1}>An authored note, revised.</Footnote>");

		await page.reload();
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
		await expect(page.locator('.editor-body [data-writing-component="Footnote"]')).toHaveCount(2);
		await expect(page.locator(".editor-body .footnote").first()).toContainText("Says who? See the record and this.");
		await expect(page.locator(".editor-body .footnote em").first()).toHaveText("the record");
	});

	test("removes footnotes with the toolbar and with Backspace when empty", async ({ page }) => {
		// Wide enough for margin notes.
		await page.setViewportSize({ width: 1500, height: 860 });
		await openEditor(page, `notes:${docs.remove}`);
		await select(page, "Remove this note");
		const controls = page.getByTestId("footnote-controls");
		await expect(controls).toContainText("Footnote 1");
		await proof(page, "footnote-remove", paragraph(page, "Keep this sentence"), controls);
		await controls.getByRole("button", { name: "Remove footnote" }).click();
		await expect(page.locator('.editor-body [data-writing-component="Footnote"]')).toHaveCount(0);
		await save(page);
		await expect.poll(() => read(notePath(docs.remove)))
			.toContain("Keep this sentence. And this one.\n");

		// The shortcut adds an empty footnote at the caret; Backspace takes it away again.
		await select(page, "Shortcut paragraph");
		await page.keyboard.press("ControlOrMeta+Shift+f");
		await expect(controls).toContainText("Footnote 1");
		await expect(page.locator('.editor-body [data-writing-component="Footnote"]')).toHaveCount(1);
		await page.keyboard.type("x");
		await page.keyboard.press("Backspace");
		await page.keyboard.press("Backspace");
		await expect(page.locator('.editor-body [data-writing-component="Footnote"]')).toHaveCount(0);
		await page.keyboard.type("!");
		await save(page);
		const saved = await read(notePath(docs.remove));
		expect(saved).toContain("Shortcut paragraph! here.\n");
		expect(saved).not.toContain("<Footnote");
	});

	test("opens and saves a pattern", async ({ page }) => {
		await page.setViewportSize({ width: 1500, height: 860 });
		await openEditor(page, `patterns:${docs.pattern}`);
		await select(page, "Pattern prose to edit");
		await page.keyboard.type(" and keep");
		await select(page, "A pattern footnote");
		await page.keyboard.type(" Edited");
		await save(page);
		await expect.poll(() => read(`src/content/patterns/${docs.pattern}.mdx`))
			.toContain("Pattern prose to edit and keep.<Footnote idName={1}>A pattern footnote Edited.</Footnote>\n");
	});

	test("review fixes: reopening after Esc, punctuated titles, shared titles, footnote validation", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, `notes:${docs.review}`);
		const picker = page.getByTestId("wiki-link-picker");

		// Esc, then delete the [[ and retype it at the same place without pausing.
		await select(page, "Escape paragraph");
		await page.keyboard.type(" [[");
		await expect(picker).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(picker).toBeHidden();
		// Hold animation frames, as a busy page would, so the frame-based refresh
		// only sees the end state: the same [[ at the same place.
		await page.evaluate(() => {
			const queue = new Map();
			let next = 1;
			window.__heldFrames = { queue, raf: window.requestAnimationFrame, caf: window.cancelAnimationFrame };
			window.requestAnimationFrame = (callback) => { queue.set(next, callback); return next++; };
			window.cancelAnimationFrame = (handle) => { queue.delete(handle); };
		});
		await page.keyboard.press("Backspace");
		await page.keyboard.press("Backspace");
		await page.keyboard.type("[[");
		await page.evaluate(() => {
			const { queue, raf, caf } = window.__heldFrames;
			window.requestAnimationFrame = raf;
			window.cancelAnimationFrame = caf;
			for (const callback of queue.values()) callback(performance.now());
		});
		await expect(picker).toBeVisible();
		await page.keyboard.press("Escape");
		for (let index = 0; index < 2; index++) await page.keyboard.press("Backspace");

		// "Gas Town’s …" keeps a curly apostrophe the site's lookup straightens, so no name reaches it.
		await select(page, "Escape paragraph here.");
		await page.keyboard.type(" [[gas town");
		await expect(picker).toBeVisible();
		await expect(picker.getByRole("option").filter({ hasText: "Gas Town" })).toHaveCount(0);
		await page.keyboard.press("Escape");
		// GFM would make this a URL link, so it is never turned into a wiki link.
		await page.keyboard.type(" www.example.com]]");
		await expect(page.locator(".editor-body .editor-wiki-link")).toHaveCount(0);
		for (let index = 0; index < " [[gas town www.example.com]]".length; index++) await page.keyboard.press("Backspace");

		// A title with Markdown and MDX punctuation saves as a link that parses back.
		await select(page, "Punctuation paragraph");
		await page.keyboard.type(" [[starred curl");
		await expect(picker.getByRole("option").first()).toContainText("A *Starred* {Curly} & Note");
		// Enter straight after a keystroke, before the picker's frame refresh has
		// seen it: hold frames so the last letter is typed but not yet in the picker.
		await page.evaluate(() => {
			window.__heldFrames = { raf: window.requestAnimationFrame };
			window.requestAnimationFrame = () => 0;
		});
		await page.keyboard.type("y");
		await page.keyboard.press("Enter");
		await page.evaluate(() => { window.requestAnimationFrame = window.__heldFrames.raf; });
		await expect(page.locator(".editor-body .editor-wiki-link")).toHaveText("[[A *Starred* {Curly} & Note]]");

		// Of three pages sharing a title, the picker offers only those a name reaches.
		await select(page, "Shared paragraph");
		await page.keyboard.type(` [[${shared.toLowerCase()}`);
		const options = picker.getByRole("option").filter({ hasText: shared });
		await expect(options).toHaveCount(2);
		await expect(options.nth(1)).toContainText(`links as “${shared} talk”`);
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await save(page);
		await expect.poll(() => read(notePath(docs.review))).toContain(
			`Punctuation paragraph [[A \\*Starred\\* \\{Curly} & Note]] here.\n\nShared paragraph [[${shared} talk]] here.\n`);
		await page.reload();
		await expect(page.locator(".editor-body .editor-wiki-link").first()).toHaveText("[[A *Starred* {Curly} & Note]]");
		await page.locator(".editor-body .editor-wiki-link", { hasText: `${shared} talk` }).click();
		await expect(page.getByTestId("wiki-link-card").getByRole("link")).toHaveAttribute("href", `/${docs.sharedB}`);
		await page.keyboard.press("Escape");

		// The server refuses footnotes the editor would never write.
		const statuses = await page.evaluate(async ({ documentId }) => {
			const { token } = JSON.parse(document.getElementById("local-editor-bootstrap").textContent);
			const headers = { "X-Local-Editor-Token": token };
			const current = await (await fetch(`/_editor/api/document?documentId=${encodeURIComponent(documentId)}`, { headers })).json();
			const put = async (source) => (await fetch("/_editor/api/document", { method: "PUT",
				headers: { ...headers, "Content-Type": "application/json" },
				body: JSON.stringify({ documentId, baseRevision: current.revision, requestId: crypto.randomUUID(), source }) })).status;
			const add = (text) => current.source.replace("Footnote paragraph here.", text);
			return [
				await put(add("Footnote paragraph<Footnote idName={1}>A.</Footnote> <Footnote idName={1}>B.</Footnote> here.")),
				await put(add("Footnote paragraph<Footnote idName={1}>A<Footnote idName={2}>B.</Footnote></Footnote> here.")),
				await put(add("## Heading<Footnote idName={1}>A.</Footnote>")),
			];
		}, { documentId: `notes:${docs.review}` });
		expect(statuses).toEqual([422, 422, 422]);
		expect(await read(notePath(docs.review))).not.toContain("<Footnote");
	});
});
