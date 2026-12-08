/* Writing AI highlights/notes INTO the Markdown note.
 *
 * Zotero created native PDF annotations. Here we wrap the target text in a
 * colour-coded <mark data-air="UID"> and append a hidden %%air:UID …%% comment.
 * Edits go through vault.process() so they're atomic and reflected in any open
 * editor (and undoable with Obsidian's own Ctrl+Z). Removal/undo is by UID. */
import { App, TFile } from "obsidian";
import { randomBytes } from "crypto";
import { Block } from "./types";
import { parseMarkdownBlocks } from "./source";

export const HILITE_COLOR = "#ffd400";
export const CATEGORY_COLORS: Record<string, string> = {
  contribution: "#ffd400", // yellow
  method: "#5fb236",       // green
  result: "#2ea8e5",       // blue
  limitation: "#ff6666",   // red
  keyterm: "#a28ae5",      // purple
};
export const CATEGORY_LABELS: Record<string, string> = {
  contribution: "贡献", method: "方法", result: "结果", limitation: "局限", keyterm: "关键概念",
};
export function colorForCategory(cat?: string | null): string { return (cat && CATEGORY_COLORS[cat]) || HILITE_COLOR; }

function uid(): string {
  try { return randomBytes(6).toString("hex"); }
  catch { return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4); }
}
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
export function sanitizeComment(comment: string): string {
  return (comment || "").replace(/\r?\n+/g, " ").replace(/%/g, "％").trim();
}
function esc(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

export interface ApplyItem {
  block: Block; comment?: string; color?: string; category?: string | null;
  verifyBlock?: (current: Block[]) => Block | undefined;
}

export function annotationTextRange(text: string, id: string): [number, number] | undefined {
  const mark = new RegExp('<mark\\b[^>]*\\sdata-air="' + esc(id) + '"[^>]*>', "g");
  const opening = mark.exec(text);
  if (!opening) return;
  const start = mark.lastIndex, end = text.indexOf("</mark>", start);
  if (end >= start && !mark.test(text)) return [start, end];
}

export class Annotator {
  constructor(private app: App) {}

  private async edit(file: TFile, fn: (data: string) => string): Promise<void> {
    const vault: any = this.app.vault;
    if (typeof vault.process === "function") { await vault.process(file, fn); return; }
    const data = await this.app.vault.read(file);
    await this.app.vault.modify(file, fn(data));
  }

  // Locate the block's current text region in `data`, tolerant of whitespace
  // drift. Returns [start,end] or null. Prefers the recorded offset; if the
  // slice there doesn't look right, searches by a normalized needle.
  private locate(data: string, block: Block): [number, number] | null {
    const so = block.startOffset, eo = block.endOffset;
    if (so != null && eo != null && so < eo && eo <= data.length) {
      const slice = data.slice(so, eo);
      if (norm(slice) === norm(block.text) || slice.includes(block.text)) return [so, eo];
    }
    // fallback: search for the normalized sentence near the recorded offset (bounded window)
    const needle = block.text.trim();
    if (!needle) return null;
    const base = so ?? 0;
    const winStart = Math.max(0, base - 2500);
    const winEnd = Math.min(data.length, base + needle.length + 2500);
    const win = data.slice(winStart, winEnd);
    const localIdx = win.indexOf(needle);
    if (localIdx >= 0) return [winStart + localIdx, winStart + localIdx + needle.length];
    // linear-time whitespace-normalized search within the bounded window
    const normNeedle = norm(needle);
    if (normNeedle) {
      let normWin = "";
      const map: number[] = [];
      let inWs = false;
      for (let i = 0; i < win.length; i++) {
        if (/\s/.test(win[i])) {
          if (!inWs && normWin.length) { normWin += " "; map.push(i); }
          inWs = true;
        } else {
          normWin += win[i]; map.push(i); inWs = false;
        }
      }
      const nIdx = normWin.indexOf(normNeedle);
      if (nIdx >= 0) {
        const endPos = nIdx + normNeedle.length - 1;
        return [winStart + map[nIdx], winStart + map[endPos] + 1];
      }
    }
    return null;
  }

  private alreadyWrapped(data: string, start: number, end: number): boolean {
    const stack: { start: number; air: boolean }[] = [];
    for (const m of data.matchAll(/<mark\b[^>]*>|<\/mark>/gi)) {
      const tag = m[0], pos = m.index!;
      if (!tag.startsWith("</")) {
        stack.push({ start: pos, air: /\bdata-air=/.test(tag) });
      } else {
        const open = stack.pop();
        if (open?.air && open.start < end && pos + tag.length > start) return true;
      }
    }
    return stack.some(open => open.air && open.start < end);
  }

  private wrap(inner: string, id: string, color: string, cat: string | null, comment: string): string {
    const safeCat = cat && Object.prototype.hasOwnProperty.call(CATEGORY_LABELS, cat) ? cat : null;
    const safeColor = HEX_COLOR.test(color) ? color : HILITE_COLOR;
    const cls = "air-hl" + (safeCat ? " air-" + safeCat : "");
    let out = '<mark class="' + cls + '" data-air="' + id + '" style="background:' + safeColor + ';color:inherit">' + inner + "</mark>";
    const safeComment = sanitizeComment(comment);
    if (safeComment) out += "%%air:" + id + " " + safeComment + "%%";
    return out;
  }

  // Apply many annotations to a file in ONE write, splicing from the end so
  // earlier offsets stay valid. Returns the applied {uid, blockId,…} records.
  async applyMany(file: TFile, items: ApplyItem[]): Promise<{ uid: string; blockId: number; category: string | null; comment: string; color: string; pageLabel: string }[]> {
    const applied: { uid: string; blockId: number; category: string | null; comment: string; color: string; pageLabel: string }[] = [];
    await this.edit(file, (data) => {
      const edits: { start: number; end: number; text: string; rec: any }[] = [];
      // Checked chat actions must validate against the exact text passed to vault.process.
      const snapshot = items.some(it => it.verifyBlock) ? parseMarkdownBlocks(data) : undefined;
      for (const it of items) {
        const target = it.verifyBlock ? it.verifyBlock(snapshot!) : it.block;
        if (!target) throw new Error("原文已变化，无法确认标注位置。");
        const loc = it.verifyBlock ? [target.startOffset!, target.endOffset!] : this.locate(data, target);
        if (!loc) continue;
        const [s, e] = loc;
        if (this.alreadyWrapped(data, s, e)) continue; // idempotent
        const id = uid();
        const color = it.color || colorForCategory(it.category);
        const comment = (it.comment || "").trim();
        edits.push({ start: s, end: e, text: this.wrap(data.slice(s, e), id, color, it.category || null, comment), rec: { uid: id, blockId: it.block.id, category: it.category || null, comment, color, pageLabel: it.block.pageLabel } });
      }
      // dedupe overlapping ranges, apply end-first
      edits.sort((a, b) => b.start - a.start);
      let lastStart = Infinity;
      for (const ed of edits) {
        if (ed.end > lastStart) continue; // overlaps a later (already applied) edit
        data = data.slice(0, ed.start) + ed.text + data.slice(ed.end);
        applied.push(ed.rec);
        lastStart = ed.start;
      }
      return data;
    });
    applied.reverse();
    return applied;
  }

  async applyOne(file: TFile, block: Block, opts: { comment?: string; color?: string; category?: string | null }): Promise<{ uid: string } | null> {
    const recs = await this.applyMany(file, [{ block, comment: opts.comment, color: opts.color, category: opts.category }]);
    return recs.length ? { uid: recs[0].uid } : null;
  }

  // Remove the <mark data-air="UID"> wrapper(s) and their %%air:UID …%% note.
  async removeByUids(file: TFile, uids: string[]): Promise<number> {
    if (!uids.length) return 0;
    let removed = 0;
    await this.edit(file, (data) => {
      for (const id of uids) {
        const markRe = new RegExp('<mark[^>]*data-air="' + esc(id) + '"[^>]*>([\\s\\S]*?)<\\/mark>', "g");
        data = data.replace(markRe, (_m, inner) => { removed++; return inner; });
        const noteRe = new RegExp("[ \\t]*%%air:" + esc(id) + "[\\s\\S]*?%%", "g");
        data = data.replace(noteRe, "");
      }
      return data;
    });
    return removed;
  }

  // Read the user's existing highlights/comments/callouts so the model can
  // answer "based on my highlights / summarize my notes".
  async getUserAnnotations(file: TFile): Promise<string[]> {
    const out: string[] = [];
    let data = "";
    try { data = await this.app.vault.read(file); } catch (e) { return out; }
    const lines = data.split("\n");
    let fenceMarker = "";
    let fenceLen = 0;
    lines.forEach((line, i) => {
      const fence = line.match(/^\s*(`{3,}|~{3,})/);
      if (fence) {
        if (!fenceMarker) { fenceMarker = fence[1][0]; fenceLen = fence[1].length; return; }
        if (fence[1][0] === fenceMarker && fence[1].length >= fenceLen && new RegExp("^\\s*" + fenceMarker + "{" + fenceLen + ",}\\s*$").test(line)) {
          fenceMarker = ""; fenceLen = 0; return;
        }
      }
      if (fenceMarker) return;
      const loc = "[L" + (i + 1) + "] ";
      // ==highlight==
      let m: RegExpExecArray | null; const hl = /==([^=]+)==/g;
      while ((m = hl.exec(line)) !== null) out.push(loc + "“" + m[1].trim() + "”");
      // <mark>…</mark> that is NOT ours
      const mk = /<mark(?![^>]*data-air)[^>]*>([\s\S]*?)<\/mark>/g;
      while ((m = mk.exec(line)) !== null) out.push(loc + "“" + m[1].replace(/<[^>]+>/g, "").trim() + "”");
      // %%comment%% that is NOT ours
      const cm = /%%(?!air:)([^%]+)%%/g;
      while ((m = cm.exec(line)) !== null) out.push(loc + "批注：" + m[1].trim());
    });
    return out.filter((x) => x.length > 6).slice(0, 200);
  }
}

const norm = (t: string) => (t || "").replace(/\s+/g, " ").trim();
