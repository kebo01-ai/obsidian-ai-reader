/* Context building & retrieval — ported from zotero-ai-reader. Uses locLabel()
 * instead of page numbers for the [B<id> …] line tags. */
import { Block } from "./types";
import { figIndex, locLabel } from "./source";

export function tokenize(s: string): string[] {
  const out: string[] = [];
  const low = (s || "").toLowerCase();
  const latin = low.match(/[a-z0-9]{2,}/g) || [];
  for (const w of latin) out.push(w);
  const cjk = (s || "").match(/[一-鿿]/g) || [];
  for (const c of cjk) out.push(c);
  return out;
}

const lineOf = (b: Block) => "[B" + b.id + " " + locLabel(b) + "] " + b.text;

// Reserve a small part of the initial prompt for evidence IDs; the tools return
// the verbatim block outside the initial budget when the user asks for it.
function broadContext(blocks: Block[], maxChars: number, includeTail: boolean): string {
  const budget = Math.max(0, maxChars);
  const figures = figIndex(blocks, Math.floor(budget / 5));
  const available = budget - figures.length;
  const text = blocks.filter(b => b.type !== "image" && b.text);
  let size = -1;
  for (const block of text) {
    size += lineOf(block).length + 1;
    if (size > available) break;
  }
  if (size <= available) return text.map(lineOf).join("\n") + figures;
  const separator = "\n…（可用 read_section 继续读原文）…\n";
  const tail = includeTail && available > 2 * separator.length;
  const headBudget = tail ? Math.floor((available - separator.length) * 0.6) : available;
  const head: string[] = [];
  let remaining = headBudget;
  for (const b of text) {
    const line = lineOf(b);
    const prefixLen = line.length - b.text.length;
    if (remaining <= prefixLen) break;
    head.push(line.slice(0, remaining));
    remaining -= line.length + 1;
    if (remaining <= 0) break;
  }
  if (!tail) return head.join("\n") + figures;
  remaining = available - headBudget - separator.length;
  const end: string[] = [];
  for (let i = text.length - 1; i >= 0 && remaining > 0; i--) {
    const line = lineOf(text[i]);
    if (line.length <= remaining) end.push(line);
    else {
      const tag = `[B${text[i].id} ${locLabel(text[i])}] …`;
      if (remaining > tag.length) end.push(tag + text[i].text.slice(-(remaining - tag.length)));
    }
    remaining -= line.length + 1;
  }
  return head.join("\n") + separator + end.reverse().join("\n") + figures;
}

export function buildContext(blocks: Block[], maxChars: number): string {
  return broadContext(blocks, maxChars, false);
}

export function buildContextBounded(blocks: Block[], maxChars: number): string {
  return broadContext(blocks, maxChars, true);
}

// Block arrays represent document revisions. The index is released with its revision.
type Posting = {position: number; count: number};
const indexes = new WeakMap<Block[], {terms: Map<string, Posting[]>; documents: number; figures: string}>();

function indexFor(blocks: Block[]) {
  const cached = indexes.get(blocks);
  if (cached) return cached;
  const terms = new Map<string, Posting[]>();
  let documents = 0;
  blocks.forEach((block, position) => {
    if (!block.text || block.type === "image") return;
    documents++;
    for (const word of tokenize(block.text)) {
      let postings = terms.get(word);
      if (!postings) terms.set(word, postings = []);
      const last = postings[postings.length - 1];
      if (last?.position === position) last.count++;
      else postings.push({position, count: 1});
    }
  });
  const index = {terms, documents, figures: figIndex(blocks)};
  indexes.set(blocks, index);
  return index;
}

export function buildRetrievedContext(blocks: Block[], query: string, maxChars: number): string {
  const words = new Set(tokenize(query));
  if (!words.size) return buildContext(blocks, maxChars);
  const index = indexFor(blocks);
  const scores = new Map<number, number>();
  for (const word of words) {
    const postings = index.terms.get(word);
    if (!postings) continue;
    const weight = Math.log(1 + index.documents / (postings.length + 1));
    for (const {position, count} of postings) scores.set(position, (scores.get(position) || 0) + count * weight);
  }
  if (!scores.size) return buildContextBounded(blocks, maxChars);

  // Spend the budget in relevance order, then restore document order for reading.
  const ranked = [...scores.keys()].sort((a,b) => scores.get(b) - scores.get(a) || a - b);
  const chosen = new Map<number, string>();
  let remaining = Math.max(0, maxChars);
  const include = (position: number) => {
    const b = blocks[position];
    if (!b?.text || b.type === "image" || chosen.has(position)) return;
    let line = lineOf(b);
    const available = remaining - (chosen.size ? 1 : 0);
    if (line.length > available) {
      if (chosen.size || available <= line.length - b.text.length) return;
      const prefix = line.slice(0, line.length - b.text.length);
      const width = available - prefix.length;
      const text = b.text.toLowerCase();
      const match = [...words].filter(w => text.includes(w)).sort((a,b) =>
        (index.terms.get(a)?.length ?? 0) - (index.terms.get(b)?.length ?? 0))[0];
      const at = match ? text.indexOf(match) : 0;
      const start = Math.max(0, Math.min(b.text.length - width + 1, at - Math.floor(width / 4)));
      line = prefix + (start ? "…" + b.text.slice(start, start + width - 1) : b.text.slice(0, width - 1) + "…");
    }
    chosen.set(position, line);
    remaining = available - line.length;
  };
  for (const position of ranked) {
    include(position);
    if (remaining <= 0) break;
  }
  for (const position of ranked) {
    if (remaining <= 0) break;
    include(position - 1);
    include(position + 1);
  }
  const lines = [...chosen.keys()].sort((a,b) => a - b).map(pos => chosen.get(pos));
  const figs = index.figures.length <= remaining ? index.figures : figIndex(blocks, remaining);
  return lines.join("\n") + figs;
}
