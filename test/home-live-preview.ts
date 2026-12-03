import assert from "node:assert/strict";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { editorLivePreviewField } from "obsidian";
import { homeLivePreview } from "../src/ai-reader/home-live-preview";

export function runHomePreviewChecks(doc: string) {
  const mode = new Compartment();
  let state = EditorState.create({doc, extensions: [
    EditorState.allowMultipleSelections.of(true), mode.of(editorLivePreviewField), homeLivePreview,
  ]});
  const count = () => state.field(homeLivePreview).decorations.size;
  assert.equal(count(), 1);
  const pin = doc.indexOf("[Google]");
  state = state.update({selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(pin)])}).state;
  assert.equal(count(), 0);
  state = state.update({selection: {anchor: doc.length}}).state;
  assert.equal(count(), 1);
  state = state.update({effects: mode.reconfigure([])}).state;
  assert.equal(count(), 0);
  state = state.update({effects: mode.reconfigure(editorLivePreviewField)}).state;
  assert.equal(count(), 1);
  const css = doc.indexOf("air-homepage");
  state = state.update({changes:{from:css, to:css+12, insert:"normal-note"}}).state;
  assert.equal(count(), 0);
  state = state.update({changes:{from:css, to:css+11, insert:"air-homepage"}}).state;
  assert.equal(count(), 1);
  state = state.update({changes:{from:pin, insert:"> "}}).state;
  assert.equal(count(), 0);
}
