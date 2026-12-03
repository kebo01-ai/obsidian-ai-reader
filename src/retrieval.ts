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

// Full/broad context: sequential blocks until the char budget.
export function buildContext(blocks: Block[], maxChars: number): string {
  const lines: string[] = []; let total = 0;
  for (const b of blocks) {
    if (b.type === "image" || b.type === "math") continue;
    const line = lineOf(b);
    if (total + line.length > maxChars) break;
    lines.push(line); total += line.length + 1;
  }
  return lines.join("\n") + figIndex(blocks);
}

// Broad context that survives long papers: whole body if it fits, else head+tail.
export function buildContextBounded(blocks: Block[], maxChars: number): string {
  const text = (blocks || []).filter((b) => b.type !== "image" && b.type !== "math" && b.text);
  const all = text.map(lineOf);
  const sum = all.reduce((s, l) => s + l.length + 1, 0);
  if (sum <= maxChars) return all.join("\n") + figIndex(blocks);
  const headBudget = Math.floor(maxChars * 0.6), tailBudget = maxChars - headBudget;
  const head: string[] = []; let ht = 0;
  for (const b of text) { const l = lineOf(b); if (ht + l.length > headBudget) break; head.push(l); ht += l.length + 1; }
  const tail: string[] = []; let tt = 0;
  for (let i = text.length - 1; i >= 0; i--) { const l = lineOf(text[i]); if (tt + l.length > tailBudget) break; tail.unshift(l); tt += l.length + 1; }
  return head.join("\n") + "\n\n…（中间内容略，可在对话中追问细节）…\n\n" + tail.join("\n") + figIndex(blocks);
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
    if (!block.text || block.type === "image" || block.type === "math") return;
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
    if (!b?.text || b.type === "image" || b.type === "math" || chosen.has(position)) return;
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
  return lines.join("\n") + (index.figures.length <= remaining ? index.figures : "");
}
