import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

// Drawer actions on look-alike markers: each must change the one it was clicked
// for and nothing else, and Undo must bring the marker back.
const frontmatter = (title) => `---\ntitle: ${title}\ndescription: ${title} description\nstartDate: 2026-12-18\nupdated: 2026-12-18\ntype: note\ngrowthStage: seedling\ndraft: true\n---\n\n`;

test.describe("TODO drawer actions target the marker they belong to", () => {
	let fixture;
	let server;
	const id = randomUUID().slice(0, 8);
	const docs = {
		links: `twin-links-${id}`,
		notes: `twin-notes-${id}`,
		citations: `twin-citations-${id}`,
	};
	const notePath = (slug) => `src/content/notes/${slug}.mdx`;
	const read = (slug) => readFile(fixture.resolve(notePath(slug)), "utf8");
	const source = { title: "Dog behaviour survey", publisher: "Example Research",
		url: "https://research.example/dogs", passage: "Dogs bark often.", match: "supported" };

	test.beforeAll(async () => {
		test.setTimeout(300_000);
		fixture = await createFixtureProject({ name: "editor-marker-targeting" });
		await fixture.write(notePath(docs.links), `${frontmatter("Twin links")}First [same words]() here.\n\nSecond [same words]() there.\n`);
		await fixture.write(notePath(docs.notes), `${frontmatter("Twin notes")}Alpha grew [note: verify this] today. Beta grew [note: verify this] tomorrow.<Footnote idName={1}>Existing.</Footnote>\n`);
		await fixture.write(notePath(docs.citations), `${frontmatter("Twin citations")}Cats sleep a lot [citation: are they really?]. Dogs bark often [citation: are they really?].\n`);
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

	// Phase 1's serializer backslash-escapes `[` and some punctuation in the text it
	// re-writes around an inserted footnote or link (its own "Add footnote" does the
	// same). Normalize only literal marker text, never Markdown link delimiters.
	const markerText = (source) => source.replace(/\\\[(?=note:|citation:)/gu, "[");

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

	const cards = (drawer, kind, text) => drawer.locator(`.editor-marker-card[data-marker-kind="${kind}"]`, { hasText: text });

	test("Add URL on the second of two identical empty links fills that link, not the first or a new one", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, docs.links);
		const drawer = await openDrawer(page);
		await expect(cards(drawer, "emptyLink", "same words")).toHaveCount(2);
		await cards(drawer, "emptyLink", "same words").nth(1).getByRole("button", { name: "Add URL" }).click();
		const url = page.getByRole("textbox", { name: "URL" });
		await expect(url).toBeFocused();
		await url.fill("https://example.com/second");
		await page.keyboard.press("Enter");
		await expect(page.locator(".editor-body a", { hasText: "same words" })).toHaveCount(2);
		const file = await saved(page, docs.links, "Second [same words](https://example.com/second) there.");
		expect(file).toContain("First [same words]() here.");
		expect(file.match(/same words/g)).toHaveLength(2);
		await openEditor(page, docs.links);
		const links = page.locator(".editor-body a", { hasText: "same words" });
		await expect(links).toHaveCount(2);
		await expect(links.nth(1)).toHaveAttribute("href", "https://example.com/second");
		await expect(cards(await openDrawer(page), "emptyLink", "same words")).toHaveCount(1);
	});

	test("To footnote converts only the note it was clicked for, and Undo restores the marker", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 860 });
		await openEditor(page, docs.notes);
		const drawer = await openDrawer(page);
		await expect(cards(drawer, "note", "verify this")).toHaveCount(2);
		await cards(drawer, "note", "verify this").nth(1).getByRole("button", { name: "To footnote" }).click();
		await expect(drawer.getByRole("status").filter({ hasText: "Turned into a footnote" })).toBeVisible();
		const body = page.locator(".editor-body");
		await expect(body).toContainText("Alpha grew [note: verify this] today.");
		await expect(body).not.toContainText("Beta grew [note: verify this]");
		await expect(page.locator(".editor-body [data-writing-component='Footnote']", { hasText: "verify this" })).toHaveCount(1);

		await drawer.getByRole("button", { name: "Undo" }).click();
		await expect(body).toContainText("Beta grew [note: verify this] tomorrow.");
		await expect(page.locator(".editor-body [data-writing-component='Footnote']", { hasText: "verify this" })).toHaveCount(0);
		await expect(cards(drawer, "note", "verify this")).toHaveCount(2);

		// After Undo, the same action still finds the second note.
		await cards(drawer, "note", "verify this").nth(1).getByRole("button", { name: "To footnote" }).click();
		const file = await saved(page, docs.notes,
			"Beta grew<Footnote idName={2}>verify this</Footnote> tomorrow");
		expect(file).toMatch(/tomorrow\\?\.<Footnote idName=\{1\}>Existing\.<\/Footnote>/u);
		expect(markerText(file)).toContain("Alpha grew [note: verify this] today.");
		// The untouched note is still a marker after a reload, escaped or not.
		await openEditor(page, docs.notes);
		await expect(cards(await openDrawer(page), "note", "verify this")).toHaveCount(1);
	});

	test("Find sources on the second of two identical citations searches and links that claim, and Undo restores its marker", async ({ page }) => {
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
			requests.push(route.request().postDataJSON());
			return route.fulfill({ json: { sources: [source] } });
		});
		await openEditor(page, docs.citations);
		const drawer = await openDrawer(page);
		await expect(cards(drawer, "citation", "are they really?")).toHaveCount(2);
		const findSources = cards(drawer, "citation", "are they really?").nth(1).getByRole("button", { name: "Find sources" });
		await expect(findSources).toBeEnabled();
		await findSources.click();
		const dialog = page.getByRole("dialog", { name: "Citation needed" });
		await expect(dialog).toContainText("Dogs bark often");
		await expect(dialog).not.toContainText("Cats sleep a lot");
		await expect(dialog).toContainText(source.passage);
		expect(requests).toHaveLength(1);
		expect(requests[0].claim).toContain("Dogs bark often");
		expect(requests[0].claim).not.toContain("Cats");
		await dialog.getByRole("button", { name: "Insert link" }).click();
		await expect(dialog).toHaveCount(0);
		const body = page.locator(".editor-body");
		await expect(body).toContainText("Cats sleep a lot [citation: are they really?].");
		await expect(body).not.toContainText("Dogs bark often [citation:");
		await expect(page.locator(".editor-body a", { hasText: "Dogs bark often" })).toHaveAttribute("href", source.url);
		const file = await saved(page, docs.citations, `[Dogs bark often](${source.url})`);
		expect(file).toMatch(/(?<!\\)\[Dogs bark often\]\(https:\/\/research\.example\/dogs\)\\?\./u);
		expect(markerText(file)).toContain("Cats sleep a lot [citation: are they really?].");

		// Undo in the article brings the removed marker back.
		await page.locator(".editor-body p", { hasText: "Cats sleep" }).click({ position: { x: 5, y: 5 } });
		await page.keyboard.press("ControlOrMeta+z");
		await expect(body).toContainText("Dogs bark often [citation: are they really?].");
		await expect(body).toContainText("Cats sleep a lot [citation: are they really?].");
	});
});
