// Obsidian can float the status bar over a leaf or reserve its height in the workspace.
export function watchComposerLayout(root: HTMLElement, dock: HTMLElement) {
  let observer: ResizeObserver | undefined;
  let statusBar: HTMLElement | null = null;
  let owner: Document | undefined;

  function measure() {
    let inset = 0;
    if (statusBar && owner.defaultView.getComputedStyle(statusBar).visibility === "visible") {
      const bar = statusBar.getBoundingClientRect();
      const panel = root.getBoundingClientRect();
      // Measure against the dock's natural position so moving it cannot undo the inset.
      if (bar.width && bar.height && panel.width && panel.height &&
          panel.right > bar.left && panel.left < bar.right && panel.bottom > bar.top &&
          bar.bottom > Math.max(panel.top, panel.bottom - dock.offsetHeight)) {
        inset = Math.ceil(panel.bottom - Math.max(panel.top, bar.top));
      }
    }
    if (inset) dock.style.setProperty("--air-status-inset", inset + "px");
    else dock.style.removeProperty("--air-status-inset");
  }

  function refresh() {
    const doc = root.ownerDocument;
    const bar = doc.querySelector<HTMLElement>(".status-bar");
    if (doc !== owner || bar !== statusBar) {
      observer?.disconnect();
      owner = doc;
      statusBar = bar;
      const Resize = doc.defaultView?.ResizeObserver;
      if (Resize) {
        observer = new Resize(measure);
        observer.observe(root);
        observer.observe(dock);
        if (bar) observer.observe(bar);
      }
    }
    measure();
  }

  refresh();
  return {refresh, disconnect: () => observer?.disconnect()};
}
