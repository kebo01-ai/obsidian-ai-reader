import type { TFile, Vault } from "obsidian";
import type { Persist } from "../persist";
import { parseLatexBlocks, parseMarkdownBlocks } from "../source";
import type { Block } from "../types";

type Entry = {path: string; mtime: number; size: number; result: Promise<Block[]>};

// One parsed revision per document, shared by the sidebar and selection popup.
// Weak keys let closed documents fall out of the in-flight/invalidation state.
export class MarkdownBlocks {
  private recent = new Map<TFile, Entry>();
  private pending = new WeakMap<TFile, Entry>();
  private dirty = new WeakSet<TFile>();
  private disposed = false;

  constructor(private vault: Vault, private persist: Persist) {}

  invalidate(file: TFile) {
    this.recent.delete(file);
    this.pending.delete(file);
    this.dirty.add(file);
  }

  dispose() { this.disposed = true; this.recent.clear(); }

  get(file: TFile): Promise<Block[]> {
    if (this.disposed) return Promise.reject(new Error("阅读器已关闭"));
    const {path, stat: {mtime, size}} = file;
    const warm = this.recent.get(file);
    const cached = warm ?? this.pending.get(file);
    if (cached && cached.path === path && cached.mtime === mtime && cached.size === size) {
      if (warm) { this.recent.delete(file); this.recent.set(file, warm); }
      return cached.result;
    }
    this.recent.delete(file);
    const load = async () => {
      const persisted = this.dirty.has(file) ? null : await this.persist.loadBlocks(path, mtime, size);
      const parse = file.extension.toLowerCase() === "tex" ? parseLatexBlocks : parseMarkdownBlocks;
      const blocks = persisted ?? parse(await this.vault.cachedRead(file));
      if (this.disposed) throw new Error("阅读器已关闭");
      if (this.pending.get(file) !== entry || file.path !== path || file.stat.mtime !== mtime || file.stat.size !== size) {
        return this.get(file);
      }
      if (!persisted) void this.persist.saveBlocks(path, mtime, blocks, size);
      this.dirty.delete(file);
      this.recent.set(file, entry);
      if (this.recent.size > 16) this.recent.delete(this.recent.keys().next().value);
      return blocks;
    };
    const entry: Entry = {path, mtime, size, result: Promise.resolve().then(load)};
    this.pending.set(file, entry);
    const clear = () => { if (this.pending.get(file) === entry) this.pending.delete(file); };
    entry.result.then(clear, clear);
    return entry.result;
  }
}
