import assert from "node:assert/strict";
import test from "node:test";
import {
  createEditor, $createParagraphNode, $createTextNode, $getRoot, $createRangeSelection,
  $setSelection, DecoratorNode, FORMAT_TEXT_COMMAND,
} from "lexical";
import { registerFormatGuard } from "../../src/editor/client/mdx-adapter/protected-edit-guard.mjs";

class StubProtected extends DecoratorNode {
  static getType() { return "protected-source"; }
  static clone(node) { return new StubProtected(node.__key); }
  createDOM() { return document.createElement("span"); }
  updateDOM() { return false; }
  decorate() { return null; }
  isInline() { return true; }
}

function setup() {
  globalThis.document ??= { createElement: () => ({}) };
  const editor = createEditor({ nodes: [StubProtected], onError: (error) => { throw error; } });
  let reports = 0;
  registerFormatGuard(editor, () => { reports += 1; });
  let text;
  let component;
  editor.update(() => {
    const paragraph = $createParagraphNode();
    text = $createTextNode("Hello");
    component = new StubProtected();
    paragraph.append(text, component);
    $getRoot().append(paragraph);
  }, { discrete: true });
  return { editor, text: () => text.getKey(), component: () => component.getKey(), reports: () => reports };
}

function select(editor, anchorKey, anchorOffset, focusKey, focusOffset, anchorType = "text", focusType = "element") {
  editor.update(() => {
    const selection = $createRangeSelection();
    selection.anchor.set(anchorKey, anchorOffset, anchorType);
    selection.focus.set(focusKey, focusOffset, focusType);
    $setSelection(selection);
  }, { discrete: true });
}

test("formatting a selection that reaches a protected node is swallowed", () => {
  const { editor, text, reports } = setup();
  const paragraphKey = editor.getEditorState().read(() => $getRoot().getFirstChild().getKey());
  select(editor, text(), 5, paragraphKey, 2);
  assert.equal(editor.dispatchCommand(FORMAT_TEXT_COMMAND, "bold"), true);
  assert.equal(reports(), 1);
  assert.equal(editor.getEditorState().read(() => $getRoot().getFirstChild().getFirstChild().hasFormat("bold")), false);
});

test("formatting plain text is left to the editor", () => {
  const { editor, text, reports } = setup();
  select(editor, text(), 0, text(), 3, "text", "text");
  assert.equal(editor.dispatchCommand(FORMAT_TEXT_COMMAND, "bold"), false);
  assert.equal(reports(), 0);
});
