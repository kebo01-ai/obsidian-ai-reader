import { createHash } from "crypto";
import { mapTokens, maskTokens } from "../render";
import { indexBlocks } from "../source";
import type { Block, ChatMessage, CitationEvidence } from "../types";

const quoteOf = (block: Block) => block.text.slice(0, 180);
const keyOf = (type: string, quote: string) => type + ":" + quote;
const signatures = new WeakMap<Block, string>();
function signature(block: Block) {
  let hash = signatures.get(block);
  if (!hash) {
    hash = createHash("sha256").update(JSON.stringify([block.type, block.text, block.src])).digest("hex");
    signatures.set(block, hash);
  }
  return hash;
}

interface SourceIndex { revision: string; quotes: Map<string, Block[]>; }
const indexes = new WeakMap<Block[], SourceIndex>();
function sourceIndex(blocks: Block[]): SourceIndex {
  const cached = indexes.get(blocks);
  if (cached) return cached;
  const hash = createHash("sha256");
  const quotes = new Map<string, Block[]>();
  for (const b of blocks) {
    hash.update(JSON.stringify([b.id, b.type, b.text, b.src, b.page]));
    const key = keyOf(b.type, quoteOf(b));
    const candidates = quotes.get(key);
    if (candidates) candidates.push(b);
    else quotes.set(key, [b]);
  }
  const index = {revision: hash.digest("hex"), quotes};
  indexes.set(blocks, index);
  return index;
}

export function captureEvidence(text: string, blocks?: Block[], pdfDigest?: string): CitationEvidence | undefined {
  if (!blocks?.length || !text.includes("[")) return;
  const ids = new Set(maskTokens(text).tokens.flatMap(t => t.ids ?? [t.id!]));
  if (!ids.size) return;
  const index = sourceIndex(blocks);
  const byId = indexBlocks(blocks);
  const anchors: CitationEvidence["anchors"] = [];
  for (const id of ids) {
    const b = byId.get(id);
    if (!b) continue;
    const quote = quoteOf(b);
    const hash = signature(b);
    const candidates = index.quotes.get(keyOf(b.type, quote))!;
    // PDF extraction bounds long sentences. A truncated prefix alone cannot identify a changed revision.
    const unique = !(b.page && b.text.endsWith("…")) && !candidates.some(other => other !== b && signature(other) === hash);
    anchors.push({id, type: b.type, quote, hash, unique});
  }
  return {revision: pdfDigest ?? index.revision, anchors};
}

export function resolveEvidence(evidence?: CitationEvidence, blocks?: Block[], pdfDigest?: string): Map<number, Block> {
  const resolved = new Map<number, Block>();
  if (!blocks?.length || !Array.isArray(evidence?.anchors) || !evidence.anchors.length) return resolved;
  const index = sourceIndex(blocks), byId = indexBlocks(blocks);
  for (const anchor of evidence.anchors) {
    if (!anchor || typeof anchor.hash !== "string") continue;
    if (evidence.revision === (pdfDigest ?? index.revision)) {
      const b = byId.get(anchor.id);
      if (b?.type === anchor.type && quoteOf(b) === anchor.quote && signature(b) === anchor.hash) resolved.set(anchor.id, b);
    } else if (anchor.unique) {
      const candidates = index.quotes.get(keyOf(anchor.type, anchor.quote)) ?? [];
      const exact = candidates.filter(b => signature(b) === anchor.hash);
      if (exact.length === 1) resolved.set(anchor.id, exact[0]);
    }
  }
  return resolved;
}

// Each batch shares its lookups against the Markdown snapshot supplied by vault.process.
export function verifyMarkdownBatch(evidence?: CitationEvidence) {
  let snapshot: Block[] | undefined;
  let references: Map<number, Block>;
  return (blocks: Block[], id: number) => {
    if (blocks !== snapshot) {
      references = resolveEvidence(evidence, blocks);
      snapshot = blocks;
    }
    return references.get(id);
  };
}

// Old B numbers also appear in follow-up prompts. Only forward IDs that still
// identify the same passage in the document snapshot used for this request.
export function historyForModel(message: ChatMessage, blocks: Block[], digest?: string): ChatMessage {
  const {role, content} = message;
  if (role !== "assistant" || typeof content !== "string" || !content.includes("[")) return {role, content};
  const refs = resolveEvidence(message.evidence, blocks, digest);
  return {role, content: mapTokens(content, token => {
    if (token.kind === "dir") {
      const b = refs.get(token.id!);
      if (!b) return "（旧引用位置待核对）";
      const extra = token.comment ? "|" + token.comment : "";
      return `[[${token.dir}:B${b.id}${extra}]]`;
    }
    return (token.ids ?? [token.id!]).map(id => {
      const b = refs.get(id);
      return b ? "[B" + b.id + "]" : "（旧引用位置待核对）";
    }).join(" ");
  })};
}
