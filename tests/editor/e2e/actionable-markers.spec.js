import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

// Set EDITOR_PROOF_DIR to keep screenshots of the link popover and TODO drawer for review.
const proofDir = process.env.EDITOR_PROOF_DIR;

const frontmatter = (title) => `---\ntitle: ${title}\ndescription: ${title} description\nstartDate: 2026-12-17\nupdated: 2026-12-17\ntype: note\ngrowthStage: seedling\ndraft: true\n---\n\n`;

test.describe("link editing and the actionable TODO drawer", () => {
	let fixture;
	let server;
	const id = randomUUID().slice(0, 8);
	const docs = {
		links: `links-edit-${id}`,
		empty: `links-empty-${id}`,
		drawerLink: `drawer-link-${id}`,
		resolve: `drawer-resolve-${id}`,
		footnote: `drawer-footnote-${id}`,
		citation: `drawer-citation-${id}`,
		proof: `drawer-proof-${id}`,
	};
	const notePath = (slug) => `src/content/notes/${slug}.mdx`;
	const read = (slug) => readFile(fixture.resolve(notePath(slug)), "utf8");
	const claim = "Most product teams now run software factories";
	const source = { title: "The state of software factories", publisher: "Example Research",
		url: "https://research.example/software-factories", passage: "Software factories are now common.", match: "supported" };

	test.beforeAll(async () => {
		test.setTimeout(300_000);
		fixture = await createFixtureProject({ name: "editor-actionable-markers" });
		await fixture.write(notePath(docs.links), `${frontmatter("Link edit test")}Read the [garden essay](https://example.com/garden) first.\n\nThen add a link to plain words here.\n`);
		await fixture.write(notePath(docs.empty), `${frontmatter("Empty link test")}Teams build [software factories]() at scale.\n`);
		await fixture.write(notePath(docs.drawerLink), `${frontmatter("Drawer link test")}A note on [agent harnesses]() today.\n`);
		await fixture.write(notePath(docs.resolve), `${frontmatter("Drawer resolve test")}Here is a diagram [visual: a scroll-driven chart] in the middle.\n\nTODO: tighten the ending\n`);
		await fixture.write(notePath(docs.footnote), `${frontmatter("Drawer footnote test")}The garden grew fast [note: check the date with Kate] last spring.<Footnote idName={1}>An authored note.</Footnote>\n`);
		await fixture.write(notePath(docs.citation), `${frontmatter("Drawer citation test")}${claim} [citation: are they doing that?].\n`);
		await fixture.write(notePath(docs.proof), `${frontmatter("The software factory")}${claim} [citation: are they doing that?]. They pair a [harness]() with an [eval suite](https://example.com/evals) and ship daily.\n\nThe garden grew fast [note: check the date with Kate] last spring. TODO: tighten this section\n\n[visual: a scroll-driven chart of agent loops]\n`);
		server = await startFixtureServer(fixture.root, { timeout: 150_000 });
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	async function openEditor(page, slug) {
		await page.routeWebSocket("**", (socket) => socket.close());
		const destination = `${server.origin}/_editor?documentId=notes:${slug}`;
		await expect.poll(async () => {
			try {
				return (await page.goto(destination, { waitUntil: "domcontentloaded" }))?.status();
			} catch (error) {
				if (String(error).includes("net::ERR_ABORTED")) return 0;
				throw error;
			}
		}, { timeout: 60_000, intervals: [250, 500, 1_000] }).toBe(200);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
	}

	/** Save with the keyboard shortcut (which exports first), then wait for the file to hold `text`. */
	async function saved(page, slug, text) {
		await page.keyboard.press("Control+s");
		await expect.poll(() => read(slug), { timeout: 15_000 }).toContain(text);
		return read(slug);
	}

	async function openDrawer(page) {
		await page.getByRole("button", { name: /^TODOs, \d+ unresolved$/ }).click();
		const drawer = page.locator("#editor-marker-drawer");
		await expect(drawer).toBeVisible();
		return drawer;
	}

	const card = (drawer, kind, text) => drawer.locator(`.editor-marker-card[data-marker-kind="${kind}"]`, { hasText: text });

	async function proof(page, name, ...locators) {
		if (!proofDir) return;
		await page.waitForTimeout(250);
		if (!locators.length) { await page.screenshot({ path: join(proofDir, `${name}.png`) }); return; }
		const boxes = (await Promise.all(locators.map((locator) => locator.first().boundingBox()))).filter(Boolean);
		const pad = 28;
		const left = Math.max(0, Math.min(...boxes.map((box) => box.x)) - pad);
		const top = Math.max(0, Math.min(...boxes.map((box) => box.y)) - pad);
		const right = Math.min(page.viewportSize().width, Math.max(...boxes.map((box) => box.x + box.width)) + pad);
		const bottom = Math.min(page.viewportSize().height, Math.max(...boxes.map((box) => box.y + box.height)) + pad);
		await page.screenshot({ path: join(proofDir, `${name}.png`),
			clip: { x: left, y: top, width: right - left, height: bottom - top } });
	}

	test("edits a link's URL and text, unlinks it, and adds one with Ctrl+K", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, docs.links);
		const link = page.locator(".editor-body a", { hasText: "garden essay" });
		await link.click();
		const preview = page.getByTestId("link-dialog-preview");
		await expect(preview).toHaveAttribute("href", "https://example.com/garden");
		await proof(page, "link-preview", link, preview);
		await page.getByRole("button", { name: "Edit link URL" }).click();
		const url = page.getByRole("textbox", { name: "URL" });
		await expect(url).toBeFocused();
		await url.fill("https://example.com/new-garden");
		await page.getByRole("textbox", { name: "Anchor text" }).fill("new garden essay");
		await proof(page, "link-edit", page.locator(".editor-body p").first(), page.locator(".local-link-dialog"));
		await page.keyboard.press("Enter");
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeFocused();
		await expect(page.locator(".editor-body a", { hasText: "new garden essay" }))
			.toHaveAttribute("href", "https://example.com/new-garden");
		await saved(page, docs.links, "Read the [new garden essay](https://example.com/new-garden) first.");

		await page.locator(".editor-body a", { hasText: "new garden essay" }).click();
		await page.getByRole("button", { name: "Remove link" }).click();
		await expect(page.locator(".editor-body a", { hasText: "new garden essay" })).toHaveCount(0);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeFocused();

		// Select "plain words" and press Ctrl+K to link it; Escape on a fresh link leaves no link behind.
		await page.locator(".editor-body p", { hasText: "plain words" }).click();
		await page.evaluate(() => {
			const walker = document.createTreeWalker(document.querySelector(".editor-body"), NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				const index = walker.currentNode.textContent.indexOf("plain words");
				if (index === -1) continue;
				const range = document.createRange();
				range.setStart(walker.currentNode, index);
				range.setEnd(walker.currentNode, index + "plain words".length);
				getSelection().removeAllRanges();
				getSelection().addRange(range);
				document.dispatchEvent(new Event("selectionchange"));
				return;
			}
		});
		await page.keyboard.press("Control+k");
		await expect(url).toBeFocused();
		await url.fill("https://example.com/plain");
		await page.keyboard.press("Enter");
		await expect(page.locator(".editor-body a", { hasText: "plain words" })).toHaveAttribute("href", "https://example.com/plain");
		await page.keyboard.press("Escape");
		const file = await saved(page, docs.links, "add a link to [plain words](https://example.com/plain) here.");
		expect(file).toContain("Read the new garden essay first.");
	});

	test("an empty [text]() link is styled as unfinished and clicking it opens straight into URL entry", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, docs.empty);
		const link = page.locator(".editor-body a", { hasText: "software factories" });
		await expect(link).toHaveCSS("text-decoration-style", "dashed");
		await link.click();
		const url = page.getByRole("textbox", { name: "URL" });
		await expect(url).toBeFocused();
		await expect(page.getByRole("button", { name: "Add link" })).toBeVisible();
		await url.fill("https://example.com/factories");
		await page.keyboard.press("Enter");
		await expect(link).toHaveAttribute("href", "https://example.com/factories");
		await expect(link).not.toHaveCSS("text-decoration-style", "dashed");
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeFocused();
		await saved(page, docs.empty, "Teams build [software factories](https://example.com/factories) at scale.");
	});

	test("the drawer's Add URL jumps to an empty link and focuses its URL field", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, docs.drawerLink);
		const drawer = await openDrawer(page);
		await card(drawer, "emptyLink", "agent harnesses").getByRole("button", { name: "Add URL" }).click();
		const url = page.getByRole("textbox", { name: "URL" });
		await expect(url).toBeFocused();
		await expect(drawer).toBeHidden();
		await url.fill("https://example.com/harnesses");
		await page.keyboard.press("Enter");
		const file = await saved(page, docs.drawerLink, "A note on [agent harnesses](https://example.com/harnesses) today.");
		expect(file).not.toContain("[agent harnesses]()");
	});

	test("Resolve removes a marker cleanly and Undo brings it back", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, docs.resolve);
		const drawer = await openDrawer(page);
		const visual = card(drawer, "visual", "scroll-driven chart");
		await visual.getByRole("button", { name: "Resolve" }).click();
		await expect(visual).toHaveCount(0);
		await expect(page.locator(".editor-body")).toContainText("Here is a diagram in the middle.");
		await expect(drawer.getByRole("status").filter({ hasText: "Resolved" })).toBeVisible();
		await drawer.getByRole("button", { name: "Undo" }).click();
		await expect(page.locator(".editor-body")).toContainText("Here is a diagram [visual: a scroll-driven chart] in the middle.");
		await expect(card(drawer, "visual", "scroll-driven chart")).toBeVisible();
		await card(drawer, "visual", "scroll-driven chart").getByRole("button", { name: "Resolve" }).click();
		await card(drawer, "todo", "TODO").getByRole("button", { name: "Resolve" }).click();
		await expect(page.locator(".editor-body")).toContainText("tighten the ending");
		const file = await saved(page, docs.resolve, "Here is a diagram in the middle.\n");
		expect(file).toContain("\ntighten the ending\n");
		expect(file).not.toContain("[visual:");
		expect(file).not.toContain("TODO");
	});

	test("To footnote turns a bracketed note into the next numbered Footnote", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, docs.footnote);
		const drawer = await openDrawer(page);
		await card(drawer, "note", "check the date").getByRole("button", { name: "To footnote" }).click();
		await expect(drawer.getByRole("status").filter({ hasText: "Turned into a footnote" })).toBeVisible();
		await expect(page.locator(".editor-body [data-writing-component='Footnote']", { hasText: "check the date with Kate" })).toHaveCount(1);
		await saved(page, docs.footnote,
			"The garden grew fast<Footnote idName={2}>check the date with Kate</Footnote> last spring.<Footnote idName={1}>An authored note.</Footnote>");
	});

	test("Find sources opens the citation finder on the marker's claim and can replace the marker", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		const requests = [];
		await page.route("**/_editor/api/assist/status", (route) => route.fulfill({ json: {
			judge: { available: true }, tools: { checks: { available: true } },
			config: { tools: { checks: { enabled: { citation: false, hedging: false, objection: false, cliche: false } } },
				timing: { sentenceIdleMs: 20, documentIdleMs: 50 } },
		} }));
		await page.route("**/_editor/api/assist/judge", (route) => route.fulfill({ json: { errors: [], annotations: [] } }));
		await page.route("**/_editor/api/assist/sidecar**", (route) => route.fulfill({ json: { dismissals: [] } }));
		await page.route("**/_editor/api/assist/citations", (route) => {
			const request = route.request().postDataJSON();
			requests.push(request);
			return route.fulfill({ json: { sources: [source] } });
		});
		await openEditor(page, docs.citation);
		const drawer = await openDrawer(page);
		const findSources = card(drawer, "citation", "are they doing that?").getByRole("button", { name: "Find sources" });
		await expect(findSources).toBeEnabled();
		await findSources.click();
		const dialog = page.getByRole("dialog", { name: "Citation needed" });
		await expect(dialog).toContainText("are they doing that?");
		await expect(dialog).toContainText(claim);
		await expect(dialog).toContainText(source.passage);
		expect(requests).toHaveLength(1);
		expect(requests[0].action).toBe("search");
		expect(requests[0].claim).toContain(claim);
		expect(requests[0].claim).toContain("are they doing that?");
		await expect(dialog.getByRole("checkbox", { name: /Remove the \[citation\] marker/ })).toBeChecked();
		await dialog.getByRole("button", { name: "Insert link" }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page.locator(".editor-body")).not.toContainText("[citation:");
		await saved(page, docs.citation, `[${claim}](${source.url}).`);
	});

	test("proof screenshots: styled empty links and the actionable drawer", async ({ page }) => {
		test.skip(!proofDir, "Only for review screenshots");
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.route("**/_editor/api/assist/status", (route) => route.fulfill({ json: {
			judge: { available: true }, tools: { checks: { available: true } },
			config: { tools: { checks: { enabled: { citation: false, hedging: false, objection: false, cliche: false } } },
				timing: { sentenceIdleMs: 20, documentIdleMs: 50 } },
		} }));
		await page.route("**/_editor/api/assist/judge", (route) => route.fulfill({ json: { errors: [], annotations: [] } }));
		await page.route("**/_editor/api/assist/sidecar**", (route) => route.fulfill({ json: { dismissals: [] } }));
		await page.route("**/_editor/api/assist/citations", (route) => route.fulfill({ json: { sources: [source] } }));
		await openEditor(page, docs.proof);
		const paragraph = page.locator(".editor-body p", { hasText: "harness" });
		await proof(page, "empty-link-styled", paragraph);
		await page.locator(".editor-body a", { hasText: "harness" }).click();
		await expect(page.getByRole("textbox", { name: "URL" })).toBeFocused();
		await proof(page, "empty-link-add-url", paragraph, page.locator(".local-link-dialog"));
		await page.keyboard.press("Escape");
		const drawer = await openDrawer(page);
		await card(drawer, "note", "check the date").hover();
		await proof(page, "todo-drawer");
		await card(drawer, "citation", "are they doing that?").getByRole("button", { name: "Find sources" }).click();
		const dialog = page.getByRole("dialog", { name: "Citation needed" });
		await expect(dialog).toContainText(source.passage);
		await proof(page, "find-sources");
	});
});
