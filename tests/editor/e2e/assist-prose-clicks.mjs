import { expect } from "@playwright/test";

/** Viewport point a few characters into `sentence`, inside the editor's prose. */
export async function pointInSentence(editor, sentence, offset = 4) {
	return editor.evaluate((root, [text, at]) => {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let node;
		while ((node = walker.nextNode())) {
			const start = node.textContent.indexOf(text);
			if (start < 0) continue;
			const range = document.createRange();
			range.setStart(node, start + at);
			range.setEnd(node, start + at + 1);
			const rect = range.getBoundingClientRect();
			return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
		}
		return null;
	}, [sentence, offset]);
}

/** Clicking, double-clicking and hovering prose must leave Assist popovers closed and edit normally. */
export async function expectProseClicksOpenNothing(page, editor, sentence) {
	const point = await pointInSentence(editor, sentence);
	if (!point) throw new Error(`Sentence not found: ${sentence}`);
	await page.mouse.move(point.x, point.y);
	await page.waitForTimeout(700);
	// Only the small, passive role card may appear over prose.
	await expect(page.locator(".wa-hover-card:not(:has(> .wa-role-hover))")).toHaveCount(0);
	await page.mouse.click(point.x, point.y);
	await page.waitForTimeout(200);
	await expect(page.locator(".wa-pinned-popover")).toHaveCount(0);
	await expect(editor).toBeFocused();
	await expect.poll(() => page.evaluate(() => window.getSelection()?.anchorNode?.textContent ?? ""))
		.toContain(sentence);
	await page.mouse.dblclick(point.x, point.y);
	await page.waitForTimeout(200);
	await expect(page.locator(".wa-pinned-popover")).toHaveCount(0);
	await expect(editor).toBeFocused();
}

/** With a popover open, a click in prose closes it and still places the caret there. */
export async function expectProseClickClosesPopover(page, editor, dialog, sentence) {
	await expect(dialog).toBeVisible();
	// The popover can resettle once its content loads; click only once the sentence is uncovered.
	let point;
	await expect.poll(async () => {
		point = await pointInSentence(editor, sentence, 2);
		return page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest("[contenteditable=true]")), point);
	}).toBe(true);
	await page.mouse.click(point.x, point.y);
	await expect(dialog).toHaveCount(0);
	await expect(page.locator(".wa-pinned-popover")).toHaveCount(0);
	await expect(editor).toBeFocused();
	await expect.poll(() => page.evaluate(() => window.getSelection()?.anchorNode?.textContent ?? ""))
		.toContain(sentence);
}
