import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

const note = (slug) => `---
title: Safety ${slug}
startDate: 2026-09-24
updated: 2026-09-24
type: note
growthStage: seedling
draft: true
---

First paragraph.

Second paragraph.
`;

// Screenshots for review, outside the repository. Unset to skip.
const shots = process.env.EDITOR_SAFETY_SHOTS;
const shot = (page, name) => shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : null;

test.describe.serial("the editor never looks like it lost writing", () => {
	let fixture;
	let server;
	const slugs = ["copy", "lock", "reload", "choose"].map((name) => `safety-${name}`);

	test.beforeAll(async () => {
		test.setTimeout(300_000);
		fixture = await createFixtureProject({ name: "editor-data-safety" });
		for (const slug of slugs) await fixture.write(`src/content/notes/${slug}.mdx`, note(slug));
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	const file = (slug) => fixture.resolve(`src/content/notes/${slug}.mdx`);
	const disk = (slug) => readFile(file(slug), "utf8");
	const body = (page) => page.getByRole("textbox", { name: "Article body" });
	const status = (page) => page.locator(".editor-dock-save-live-status");

	async function open(page, slug) {
		await page.goto(`${server.origin}/_editor?documentId=${encodeURIComponent(`notes:${slug}`)}`);
		await expect(body(page)).toBeVisible({ timeout: 30_000 });
		await expect(body(page).locator("p").first()).toBeVisible();
	}
	async function typeAtEnd(page, text) {
		await body(page).click();
		await page.keyboard.press("ControlOrMeta+End");
		await page.keyboard.insertText(text);
	}
	async function historyReasons(slug) {
		const root = fixture.resolve(".local-writing-editor/history");
		const folder = (await readdir(root)).find((name) => name.startsWith(`notes_${slug}-`));
		if (!folder) return [];
		const names = (await readdir(join(root, folder))).filter((name) => name.endsWith(".json"));
		return Promise.all(names.map(async (name) => {
			const meta = JSON.parse(await readFile(join(root, folder, name), "utf8"));
			return { ...meta, source: await readFile(join(root, folder, `${meta.id}.mdx`), "utf8") };
		}));
	}

	test("a copy outside the main checkout names itself and refuses saves", async ({ page }) => {
		test.setTimeout(240_000);
		server = await startFixtureServer(fixture.root, { timeout: 180_000, env: { EDITOR_ALLOW_WORKTREE_SAVES: "" } });
		await open(page, "safety-copy");
		const banner = page.locator(".editor-test-copy");
		await expect(banner).toContainText(`Test copy in ${basename(fixture.root)}. This is not your essay.`);
		await expect(banner).toContainText("Saving is off.");
		const before = await disk("safety-copy");
		await typeAtEnd(page, " Typed into a test copy.");
		await page.keyboard.press("ControlOrMeta+s");
		await expect(status(page)).toHaveText("Couldn't save", { timeout: 15_000 });
		// A save failure opens the details panel by itself.
		await expect(page.getByRole("region", { name: "Writing editor details" })).toContainText("Saving is off here");
		await shot(page, "1-test-copy-refuses-saves");
		expect(await disk("safety-copy")).toBe(before);
		// The banner never blocks the writing beneath it.
		expect(await banner.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe("none");
		await server.stop();
		server = await startFixtureServer(fixture.root, { timeout: 180_000 });
	});

	test("a second tab is read-only until it takes over, and the first tab saves first", async ({ context }) => {
		const first = await context.newPage();
		await open(first, "safety-lock");
		const second = await context.newPage();
		await open(second, "safety-lock");
		const notice = second.locator(".editor-lock-notice");
		await expect(notice).toContainText("Already open in another tab");
		await expect(first.locator(".editor-lock-notice")).toHaveCount(0);
		// Nothing typed into the read-only tab reaches the document.
		await body(second).click({ force: true });
		await second.keyboard.insertText("Ignored keystrokes.");
		await expect(body(second)).not.toContainText("Ignored keystrokes.");
		await shot(second, "2-second-tab-read-only");

		// Unsaved writing in the first tab: block its autosave until the handoff.
		let releaseSaves;
		const savesHeld = new Promise((resolve) => { releaseSaves = resolve; });
		await first.route("**/_editor/api/document", async (route) => {
			if (route.request().method() === "PUT") await savesHeld;
			return route.continue();
		});
		await first.bringToFront();
		await typeAtEnd(first, " Written just before switching tabs.");
		await expect(status(first)).not.toHaveText("Saved");
		expect(await disk("safety-lock")).not.toContain("Written just before switching tabs.");

		await second.bringToFront();
		await notice.getByRole("button", { name: "Take over" }).click();
		await expect(notice).toContainText("Taking over");
		releaseSaves();
		await expect(first.locator(".editor-lock-notice")).toContainText("Moved to another tab", { timeout: 20_000 });
		expect(await disk("safety-lock")).toContain("Written just before switching tabs.");
		await expect(body(second)).toContainText("Written just before switching tabs.", { timeout: 30_000 });
		await expect(second.locator(".editor-lock-notice")).toHaveCount(0);
		await typeAtEnd(second, " Now writing here.");
		await expect(status(second)).toHaveText("Saved", { timeout: 30_000 });
		expect(await disk("safety-lock")).toContain("Now writing here.");
		await shot(first, "3-first-tab-after-handoff");
		await first.close();
		await second.close();
	});

	test("a reload from disk first keeps the on-screen text in History", async ({ page }) => {
		await open(page, "safety-reload");
		// The incident: an older copy of the file is written over the newer one.
		await writeFile(file("safety-reload"), (await disk("safety-reload")).replace("Second paragraph.", "An older copy."));
		await expect(body(page)).toContainText("An older copy.", { timeout: 20_000 });
		const kept = (await historyReasons("safety-reload")).filter((entry) => entry.reason === "pre-reload");
		expect(kept).toHaveLength(1);
		await page.getByRole("button", { name: "History" }).click();
		await expect(page.getByRole("region", { name: "Version history" })).toContainText("Before a reload");
		await shot(page, "4-history-before-a-reload");
	});

	test("Use file on disk keeps the version left behind in History", async ({ page }) => {
		await open(page, "safety-choose");
		const loaded = await page.evaluate(() =>
			JSON.parse(document.getElementById("local-editor-bootstrap").textContent).document.revision);
		await page.route("**/_editor/api/document", (route) => {
			const request = route.request();
			return request.method() === "PUT" && JSON.parse(request.postData()).baseRevision === loaded
				? route.abort() : route.continue();
		});
		await body(page).getByText("Second paragraph.").click();
		await page.keyboard.press("End");
		await page.keyboard.insertText(" My unsaved ending.");
		await expect(status(page)).toHaveText("Couldn't save", { timeout: 15_000 });
		await writeFile(file("safety-choose"), (await disk("safety-choose")).replace("Second paragraph.", "Disk rewrote this."));
		await page.getByRole("button", { name: "Use file on disk" }).click({ timeout: 20_000 });
		await expect(body(page)).toContainText("Disk rewrote this.", { timeout: 20_000 });
		const kept = (await historyReasons("safety-choose")).filter((entry) => entry.reason === "pre-reload");
		expect(kept.some((entry) => entry.source.includes("My unsaved ending."))).toBe(true);
	});
});
