import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

const frontmatter = (index) => `---\ntitle: Quote toggle test ${index}\ndescription: Quote toggle description\nstartDate: 2026-12-08\nupdated: 2026-12-08\ntype: note\ngrowthStage: seedling\ndraft: true\n---\n\n`;
const body = "Opening paragraph before the quote.\n\n> Pasted passage with [a link](https://example.com)\n> and *some italics* across two lines.\n>\n> A second quoted paragraph.\n\nClosing paragraph after the quote.\n";
const unquoted = "Opening paragraph before the quote.\n\nPasted passage with [a link](https://example.com)\nand *some italics* across two lines.\n\nA second quoted paragraph.\n\nClosing paragraph after the quote.\n";

test.describe("quote toggle", () => {
	let fixture;
	let server;
	const slugs = [];
	const file = (index) => fixture.resolve(`src/content/notes/${slugs[index]}.mdx`);
	const shots = process.env.QUOTE_SHOTS;

	test.beforeAll(async () => {
		test.setTimeout(240_000);
		fixture = await createFixtureProject({ name: "editor-quote-toggle" });
		for (let index = 0; index < 4; index++) {
			slugs.push(`quote-toggle-${index}-${randomUUID().slice(0, 8)}`);
			await fixture.write(`src/content/notes/${slugs[index]}.mdx`, frontmatter(index) + body);
		}
		server = await startFixtureServer(fixture.root, { timeout: 120_000 });
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	async function openEditor(page, index) {
		await page.routeWebSocket("**", (socket) => socket.close());
		const destination = `${server.origin}/_editor?documentId=notes:${slugs[index]}`;
		await expect.poll(async () => {
			try {
				return (await page.goto(destination, { waitUntil: "domcontentloaded" }))?.status();
			} catch (error) {
				if (String(error).includes("net::ERR_ABORTED")) return 0;
				throw error;
			}
		}, { timeout: 30_000, intervals: [250, 500, 1_000] }).toBe(200);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
	}

	// Click into the text, then set the exact caret or range the test needs.
	async function select(page, text, start, end = start) {
		await page.locator(".editor-body").getByText(text, { exact: false }).first().click();
		await page.evaluate(({ text, start, end }) => {
			const walker = document.createTreeWalker(document.querySelector(".editor-body"), NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				const index = walker.currentNode.textContent.indexOf(text);
				if (index === -1) continue;
				const range = document.createRange();
				range.setStart(walker.currentNode, index + start);
				range.setEnd(walker.currentNode, index + end);
				window.getSelection().removeAllRanges();
				window.getSelection().addRange(range);
				document.dispatchEvent(new Event("selectionchange"));
				return;
			}
			throw new Error(`Cannot find ${text}`);
		}, { text, start, end });
	}

	async function save(page) {
		const button = page.getByRole("button", { name: "Save" });
		await expect(button).toBeEnabled();
		await button.click();
		await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
	}

	// Same framing for the before and after screenshots.
	async function frame(page) {
		await page.evaluate(() => {
			const opening = [...document.querySelectorAll(".editor-body p")].find((p) => p.textContent.startsWith("Opening"));
			window.scrollBy(0, opening.getBoundingClientRect().top - 120);
		});
	}

	const savedBody = async (index) => (await readFile(file(index), "utf8")).slice(frontmatter(index).length);

	test("a caret in a quote shows a pressed Quote button that unwraps the quote", async ({ page }) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 1100, height: 760 });
		await openEditor(page, 0);
		await expect(page.locator(".editor-body blockquote")).toHaveCount(1);
		const menu = page.getByRole("group", { name: "Selection formatting" });
		await select(page, "A second quoted paragraph.", 4);
		const quote = menu.getByRole("button", { name: "Quote" });
		await expect(quote).toHaveAttribute("aria-pressed", "true");
		await expect(menu.getByRole("button")).toHaveCount(1);
		if (shots) {
			await frame(page);
			await expect(quote).toBeVisible();
			await page.screenshot({ path: join(shots, "before.png") });
		}
		await quote.click();
		await expect(page.locator(".editor-body blockquote")).toHaveCount(0);
		await expect(page.locator(".editor-body > p")).toHaveCount(4);
		await expect(page.locator(".editor-body a", { hasText: "a link" })).toHaveCount(1);
		await expect(page.locator(".editor-body em", { hasText: "some italics" })).toHaveCount(1);
		await expect(menu).toBeHidden();
		if (shots) {
			await frame(page);
			await page.screenshot({ path: join(shots, "after.png") });
		}
		await save(page);
		expect(await savedBody(0)).toBe(unquoted);
	});

	test("a selection of normal paragraphs is quoted, and quoted text toggles back", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page, 1);
		const menu = page.getByRole("group", { name: "Selection formatting" });
		await select(page, "Closing paragraph", 0, 7);
		await expect(menu.getByRole("button", { name: "Bold" })).toBeVisible();
		await expect(menu.getByRole("button", { name: "Quote" })).toHaveAttribute("aria-pressed", "false");
		await menu.getByRole("button", { name: "Quote" }).click();
		await expect(page.locator(".editor-body blockquote")).toHaveCount(2);
		await save(page);
		expect(await savedBody(1)).toBe(body.replace("\nClosing paragraph", "\n> Closing paragraph"));

		await select(page, "Pasted passage", 0, 6);
		await expect(menu.getByRole("button", { name: "Quote" })).toHaveAttribute("aria-pressed", "true");
		await menu.getByRole("button", { name: "Quote" }).click();
		await save(page);
		expect(await savedBody(1)).toBe("Opening paragraph before the quote.\n\nPasted passage with [a link](https://example.com)\nand *some italics* across two lines.\n\n> A second quoted paragraph.\n\n> Closing paragraph after the quote.\n");
	});

	test("Backspace at the start of a quote unwraps its first paragraph", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page, 2);
		await select(page, "A second quoted", 2);
		await page.keyboard.press("Backspace");
		await expect(page.locator(".editor-body blockquote")).toContainText("Asecond quoted");
		await select(page, "Pasted passage", 0);
		await page.keyboard.press("Backspace");
		await expect(page.locator(".editor-body blockquote")).toHaveCount(1);
		await expect(page.locator(".editor-body blockquote")).not.toContainText("Pasted passage");
		await page.keyboard.type("Now ");
		await save(page);
		expect(await savedBody(2)).toBe("Opening paragraph before the quote.\n\nNow Pasted passage with [a link](https://example.com)\nand *some italics* across two lines.\n\n> Asecond quoted paragraph.\n\nClosing paragraph after the quote.\n");
	});

	test("typing inside a quote hides the caret Quote button until the caret moves", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page, 3);
		const menu = page.getByRole("group", { name: "Selection formatting" });
		await select(page, "A second quoted", 1);
		await expect(menu.getByRole("button", { name: "Quote" })).toBeVisible();
		await page.keyboard.type("x");
		await expect(menu).toBeHidden();
		await page.keyboard.press("ArrowRight");
		await expect(menu.getByRole("button", { name: "Quote" })).toBeVisible();
	});
});
