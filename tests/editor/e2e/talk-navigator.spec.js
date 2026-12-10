import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

// Slide badges, the slide frame following the caret, and the talk position bar,
// on the real 101-block Unreasonable Times transcript.
const contentPath = "src/content/talks/unreasonable-times.mdx";
const notePath = "src/content/notes/editor-talk-bar-note.mdx";
const slide = (number) => `.editor-body [data-slide="${number}"]`;
const shots = process.env.TALK_NAVIGATOR_SHOTS;

async function caretInto(page, number) {
	const paragraph = page.locator(`${slide(number)} p`).first();
	await paragraph.click();
	await paragraph.evaluate((element) => {
		const range = document.createRange();
		range.selectNodeContents(element);
		range.collapse(false);
		const selection = window.getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
		document.dispatchEvent(new Event("selectionchange"));
	});
}

const frameShows = (frame, sourceSlide, fragment) => frame.waitForFunction(([source, step]) => {
	const current = window.deck?.getCurrentSlide();
	const indices = window.deck?.getIndices();
	return current?.dataset.slideId === source && (indices?.f ?? -1) === step;
}, [sourceSlide, fragment]);

test.describe("Talk navigation while editing", () => {
	let fixture;
	let server;
	let source;

	test.beforeAll(async () => {
		test.setTimeout(240_000);
		fixture = await createFixtureProject({ name: "talk-navigator" });
		source = await readFile(fixture.resolve(contentPath), "utf8");
		await fixture.write(notePath, `---
title: A plain note
description: Nothing to do with talks.
type: note
startDate: 2026-10-16
updated: 2026-10-16
growthStage: seedling
topics: [Design]
draft: true
---

Plain prose with no slides.
`);
		server = await startFixtureServer(fixture.root, { timeout: 120_000 });
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	test.beforeEach(async ({ page }) => {
		await fixture.write(contentPath, source);
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.goto(`${server.origin}/_editor?documentId=talks%3Aunreasonable-times`);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
		await expect(page.locator(".editor-body [data-slide]")).toHaveCount(101);
	});

	test("labels every slide block without writing chrome into the source", async ({ page }) => {
		const labels = await page.locator(".editor-body [data-slide]").evaluateAll((steps) =>
			steps.map((step) => step.dataset.editorSlideLabel));
		expect(labels).toHaveLength(101);
		expect(labels[0]).toBe("Slide 1");
		expect(labels[3]).toBe("Slide 4 · step 1");
		expect(labels[5]).toBe("Slide 6 · step 3");
		expect(labels[100]).toBe("Slide 101");
		// The badge is a pseudo-element: visible, but no node or text in the editable body.
		const badge = await page.locator(slide(13)).evaluate((step) => getComputedStyle(step, "::before").content);
		expect(badge).toBe('"Slide 14"');
		await expect(page.locator(slide(13))).not.toContainText("Slide 14");
		if (shots) {
			await page.locator(slide(4)).evaluate((element) =>
				window.scrollTo(0, window.scrollY + element.getBoundingClientRect().top - innerHeight * 0.58));
			await expect(page.locator(`${slide(3)}[data-editor-slide-active]`)).toHaveCount(1);
			await page.waitForTimeout(1500);
			await page.screenshot({ path: `${shots}/badges.png` });
			await page.emulateMedia({ colorScheme: "dark" });
			await page.waitForTimeout(300);
			await page.screenshot({ path: `${shots}/badges-dark.png` });
			await page.emulateMedia({ colorScheme: "light" });
		}

		await caretInto(page, 13);
		await page.keyboard.insertText(" Badge check.");
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect.poll(() => readFile(fixture.resolve(contentPath), "utf8")).not.toBe(source);
		const saved = await readFile(fixture.resolve(contentPath), "utf8");
		expect(saved).not.toMatch(/editor-slide|Slide 14 ·|data-editor/u);
		const paragraph = source.split(/<div data-slide="13"[^>]*>\n\n/u)[1].split("\n\n")[0];
		expect(saved).toBe(source.replace(paragraph, `${paragraph} Badge check.`));
	});

	test("the slide frame follows the caret and the active block is framed", async ({ page }) => {
		const frame = page.frames().find((candidate) => candidate.url().includes("/talk-decks/unreasonable-times"));
		expect(frame).toBeTruthy();
		await frame.waitForFunction(() => window.deck?.isReady());
		const sourceOf = (number) => page.locator(slide(number)).getAttribute("data-source-slide");

		// Put block 14 well below the centre line, so scrolling alone would show block 13.
		await page.locator(slide(13)).evaluate((element) =>
			window.scrollTo(0, window.scrollY + element.getBoundingClientRect().top - innerHeight * 0.75));
		await expect(page.locator(`${slide(12)}[data-editor-slide-active]`)).toHaveCount(1);
		await caretInto(page, 13);
		await expect(page.locator(`${slide(13)}[data-editor-slide-active]`)).toHaveCount(1);
		await expect(page.locator(".editor-body [data-editor-slide-active]")).toHaveCount(1);
		await frameShows(frame, await sourceOf(13), -1);
		await expect(page.locator(".editor-talk-bar-position")).toHaveText("Slide 14 / 101");
		if (shots) await page.screenshot({ path: `${shots}/caret-sync.png` });

		// Typing keeps the caret's slide on screen.
		await page.keyboard.insertText(" Still here.");
		await page.waitForTimeout(400);
		await frameShows(frame, await sourceOf(13), -1);

		// A real scroll gesture hands the frame back to the page position.
		await page.mouse.move(1100, 500);
		await page.mouse.wheel(0, 2400);
		await expect(page.locator(`${slide(13)}[data-editor-slide-active]`)).toHaveCount(0);
		const following = await page.locator(".editor-body [data-editor-slide-active]").getAttribute("data-slide");
		expect(Number(following)).toBeGreaterThan(13);
		await frameShows(frame, await sourceOf(following), Number(await page.locator(slide(following)).getAttribute("data-fragment")));
	});

	test("the position bar steps and jumps through the talk", async ({ page }) => {
		const frame = page.frames().find((candidate) => candidate.url().includes("/talk-decks/unreasonable-times"));
		await frame.waitForFunction(() => window.deck?.isReady());
		const bar = page.getByRole("navigation", { name: "Talk position" });
		await page.locator(slide(2)).evaluate((element) =>
			window.scrollTo(0, window.scrollY + element.getBoundingClientRect().top - innerHeight * 0.3));
		await expect(bar).toBeVisible();
		await expect(bar.locator(".editor-talk-bar-position")).toHaveText("Slide 3 / 101");

		// The bar stays clear of the slide frame and the dock rail.
		const [barBox, frameBox, dockBox] = await Promise.all([
			bar.boundingBox(), page.locator(".editor-body .reveal-frame").boundingBox(), page.locator(".editor-dock").boundingBox()]);
		expect(barBox.y).toBeGreaterThanOrEqual(frameBox.y + frameBox.height);
		expect(barBox.x + barBox.width).toBeLessThan(dockBox.x);

		await bar.getByRole("button", { name: "Next slide" }).click();
		await expect(bar.locator(".editor-talk-bar-position")).toHaveText("Slide 4 / 101 · step 1");
		await expect(page.locator(`${slide(3)}[data-editor-slide-active]`)).toHaveCount(1);
		await frameShows(frame, "github-next-projects", 0);
		await bar.getByRole("button", { name: "Previous slide" }).click();
		await expect(bar.locator(".editor-talk-bar-position")).toHaveText("Slide 3 / 101");

		await bar.locator(".editor-talk-bar-position").click();
		const dialog = page.getByRole("dialog", { name: "Jump to slide" });
		await expect(dialog).toBeVisible();
		await expect(dialog.locator("[aria-current]")).toContainText("3");
		await expect(dialog.getByRole("button", { name: /^Slide 4 · step 1:/u })).toContainText("step 1");
		if (shots) await page.screenshot({ path: `${shots}/jump-list.png` });
		await dialog.getByRole("searchbox", { name: "Find a slide" }).fill("72");
		await page.keyboard.press("Enter");
		await expect(dialog).toBeHidden();
		await expect(bar.locator(".editor-talk-bar-position")).toHaveText("Slide 72 / 101");
		await expect(page.locator(`${slide(71)}[data-editor-slide-active]`)).toHaveCount(1);
		await frameShows(frame, await page.locator(slide(71)).getAttribute("data-source-slide"),
			Number(await page.locator(slide(71)).getAttribute("data-fragment")));
		const blockTop = await page.locator(slide(71)).evaluate((element) => element.getBoundingClientRect().top / innerHeight);
		expect(blockTop).toBeLessThan(0.5);
		if (shots) await page.screenshot({ path: `${shots}/after-jump.png` });

		// The caret lands in the chosen block, so typing goes there.
		await page.keyboard.insertText("Jumped. ");
		await expect(page.locator(`${slide(71)} p`).first()).toContainText("Jumped.");
	});

	test("notes keep the plain editor", async ({ page }) => {
		await page.goto(`${server.origin}/_editor?documentId=notes%3Aeditor-talk-bar-note`);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
		await expect(page.locator(".editor-talk-bar")).toHaveCount(0);
		await expect(page.locator("[data-editor-slide-label]")).toHaveCount(0);
	});
});
