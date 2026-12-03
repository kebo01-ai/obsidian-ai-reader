import type { ToolCtx, ToolResult } from "../agent";
import { figKind, locLabel } from "../source";
import type { Block } from "../types";

const PAGE_CHARS = 9000;
const PAGE_BLOCKS = 100;
const pageState = new WeakMap<ToolCtx, {
  issued: Map<number, Set<string>>;
  sections: Set<number>;
  readBlocks: Set<number>;
  figures: Set<number>;
  figureEnd: Map<number, number>;
}>();

export function evidenceProgress(ctx: ToolCtx) {
  let state = pageState.get(ctx);
  if (!state) {
    state = { issued: new Map(), sections: new Set(), readBlocks: new Set(), figures: new Set(), figureEnd: new Map() };
    pageState.set(ctx, state);
  }
  return state;
}

export function isFigure(block: Block) {
  return block.type === "image" || block.type === "table" || block.type === "math";
}

function error(label: string, message: string): ToolResult {
  return { output: JSON.stringify({ error: message }), render: { label, outcome: "✕ " + message } };
}

export function readSection(ctx: ToolCtx, index: number, cursor?: string): ToolResult {
  const section = Number.isInteger(index) && ctx.sections[index];
  if (!section) return error("读取章节", "无此章节");
  const { issued, sections, figures, readBlocks } = evidenceProgress(ctx);
  const cursors = issued.get(index) || new Set(["0:0"]);
  issued.set(index, cursors);
  const start = cursor ?? "0:0";
  if (!cursors.has(start)) return error("读取章节", "请使用本节返回的 nextCursor");
  let [i, offset] = start.split(":").map(Number);
  const blocks = [];
  let remaining = PAGE_CHARS;
  while (i < section.blockIds.length && remaining > 0 && blocks.length < PAGE_BLOCKS) {
    const b = ctx.byId.get(section.blockIds[i]);
    if (!b) return error("读取章节", "文档索引已变更，请重新读取");
    const text = b.text.slice(offset, offset + remaining);
    blocks.push({ id: b.id, loc: locLabel(b), type: b.type, offset, text });
    remaining -= text.length;
    offset += text.length;
    if (offset < b.text.length) break;
    readBlocks.add(b.id);
    if (b.type === "math" || b.type === "table") figures.add(b.id);
    i++; offset = 0;
  }
  const total = section.blockIds.length;
  const nextCursor = i < total ? i + ":" + offset : null;
  if (nextCursor) cursors.add(nextCursor);
  else sections.add(index);
  ctx.reads++;
  return {
    output: JSON.stringify({ index, total, blocks, nextCursor, coverage: { through: i, complete: !nextCursor } }),
    render: { label: "读取章节", brief: section.title, outcome: `→ ${i}/${total} 块`,
      bodyText: blocks.map(b => `[B${b.id} ${b.loc}] ${b.text}`).join("\n") }
  };
}

const blockLines = new WeakMap<Block, number[]>();
function linesFor(b: Block) {
  let starts = blockLines.get(b);
  if (!starts) {
    starts = [0];
    for (let i = b.text.indexOf("\n"); i >= 0 && i + 1 < b.text.length; i = b.text.indexOf("\n", i + 1)) starts.push(i + 1);
    blockLines.set(b, starts);
  }
  return starts;
}

function lineOf(starts: number[], offset: number) {
  let lo = 0, hi = starts.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= offset) lo = mid; else hi = mid;
  }
  return lo;
}

// Line numbers in this tool refer to the original Markdown note.
export function readTextFigure(ctx: ToolCtx, b: Block, args: { offset?: number; line?: number }): ToolResult {
  const starts = linesFor(b);
  const firstLine = (b.line ?? 0) + 1;
  if (args.line != null && (!Number.isInteger(args.line) || args.line < firstLine || args.line >= firstLine + starts.length))
    return error("读取原文", "行号超出此块范围");
  const offset = args.line != null ? starts[args.line - firstLine] : args.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || offset >= b.text.length) return error("读取原文", "偏移超出此块范围");
  let header: {line: number; text: string; totalChars: number; nextOffset: number | null} | undefined;
  if (b.type === "table") {
    let length = starts.length > 1 ? starts[1] - 1 : b.text.length;
    if (b.text[length - 1] === "\r") length--;
    const width = Math.min(512, length);
    header = {line: firstLine, text: b.text.slice(0, width), totalChars: length, nextOffset: width < length ? width : null};
  }
  const budget = PAGE_CHARS - (header?.text.length ?? 0);
  let end = Math.min(offset + budget, b.text.length);
  if (end < b.text.length) {
    const boundary = starts[lineOf(starts, end)];
    if (boundary >= offset + budget / 2) end = boundary;
  }
  const state = evidenceProgress(ctx);
  const prefix = state.figureEnd.get(b.id) || 0;
  if (offset <= prefix && end > prefix) {
    state.figureEnd.set(b.id, end);
    if (end === b.text.length) state.figures.add(b.id);
  }
  const text = b.text.slice(offset, end);
  const startLine = firstLine + lineOf(starts, offset), endLine = firstLine + lineOf(starts, end - 1);
  const page = { id: b.id, type: b.type, loc: locLabel(b), offset, startLine, endLine,
    header, totalLines: starts.length, totalChars: b.text.length, nextOffset: end < b.text.length ? end : null, text };
  return { output: JSON.stringify(page), render: { label: "读取" + figKind(b.type), brief: locLabel(b),
    outcome: `L${startLine}–${endLine}`, bodyText: text, jumpId: b.id } };
}
