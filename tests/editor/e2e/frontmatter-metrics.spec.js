import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";
import { todayISO } from "../../../src/editor/client/frontmatter-fields.mjs";

// Set EDITOR_PROOF_DIR to keep screenshots of the drawer and metrics pill.
const proofDir = process.env.EDITOR_PROOF_DIR;
async function shot(page, name) {
	if (proofDir) await page.screenshot({ path: join(proofDir, `${name}.png`) });
}

const slug = "frontmatter-drawer-fixture";
const path = `src/content/notes/${slug}.mdx`;
const prose = [
	"Orchard keepers review orchard paths before opening the garden. Each team records the weather and checks that every gate is ready for visitors.",
	"At midday the team compares notes, shares a meal, and chooses the next row to tend. The plan stays flexible when rain arrives or a neighbour needs help.",
	"A weekly review keeps the orchard healthy across the changing seasons. [TODO: answer this]",
];
const source = `---
title: "Orchard planning fixture"
description: "Synthetic prose for publishing fields and live reading metrics"
# Dates are calendar days
startDate: "2026-11-04"
updated: "2026-11-04"
type: "note"
topics: ["Artificial Intelligence", "Design"]
growthStage: "seedling" # still sprouting
draft: true
---

${prose.join("\n\n")}
`;

test.describe.serial("frontmatter drawer and reading metrics", () => {
	let fixture;
	let server;

	test.beforeAll(async () => {
		test.setTimeout(240_000);
		fixture = await createFixtureProject({ name: "editor-frontmatter-metrics" });
		await fixture.write(path, source);
		server = await startFixtureServer(fixture.root, { timeout: 120_000 });
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	async function openEditor(page) {
		await page.setViewportSize({ width: 1280, height: 860 });
		await page.goto(`${server.origin}/${slug}`, { waitUntil: "domcontentloaded" });
		await page.getByRole("link", { name: "Edit" }).click();
		const body = page.getByRole("textbox", { name: "Article body" });
		await expect(body).toBeVisible();
		return body;
	}

	test("edits draft, growth stage, topics, dates and contents and saves only those values", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page);
		await page.getByRole("button", { name: "Frontmatter" }).click();
		const drawer = page.getByRole("complementary", { name: "Frontmatter" });
		await expect(drawer).toBeVisible();
		await expect(drawer.getByRole("switch", { name: /Draft/ })).toHaveAttribute("aria-checked", "true");
		await expect(drawer.getByRole("radio", { name: "Seedling" })).toHaveAttribute("aria-checked", "true");
		await expect(drawer.getByText("Artificial Intelligence")).toBeVisible();
		await page.waitForTimeout(600);
		await shot(page, "1-drawer-open");

		await drawer.getByRole("switch", { name: /Draft/ }).click();
		await drawer.getByRole("radio", { name: "Evergreen" }).click();
		await drawer.getByRole("button", { name: "Remove Design" }).click();
		const topic = drawer.getByRole("combobox", { name: "Add topic" });
		// "Writ" suggests the site's existing "Writing" topic.
		await topic.fill("Writ");
		await expect(drawer.getByRole("option", { name: /^Writing/ })).toBeVisible();
		await shot(page, "2-topic-autocomplete");
		await topic.press("Enter");
		await topic.fill("Agent Time");
		await expect(drawer.getByRole("option", { name: /as a new topic/ })).toBeVisible();
		await topic.press("Enter");
		await drawer.getByRole("button", { name: "Set last tended to today" }).click();
		await drawer.getByRole("switch", { name: /Table of contents/ }).click();
		await page.getByRole("button", { name: "Save" }).click();

		const today = todayISO();
		const expected = source
			.replace('updated: "2026-11-04"', `updated: "${today}"`)
			.replace('topics: ["Artificial Intelligence", "Design"]', 'topics: ["Artificial Intelligence", "Writing", "Agent Time"]')
			.replace('growthStage: "seedling" # still sprouting', 'growthStage: "evergreen" # still sprouting')
			.replace("draft: true\n", "toc: true\n");
		await expect.poll(() => readFile(fixture.resolve(path), "utf8"), { timeout: 15_000 }).toBe(expected);
		await expect(page.getByRole("button", { name: "Save" })).toContainText("Saved");
		await expect(drawer.getByRole("switch", { name: /Draft/ })).toHaveAttribute("aria-checked", "false");
		await expect(drawer.getByText("Agent Time")).toBeVisible();
		await page.mouse.move(10, 10);
		await page.waitForTimeout(300);
		await shot(page, "3-drawer-edited-saved");

		// A reload shows the saved values, read back from disk.
		await page.reload({ waitUntil: "domcontentloaded" });
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
		await page.getByRole("button", { name: "Frontmatter" }).click();
		await expect(drawer.getByRole("radio", { name: "Evergreen" })).toHaveAttribute("aria-checked", "true");
		await expect(drawer.getByRole("switch", { name: /Table of contents/ })).toHaveAttribute("aria-checked", "true");
		await expect(drawer.getByRole("textbox", { name: "Last tended" })).toHaveValue(today);
		// Escape closes the drawer.
		await page.keyboard.press("Escape");
		await expect(drawer).toBeHidden();
	});

	test("word count and reading time update while typing", async ({ page }) => {
		test.setTimeout(120_000);
		const body = await openEditor(page);
		const metrics = page.locator(".editor-reading-metrics");
		await expect(metrics).toBeVisible();
		const words = metrics.locator('[data-metric="words"]');
		// The TODO marker isn't prose.
		const initial = prose.join(" ").replace("[TODO: answer this]", "").match(/[\p{L}\p{N}][\p{L}\p{N}’'-]*/gu).length;
		await expect(words).toHaveText(String(initial));
		await expect(metrics.locator('[data-metric="minutes"]')).toHaveText("1");
		await page.mouse.move(10, 10);
		await shot(page, "4-metrics-pill");

		await body.click();
		await page.evaluate(() => {
			const walker = document.createTreeWalker(document.querySelector(".editor-body"), NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				const offset = walker.currentNode.textContent.indexOf("orchard paths");
				if (offset < 0) continue;
				const range = document.createRange();
				range.setStart(walker.currentNode, offset + "orchard paths".length);
				range.collapse(true);
				const selection = window.getSelection();
				selection.removeAllRanges();
				selection.addRange(range);
				document.dispatchEvent(new Event("selectionchange"));
				return;
			}
			throw new Error("Missing fixture word boundary");
		});
		await page.keyboard.type(" Five more words go here", { delay: 20 });
		await expect(words).toHaveText(String(initial + 5), { timeout: 5_000 });
		await expect.poll(() => readFile(fixture.resolve(path), "utf8"), { timeout: 15_000 })
			.toContain(" Five more words go here ");
		assert.match(await metrics.getAttribute("aria-label"), new RegExp(`^${initial + 5} words, about 1 minute to read$`));
	});
});
