import { EditorState, StateField, Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { editorLivePreviewField, parseYaml, setIcon } from "obsidian";
import { Pin, readPins } from "./home-pins";

function homeHeader(doc: Text) {
  const first = doc.line(1);
  if (first.text.trim() !== "---") return {home: false, end: first.to};
  for (let n = 2; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (line.text.trimEnd() !== "---") continue;
    const yaml = doc.sliceString(first.to, line.from);
    if (yaml.includes("air-homepage")) {
      try {
        const classes = parseYaml(yaml)?.cssclasses;
        const list = typeof classes === "string" ? classes.split(/[\s,]+/) : classes;
        if (Array.isArray(list) && list.includes("air-homepage")) return {home: true, end: line.to};
      } catch { /* Incomplete frontmatter remains editable. */ }
    }
    return {home: false, end: line.to};
  }
  return {home: false, end: doc.length};
}

class PinLinks extends WidgetType {
  constructor(private pins: Pin[]) { super(); }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const root = doc.createElement("div");
    root.className = "air-home-pin-preview";
    const nav = root.appendChild(doc.createElement("nav"));
    nav.className = "air-home-pin-grid";
    nav.setAttribute("aria-label", "置顶网址");
    for (const {label, url} of this.pins) {
      const a = nav.appendChild(doc.createElement("a"));
      a.className = "external-link";
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = label;
    }
    const edit = root.appendChild(doc.createElement("button"));
    edit.type = "button";
    edit.className = "air-home-edit-pins clickable-icon";
    edit.title = "编辑网址 Markdown";
    edit.setAttribute("aria-label", edit.title);
    setIcon(edit, "pencil");
    edit.onclick = () => {
      const line = view.state.doc.lineAt(view.posAtDOM(root));
      view.dispatch({selection: {anchor: Math.min(line.to + 1, view.state.doc.length)}});
      view.focus();
    };
    return root;
  }
}

function pinRange(doc: Text) {
  try {
    const {markerStart: from, markerEnd: to, pins} = readPins(doc.toString());
    const line = doc.lineAt(from);
    // Obsidian already renders the fenced dashboard block in Live Preview.
    if (line.number > 1 && doc.line(line.number - 1).text.trim() === "```ai-reader-home") return null;
    // Block decorations must start and end on line boundaries.
    if (doc.lineAt(from).from === from && doc.lineAt(to).to === to) {
      return {from, to, decoration: Decoration.replace({block: true, inclusive: false, widget: new PinLinks(pins)})};
    }
  } catch { /* Show the original text while a link or marker is incomplete. */ }
  return null;
}

function display(state: EditorState, header: ReturnType<typeof homeHeader>, block: ReturnType<typeof pinRange>) {
  const live = header.home && !!state.field(editorLivePreviewField, false);
  const editing = block && state.selection.ranges.some(r => r.from <= block.to && r.to >= block.from);
  const decorations = live && block && !editing
    ? Decoration.set(block.decoration.range(block.from, block.to)) : Decoration.none;
  return {header, block, live, decorations};
}

export const homeLivePreview = StateField.define<ReturnType<typeof display>>({
  create(state) {
    const header = homeHeader(state.doc);
    return display(state, header, header.home ? pinRange(state.doc) : null);
  },
  update(previous, tr) {
    const header = tr.docChanged && tr.changes.touchesRange(0, previous.header.end)
      ? homeHeader(tr.newDoc) : previous.header;
    if (!header.home && header === previous.header) return previous;
    const live = header.home && !!tr.state.field(editorLivePreviewField, false);
    if (!tr.docChanged && !tr.selection && live === previous.live) return previous;
    const block = header.home && tr.docChanged ? pinRange(tr.newDoc) : previous.block;
    return display(tr.state, header, header.home ? block : null);
  },
  provide: field => [
    EditorView.decorations.from(field, value => value.decorations),
    EditorView.editorAttributes.from(field, value => value.live ? {class: "air-homepage air-home-live"} : {}),
  ],
});
