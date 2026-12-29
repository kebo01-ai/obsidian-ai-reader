import { loadPdfJs } from "obsidian";
import { PDFDocument } from "pdf-lib";

export interface LatexPdfViewerCallbacks {
  onInverseSync?: (page: number, x: number, y: number) => void;
  onPageChange?: (page: number, total: number) => void;
}

export interface LoadPdfOptions {
  page?: number;
  preserveScroll?: boolean;
}

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 3.0;
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.85, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0];

export class LatexPdfViewer {
  private doc: Document;
  private rootEl: HTMLElement;
  private controlsEl: HTMLElement;
  private viewportEl: HTMLElement;

  private prevBtn: HTMLButtonElement;
  private nextBtn: HTMLButtonElement;
  private pageIndicatorEl: HTMLElement;
  private zoomOutBtn: HTMLButtonElement;
  private zoomIndicatorEl: HTMLElement;
  private zoomInBtn: HTMLButtonElement;
  private fitBtn: HTMLButtonElement;
  private syncSourceBtn?: HTMLButtonElement;

  private pdfDoc: any = null;
  private pdfBlobUrl?: string;
  private iframeEl?: HTMLIFrameElement;
  private pageWraps: HTMLElement[] = [];
  private pageBaseSizes: Array<{ width: number; height: number }> = [];

  private pageCount = 0;
  private currentPage = 1;
  private scale = 1.0;
  private fitMode = true;
  private renderGen = 0;
  private destroyed = false;

  private highlightTimer?: ReturnType<typeof setTimeout>;
  private scrollRaf?: number;
  private onScrollBound: () => void;

  constructor(
    private containerEl: HTMLElement,
    private callbacks: LatexPdfViewerCallbacks = {}
  ) {
    this.doc = containerEl.ownerDocument || document;

    this.containerEl.innerHTML = "";
    this.rootEl = this.doc.createElement("div");
    this.rootEl.className = "air-latex-pdf-root";
    this.containerEl.appendChild(this.rootEl);

    // Top mini-control bar
    this.controlsEl = this.doc.createElement("div");
    this.controlsEl.className = "air-latex-pdf-controls";
    this.rootEl.appendChild(this.controlsEl);

    // Page navigation group
    const navGroup = this.doc.createElement("div");
    navGroup.className = "air-latex-pdf-ctrl-group";
    this.controlsEl.appendChild(navGroup);

    this.prevBtn = this.makeBtn(navGroup, "◀", "Previous page", () => {
      if (this.currentPage > 1) this.goToPage(this.currentPage - 1);
    });
    this.pageIndicatorEl = this.doc.createElement("span");
    this.pageIndicatorEl.className = "air-latex-pdf-indicator";
    this.pageIndicatorEl.textContent = "—";
    navGroup.appendChild(this.pageIndicatorEl);

    this.nextBtn = this.makeBtn(navGroup, "▶", "Next page", () => {
      if (this.currentPage < this.pageCount) this.goToPage(this.currentPage + 1);
    });

    // Zoom controls group
    const zoomGroup = this.doc.createElement("div");
    zoomGroup.className = "air-latex-pdf-ctrl-group";
    this.controlsEl.appendChild(zoomGroup);

    this.zoomOutBtn = this.makeBtn(zoomGroup, "−", "Zoom out", () => this.zoomOut());
    this.zoomIndicatorEl = this.doc.createElement("span");
    this.zoomIndicatorEl.className = "air-latex-pdf-indicator";
    this.zoomIndicatorEl.textContent = "100%";
    zoomGroup.appendChild(this.zoomIndicatorEl);

    this.zoomInBtn = this.makeBtn(zoomGroup, "+", "Zoom in", () => this.zoomIn());
    this.fitBtn = this.makeBtn(zoomGroup, "Fit", "Fit to width", () => this.fitWidth());
    this.fitBtn.classList.add("is-active");

    // Inverse SyncTeX trigger button (when callback provided)
    if (this.callbacks.onInverseSync) {
      const syncGroup = this.doc.createElement("div");
      syncGroup.className = "air-latex-pdf-ctrl-group";
      this.controlsEl.appendChild(syncGroup);

      this.syncSourceBtn = this.makeBtn(
        syncGroup,
        "Sync → Source",
        "Jump to source for current page (or Alt/Cmd+Click on PDF)",
        () => {
          if (this.pageCount > 0) {
            this.callbacks.onInverseSync?.(this.currentPage, 100, 100);
          }
        }
      );
    }

    // Viewport container
    this.viewportEl = this.doc.createElement("div");
    this.viewportEl.className = "air-latex-pdf-viewport";
    this.rootEl.appendChild(this.viewportEl);

    this.onScrollBound = () => this.handleViewportScroll();
    this.viewportEl.addEventListener("scroll", this.onScrollBound, { passive: true });

    this.updateControlsState();
    this.clear();
  }

  private makeBtn(
    parent: HTMLElement,
    text: string,
    title: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = this.doc.createElement("button");
    btn.type = "button";
    btn.className = "air-latex-pdf-ctrl-btn";
    btn.textContent = text;
    btn.title = title;
    btn.addEventListener("click", onClick);
    parent.appendChild(btn);
    return btn;
  }

  private revokeBlobUrl() {
    if (this.pdfBlobUrl) {
      try {
        URL.revokeObjectURL(this.pdfBlobUrl);
      } catch {
        // ignore
      }
      this.pdfBlobUrl = undefined;
    }
  }

  private async destroyPdfDoc() {
    if (this.pdfDoc) {
      const old = this.pdfDoc;
      this.pdfDoc = null;
      try {
        await old.destroy?.();
      } catch {
        // ignore
      }
    }
  }

  async loadPdf(
    pdfBytes: Uint8Array,
    opts?: LoadPdfOptions
  ): Promise<{ pageCount: number }> {
    if (this.destroyed) return { pageCount: 0 };

    const gen = ++this.renderGen;
    const preserveScroll = Boolean(opts?.preserveScroll) && opts?.page === undefined;
    const prevScrollTop = this.viewportEl.scrollTop;
    const prevScrollHeight = this.viewportEl.scrollHeight;
    const prevPage = this.currentPage;

    const bytesCopy = new Uint8Array(pdfBytes.byteLength);
    bytesCopy.set(pdfBytes);

    // Attempt native PDF.js canvas rendering via Obsidian's loadPdfJs()
    let pdfjs: any = null;
    try {
      if (typeof loadPdfJs === "function") {
        pdfjs = await loadPdfJs();
      }
    } catch {
      pdfjs = null;
    }

    if (this.destroyed || gen !== this.renderGen) {
      return { pageCount: this.pageCount };
    }

    if (pdfjs && typeof pdfjs.getDocument === "function") {
      try {
        const loadingTask = pdfjs.getDocument({
          data: bytesCopy,
          isEvalSupported: false,
        });
        const nextDoc = await loadingTask.promise;
        if (this.destroyed || gen !== this.renderGen) {
          await nextDoc.destroy?.().catch(() => {});
          return { pageCount: this.pageCount };
        }

        await this.destroyPdfDoc();
        this.revokeBlobUrl();
        this.iframeEl = undefined;
        this.pdfDoc = nextDoc;
        this.pageCount = nextDoc.numPages || 0;

        // Compute fit-width scale if fitMode is active
        if (this.fitMode && this.pageCount > 0) {
          const firstPage = await nextDoc.getPage(1);
          const baseVp = firstPage.getViewport({ scale: 1.0 });
          const availWidth = Math.max(240, (this.viewportEl.clientWidth || 560) - 28);
          this.scale = this.clampScale(availWidth / baseVp.width);
        }

        await this.renderAllPages(gen);
        if (this.destroyed || gen !== this.renderGen) {
          return { pageCount: this.pageCount };
        }

        const targetPage = opts?.page
          ? this.clampPage(opts.page)
          : preserveScroll
            ? this.clampPage(prevPage)
            : 1;

        if (preserveScroll && prevScrollHeight > 0 && this.viewportEl.scrollHeight > 0) {
          const ratio = prevScrollTop / prevScrollHeight;
          const nextTop =
            Math.abs(this.viewportEl.scrollHeight - prevScrollHeight) < 40
              ? prevScrollTop
              : Math.round(ratio * this.viewportEl.scrollHeight);
          this.viewportEl.scrollTop = Math.max(0, nextTop);
          this.setCurrentPage(targetPage, true);
        } else {
          this.goToPage(targetPage);
        }

        this.updateControlsState();
        return { pageCount: this.pageCount };
      } catch {
        // Fall through to Blob URL iframe fallback
      }
    }

    // Fallback: Blob URL iframe viewer (with pdf-lib pageCount detection)
    await this.destroyPdfDoc();
    this.revokeBlobUrl();

    let count = 1;
    try {
      const parsed = await PDFDocument.load(bytesCopy, { ignoreEncryption: true });
      count = Math.max(1, parsed.getPageCount());
    } catch {
      count = 1;
    }

    if (this.destroyed || gen !== this.renderGen) {
      return { pageCount: this.pageCount };
    }

    this.pageCount = count;
    const targetPage = opts?.page
      ? this.clampPage(opts.page)
      : preserveScroll
        ? this.clampPage(prevPage)
        : 1;

    this.pdfBlobUrl = URL.createObjectURL(new Blob([bytesCopy], { type: "application/pdf" }));
    this.renderIframe(targetPage);
    this.setCurrentPage(targetPage, true);
    this.updateControlsState();
    return { pageCount: this.pageCount };
  }

  private renderIframe(page: number) {
    this.pageWraps = [];
    this.pageBaseSizes = [];
    this.viewportEl.innerHTML = "";
    this.viewportEl.classList.add("is-iframe-mode");

    const zoomParam = this.fitMode ? "FitH" : String(Math.round(this.scale * 100));
    const iframe = this.doc.createElement("iframe");
    iframe.className = "air-latex-pdf-frame";
    iframe.style.width = "100%";
    iframe.style.height = "100%";
    iframe.style.border = "none";
    iframe.src = `${this.pdfBlobUrl}#page=${page}&zoom=${zoomParam}`;
    this.viewportEl.appendChild(iframe);
    this.iframeEl = iframe;
  }

  private async renderAllPages(gen: number) {
    if (!this.pdfDoc) return;
    this.viewportEl.classList.remove("is-iframe-mode");
    this.viewportEl.innerHTML = "";
    this.pageWraps = [];
    this.pageBaseSizes = [];

    const dpr = Math.min(2, (typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1);

    for (let p = 1; p <= this.pageCount; p++) {
      if (this.destroyed || gen !== this.renderGen) return;
      const page = await this.pdfDoc.getPage(p);
      if (this.destroyed || gen !== this.renderGen) return;

      const baseVp = page.getViewport({ scale: 1.0 });
      const vp = page.getViewport({ scale: this.scale });
      this.pageBaseSizes[p - 1] = { width: baseVp.width, height: baseVp.height };

      const wrap = this.doc.createElement("div");
      wrap.className = "air-latex-pdf-page-wrap";
      wrap.dataset.page = String(p);
      wrap.style.width = `${Math.round(vp.width)}px`;
      wrap.style.height = `${Math.round(vp.height)}px`;

      const canvas = this.doc.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(vp.width * dpr));
      canvas.height = Math.max(1, Math.floor(vp.height * dpr));
      canvas.style.width = `${Math.round(vp.width)}px`;
      canvas.style.height = `${Math.round(vp.height)}px`;

      if (this.callbacks.onInverseSync) {
        canvas.title = `Page ${p} — Alt+Click or Cmd+Click to jump to LaTeX source`;
        canvas.addEventListener("click", ev => {
          if (!ev.altKey && !ev.metaKey && !ev.ctrlKey) return;
          ev.preventDefault();
          const rect = canvas.getBoundingClientRect();
          const relX = rect.width > 0 ? (ev.clientX - rect.left) / rect.width : 0.5;
          const relY = rect.height > 0 ? (ev.clientY - rect.top) / rect.height : 0.5;
          const pdfX = Math.max(0, Math.round(relX * baseVp.width));
          const pdfY = Math.max(0, Math.round(relY * baseVp.height));
          this.callbacks.onInverseSync?.(p, pdfX, pdfY);
        });
      }

      const badge = this.doc.createElement("span");
      badge.className = "air-latex-pdf-page-badge";
      badge.textContent = `${p} / ${this.pageCount}`;

      wrap.appendChild(canvas);
      wrap.appendChild(badge);
      this.viewportEl.appendChild(wrap);
      this.pageWraps.push(wrap);

      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        try {
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
        } catch {
          // ignore cancelled render
        }
      }
    }
  }

  setZoom(scale: number) {
    if (this.destroyed) return;
    this.fitMode = false;
    this.scale = this.clampScale(scale);
    this.fitBtn.classList.remove("is-active");
    this.updateControlsState();
    void this.rerenderForZoom();
  }

  zoomIn() {
    const next = ZOOM_STEPS.find(s => s > this.scale + 0.02) ?? ZOOM_MAX;
    this.setZoom(next);
  }

  zoomOut() {
    const prev = [...ZOOM_STEPS].reverse().find(s => s < this.scale - 0.02) ?? ZOOM_MIN;
    this.setZoom(prev);
  }

  fitWidth() {
    if (this.destroyed) return;
    this.fitMode = true;
    this.fitBtn.classList.add("is-active");
    if (this.pageBaseSizes[0]?.width) {
      const availWidth = Math.max(240, (this.viewportEl.clientWidth || 560) - 28);
      this.scale = this.clampScale(availWidth / this.pageBaseSizes[0].width);
    } else {
      this.scale = 1.0;
    }
    this.updateControlsState();
    void this.rerenderForZoom();
  }

  private async rerenderForZoom() {
    if (this.destroyed || this.pageCount === 0) return;
    if (this.pdfDoc) {
      const prevHeight = this.viewportEl.scrollHeight || 1;
      const ratio = this.viewportEl.scrollTop / prevHeight;
      const gen = ++this.renderGen;
      await this.renderAllPages(gen);
      if (this.destroyed || gen !== this.renderGen) return;
      this.viewportEl.scrollTop = Math.round(ratio * this.viewportEl.scrollHeight);
      this.updateControlsState();
    } else if (this.pdfBlobUrl) {
      this.renderIframe(this.currentPage);
    }
  }

  goToPage(page: number) {
    if (this.destroyed || this.pageCount <= 0) return;
    const clamped = this.clampPage(page);
    this.setCurrentPage(clamped, true);
    if (this.pageWraps[clamped - 1]) {
      const target = this.pageWraps[clamped - 1];
      if (typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        this.viewportEl.scrollTop = target.offsetTop;
      }
    } else if (this.pdfBlobUrl) {
      this.renderIframe(clamped);
    }
  }

  highlightSyncPoint(page: number) {
    if (this.destroyed || this.pageCount <= 0) return;
    const clamped = this.clampPage(page);
    this.goToPage(clamped);

    if (this.highlightTimer) clearTimeout(this.highlightTimer);

    const wrap = this.pageWraps[clamped - 1];
    if (wrap) {
      wrap.classList.remove("is-sync-highlight");
      // Force reflow so repeated calls re-trigger animation
      void wrap.offsetWidth;
      wrap.classList.add("is-sync-highlight");
      this.highlightTimer = setTimeout(() => {
        wrap.classList.remove("is-sync-highlight");
      }, 1450);
      return;
    }

    // Fallback pulse banner in iframe mode
    const existing = this.viewportEl.querySelector(".air-latex-pdf-sync-banner");
    existing?.remove();
    const banner = this.doc.createElement("div");
    banner.className = "air-latex-pdf-sync-banner";
    banner.textContent = `SyncTeX → Page ${clamped}`;
    this.viewportEl.appendChild(banner);
    this.highlightTimer = setTimeout(() => {
      banner.remove();
    }, 1450);
  }

  clear(emptyMessage?: string) {
    if (this.destroyed) return;
    this.renderGen++;
    if (this.highlightTimer) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = undefined;
    }
    void this.destroyPdfDoc();
    this.revokeBlobUrl();
    this.iframeEl = undefined;
    this.pageWraps = [];
    this.pageBaseSizes = [];
    this.pageCount = 0;
    this.currentPage = 1;

    this.viewportEl.classList.remove("is-iframe-mode");
    this.viewportEl.innerHTML = "";
    const empty = this.doc.createElement("div");
    empty.className = "air-latex-pdf-empty";
    empty.textContent = emptyMessage || "No compiled PDF yet. Click Compile to build.";
    this.viewportEl.appendChild(empty);

    this.updateControlsState();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.renderGen++;
    if (this.highlightTimer) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = undefined;
    }
    if (this.scrollRaf !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = undefined;
    }
    this.viewportEl.removeEventListener("scroll", this.onScrollBound);
    void this.destroyPdfDoc();
    this.revokeBlobUrl();
    this.pageWraps = [];
    this.pageBaseSizes = [];
    this.containerEl.innerHTML = "";
  }

  private handleViewportScroll() {
    if (this.destroyed || !this.pageWraps.length) return;
    if (this.scrollRaf !== undefined) return;
    const schedule =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (fn: () => void) => setTimeout(fn, 16) as unknown as number;
    this.scrollRaf = schedule(() => {
      this.scrollRaf = undefined;
      if (this.destroyed || !this.pageWraps.length) return;
      const viewTop = this.viewportEl.scrollTop;
      const viewMid = viewTop + this.viewportEl.clientHeight * 0.35;
      let bestPage = 1;
      for (let i = 0; i < this.pageWraps.length; i++) {
        const el = this.pageWraps[i];
        if (el.offsetTop <= viewMid) {
          bestPage = i + 1;
        } else {
          break;
        }
      }
      if (bestPage !== this.currentPage) {
        this.setCurrentPage(bestPage, true);
      }
    });
  }

  private setCurrentPage(page: number, notify: boolean) {
    const prev = this.currentPage;
    this.currentPage = page;
    this.updateControlsState();
    if (notify && (prev !== page || this.pageCount > 0)) {
      this.callbacks.onPageChange?.(this.currentPage, this.pageCount);
    }
  }

  private updateControlsState() {
    const hasPages = this.pageCount > 0;
    this.pageIndicatorEl.textContent = hasPages ? `${this.currentPage} / ${this.pageCount}` : "—";
    this.prevBtn.disabled = !hasPages || this.currentPage <= 1;
    this.nextBtn.disabled = !hasPages || this.currentPage >= this.pageCount;
    this.zoomIndicatorEl.textContent = `${Math.round(this.scale * 100)}%`;
    this.zoomOutBtn.disabled = !hasPages || this.scale <= ZOOM_MIN + 0.01;
    this.zoomInBtn.disabled = !hasPages || this.scale >= ZOOM_MAX - 0.01;
    this.fitBtn.disabled = !hasPages;
    this.fitBtn.classList.toggle("is-active", this.fitMode);
    if (this.syncSourceBtn) {
      this.syncSourceBtn.disabled = !hasPages;
      this.syncSourceBtn.textContent = hasPages
        ? `Sync → Source (p.${this.currentPage})`
        : "Sync → Source";
    }
  }

  private clampPage(page: number): number {
    if (this.pageCount <= 0) return 1;
    return Math.max(1, Math.min(this.pageCount, Math.floor(page || 1)));
  }

  private clampScale(scale: number): number {
    if (!Number.isFinite(scale) || scale <= 0) return 1.0;
    return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(scale * 100) / 100));
  }
}
