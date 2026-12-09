import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

test.describe.serial("the local editor Save dock", () => {
	let fixture;
	let server;
	let slug;
	let title;

	test.beforeAll(async () => {
		test.setTimeout(240_000);
		fixture = await createFixtureProject({ name: "editor-save-dock" });
		slug = `save-dock-${randomUUID().slice(0, 8)}`;
		title = `Save dock ${slug}`;
		await fixture.write(`src/content/notes/${slug}.mdx`, `---
title: ${title}
startDate: 2026-09-24
updated: 2026-09-24
type: note
growthStage: seedling
draft: true
---

Writing to save.\n`);
		server = await startFixtureServer(fixture.root, { timeout: 120_000 });
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	async function openEditor(page) {
		await page.goto(`${server.origin}/_editor?documentId=notes%3A${slug}`, { waitUntil: "domcontentloaded" });
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
	}

	async function openEditorWithMountFailure(page, editorUrl) {
		await page.route((url) => url.href === editorUrl, async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, body: (await response.text()).replace(
				/(<script id="local-editor-bootstrap" type="application\/json">)([\s\S]*?)(<\/script>)/,
				(_match, open, payload, close) => {
					const bootstrap = JSON.parse(payload);
					bootstrap.document.source = "The editor adapter cannot parse this source.";
					return `${open}${JSON.stringify(bootstrap).replaceAll("<", "\\u003c")}${close}`;
				},
			) });
		});
		await page.goto(editorUrl, { waitUntil: "domcontentloaded" });
		await expect(page.locator("#local-editor-dock-fallback .editor-dock-panel--static")).toBeVisible();
	}

	async function editAndSave(page, text, { keyboard = false } = {}) {
		const body = page.getByRole("textbox", { name: "Article body" });
		await body.click();
		await page.keyboard.press("ControlOrMeta+End");
		await page.keyboard.insertText(text);
		const save = page.getByRole("button", { name: "Save", exact: true });
		if (keyboard) {
			await save.focus();
			await page.keyboard.press("Enter");
		} else await save.click();
	}

	test("dismisses recovery without losing the browser copy or leaving the editor", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page);
		const diskSource = await readFile(fixture.resolve(`src/content/notes/${slug}.mdx`), "utf8");
		const backup = await page.evaluate(async () => {
			const { createEditorSession } = await import("/src/editor/client/session.mjs");
			const boot = JSON.parse(document.getElementById("local-editor-bootstrap").textContent);
			const writerId = crypto.randomUUID();
			const session = createEditorSession({
				documentId: boot.documentId, worktreeId: boot.document.worktreeId,
				revision: boot.document.revision, source: boot.document.source, writerId,
				save: () => { throw new Error("The closed session must not save"); },
			});
			session.edit(`${boot.document.source}\nAn earlier unsaved paragraph.\n`);
			session.dispose();
			const key = `local-writing-editor:v1:${boot.document.worktreeId}:${boot.documentId}:${writerId}`;
			return { key, value: localStorage.getItem(key) };
		});
		await page.reload();
		const panel = page.getByRole("region", { name: "Writing editor details" });
		const details = page.getByRole("button", { name: "Details", exact: true });
		const body = page.getByRole("textbox", { name: "Article body" });
		await expect(panel).toContainText("Unsaved writing found");
		await expect(page.getByRole("button", { name: "Not now", exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Not now", exact: true }).click();
		await expect(panel).toBeHidden();
		await expect(details).toBeFocused();

		await details.click();
		await body.focus();
		await page.keyboard.press("Escape");
		await expect(panel).toBeHidden();
		await expect(body).toBeFocused();

		await details.click();
		await body.click();
		await expect(panel).toBeHidden();
		await expect(body).toBeFocused();

		await details.click();
		await panel.getByText("Unsaved writing found", { exact: true }).click();
		await expect(panel).toBeVisible();
		await page.getByRole("button", { name: "Recover browser version" }).focus();
		await page.keyboard.press("Escape");
		await expect(panel).toBeHidden();
		await expect(details).toBeFocused();
		await details.click();
		await expect(page.getByRole("button", { name: "Recover browser version" })).toBeVisible();
		expect(await page.evaluate((key) => localStorage.getItem(key), backup.key)).toBe(backup.value);
		expect(await readFile(fixture.resolve(`src/content/notes/${slug}.mdx`), "utf8")).toBe(diskSource);
	});

	test("keeps dismissed recovery quiet when backups retire or a save error clears", async ({ page, context }) => {
		test.setTimeout(120_000);
		await openEditor(page);
		const backups = await page.evaluate(async () => {
			const { createEditorSession } = await import("/src/editor/client/session.mjs");
			const boot = JSON.parse(document.getElementById("local-editor-bootstrap").textContent);
			return ["Earlier writing.", "Another earlier version."].map((writing) => {
				const writerId = crypto.randomUUID();
				const session = createEditorSession({ documentId: boot.documentId,
					worktreeId: boot.document.worktreeId, revision: boot.document.revision,
					source: boot.document.source, writerId, save: () => Promise.reject(new Error("Offline")) });
				session.edit(`${boot.document.source}\n${writing}\n`);
				session.dispose();
				return `local-writing-editor:v1:${boot.document.worktreeId}:${boot.documentId}:${writerId}`;
			});
		});
		await page.reload();
		const panel = page.getByRole("region", { name: "Writing editor details" });
		await expect(panel.getByRole("heading", { name: "Unsaved writing found" })).toBeVisible();
		await panel.getByRole("button", { name: "Not now", exact: true }).click();
		const otherTab = await context.newPage();
		await otherTab.goto(`${server.origin}/${slug}`);
		await otherTab.evaluate((key) => localStorage.removeItem(key), backups[0]);
		await expect.poll(() => page.getByRole("button", { name: /^Recover/ }).count()).toBe(0);
		await expect(panel).toBeHidden();
		await page.getByRole("button", { name: "Details", exact: true }).click();
		await expect(panel.getByRole("button", { name: "Recover browser version" })).toBeVisible();
		await panel.getByRole("button", { name: "Not now", exact: true }).click();

		await page.route("**/_editor/api/document", async (route) => {
			if (route.request().method() !== "PUT") return route.continue();
			await route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({
				error: { code: "fixture_save_failed", message: "The fixture rejected this save." },
			}) });
		});
		await editAndSave(page, " Unsaved words.");
		await expect(panel.getByRole("heading", { name: "Save issue" })).toBeVisible();
		await panel.getByRole("button", { name: "Not now", exact: true }).click();
		await page.unroute("**/_editor/api/document");
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.locator(".editor-dock-save-live-status")).toHaveText("Saved");
		await expect(panel).toBeHidden();
		expect(await page.evaluate((key) => localStorage.getItem(key), backups[1])).not.toBeNull();
		await otherTab.close();
	});

	test("keeps Save accessible while announcing its visual state separately", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page);
		const dock = page.locator(".editor-dock");
		const viewport = page.viewportSize();
		const bounds = await dock.boundingBox();
		expect(bounds).not.toBeNull();
		// A vertical rail on the right edge, centred, clear of Astro's bottom-centre toolbar and its hover zone.
		expect(Math.round(viewport.width - (bounds.x + bounds.width))).toBe(12);
		expect(Math.abs(bounds.y + bounds.height / 2 - viewport.height / 2)).toBeLessThan(2);
		expect(bounds.height).toBeGreaterThan(bounds.width);
		const astroZone = { left: viewport.width / 2 - 170, right: viewport.width / 2 + 170, top: viewport.height - 98 };
		expect(bounds.x > astroZone.right || bounds.x + bounds.width < astroZone.left
			|| bounds.y + bounds.height < astroZone.top).toBe(true);

		const save = page.getByRole("button", { name: "Save", exact: true });
		await expect(save).toHaveAccessibleName("Save");
		await expect(save.locator(".editor-dock-save-status--saved")).toBeVisible();
		await expect(save.locator(".editor-dock-save-status")).toHaveAttribute("aria-hidden", "true");
		await expect(page.locator(".editor-dock-save-live-status")).toHaveAttribute("role", "status");
		await expect(page.locator(".editor-dock-save-live-status")).toHaveText("Saved");
		// The rail shows only the status icon; its state is spelled out on hover.
		const saveTip = save.locator(".editor-dock-tooltip");
		await expect(saveTip).toBeHidden();
		await save.hover();
		await expect(saveTip).toBeVisible();
		await expect(saveTip).toHaveText("Saved");
	});

	test("shows saving and failed Save states from real document requests", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page);
		const save = page.getByRole("button", { name: "Save", exact: true });
		const status = save.locator(".editor-dock-save-status");
		await expect(status).toHaveClass(/editor-dock-save-status--saved/);
		let markPutStarted;
		const putStarted = new Promise((resolve) => { markPutStarted = resolve; });
		await page.route("**/_editor/api/document", async (route) => {
			if (route.request().method() !== "PUT") return route.continue();
			markPutStarted();
			await new Promise((resolve) => setTimeout(resolve, 500));
			await route.continue();
		});
		await editAndSave(page, " Saving state.");
		await putStarted;
		await expect(status).toHaveClass(/editor-dock-save-status--saving/);
		await expect(page.locator(".editor-dock-save-live-status")).toHaveText("Saving");
		await expect(status).toHaveClass(/editor-dock-save-status--saved/);

		await page.unroute("**/_editor/api/document");
		await page.route("**/_editor/api/document", async (route) => {
			if (route.request().method() !== "PUT") return route.continue();
			await route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({
				error: { code: "fixture_save_failed", message: "The fixture rejected this save." },
			}) });
		});
		await editAndSave(page, " Failed save.");
		await expect(status).toHaveClass(/editor-dock-save-status--error/);
		await expect(page.locator(".editor-dock-save-live-status")).toHaveText("Couldn't save");
	});

	test("shows an accessible exit control with a visual hover and focus tooltip", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page);
		const exit = page.getByRole("link", { name: "Exit editor" });
		const tooltip = exit.locator(".editor-dock-tooltip");
		await expect(exit).not.toHaveAttribute("title");
		await expect(tooltip).toHaveText("Exit editor");
		await expect(tooltip).toHaveAttribute("aria-hidden", "true");
		await exit.hover();
		await expect(tooltip).toBeVisible();
		await page.mouse.move(0, 0);
		await expect(tooltip).toBeHidden();
		const save = page.getByRole("button", { name: "Save", exact: true });
		await save.click();
		await expect(save).toBeFocused();
		// Save leads the rail and Exit closes it, so Tab reaches Exit last.
		for (let step = 0; step < 8 && !(await exit.evaluate((element) => element === document.activeElement)); step += 1) {
			await page.keyboard.press("Tab");
		}
		await expect(exit).toBeFocused();
		await expect(page.locator(".editor-dock-pill > :is(a, button)").last()).toHaveAccessibleName("Exit editor");
		await expect(tooltip).toBeVisible();
		await exit.click();
		await expect(page).toHaveURL(new RegExp(`/${slug}$`));
	});

	async function dragRail(page, toY) {
		const grip = await page.locator(".editor-dock-divider").first().boundingBox();
		const x = grip.x + grip.width / 2;
		await page.mouse.move(x, grip.y + grip.height / 2);
		await page.mouse.down();
		for (let step = 1; step <= 8; step += 1) {
			await page.mouse.move(x, grip.y + grip.height / 2 + ((toY - grip.y) * step) / 8);
		}
		await page.mouse.up();
	}

	test("drags the rail by its grip between three anchors on the right edge and remembers the choice", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page);
		const dock = page.locator(".editor-dock");
		await expect(dock).toHaveAttribute("data-anchor", "middle");
		const viewport = page.viewportSize();

		await dragRail(page, viewport.height - 40);
		await expect(dock).toHaveAttribute("data-anchor", "bottom");
		await expect.poll(async () => {
			const box = await dock.boundingBox();
			return Math.round(viewport.height - (box.y + box.height));
		}).toBe(12);
		let box = await dock.boundingBox();
		expect(Math.round(viewport.width - (box.x + box.width))).toBe(12);
		expect(box.x).toBeGreaterThan(viewport.width / 2 + 170);

		await page.reload({ waitUntil: "domcontentloaded" });
		await expect(dock).toHaveAttribute("data-anchor", "bottom");

		await dragRail(page, 10);
		await expect(dock).toHaveAttribute("data-anchor", "top");
		await expect.poll(async () => Math.round((await dock.boundingBox()).y)).toBe(12);

		// Pressing a control never drags the rail.
		const save = page.getByRole("button", { name: "Save", exact: true });
		const saveBox = await save.boundingBox();
		await page.mouse.move(saveBox.x + saveBox.width / 2, saveBox.y + saveBox.height / 2);
		await page.mouse.down();
		await page.mouse.move(saveBox.x + saveBox.width / 2, viewport.height / 2, { steps: 6 });
		await page.mouse.up();
		await expect(dock).toHaveAttribute("data-anchor", "top");
		await page.evaluate(() => localStorage.removeItem("local-editor-dock-anchor"));
	});

	test("opens History in the TODO drawer's chrome and carries the rail on the drawer's edge", async ({ page }) => {
		test.setTimeout(120_000);
		for (const width of [1280, 760]) {
			await page.setViewportSize({ width, height: 800 });
			await openEditor(page);
			await page.getByRole("button", { name: "History", exact: true }).click();
			const drawer = page.locator("aside#editor-history-panel.editor-drawer");
			await expect(drawer).toHaveClass(/is-open/);
			await expect(drawer.getByRole("listitem").first()).toBeVisible();
			await expect.poll(async () => {
				const [rail, panel] = await Promise.all([page.locator(".editor-dock").boundingBox(), drawer.boundingBox()]);
				return Math.round(panel.x - (rail.x + rail.width));
			}).toBe(8);
			await drawer.getByRole("listitem").first().getByRole("button").click();
			await expect(drawer.getByRole("button", { name: "Restore" })).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(drawer).toBeHidden();
			await expect.poll(async () => {
				const rail = await page.locator(".editor-dock").boundingBox();
				return Math.round(width - (rail.x + rail.width));
			}).toBe(12);
		}
	});

	test("keeps real details and mount-failure panels within narrow viewport margins", async ({ page, browser }) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 320, height: 700 });
		await openEditor(page);
		await page.route("**/_editor/api/document", async (route) => {
			if (route.request().method() !== "PUT") return route.continue();
			await route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({
				error: { code: "fixture_save_failed", message: "The fixture rejected this save." },
			}) });
		});
		await editAndSave(page, " Narrow failure.", { keyboard: true });
		const panel = page.locator(".editor-dock-panel");
		await expect(panel).toBeVisible();
		let bounds = await panel.boundingBox();
		expect(bounds.x).toBeGreaterThanOrEqual(24);
		expect(bounds.x + bounds.width).toBeLessThanOrEqual(296);

		const mountFailureContext = await browser.newContext({ viewport: { width: 320, height: 700 } });
		const mountFailurePage = await mountFailureContext.newPage();
		const editorUrl = new URL("/_editor", server.origin);
		editorUrl.searchParams.set("documentId", `notes:${slug}`);
		editorUrl.searchParams.set("mountFailure", randomUUID());
		await openEditorWithMountFailure(mountFailurePage, editorUrl.href);
		const staticPanel = mountFailurePage.locator("#local-editor-dock-fallback .editor-dock-panel--static");
		await expect(mountFailurePage.getByRole("alert")).toContainText("The editor couldn’t start.");
		await expect(staticPanel).toContainText("Editor unavailable");
		const previewLink = mountFailurePage.getByRole("link", { name: "Back to preview" });
		await expect(previewLink).toHaveAttribute("href", `/${slug}`);
		bounds = await staticPanel.boundingBox();
		expect(bounds.x).toBeGreaterThanOrEqual(24);
		expect(bounds.x + bounds.width).toBeLessThanOrEqual(296);
		await previewLink.focus();
		await expect(previewLink).toBeFocused();
		await mountFailurePage.keyboard.press("Enter");
		await expect(mountFailurePage).toHaveURL(new RegExp(`/${slug}$`));
		await mountFailureContext.close();
	});
});
