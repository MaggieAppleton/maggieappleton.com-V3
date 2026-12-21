import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

const slugs = ["edit-entry-first", "edit-entry-second"];
const note = (index) => `---
title: Editing while reading ${index + 1}
description: A disposable note for checking the Edit entry point.
startDate: 2026-12-18
updated: 2026-12-18
type: note
growthStage: seedling
draft: true
toc: true
---

[Read the other note](/${slugs[1 - index]})

${Array.from({ length: 24 }, (_, i) => `## Section ${i + 1}\n\nWriting starts with noticing something worth returning to. A small observation becomes a paragraph, and the paragraph becomes a way to think more carefully about the world.\n`).join("\n")}
`;

async function scroll(page, top) {
	await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), top);
}

async function capture(page, name) {
	const directory = process.env.EDITOR_ENTRY_EVIDENCE_DIR;
	if (!directory) return;
	await mkdir(directory, { recursive: true });
	await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

async function expectUpperRight(edit, page) {
	await expect(edit).toHaveCount(1);
	await expect.poll(async () => {
		const box = await edit.boundingBox();
		const { width } = page.viewportSize();
		return box && box.y >= 0 && box.y < 100 && box.x > width / 2
			&& box.x + box.width <= width && box.width <= 70 && box.height <= 36;
	}).toBe(true);
	// Visibility alone doesn't catch another sticky control covering the link.
	await expect(edit).toBeInViewport({ ratio: 1 });
	await edit.click({ trial: true });
	// The compact visible pill must still accept input across a 44px target.
	await expect.poll(() => edit.evaluate((link) => {
		const box = link.getBoundingClientRect();
		return [-21, 21].every((dy) => document.elementFromPoint(
			box.x + box.width / 2, box.y + box.height / 2 + dy,
		) === link);
	})).toBe(true);
}

test.describe.serial("Edit while reading a post", () => {
	let fixture;
	let server;

	test.beforeAll(async () => {
		test.setTimeout(240_000);
		fixture = await createFixtureProject({ name: "floating-edit-entry" });
		for (const [index, slug] of slugs.entries()) {
			await fixture.write(`src/content/notes/${slug}.mdx`, note(index));
		}
		server = await startFixtureServer(fixture.root, { timeout: 120_000 });
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	async function open(page, index = 0) {
		await page.goto(`${server.origin}/${slugs[index]}`, { waitUntil: "domcontentloaded" });
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Editing while reading ${index + 1}`);
		await page.evaluate(() => document.fonts.ready);
		return page.getByRole("link", { name: "Edit", exact: true });
	}

	test("follows the viewport, retains keyboard focus, and returns to the header", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		const edit = await open(page);
		await expect(edit).toBeInViewport({ ratio: 1 });
		await capture(page, "header");
		const headerBox = await edit.boundingBox();
		await edit.focus();
		await scroll(page, Math.max(0, headerBox.y - 32));
		await expect.poll(async () => (await edit.boundingBox())?.y).toBeCloseTo(32, 0);
		await scroll(page, headerBox.y + 32);
		await expectUpperRight(edit, page);
		await scroll(page, 1100);
		await expectUpperRight(edit, page);
		await expect(edit).toBeFocused();
		await expect(edit).toHaveAttribute("href", `/_editor?documentId=notes%3A${slugs[0]}`);
		await capture(page, "scrolled");
		await page.emulateMedia({ colorScheme: "dark" });
		await expectUpperRight(edit, page);
		await capture(page, "scrolled-dark");
		await page.emulateMedia({ colorScheme: "light" });
		await page.setViewportSize({ width: 320, height: 700 });
		await expectUpperRight(edit, page);
		await page.setViewportSize({ width: 1280, height: 800 });
		await scroll(page, 0);
		await expect.poll(async () => (await edit.boundingBox())?.y).toBeCloseTo(headerBox.y, 0);
		await expect(edit).toBeFocused();
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await expect(edit).toBeFocused();
	});

	test("a narrow screen has one reachable action that opens this note's editor", async ({ page }) => {
		await page.setViewportSize({ width: 320, height: 700 });
		await page.emulateMedia({ reducedMotion: "reduce" });
		const edit = await open(page);
		await expect(edit).toBeInViewport({ ratio: 1 });
		await capture(page, "narrow-header");
		await scroll(page, 1100);
		await expectUpperRight(edit, page);
		await capture(page, "narrow-scrolled");
		await edit.focus();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(`${server.origin}/_editor?documentId=notes%3A${slugs[0]}`);
		const body = page.getByRole("textbox", { name: "Article body" });
		await expect(body).toBeVisible({ timeout: 60_000 });
		await expect(body).toContainText("Writing starts with noticing");
	});

	test("client navigation replaces the edit destination and removes it on other pages", async ({ page }) => {
		// Exercise Astro's client navigation even though the site currently uses
		// native page transitions, so re-enabling ClientRouter stays safe.
		const layoutPath = "src/layouts/Layout.astro";
		const layout = await readFile(fixture.resolve(layoutPath), "utf8");
		await fixture.write(layoutPath, layout.replace('import Footer from', 'import { ClientRouter } from "astro:transitions";\nimport Footer from')
			.replace("<head>", "<head><ClientRouter />"));
		await page.setViewportSize({ width: 1280, height: 800 });
		await open(page);
		await page.evaluate(() => { window.editEntryNavigationSentinel = true; });
		await page.getByRole("link", { name: "Read the other note" }).focus();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(`${server.origin}/${slugs[1]}`);
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Editing while reading 2");
		expect(await page.evaluate(() => window.editEntryNavigationSentinel)).toBe(true);
		const edit = page.getByRole("link", { name: "Edit", exact: true });
		await scroll(page, 1100);
		await expectUpperRight(edit, page);
		await expect(edit).toHaveAttribute("href", `/_editor?documentId=notes%3A${slugs[1]}`);
		await scroll(page, 0);
		await page.getByRole("link", { name: "home", exact: true }).focus();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(`${server.origin}/`);
		await expect(edit).toHaveCount(0);
		await page.goBack();
		await expect(page).toHaveURL(`${server.origin}/${slugs[1]}`);
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Editing while reading 2");
		await scroll(page, 1100);
		await expectUpperRight(edit, page);
		await expect(edit).toHaveAttribute("href", `/_editor?documentId=notes%3A${slugs[1]}`);
	});
});
