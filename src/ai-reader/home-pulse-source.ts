import { App, Events, TAbstractFile, TFile, TFolder } from "obsidian";
import { cachedConversationCatalog, Conversation, CONVERSATION_CATALOG_CHANGED } from "./conversations";
import { PulseIndex } from "./home-pulse-data";

/** One active metadata index for the host's Home and embedded chart views. */
export class HomePulseSource {
  index = new PulseIndex();
  ready = false;
  hasCatalog = false;
  private subscribers = new Set<() => void>();
  private release?: () => void;

  constructor(private app: App, private pluginId: string) {}

  subscribe(changed: () => void) {
    this.subscribers.add(changed);
    if (this.subscribers.size === 1) this.start();
    if (this.ready) changed();
    return () => {
      this.subscribers.delete(changed);
      if (!this.subscribers.size) {
        this.release?.();
        this.release = undefined;
        this.index = new PulseIndex();
        this.ready = this.hasCatalog = false;
      }
    };
  }

  setConversations(records: Iterable<Conversation>, lastId?: string) {
    this.index.setConversations(records, lastId);
    this.hasCatalog = true;
    this.notify();
  }

  private notify() {
    if (this.ready) this.subscribers.forEach(fn => fn());
  }

  private start() {
    const {vault, workspace} = this.app;
    // Use the plugin window; a pop-out which first opened the chart may close mid-scan.
    const win = globalThis;
    const update = (file: TAbstractFile, removed = false) => {
      if (file instanceof TFile) {
        if (this.index.updateNote(file, removed)) this.notify();
      } else if (removed && file instanceof TFolder) {
        for (const child of file.children) update(child, true);
      }
    };
    const vaultEvents = [
      vault.on("modify", f => update(f)), vault.on("create", f => update(f)),
      vault.on("delete", f => update(f, true)), vault.on("rename", f => {
        if (f instanceof TFile) this.index.updateNote(f);
        this.notify(); // The selected day's paths and display names can change.
      }),
    ];
    const chatEvent = (workspace as Events).on(CONVERSATION_CATALOG_CHANGED, (items: Map<string, Conversation>, lastId: string) => {
      this.setConversations(items.values(), lastId);
    });
    const midnight = () => {
      const next = new Date();
      next.setHours(24, 0, 0, 0);
      return win.setTimeout(() => { this.notify(); wake = midnight(); }, next.getTime() - Date.now());
    };
    let wake = midnight();
    let idle: number;
    let timer: ReturnType<typeof setTimeout>;
    // The visible chart already crossed layout-ready and the viewport observer.
    // Give its first bounded batch a task of its own instead of waiting behind a busy indexer.
    timer = win.setTimeout(() => {
      const files = vault.getMarkdownFiles();
      let cursor = 0;
      const batch = () => {
        const start = performance.now();
        const end = Math.min(files.length, cursor + 600);
        while (cursor < end) {
          const file = files[cursor++];
          if (vault.getAbstractFileByPath(file.path) === file) this.index.updateNote(file);
          if ((cursor & 31) === 0 && performance.now() - start >= 5) break;
        }
        if (cursor < files.length) {
          if (win.requestIdleCallback) idle = win.requestIdleCallback(batch, {timeout: 100});
          else timer = win.setTimeout(batch, 0);
          return;
        }
        if (!this.hasCatalog) {
          const cached = cachedConversationCatalog(this.app, this.pluginId);
          if (cached) this.setConversations(cached.items, cached.lastId);
        }
        this.ready = true;
        this.notify();
      };
      batch();
    }, 0);
    this.release = () => {
      win.clearTimeout(timer);
      win.clearTimeout(wake);
      if (idle !== undefined) win.cancelIdleCallback(idle);
      vaultEvents.forEach(ref => vault.offref(ref));
      workspace.offref(chatEvent);
    };
  }
}
