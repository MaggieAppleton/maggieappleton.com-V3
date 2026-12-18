import { chmod, readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

// Review 5c312604: the route's cleanup left the React root mounted, and a
// lock.start() still pending when the route was torn down mounted the editor
// afterwards. These run in a real browser: navigation, the pagehide save, Web
// Locks and a lock grant held back until after the teardown.

const note = (slug) => `---
title: Teardown ${slug}
startDate: 2026-09-24
updated: 2026-09-24
type: note
growthStage: seedling
draft: true
---

First paragraph.

Second paragraph.
`;

const ACTIVE = "local-writing-editor:active-mount";

test.describe.serial("tearing down the editor route", () => {
	let fixture;
	let server;
	const slugs = ["navigate", "offline", "remount", "delayed", "precommit"].map((name) => `teardown-${name}`);

	test.beforeAll(async () => {
		test.setTimeout(300_000);
		fixture = await createFixtureProject({ name: "editor-route-teardown" });
		for (const slug of slugs) await fixture.write(`src/content/notes/${slug}.mdx`, note(slug));
		server = await startFixtureServer(fixture.root, { timeout: 180_000 });
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	const editorUrl = (slug) => `${server.origin}/_editor?documentId=${encodeURIComponent(`notes:${slug}`)}`;
	const disk = (slug) => readFile(fixture.resolve(`src/content/notes/${slug}.mdx`), "utf8");
	const body = (page) => page.getByRole("textbox", { name: "Article body" });
	// Content writes make Vite ask for a full reload over HMR; that would be a second navigation.
	const blockHotReload = (page) => page.routeWebSocket("**", (socket) => socket.close());

	async function open(page, slug) {
		await blockHotReload(page);
		await page.goto(editorUrl(slug));
		await expect(body(page)).toBeVisible({ timeout: 30_000 });
		await expect(body(page).locator("p").first()).toBeVisible();
	}
	// The caret goes after the last paragraph's text through the DOM selection, not
	// ControlOrMeta+End, which macOS Chromium doesn't treat as "end of document".
	async function typeAtEnd(page, text) {
		await body(page).click();
		await page.evaluate(() => {
			const paragraphs = document.querySelectorAll(".editor-body p");
			const last = paragraphs[paragraphs.length - 1];
			const walker = document.createTreeWalker(last, NodeFilter.SHOW_TEXT);
			let node = null;
			while (walker.nextNode()) node = walker.currentNode;
			const range = document.createRange();
			range.setStart(node, node.textContent.length);
			range.collapse(true);
			const selection = window.getSelection();
			selection.removeAllRanges();
			selection.addRange(range);
			document.dispatchEvent(new Event("selectionchange"));
		});
		await expect.poll(() => page.evaluate(() => {
			const selection = window.getSelection();
			return selection.anchorNode?.textContent?.length === selection.anchorOffset;
		})).toBe(true);
		await page.keyboard.insertText(text);
	}
	// Runs after every other pagehide listener, so it sees what the teardown left behind.
	async function recordAfterPageHide(page) {
		await page.evaluate(() => {
			window.addEventListener("pagehide", () => {
				sessionStorage.setItem("teardown-check", JSON.stringify({
					editable: document.querySelectorAll("[contenteditable]").length,
					staging: Boolean(document.getElementById("local-editor-staging")),
				}));
			});
		});
	}
	async function heldLocks(page) {
		return page.evaluate(async () => (await navigator.locks.query()).held
			.map((lock) => lock.name).filter((name) => name.startsWith("local-writing-editor:")));
	}

	test("leaving through a real navigation saves the writing, then unmounts the editor", async ({ page }) => {
		await open(page, slugs[0]);
		await recordAfterPageHide(page);
		// Well inside the 20 second autosave window: only the leave save can write this.
		await typeAtEnd(page, " Written just before leaving.");
		expect(await disk(slugs[0])).not.toContain("Written just before leaving.");
		await page.getByRole("link", { name: "Exit editor" }).click();
		await page.waitForURL((url) => !url.pathname.startsWith("/_editor"));
		await expect.poll(() => disk(slugs[0]), { timeout: 15_000 }).toContain("Written just before leaving.");
		const check = JSON.parse(await page.evaluate(() => sessionStorage.getItem("teardown-check")));
		expect(check).toEqual({ editable: 0, staging: false });
	});

	test("when the leave save can't reach the server, the browser copy survives the teardown", async ({ page }) => {
		await open(page, slugs[1]);
		await typeAtEnd(page, " Kept only in this browser.");
		// The keepalive save on the way out never passes through Playwright's routing,
		// so make the server's write fail instead: no temp file can be made beside the note.
		const notes = fixture.resolve("src/content/notes");
		await chmod(notes, 0o555);
		try {
			await page.getByRole("link", { name: "Exit editor" }).click();
			await page.waitForURL((url) => !url.pathname.startsWith("/_editor"));
			await page.waitForTimeout(1_500);
		} finally { await chmod(notes, 0o755); }
		expect(await disk(slugs[1])).not.toContain("Kept only in this browser.");
		await open(page, slugs[1]);
		await page.getByRole("button", { name: "Recover browser version" }).click();
		await expect(body(page)).toContainText("Kept only in this browser.");
		await expect.poll(() => disk(slugs[1]), { timeout: 30_000 }).toContain("Kept only in this browser.");
	});

	test("the route's teardown saves, unmounts the editor and lets another tab write", async ({ context }) => {
		const first = await context.newPage();
		await open(first, slugs[2]);
		expect(await heldLocks(first)).toHaveLength(1);
		await typeAtEnd(first, " Saved by the teardown.");
		await first.evaluate((key) => window[Symbol.for(key)](), ACTIVE);
		await expect(first.locator("[contenteditable]")).toHaveCount(0);
		await expect(first.locator("#local-editor-staging")).toHaveCount(0);
		expect(await first.evaluate((key) => window[Symbol.for(key)], ACTIVE)).toBeUndefined();
		await expect.poll(() => disk(slugs[2]), { timeout: 15_000 }).toContain("Saved by the teardown.");
		await expect.poll(() => heldLocks(first)).toHaveLength(0);
		// The document is free: a new tab writes without asking anyone to hand over.
		const second = await context.newPage();
		await open(second, slugs[2]);
		await expect(second.locator(".editor-lock-notice")).toHaveCount(0);
		await typeAtEnd(second, " Then here.");
		await expect(second.locator(".editor-dock-save-live-status")).toHaveText("Saved", { timeout: 30_000 });
		expect(await disk(slugs[2])).toContain("Saved by the teardown. Then here.");
		await first.close();
		await second.close();
	});

	test("a lock granted after the teardown never mounts the editor and goes straight back", async ({ context }) => {
		const first = await context.newPage();
		await blockHotReload(first);
		// Hold the editor's lock grant back until the test lets it through.
		await first.addInitScript(() => {
			const request = navigator.locks.request.bind(navigator.locks);
			let release;
			const allowed = new Promise((resolve) => { release = resolve; });
			window.__grantEditorLock = release;
			navigator.locks.request = (name, ...rest) => (name.startsWith("local-writing-editor:")
				? allowed.then(() => request(name, ...rest)) : request(name, ...rest));
		});
		await first.goto(editorUrl(slugs[3]));
		await expect.poll(() => first.evaluate((key) => typeof window[Symbol.for(key)], ACTIVE),
			{ timeout: 30_000 }).toBe("function");
		// Waiting for its lock, the editor has not mounted the article body yet.
		await expect(body(first)).toHaveCount(0);
		await first.evaluate((key) => window[Symbol.for(key)](), ACTIVE);
		await first.evaluate(() => window.__grantEditorLock());
		// Long enough for the grant to land and anything it would mount to render.
		await first.waitForTimeout(1_500);
		await expect(first.locator("[contenteditable]")).toHaveCount(0);
		expect(await heldLocks(first)).toHaveLength(0);
		const second = await context.newPage();
		await open(second, slugs[3]);
		await expect(second.locator(".editor-lock-notice")).toHaveCount(0);
		await typeAtEnd(second, " Written after a delayed lock.");
		await expect(second.locator(".editor-dock-save-live-status")).toHaveText("Saved", { timeout: 30_000 });
		expect(await disk(slugs[3])).toContain("Written after a delayed lock.");
		await first.close();
		await second.close();
	});

	test("a teardown after the lock is granted but before React commits still lets the lock go", async ({ context }) => {
		// Independent review of cdece2a: with render() scheduled but not yet committed,
		// unmount() ran no effect cleanups, so the granted Web Lock stayed held.
		const first = await context.newPage();
		await blockHotReload(first);
		await first.addInitScript((key) => {
			const request = navigator.locks.request.bind(navigator.locks);
			navigator.locks.request = (name, options, callback) => {
				if (!name.startsWith("local-writing-editor:")) return request(name, options, callback);
				return request(name, options, (lock) => {
					const held = callback(lock);
					// Two microtasks: the first lets start() settle, the second comes after
					// root.render() has scheduled React's commit, which runs in a later task.
					queueMicrotask(() => queueMicrotask(() => {
						window.__tornDownBeforeCommit = document.querySelectorAll(".editor-body").length === 0
							&& typeof window[Symbol.for(key)] === "function";
						document.dispatchEvent(new Event("astro:before-swap"));
					}));
					return held;
				});
			};
		}, ACTIVE);
		await first.goto(editorUrl(slugs[4]));
		await expect.poll(() => first.evaluate(() => window.__tornDownBeforeCommit), { timeout: 30_000 }).toBe(true);
		await expect.poll(() => first.evaluate((key) => window[Symbol.for(key)], ACTIVE)).toBeUndefined();
		await first.waitForTimeout(1_000);
		await expect(first.locator("[contenteditable]")).toHaveCount(0);
		expect(await heldLocks(first)).toHaveLength(0);
		const second = await context.newPage();
		await open(second, slugs[4]);
		await expect(second.locator(".editor-lock-notice")).toHaveCount(0);
		await first.close();
		await second.close();
	});
});
