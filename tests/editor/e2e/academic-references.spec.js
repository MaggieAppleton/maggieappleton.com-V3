import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

// Set ACADEMIC_REFERENCE_SHOTS=<dir> to keep screenshots of each state.
const shotsDir = process.env.ACADEMIC_REFERENCE_SHOTS;

const IMPORT = 'import AcademicReference from "../../components/mdx/AcademicReference.astro";';
const esterman = '<AcademicReference title="Models of sustained attention" href="https://doi.org/10.1016/j.copsyc.2019.03.005" year="2019" authors="Michael Esterman and David Rothlein">Esterman and Rothlein, 2019</AcademicReference>';
const vanDongen = '<AcademicReference title="The cumulative cost of additional wakefulness: dose-response effects on neurobehavioral functions and sleep physiology from chronic sleep restriction and total sleep deprivation" href="https://pubmed.ncbi.nlm.nih.gov/12683469/" year="2003" authors="Hans P A Van Dongen, Greg Maislin, Janet M Mullington, David F Dinges" abstract="To inquire about the cumulative effects of chronic sleep restriction on waking neurobehavioral functions.">Van Dongen et al., 2003</AcademicReference>';
const lee = '<AcademicReference title="The Impact of Generative AI on Critical Thinking" href="https://www.microsoft.com/en-us/research/publication/the-impact-of-generative-ai-on-critical-thinking/" year="2025" authors="H Lee, A Sarkar, et al.">Lee 2025</AcademicReference>';

const frontmatter = (title) => `---\ntitle: ${title}\nstartDate: 2026-12-01\nupdated: 2026-12-01\ntype: note\ngrowthStage: seedling\ndraft: true\n---\n\n`;
const citedSource = `${frontmatter("Citations fixture")}${IMPORT}\n\nAttention ebbs and flows with our alertness and the demands of the task (${esterman}).\n\nPeople restricted to four or six hours in bed performed progressively worse (${vanDongen}).\n\nKnowledge workers report less critical thinking with AI tools (${lee}).\n`;
const plainSource = `${frontmatter("Uncited fixture")}Sustained attention ebbs and flows through the working day.\n\nA second paragraph stays exactly as written.\n`;

const sentence = "Attention fluctuates with alertness and motivation across the day.";
const claim = { text: "Attention fluctuates with alertness and motivation", start: 0, end: 50, sourceType: "Peer-reviewed review article" };
const assistSource = {
	title: "Models of sustained attention", publisher: "Current Opinion in Psychology",
	url: "https://doi.org/10.1016/j.copsyc.2019.03.005",
	passage: "Sustained attention fluctuates with arousal and motivation.", match: "supported",
	academic: { title: "Models of sustained attention", authors: "Michael Esterman and David Rothlein",
		authorList: ["Michael Esterman", "David Rothlein"], year: "2019",
		abstract: "Sustained attention is a fundamental ability that fluctuates over time.", doi: "10.1016/j.copsyc.2019.03.005", scholarly: true },
};
const assistFixture = `${frontmatter("Assist citation fixture")}${sentence}\n`;

async function shot(page, name, locator = null) {
	if (!shotsDir) return;
	await mkdir(shotsDir, { recursive: true });
	await (locator ?? page).screenshot({ path: join(shotsDir, `${name}.png`), animations: "disabled" });
}

test.describe("academic references", () => {
	let fixture;
	let server;
	const slugs = {};

	test.beforeAll(async () => {
		test.setTimeout(300_000);
		fixture = await createFixtureProject({ name: "editor-academic-references" });
		for (const [key, source] of Object.entries({ edit: citedSource, remove: citedSource, add: plainSource, undo: plainSource, assist: assistFixture })) {
			slugs[key] = `academic-${key}-${randomUUID().slice(0, 8)}`;
			await fixture.write(`src/content/notes/${slugs[key]}.mdx`, source);
		}
		server = await startFixtureServer(fixture.root, { timeout: 120_000 });
	});

	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});

	const file = (key) => fixture.resolve(`src/content/notes/${slugs[key]}.mdx`);

	async function openEditor(page, key) {
		await page.routeWebSocket("**", (socket) => socket.close());
		const destination = `${server.origin}/_editor?documentId=notes:${slugs[key]}`;
		await expect.poll(async () => {
			try {
				return (await page.goto(destination, { waitUntil: "domcontentloaded" }))?.status();
			} catch (error) {
				if (String(error).includes("net::ERR_ABORTED")) return 0;
				throw error;
			}
		}, { timeout: 30_000, intervals: [250, 500, 1_000] }).toBe(200);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
	}

	// Right after a save Astro may still be recompiling the note; reload until the editor mounts.
	async function reloadEditor(page) {
		const body = page.getByRole("textbox", { name: "Article body" });
		await expect.poll(async () => {
			await page.reload({ waitUntil: "domcontentloaded" });
			try {
				await body.waitFor({ timeout: 5_000 });
				return true;
			} catch { return false; }
		}, { timeout: 60_000, intervals: [500, 1_000, 2_000] }).toBe(true);
	}

	async function selectText(page, text) {
		await page.evaluate((needle) => {
			const root = document.querySelector(".editor-body");
			const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				const index = walker.currentNode.textContent.indexOf(needle);
				if (index === -1) continue;
				walker.currentNode.parentElement.scrollIntoView({ block: "center" });
				const range = document.createRange();
				range.setStart(walker.currentNode, index);
				range.setEnd(walker.currentNode, index + needle.length);
				window.getSelection().removeAllRanges();
				window.getSelection().addRange(range);
				document.dispatchEvent(new Event("selectionchange"));
				return;
			}
			throw new Error(`Cannot find ${needle}`);
		}, text);
	}

	test("renders authored citations like the site and edits one in the inspector", async ({ page }) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 1280, height: 900 });
		await openEditor(page, "edit");
		const chips = page.getByTestId("academic-reference");
		await expect(chips).toHaveCount(3);
		const chip = chips.filter({ hasText: "Esterman and Rothlein, 2019" });
		await expect(chip).toBeVisible();
		await expect(chip.locator("svg")).toHaveCount(1);
		// A single long word must stay inside the prose column, as on the site.
		const label = chip.locator("span").first();
		const originalLabel = await label.textContent();
		await label.evaluate((element) => { element.textContent = "UnbrokenCitationLabel".repeat(12); });
		const fits = await chip.evaluate((element) => {
			const column = element.closest("p").getBoundingClientRect();
			const box = element.getBoundingClientRect();
			return box.left >= column.left - 1 && box.right <= column.right + 1;
		});
		expect(fits, "long citation labels stay inside the prose column").toBe(true);
		await label.evaluate((element, text) => { element.textContent = text; }, originalLabel);
		const [color, crimson] = await chip.evaluate((element) => {
			const probe = document.createElement("span");
			probe.style.color = "var(--color-bright-crimson)";
			element.parentElement.append(probe);
			const expected = getComputedStyle(probe).color;
			probe.remove();
			return [getComputedStyle(element).color, expected];
		});
		assert.equal(color, crimson, "inline citation text uses the site's crimson");

		await chip.hover();
		const preview = page.locator(".tippy-box .editor-academic-preview");
		await expect(preview).toContainText("Models of sustained attention");
		await expect(preview).toContainText("Michael Esterman and David Rothlein");
		await expect(preview).toContainText("2019");
		await chips.filter({ hasText: "Van Dongen et al., 2003" }).hover();
		await expect(page.locator(".tippy-box .editor-academic-preview").filter({ hasText: "Abstract" })).toBeVisible();
		await shot(page, "01-rendered-hover", page.locator(".editor-body"));

		await chip.click();
		const inspector = page.getByTestId("academic-inspector");
		await expect(inspector).toBeVisible();
		await expect(inspector.getByLabel("Inline text")).toHaveValue("Esterman and Rothlein, 2019");
		await expect(inspector.getByLabel("Title")).toHaveValue("Models of sustained attention");
		await expect(inspector.getByLabel("Link or DOI")).toHaveValue("https://doi.org/10.1016/j.copsyc.2019.03.005");
		await expect(inspector.getByRole("link", { name: "Open paper in a new tab" }))
			.toHaveAttribute("href", "https://doi.org/10.1016/j.copsyc.2019.03.005");
		await expect(inspector.getByRole("button", { name: "Keep as text" })).toBeVisible();
		await expect(inspector.getByRole("button", { name: "Delete" })).toBeVisible();
		await shot(page, "02-edit-inspector");

		await inspector.getByLabel("Inline text").fill("Esterman & Rothlein, 2019");
		await inspector.getByLabel("Abstract").fill('Attention "fluctuates" & recovers; see &amp; notes');
		await inspector.getByRole("button", { name: "Save", exact: true }).click();
		await expect(inspector).toHaveCount(0);
		await expect(chips.filter({ hasText: "Esterman & Rothlein, 2019" })).toBeVisible();

		await expect.poll(() => readFile(file("edit"), "utf8"), { timeout: 20_000 })
			.toContain(">Esterman & Rothlein, 2019</AcademicReference>");
		const saved = await readFile(file("edit"), "utf8");
		assert.ok(saved.includes(`<AcademicReference title="Models of sustained attention" href="https://doi.org/10.1016/j.copsyc.2019.03.005" year="2019" authors="Michael Esterman and David Rothlein" abstract='Attention "fluctuates" & recovers; see &amp;amp; notes'>Esterman & Rothlein, 2019</AcademicReference>`), saved);
		assert.ok(saved.includes(vanDongen) && saved.includes(lee), "untouched citations stay byte-for-byte");
		assert.equal(saved.split(IMPORT).length, 2, "the existing import is not repeated");

		await reloadEditor(page);
		const reloaded = page.getByTestId("academic-reference").filter({ hasText: "Esterman & Rothlein, 2019" });
		await expect(reloaded).toBeVisible();
		await reloaded.click();
		await expect(page.getByTestId("academic-inspector").getByLabel("Abstract"))
			.toHaveValue('Attention "fluctuates" & recovers; see &amp; notes');
	});

	test("adds a citation from selected text, fetching details from a DOI", async ({ page }) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 1280, height: 900 });
		const lookups = [];
		await page.route("**/_editor/api/assist/citations", (route) => {
			const body = route.request().postDataJSON();
			lookups.push(body);
			assert.equal(body.action, "metadata");
			return route.fulfill({ json: {
				title: "Models of sustained attention", authors: "Michael Esterman and David Rothlein",
				authorList: ["Michael Esterman", "David Rothlein"], year: "2019",
				abstract: "Sustained attention is a fundamental ability.", url: "https://doi.org/10.1016/j.copsyc.2019.03.005",
				scholarly: true,
			} });
		});
		await openEditor(page, "add");
		await selectText(page, "ebbs and flows");
		const menu = page.getByTestId("selection-menu");
		await expect(menu).toBeVisible();
		await shot(page, "03-selection-menu", menu);
		await menu.getByRole("button", { name: "Citation" }).click();
		const inspector = page.getByTestId("academic-inspector");
		await expect(inspector).toBeVisible();
		await expect(inspector.getByLabel("Inline text")).toHaveValue("ebbs and flows");
		await inspector.getByLabel("Inline text").fill("");
		await inspector.getByLabel("Link or DOI").fill("10.1016/j.copsyc.2019.03.005");
		await inspector.getByRole("button", { name: "Fetch details" }).click();
		await expect(inspector.getByLabel("Title")).toHaveValue("Models of sustained attention");
		await expect(inspector.getByLabel("Authors")).toHaveValue("Michael Esterman and David Rothlein");
		await expect(inspector.getByLabel("Year")).toHaveValue("2019");
		await expect(inspector.getByLabel("Inline text")).toHaveValue("Esterman and Rothlein, 2019");
		await expect(inspector.getByLabel("Link or DOI")).toHaveValue("https://doi.org/10.1016/j.copsyc.2019.03.005");
		assert.deepEqual(lookups, [{ action: "metadata", url: "https://doi.org/10.1016/j.copsyc.2019.03.005" }]);
		await shot(page, "04-add-inspector");
		await inspector.getByRole("button", { name: "Insert citation" }).click();
		await expect(inspector).toHaveCount(0);
		await expect(page.getByTestId("academic-reference")).toHaveText("Esterman and Rothlein, 2019");

		await expect.poll(() => readFile(file("add"), "utf8"), { timeout: 20_000 }).toContain("</AcademicReference>");
		const saved = await readFile(file("add"), "utf8");
		assert.equal(saved, `${frontmatter("Uncited fixture")}${IMPORT}\n\nSustained attention <AcademicReference title="Models of sustained attention" href="https://doi.org/10.1016/j.copsyc.2019.03.005" year="2019" authors="Michael Esterman and David Rothlein" abstract="Sustained attention is a fundamental ability.">Esterman and Rothlein, 2019</AcademicReference> through the working day.\n\nA second paragraph stays exactly as written.\n`);

		await reloadEditor(page);
		await expect(page.getByTestId("academic-reference")).toHaveText("Esterman and Rothlein, 2019");
	});

	test("undoing a first citation after it autosaved saves the file back without its import", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page, "undo");
		await selectText(page, "ebbs and flows");
		await page.getByTestId("selection-menu").getByRole("button", { name: "Citation" }).click();
		const inspector = page.getByTestId("academic-inspector");
		await inspector.getByLabel("Inline text").fill("Lee, 2025");
		await inspector.getByLabel("Link or DOI").fill("https://a.example/paper");
		await inspector.getByLabel("Title").fill("A paper");
		await inspector.getByLabel("Authors").fill("H Lee");
		await inspector.getByLabel("Year").fill("2025");
		await inspector.getByRole("button", { name: "Insert citation" }).click();
		await expect.poll(() => readFile(file("undo"), "utf8"), { timeout: 20_000 }).toContain(IMPORT);

		await page.getByRole("textbox", { name: "Article body" }).focus();
		await expect.poll(async () => {
			await page.keyboard.press("ControlOrMeta+z");
			return page.getByTestId("academic-reference").count();
		}, { timeout: 15_000 }).toBe(0);
		await expect(page.locator(".editor-body")).toContainText("Sustained attention ebbs and flows through the working day.");
		await expect.poll(() => readFile(file("undo"), "utf8"), { timeout: 20_000 }).toBe(plainSource);
		await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
	});

	test("keeps a citation's text, or deletes it with its parentheses", async ({ page }) => {
		test.setTimeout(120_000);
		await openEditor(page, "remove");
		const chips = page.getByTestId("academic-reference");
		await chips.filter({ hasText: "Lee 2025" }).click();
		const inspector = page.getByTestId("academic-inspector");
		await inspector.getByRole("button", { name: "Keep as text" }).click();
		await expect(chips).toHaveCount(2);
		await chips.filter({ hasText: "Van Dongen et al., 2003" }).click();
		await inspector.getByRole("button", { name: "Delete" }).click();
		await expect(chips).toHaveCount(1);
		await expect.poll(() => readFile(file("remove"), "utf8"), { timeout: 20_000 }).not.toContain("Van Dongen");
		const saved = await readFile(file("remove"), "utf8");
		assert.ok(saved.includes("Knowledge workers report less critical thinking with AI tools (Lee 2025).\n"), saved);
		assert.ok(saved.includes("performed progressively worse.\n"), saved);
		assert.ok(saved.includes(esterman), "the remaining citation is untouched");
		await reloadEditor(page);
		await expect(page.getByTestId("academic-reference")).toHaveCount(1);
	});

	test("Assist's citation finder inserts an AcademicReference after the claim", async ({ page }) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.addInitScript(() => localStorage.setItem("writing-assist:tools", JSON.stringify({
			checks: { citation: true, hedging: false, objection: false, cliche: false },
		})));
		await page.route("**/_editor/api/assist/status", (route) => route.fulfill({ json: {
			judge: { available: true }, tools: { checks: { available: true } },
			config: { tools: { checks: { enabled: { citation: true, hedging: false, objection: false, cliche: false },
				thresholds: { citation: 0.7 } } }, timing: { sentenceIdleMs: 20, documentIdleMs: 50 } },
		} }));
		await page.route("**/_editor/api/assist/judge", (route) => {
			const blocks = route.request().postDataJSON().blocks;
			const target = blocks.flatMap((block) => block.sentences).find((item) => item.text === sentence);
			return route.fulfill({ json: { errors: [], annotations: target ? [{
				id: `checks:${target.id}:citation`, tool: "checks", kind: "citation",
				target: { type: "sentence", sentenceId: target.id }, unitHash: target.hash,
				confidence: 0.95, data: { reason: "This reads as a factual claim without a source." },
			}] : [] } });
		});
		await page.route("**/_editor/api/assist/sidecar**", (route) => route.fulfill({ json: { dismissals: [] } }));
		await page.route("**/_editor/api/assist/citations", (route) => {
			const request = route.request().postDataJSON();
			return route.fulfill({ json: request.action === "extract" ? { sentence, claims: [claim] } : { sources: [assistSource] } });
		});
		await openEditor(page, "assist");
		await page.locator(".writing-assist-marker--citation").click();
		const dialog = page.getByRole("dialog", { name: "Citation needed" });
		await dialog.getByRole("button", { name: /^Find sources for/ }).click();
		await expect(dialog).toContainText(assistSource.passage);
		await expect(dialog.getByRole("button", { name: "Insert link" })).toBeVisible();
		await expect(dialog).toContainText("Michael Esterman and David Rothlein • 2019");
		await shot(page, "05-assist-sources", dialog);
		await dialog.getByRole("button", { name: "Insert Academic Reference" }).click();
		const form = dialog.locator(".academic-form");
		await expect(form.getByLabel("Inline text")).toHaveValue("Esterman and Rothlein, 2019");
		await expect(form.getByLabel("Title")).toHaveValue("Models of sustained attention");
		await expect(form.getByLabel("Authors")).toHaveValue("Michael Esterman and David Rothlein");
		await expect(form.getByLabel("Year")).toHaveValue("2019");
		await expect(form.getByLabel("Link or DOI")).toHaveValue(assistSource.url);
		await expect(form.getByLabel("Abstract")).toHaveValue(assistSource.academic.abstract);
		await shot(page, "06-assist-academic-form", dialog);
		await form.getByRole("button", { name: "Insert reference" }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page.getByTestId("academic-reference")).toHaveText("Esterman and Rothlein, 2019");

		await expect.poll(() => readFile(file("assist"), "utf8"), { timeout: 20_000 }).toContain("</AcademicReference>");
		const saved = await readFile(file("assist"), "utf8");
		assert.equal(saved, `${frontmatter("Assist citation fixture")}${IMPORT}\n\nAttention fluctuates with alertness and motivation (<AcademicReference title="Models of sustained attention" href="https://doi.org/10.1016/j.copsyc.2019.03.005" year="2019" authors="Michael Esterman and David Rothlein" abstract="Sustained attention is a fundamental ability that fluctuates over time.">Esterman and Rothlein, 2019</AcademicReference>) across the day.\n`);
		await shot(page, "07-assist-inserted", page.locator(".editor-body"));
	});
});
