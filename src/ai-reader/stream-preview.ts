import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { RootContent } from "mdast";

let options: Options;

const tags = {
  paragraph: "p", strong: "strong", emphasis: "em", delete: "del",
  blockquote: "blockquote", listItem: "li", break: "br", thematicBreak: "hr",
  code: "pre", inlineCode: "code", link: "span", table: "table", tableRow: "tr", tableCell: "td",
} as const;

// A transient, inert preview. Only the final Obsidian render mounts embeds,
// resolves vault links, typesets math and attaches citation actions.
function appendNode(parent: HTMLElement | DocumentFragment, node: RootContent, source: string) {
  if (node.type === "text") { parent.append(node.value); return; }
  if (node.type === "definition") return;
  const tag = node.type === "heading" ? "h" + node.depth :
    node.type === "list" ? (node.ordered ? "ol" : "ul") : tags[node.type as keyof typeof tags];
  if (!tag) {
    parent.append(source.slice(node.position?.start.offset, node.position?.end.offset));
    return;
  }
  const el = parent.ownerDocument.createElement(tag);
  parent.append(el);
  if (node.type === "list" && node.ordered && node.start != null) el.setAttribute("start", String(node.start));
  if (node.type === "inlineCode" || node.type === "code") el.textContent = node.value;
  else if ("children" in node) for (const child of node.children) appendNode(el, child, source);
}

export class StreamPreview {
  private tail: HTMLElement;
  private textNode: Text;
  private pending = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private parsedLength = 0;
  private boundary = false;
  private nextPaint = 0;
  constructor(private root: HTMLElement, private signal: AbortSignal, private onPaint: () => void) {
    root.addClass("air-rich");
    this.tail = root.createDiv("air-stream-tail");
    this.textNode = this.tail.appendChild(root.ownerDocument.createTextNode(""));
  }

  push(delta: string) {
    this.boundary ||= this.pending.endsWith("\n") || delta.includes("\n");
    this.pending += delta;
    if (this.timer !== undefined) return;
    const delay = this.nextPaint - Date.now();
    if (delay <= 0) this.paint();
    else this.timer = setTimeout(() => { this.timer = undefined; this.paint(); }, delay);
  }

  private paint() {
    if (this.signal.aborted) return;
    const text = this.pending;
    // A later block gives the parser the context to distinguish a heading, a
    // continued list or a fenced code block. Leave the last block in the tail.
    // Geometric backoff bounds repeated parsing of a single long code block.
    if (this.boundary && text.includes("\n") && text.length - this.parsedLength >= Math.floor(this.parsedLength / 4)) {
      options ??= {extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()]};
      const nodes = fromMarkdown(text, options).children;
      const consumed = nodes.length > 1 ? nodes.at(-1)!.position!.start.offset! : 0;
      if (consumed) {
        const group = this.root.ownerDocument.createDocumentFragment();
        for (const node of nodes.slice(0, -1)) appendNode(group, node, text);
        this.root.insertBefore(group, this.tail);
        this.pending = text.slice(consumed);
        this.textNode.data = "";
      }
      this.parsedLength = this.pending.length;
      this.boundary = false;
    }
    this.textNode.appendData(this.pending.slice(this.textNode.length));
    this.nextPaint = Date.now() + 80;
    this.onPaint();
  }

  dispose() { clearTimeout(this.timer); }
}
