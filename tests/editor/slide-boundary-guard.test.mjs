import assert from "node:assert/strict";
import test from "node:test";
import {
  createEditor, $createParagraphNode, $createTextNode, $getRoot, $createRangeSelection,
  $setSelection, ElementNode, CONTROLLED_TEXT_INSERTION_COMMAND, KEY_BACKSPACE_COMMAND,
  KEY_DELETE_COMMAND, KEY_ENTER_COMMAND, INSERT_LINE_BREAK_COMMAND, INSERT_PARAGRAPH_COMMAND,
  REMOVE_TEXT_COMMAND, $getRoot as getRoot,
} from "lexical";
import { registerRichText } from "@lexical/rich-text";
import { registerProtectedEditGuard } from "../../src/editor/client/mdx-adapter/protected-edit-guard.mjs";

// Stands in for WritingJsxNode: the guard recognises slides by type and attributes.
class StubWritingJsx extends ElementNode {
  constructor(name = "div", attributes = [], key) {
    super(key);
    this.__name = name;
    this.__attributes = attributes;
  }
  static getType() { return "writing-jsx"; }
  static clone(node) { return new StubWritingJsx(node.__name, node.__attributes, node.__key); }
  createDOM() { return document.createElement("div"); }
  updateDOM() { return false; }
  canBeEmpty() { return true; }
}

const slide = (number) => new StubWritingJsx("div", [{ name: "data-slide", value: String(number) }]);

function setup({ richText = false } = {}) {
  globalThis.document ??= { createElement: () => ({}) };
  const editor = createEditor({ nodes: [StubWritingJsx], onError: (error) => { throw error; } });
  // Lexical's own handlers, so an unguarded command really edits the document.
  if (richText) registerRichText(editor);
  const reports = [];
  registerProtectedEditGuard(editor, (message) => reports.push(message));
  const keys = {};
  editor.update(() => {
    for (const number of [1, 2]) {
      const container = slide(number);
      for (const text of [`Slide ${number} first.`, `Slide ${number} second.`]) {
        const node = $createTextNode(text);
        container.append($createParagraphNode().append(node));
        keys[text] = node.getKey();
      }
      $getRoot().append(container);
    }
  }, { discrete: true });
  return { editor, keys, reports };
}

function select(editor, anchorKey, anchorOffset, focusKey = anchorKey, focusOffset = anchorOffset) {
  editor.update(() => {
    const selection = $createRangeSelection();
    selection.anchor.set(anchorKey, anchorOffset, "text");
    selection.focus.set(focusKey, focusOffset, "text");
    $setSelection(selection);
  }, { discrete: true });
}

const event = () => ({ preventDefault() {} });

test("Backspace at the start of a slide does not reach into the slide before it", () => {
  const { editor, keys, reports } = setup();
  select(editor, keys["Slide 2 first."], 0);
  assert.equal(editor.dispatchCommand(KEY_BACKSPACE_COMMAND, event()), true);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /slide/u);
});

test("Delete at the end of a slide does not reach into the slide after it", () => {
  const { editor, keys } = setup();
  select(editor, keys["Slide 1 second."], "Slide 1 second.".length);
  assert.equal(editor.dispatchCommand(KEY_DELETE_COMMAND, event()), true);
});

test("deleting between paragraphs inside one slide is left to the editor", () => {
  const { editor, keys, reports } = setup();
  select(editor, keys["Slide 2 second."], 0);
  assert.equal(editor.dispatchCommand(KEY_BACKSPACE_COMMAND, event()), false);
  select(editor, keys["Slide 1 first."], "Slide 1 first.".length);
  assert.equal(editor.dispatchCommand(KEY_DELETE_COMMAND, event()), false);
  assert.deepEqual(reports, []);
});

test("a selection across slides cannot be deleted, replaced or split", () => {
  const { editor, keys } = setup();
  for (const [command, payload] of [[KEY_BACKSPACE_COMMAND, event()], [KEY_DELETE_COMMAND, event()],
    [CONTROLLED_TEXT_INSERTION_COMMAND, "replacement"], [KEY_ENTER_COMMAND, event()]]) {
    select(editor, keys["Slide 1 second."], 3, keys["Slide 2 first."], 5);
    assert.equal(editor.dispatchCommand(command, payload), true, String(command.type));
  }
});

test("a selection within one slide can be replaced", () => {
  const { editor, keys } = setup();
  select(editor, keys["Slide 1 first."], 0, keys["Slide 1 second."], 5);
  assert.equal(editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, "replacement"), false);
  select(editor, keys["Slide 1 first."], 0, keys["Slide 1 second."], 5);
  assert.equal(editor.dispatchCommand(KEY_ENTER_COMMAND, event()), false);
});

function selectRoot(editor, anchorOffset, focusOffset) {
  editor.update(() => {
    const root = getRoot();
    const selection = $createRangeSelection();
    selection.anchor.set(root.getKey(), anchorOffset, "element");
    selection.focus.set(root.getKey(), focusOffset, "element");
    $setSelection(selection);
  }, { discrete: true });
}

// Commands update the editor asynchronously; commit them before reading.
const flush = (editor) => editor.update(() => {}, { discrete: true });
const slideCount = (editor) => {
  flush(editor);
  return editor.getEditorState().read(() =>
    getRoot().getChildren().filter((node) => node.getType() === "writing-jsx").length);
};

const slideTexts = (editor) => {
  flush(editor);
  return editor.getEditorState().read(() => getRoot().getChildren().map((node) => node.getTextContent()));
};

test("a selection enclosing whole slides from outside them cannot remove them", () => {
  const { editor } = setup({ richText: true });
  selectRoot(editor, 0, 2);
  assert.equal(editor.dispatchCommand(REMOVE_TEXT_COMMAND, { inputType: "deleteContentBackward" }), true);
  assert.equal(slideCount(editor), 2);
  selectRoot(editor, 0, 2);
  assert.equal(editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, "replacement"), true);
  assert.equal(slideCount(editor), 2);
});

test("Enter from beforeinput cannot split a selection across slides", () => {
  for (const [command, payload] of [[INSERT_PARAGRAPH_COMMAND, undefined], [INSERT_LINE_BREAK_COMMAND, false]]) {
    const { editor, keys } = setup({ richText: true });
    const before = slideTexts(editor);
    select(editor, keys["Slide 1 second."], 3, keys["Slide 2 first."], 5);
    editor.dispatchCommand(command, payload);
    assert.deepEqual(slideTexts(editor), before, String(command.type));
  }
});

test("Enter from beforeinput inside one slide is left to the editor", () => {
  const { editor, keys } = setup({ richText: true });
  select(editor, keys["Slide 1 first."], 5);
  editor.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined);
  flush(editor);
  assert.equal(editor.getEditorState().read(() => getRoot().getFirstChild().getChildrenSize()), 3);
});
