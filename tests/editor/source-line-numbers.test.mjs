import assert from "node:assert/strict";
import test from "node:test";
import { Realm } from "@mdxeditor/gurx";
import { rootEditor$ } from "@mdxeditor/editor";
import { createIdentityAdapter } from "../../src/editor/client/mdx-adapter/identity-adapter.mjs";
import { createSourceDocument } from "../../src/editor/source/document.mjs";

const source = `---
title: Disposable line fixture
---

Opening paragraph.

<span>Protected sample.</span>

## Middle heading

Closing paragraph.
`;

function setup() {
	const document = createSourceDocument(source);
	const listeners = new Set();
	let root = null;
	let elements = new Map();
	const editor = {
		getRootElement: () => root,
		getElementByKey: (key) => elements.get(key) ?? null,
		registerCommand: () => () => {},
		registerUpdateListener: () => () => {},
		registerRootListener(listener) {
			listeners.add(listener);
			listener(root, null);
			return () => listeners.delete(listener);
		},
	};
	const realm = new Realm();
	const identity = createIdentityAdapter(document, document.body.children[0].position.start.offset);
	identity.plugin.init(realm);
	realm.pub(rootEditor$, editor);
	identity.plugin.postInit(realm);
	const lines = document.body.children.map((node, index) => [String(index), node.position.start.line]);
	return {
		identity, lines,
		mount() {
			const previous = root;
			elements = new Map(lines.map(([key]) => {
				const attributes = new Map();
				return [key, {
					setAttribute: (name, value) => attributes.set(name, value),
					removeAttribute: (name) => attributes.delete(name),
					getAttribute: (name) => attributes.get(name) ?? null,
				}];
			}));
			root = { children: [...elements.values()] };
			for (const listener of listeners) listener(root, previous);
			return [...elements.values()].map((element) => () => element.getAttribute("data-source-line"));
		},
	};
}

test("mixed MDX source lines requested before DOM attachment appear without editing", () => {
	const { identity, lines, mount } = setup();
	identity.showSourceLines(lines);
	const blocks = mount();
	assert.deepEqual(blocks.map((line) => line()), lines.map(([, line]) => String(line)));
});

test("line refresh skips unmatched keys, clears stale numbers, and survives root replacement", () => {
	const { identity, lines, mount } = setup();
	const blocks = mount();
	identity.showSourceLines(lines);
	const updated = [[lines[0][0], 20], ["unmatched", 21], [lines[2][0], 24]];
	identity.showSourceLines(updated);
	assert.deepEqual(blocks.map((line) => line()), ["20", null, "24", null]);
	assert.deepEqual(mount().map((line) => line()), ["20", null, "24", null]);
});
