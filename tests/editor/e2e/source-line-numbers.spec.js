import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

const path = "src/content/notes/source-line-numbers.mdx";
const source = `---
title: Source line numbers
description: A disposable editor fixture
startDate: 2026-12-08
updated: 2026-12-08
type: note
growthStage: seedling
draft: true
---

Opening paragraph.

## Middle heading

Closing paragraph.
`;

test("visual gutter matches the MDX file before and after inserting a paragraph", async ({ page }) => {
	test.setTimeout(180_000);
	const fixture = await createFixtureProject({ name: "source-line-numbers" });
	let server;
	try {
		await fixture.write(path, source);
		server = await startFixtureServer(fixture.root, { timeout: 120_000, autosaveIdleMs: 60_000 });
		await page.goto(`${server.origin}/_editor?documentId=notes:source-line-numbers`);
		const body = page.getByRole("textbox", { name: "Article body" });
		const block = (text) => body.locator(":scope > *").filter({ hasText: text });
		const blocks = [
			["Opening paragraph.", "Opening paragraph."],
			["Middle heading", "## Middle heading"],
			["Closing paragraph.", "Closing paragraph."],
		];
		async function expectDiskLines(expectedBlocks) {
			const lines = (await readFile(fixture.resolve(path), "utf8")).split(/\r?\n/);
			for (const [text, markdown] of expectedBlocks) {
				const line = lines.indexOf(markdown) + 1;
				expect(line).toBeGreaterThan(0);
				await expect(block(text)).toHaveAttribute("data-source-line", String(line));
			}
		}
		await expectDiskLines(blocks);
		await body.getByText("Opening paragraph.").click();
		await page.keyboard.press("Control+Home");
		await page.keyboard.insertText("Inserted paragraph.");
		await page.keyboard.press("Enter");
		await expect(block("Middle heading")).toHaveAttribute("data-source-line", "15");
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect.poll(() => readFile(fixture.resolve(path), "utf8")).toContain("Inserted paragraph.");
		await expectDiskLines([["Inserted paragraph.", "Inserted paragraph."], ...blocks]);
	} finally {
		try { await server?.stop(); }
		finally { await fixture.cleanup(); }
	}
});
