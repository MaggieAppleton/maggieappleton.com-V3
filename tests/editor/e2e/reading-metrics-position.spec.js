import { expect, test } from "@playwright/test";
import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

const slug = "reading-metrics-position";
const source = `---
title: Orchard field notes
description: Synthetic writing for checking viewport placement.
startDate: 2026-12-18
updated: 2026-12-18
type: note
growthStage: seedling
draft: true
---

${Array.from({ length: 24 }, (_, i) => `## Orchard walk ${i + 1}\n\nThe orchard paths change with the seasons. We record the weather, tend the trees, and leave room for new observations. Writing helps us notice what each day brings.\n`).join("\n")}
`;

async function scroll(page, top) {
	await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), top);
	await expect.poll(() => page.evaluate(() => scrollY)).toBe(top);
}

async function geometry(page) {
	return page.evaluate(() => {
		const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect().toJSON();
		// Resolve the site's fluid spacing token in CSS pixels.
		const probe = document.createElement("div");
		probe.style.cssText = "position:fixed;top:var(--space-xs);width:0;height:0";
		document.body.append(probe);
		const inset = probe.getBoundingClientRect().top;
		probe.remove();
		return { pill: rect(".editor-reading-metrics"), nav: rect(".navbar"),
			banner: rect(".editor-test-copy"), rail: rect(".editor-dock"),
			drawer: rect(".editor-drawer.is-open"), header: rect(".header-section"),
			inset, width: innerWidth };
	});
}

async function expectTop(page, { safeTop = 0, safeRight = 0, right = true } = {}) {
	await expect.poll(async () => {
		const g = await geometry(page);
		const edge = Math.max(safeTop, g.nav?.bottom ?? 0, g.banner?.bottom ?? 0);
		return Math.abs(g.pill.top - edge - g.inset);
	}).toBeLessThan(1);
	if (right) {
		await expect.poll(async () => {
			const g = await geometry(page);
			return Math.abs(g.width - g.pill.right - safeRight - g.inset);
		}).toBeLessThan(1);
	}
	await expect(page.locator(".editor-reading-metrics")).toBeInViewport({ ratio: 1 });
}

async function expectRailGap(page) {
	await expect.poll(async () => {
		const g = await geometry(page);
		return g.rail.left - g.pill.right;
	}).toBeGreaterThanOrEqual(11);
}

test("metrics follow the top-right inset and clear nav, notices, drawer and top rail", async ({ page }) => {
	test.setTimeout(300_000);
	let fixture;
	let server;
	try {
		fixture = await createFixtureProject({ name: "reading-metrics-position" });
		await fixture.write(`src/content/notes/${slug}.mdx`, source);
		server = await startFixtureServer(fixture.root, { timeout: 120_000,
			env: { EDITOR_ALLOW_WORKTREE_SAVES: "0" } });
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.goto(`${server.origin}/_editor?documentId=notes:${slug}`, { waitUntil: "domcontentloaded" });
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible({ timeout: 120_000 });
		await expect(page.locator(".editor-reading-metrics")).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
		// Simulate the normal checkout without changing content or enabling saves.
		await page.locator(".editor-test-copy").evaluate((banner) => banner.remove());
		await scroll(page, 1100);
		await expect.poll(async () => (await geometry(page)).header.bottom).toBeLessThan(0);
		await expectTop(page);

		await scroll(page, 0);
		await expectTop(page);
		// Reload restores the real test-copy notice. Its height can change on narrow screens.
		await page.reload({ waitUntil: "domcontentloaded" });
		await expect(page.locator(".editor-reading-metrics")).toBeVisible();
		await scroll(page, 0);
		await expectTop(page);
		await scroll(page, 1100);
		await expectTop(page);

		for (const anchor of ["middle", "top"]) {
			// The anchor attribute is the rail's layout contract; no writing interaction is needed.
			await page.locator(".editor-dock").evaluate((rail, value) => rail.dataset.anchor = value, anchor);
			await expectTop(page, { right: anchor === "middle" });
			if (anchor === "top") await expectRailGap(page);
			await page.getByRole("button", { name: "Frontmatter", exact: true }).click();
			await expect(page.locator(".editor-drawer.is-open")).toBeVisible();
			await expectTop(page, { right: false });
			await expect.poll(async () => {
				const g = await geometry(page);
				return Math.min(g.drawer.left, ...(anchor === "top" ? [g.rail.left] : [])) - g.pill.right;
			}).toBeGreaterThanOrEqual(11);
			await page.keyboard.press("Escape");
		}

		await page.setViewportSize({ width: 320, height: 700 });
		await expectTop(page, { right: false });
		await expectRailGap(page);
		await page.getByRole("button", { name: "Frontmatter", exact: true }).click();
		await expect(page.locator(".editor-reading-metrics")).toHaveCSS("opacity", "0");
		await page.keyboard.press("Escape");
		await page.locator(".editor-dock").evaluate((rail) => rail.dataset.anchor = "middle");
		await expect(page.locator(".editor-reading-metrics")).toHaveCSS("opacity", "1");
		await expectTop(page);
		await scroll(page, 0);
		await expectTop(page);

		await page.setViewportSize({ width: 1280, height: 800 });
		await page.locator(".editor-test-copy").evaluate((banner) => banner.remove());
		await scroll(page, 1100);
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 24, right: 20, bottom: 0, left: 0 } });
		await expectTop(page, { safeTop: 24, safeRight: 20 });
	} finally {
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	}
});
