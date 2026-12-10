import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

// Slide labels and the slide frame following the caret, on the real
// 101-block Unreasonable Times transcript.
const contentPath = "src/content/talks/unreasonable-times.mdx";
const notePath = "src/content/notes/editor-talk-slides-note.mdx";
const imageTalkPath = "src/content/talks/editor-image-talk.mdx";
const longProse = (words) => Array.from({ length: 4 }, () => words).join(" ");
const slide = (number) => `.editor-body [data-slide="${number}"]`;
const shots = process.env.TALK_SLIDES_SHOTS;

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

test.describe("Talk slide labels while editing", () => {
	let fixture;
	let server;
	let source;

	test.beforeAll(async () => {
		test.setTimeout(240_000);
		fixture = await createFixtureProject({ name: "talk-slides" });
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
		// An image-only scrollytalk: Scrollama swaps the images, there is no Reveal frame.
		await fixture.write(imageTalkPath, `---
title: Image talk fixture
description: Slides as plain images.
type: talk
startDate: 2026-10-16
updated: 2026-10-16
growthStage: seedling
topics: [Design]
conferences: []
cover: ../../images/posts/fortune-telling/13-title.webp
draft: true
---

import ScrollyTalkSection from "../../components/mdx/ScrollyTalkSection.astro";

<ScrollyTalkSection images={["/images/posts/fortune-telling/01-hello.webp", "/images/posts/fortune-telling/02-i-m-maggie.webp", "/images/posts/fortune-telling/03-nominally.webp"]}>

<div data-slide="0">

${longProse("The first slide's transcript.")}

</div>

<div data-slide="1">

${longProse("The second slide's transcript.")}

</div>

<div data-slide="2">

${longProse("The third slide's transcript.")}

</div>

</ScrollyTalkSection>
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

	test("an image-only talk's image follows the caret, then the scroll after hand-back", async ({ page }) => {
		await page.goto(`${server.origin}/_editor?documentId=talks%3Aeditor-image-talk`);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
		const shownImage = () => page.locator(".editor-body .scrolly-img.active").getAttribute("data-img-index");
		// Block 3 starts below the centre line, so scrolling alone marks block 2.
		await page.locator(slide(2)).evaluate((element) =>
			window.scrollTo(0, window.scrollY + element.getBoundingClientRect().top - innerHeight * 0.75));
		await expect(page.locator(`${slide(1)}[data-editor-slide-active]`)).toHaveCount(1);
		await expect.poll(shownImage).toBe("1");
		await caretInto(page, 2);
		await expect(page.locator(`${slide(2)}[data-editor-slide-active]`)).toHaveCount(1);
		await expect.poll(shownImage).toBe("2");
		// A small wheel scroll stays inside the same Scrollama step but hands back the pin.
		await page.mouse.move(1100, 500);
		await page.mouse.wheel(0, 80);
		await expect(page.locator(`${slide(1)}[data-editor-slide-active]`)).toHaveCount(1);
		await expect.poll(shownImage).toBe("1");
		await expect(page.locator(".editor-body .scrolly-img.active")).toHaveCount(1);
	});

	test("notes keep the plain editor", async ({ page }) => {
		await page.goto(`${server.origin}/_editor?documentId=notes%3Aeditor-talk-slides-note`);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
		await expect(page.locator("[data-editor-slide-label]")).toHaveCount(0);
	});
});
