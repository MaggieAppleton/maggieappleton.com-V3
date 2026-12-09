import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createFixtureProject, startFixtureServer } from "../fixture-project.mjs";

// A long essay, so whole-document work is as slow as it is for real writing.
const contentPath = "src/content/notes/agent-time-human-time.mdx";
const editorPath = "/_editor?documentId=notes%3Aagent-time-human-time";
const passage = "Typed before the tab died and found again afterwards. ";

async function caretAtEndOfParagraph(page, index) {
	const paragraph = page.locator(".editor-body > p").nth(index);
	await paragraph.click();
	await page.keyboard.press("End");
}

// Save before a test ends, so a save sent on page close cannot land after the
// next test resets the file and look like an outside edit.
async function settleSave(page) {
	await page.keyboard.press("ControlOrMeta+s");
	await expect(page.locator(".editor-dock-save-live-status")).toHaveText("Saved");
}

function recoveryRecords(page) {
	return page.evaluate(() => Object.keys(localStorage)
		.filter((key) => key.startsWith("local-writing-editor:v1:") && !key.includes(":discarded:"))
		.map((key) => JSON.parse(localStorage.getItem(key))));
}

test.describe("recovery copies while typing", () => {
	let fixture;
	let server;
	let source;
	test.beforeAll(async () => {
		test.setTimeout(240_000);
		fixture = await createFixtureProject({ name: "typing-recovery" });
		source = await readFile(fixture.resolve(contentPath), "utf8");
		// The writer's real autosave delay, so only the browser copy can recover the text.
		server = await startFixtureServer(fixture.root, { timeout: 120_000, autosaveIdleMs: 20_000 });
	});
	test.afterAll(async () => {
		test.setTimeout(240_000);
		try { if (server) await server.stop(); }
		finally { if (fixture) await fixture.cleanup(); }
	});
	test.beforeEach(async ({ page }) => {
		await fixture.write(contentPath, source);
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(server.origin + editorPath);
		await expect(page.getByRole("textbox", { name: "Article body" })).toBeVisible();
	});

	test("writing typed two seconds before the tab crashes is recovered", async ({ page, context }) => {
		await caretAtEndOfParagraph(page, 6);
		await page.keyboard.type(` ${passage.trim()}`, { delay: 30 });
		await page.waitForTimeout(2_000);
		// A renderer crash runs no pagehide or beforeunload handlers: only the
		// copy written while typing can bring this writing back.
		const cdp = await context.newCDPSession(page);
		const crashed = page.waitForEvent("crash");
		cdp.send("Page.crash").catch(() => {});
		await crashed;
		expect(await readFile(fixture.resolve(contentPath), "utf8"),
			"autosave to disk waits for a longer pause, so recovery must come from the browser copy")
			.not.toContain(passage.trim());

		const reopened = await context.newPage();
		await reopened.goto(server.origin + editorPath);
		await reopened.getByRole("button", { name: "Recover browser version" }).click();
		await expect(reopened.locator(".editor-body")).toContainText(passage.trim());
		await settleSave(reopened);
		await reopened.close();
	});

	test("non-stop typing keeps the browser copy no more than a couple of seconds behind", async ({ page }) => {
		await caretAtEndOfParagraph(page, 6);
		await page.keyboard.type(" ");
		const typed = [];
		const started = Date.now();
		let index = 0;
		// Twelve seconds of typing without a pause long enough to count as idle.
		while (Date.now() - started < 12_000) {
			const character = passage[index++ % passage.length];
			await page.keyboard.type(character);
			typed.push({ character, at: Date.now() });
			await page.waitForTimeout(60);
		}
		const checkedAt = Date.now();
		const stored = (await recoveryRecords(page)).map((record) => record.source).join("\n");
		// Everything typed more than 2.5 seconds ago must already be in the copy.
		const owed = typed.filter((item) => checkedAt - item.at > 2_500).map((item) => item.character).join("");
		expect(owed.length).toBeGreaterThan(60);
		expect(stored, "recovery copy is missing writing typed over 2.5 seconds ago").toContain(owed);
		await settleSave(page);
	});
});
