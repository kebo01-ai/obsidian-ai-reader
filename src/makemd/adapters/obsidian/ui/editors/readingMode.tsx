import type MakeMDPlugin from "main";
import { MarkdownPostProcessorContext, MarkdownRenderChild } from "obsidian";
import type { Root } from "react-dom/client";

type HeaderUI = MakeMDPlugin["ui"];
interface ReadingHeader {
  path: string;
  docId: string;
  revision: number;
  owners: number;
  dispose(): void;
}

const headers = new WeakMap<HTMLElement, ReadingHeader>();
let nextRevision = 0;

function acquireHeader(
  header: HTMLElement, ctx: MarkdownPostProcessorContext, revision: number, ui: HeaderUI, render: (root: Root) => void
): () => void {
  let current = headers.get(header);
  const {sourcePath: path, docId} = ctx;
  if (current && (current.path !== path || current.docId !== docId)) {
    if (current.revision > revision) return;
    current.dispose();
    current = undefined;
  }
  if (!current) {
    const container = header.ownerDocument.createElement("div");
    container.className = "mk-inline-context";
    container.dataset.path = path;
    header.prepend(container);
    const events = ui.manager.eventsDispatch;
    let root: Root;
    let waiting = false;
    const mount = () => {
      if (headers.get(header) !== entry || root) return;
      root = ui.createRoot(container);
      if (root) {
        if (waiting) events.removeListener("windowReady", mount);
        waiting = false;
        render(root);
      } else if (!waiting) {
        waiting = true;
        events.addListener("windowReady", mount);
      }
    };
    const entry: ReadingHeader = {
      path, docId, revision, owners: 0,
      dispose() {
        if (headers.get(header) !== entry) return;
        headers.delete(header);
        if (waiting) events.removeListener("windowReady", mount);
        root?.unmount();
        container.remove();
      },
    };
    current = entry;
    headers.set(header, entry);
    mount();
  }
  // Obsidian owns each markdown section separately, while the header spans the whole view.
  current.owners++;
  current.revision = Math.max(current.revision, revision);
  return () => {
    if (--current.owners === 0) current.dispose();
  };
}

class ReadingSection extends MarkdownRenderChild {
  private revision = ++nextRevision;
  private retry: ReturnType<typeof setTimeout>;
  private release?: () => void;
  private attempts = 0;

  constructor(
    el: HTMLElement, private ui: HeaderUI, private ctx: MarkdownPostProcessorContext,
    private renderHeader: (root: Root) => void
  ) { super(el); }

  onload() { this.retry = setTimeout(this.findHeader, 0); }

  onunload() {
    clearTimeout(this.retry);
    this.release?.();
    this.release = undefined;
  }

  private findHeader = () => {
    const el = this.containerEl;
    const view = el.closest(".markdown-reading-view, .internal-embed");
    if (view?.classList.contains("markdown-reading-view")) {
      if (view.closest(".mk-floweditor, .workspace")?.classList.contains("mk-floweditor")) return;
      const header = view.querySelector<HTMLElement>(".mod-header");
      if (header) this.release = acquireHeader(header, this.ctx, this.revision, this.ui, this.renderHeader);
    } else if (!view && !el.isConnected && this.attempts++ < 50) {
      this.retry = setTimeout(this.findHeader, 50);
    }
  };
}

export function mountReadingHeader(
  ui: HeaderUI, el: HTMLElement, ctx: MarkdownPostProcessorContext, render: (root: Root) => void
) {
  ctx.addChild(new ReadingSection(el, ui, ctx, render));
}
