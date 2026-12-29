/* Document model. The Zotero plugin extracts blocks from a PDF's structured
 * text (page + coordinates). Here the primary source is a Markdown note parsed
 * into blocks carrying line numbers + character offsets (for scroll-to and for
 * wrapping when we annotate). PDF text extraction lives in pdf.ts. */
import { Block, Section } from "./types";

// Split text into sentence-ish chunks with char offsets (ported verbatim).
export function splitSentences(text: string): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = [];
  const re = /[^.!?。！？]*[.!?。！？]+|[^.!?。！？]+$/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0] === "") { re.lastIndex++; continue; }
    out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }
  const merged: { text: string; start: number; end: number }[] = [];
  for (const s of out) {
    const t = s.text.trim();
    if (merged.length && (t.length < 20 || /^[a-z0-9)\]]/.test(t))) {
      const p = merged[merged.length - 1]; p.text += s.text; p.end = s.end;
    } else merged.push({ text: s.text, start: s.start, end: s.end });
  }
  return merged.length ? merged : [{ text, start: 0, end: text.length }];
}

const norm = (t: string) => t.replace(/\s+/g, " ").trim();

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}
function lineAt(starts: number[], offset: number): number {
  // binary search: last start <= offset
  let lo = 0, hi = starts.length - 1, ans = 0;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= offset) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans;
}

const IMG_EMBED = /^!\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]\s*$/;
const IMG_MD = /^!\[[^\]]*\]\(([^)]+)\)\s*$/;
const HEADING = /^(#{1,6})\s+\S/;

// Parse a Markdown document into blocks. Paragraphs are split into sentence-
// level blocks (each with its own char range) so citations / highlights can
// target a single sentence, mirroring the Zotero sentence-level blocks.
export function parseMarkdownBlocks(text: string): Block[] {
  const starts = lineStarts(text);
  const blocks: Block[] = [];
  const ref = { id: 0 };
  const push = (type: Block["type"], raw: string, startOffset: number, endOffset: number, src?: string) => {
    const t = type === "math" || type === "table" || type === "code" ? raw : norm(raw);
    if (!t && type !== "image") return;
    const line = lineAt(starts, startOffset);
    blocks.push({ id: ref.id++, type, text: t, startOffset, endOffset, line, endLine: lineAt(starts, Math.max(startOffset, endOffset - 1)), src, pageLabel: String(line + 1) });
  };

  const lines = text.split("\n");
  const isTableStart = (row: number) => {
    const delimiter = lines[row + 1];
    if (!lines[row].includes("|") || !delimiter?.includes("|")) return false;
    const cells = delimiter.trim().replace(/^\||\|$/g, "").split("|");
    return cells.every(cell => /^:?-+:?$/.test(cell.trim()));
  };
  let i = 0;
  let offset = 0;
  const lineLen = (s: string) => s.length + 1; // +1 for the stripped "\n"
  const rawEndOf = (s: string) => s.endsWith("\r") ? s.length - 1 : s.length;

  // Skip leading YAML frontmatter so properties are never parsed or highlighted as prose.
  if (lines[0]?.trim() === "---") {
    let j = 1;
    while (j < lines.length && lines[j].trim() !== "---" && lines[j].trim() !== "...") j++;
    if (j < lines.length) {
      for (let k = 0; k <= j; k++) offset += lineLen(lines[k]);
      i = j + 1;
    }
  }

  while (i < lines.length) {
    const line = lines[i];
    const lineStart = offset;

    // fenced code
    const fence = line.match(/^(\s*)(`{3,}|~{3,})/);
    if (fence) {
      const marker = fence[2][0];
      const fenceRe = new RegExp("^\\s*" + marker + "{" + fence[2].length + ",}\\s*$");
      let j = i + 1; let end = offset + lineLen(line);
      while (j < lines.length) { end += lineLen(lines[j]); if (fenceRe.test(lines[j])) { j++; break; } j++; }
      push("code", text.slice(lineStart, Math.min(end, text.length)), lineStart, Math.min(end, text.length));
      for (let k = i; k < j; k++) offset += lineLen(lines[k]);
      i = j; continue;
    }

    // math block $$ ... $$
    if (/^\s*\$\$/.test(line)) {
      let j = i; let end = offset;
      // single-line $$...$$
      if (/\$\$.*\$\$\s*$/.test(line) && line.trim() !== "$$") { end = offset + lineLen(line); j = i + 1; }
      else { end += lineLen(line); j = i + 1; while (j < lines.length) { end += lineLen(lines[j]); if (/\$\$\s*$/.test(lines[j])) { j++; break; } j++; } }
      push("math", text.slice(lineStart, Math.min(end, text.length)), lineStart, Math.min(end, text.length));
      for (let k = i; k < j; k++) offset += lineLen(lines[k]);
      i = j; continue;
    }

    // heading
    if (HEADING.test(line)) {
      const cleanLine = line.slice(0, rawEndOf(line));
      const body = cleanLine.replace(/^#{1,6}\s+/, "");
      push("heading", body, lineStart + (cleanLine.length - body.length), offset + cleanLine.length);
      offset += lineLen(line); i++; continue;
    }

    // standalone image
    const me = line.match(IMG_EMBED) || line.match(IMG_MD);
    if (me) {
      push("image", line.trim(), lineStart, offset + rawEndOf(line), me[1].trim());
      offset += lineLen(line); i++; continue;
    }

    // table: row + delimiter
    if (isTableStart(i)) {
      let j = i; let end = offset;
      while (j < lines.length && lines[j].includes("|") && !HEADING.test(lines[j])) { end += lineLen(lines[j]); j++; }
      push("table", text.slice(lineStart, Math.min(end, text.length)), lineStart, Math.min(end, text.length));
      for (let k = i; k < j; k++) offset += lineLen(lines[k]);
      i = j; continue;
    }

    // blank line
    if (!line.trim()) { offset += lineLen(line); i++; continue; }

    // paragraph: accumulate consecutive non-blank, non-special lines
    let j = i; let pEnd = offset;
    while (j < lines.length) {
      const lj = lines[j];
      if (!lj.trim()) break;
      if (isTableStart(j) || HEADING.test(lj) || /^\s*(`{3,}|~{3,})/.test(lj) || /^\s*\$\$/.test(lj) || IMG_EMBED.test(lj) || IMG_MD.test(lj)) break;
      pEnd += lineLen(lj); j++;
    }
    const pStart = lineStart;
    const rawEnd = Math.min(pEnd, text.length);
    const raw = text.slice(pStart, rawEnd).replace(/[\r\n]+$/, "");
    const rawTrimmedEnd = pStart + raw.length;
    // sentence-level split within the paragraph's raw substring
    for (const sent of splitSentences(raw)) {
      const lead = sent.text.match(/^(?:\s*(?:>+[ \t]*|(?:[-*+]|\d+\.)[ \t]+))+/);
      const leadLen = lead ? lead[0].length : 0;
      const body = sent.text.slice(leadLen);
      const s = pStart + sent.start + leadLen, e = pStart + sent.end;
      if (!norm(body)) continue;
      push("paragraph", body, s, Math.min(e, rawTrimmedEnd));
    }
    for (let k = i; k < j; k++) offset += lineLen(lines[k]);
    i = j;
  }
  return blocks;
}

function unescapedPercentIndex(line: string): number {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "%") {
      let slashes = 0;
      for (let k = i - 1; k >= 0 && line[k] === "\\"; k--) slashes++;
      if (slashes % 2 === 0) return i;
    }
  }
  return -1;
}

function stripLatexComment(line: string): string {
  const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
  const p = unescapedPercentIndex(clean);
  return p >= 0 ? clean.slice(0, p) : clean;
}

function extractBraceContent(str: string, openIdx: number): { content: string; endIdx: number } | null {
  if (str[openIdx] !== "{") return null;
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === "\\") { i++; continue; }
    if (str[i] === "{") depth++;
    else if (str[i] === "}") {
      depth--;
      if (depth === 0) return { content: str.slice(openIdx + 1, i), endIdx: i + 1 };
    }
  }
  return null;
}

const LATEX_HEADING = /^(\s*)\\(?:part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{/;
const LATEX_MATH_ENV = /^\s*\\begin\{((?:equation|align|gather|multline|flalign|alignat|eqnarray)\*?)\}/;
const LATEX_TABLE_ENV = /^\s*\\begin\{(table\*?|longtable)\}/;
const LATEX_CODE_ENV = /^\s*\\begin\{((?:verbatim|lstlisting|minted)\*?)\}/;
const LATEX_IMG = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/;

// Parse a LaTeX (.tex) document into blocks while preserving accurate line
// numbers and character offsets into the original source text.
export function parseLatexBlocks(text: string): Block[] {
  const starts = lineStarts(text);
  const blocks: Block[] = [];
  const ref = { id: 0 };
  const push = (type: Block["type"], raw: string, startOffset: number, endOffset: number, src?: string) => {
    const t = type === "math" || type === "table" || type === "code" ? raw : norm(raw);
    if (!t && type !== "image") return;
    const line = lineAt(starts, startOffset);
    blocks.push({
      id: ref.id++, type, text: t, startOffset, endOffset, line,
      endLine: lineAt(starts, Math.max(startOffset, endOffset - 1)), src, pageLabel: String(line + 1),
    });
  };

  const lines = text.split("\n");
  const lineLen = (s: string) => s.length + 1;
  const isSpecial = (s: string) =>
    LATEX_HEADING.test(s) || LATEX_MATH_ENV.test(s) || LATEX_TABLE_ENV.test(s) ||
    LATEX_CODE_ENV.test(s) || /^\s*\$\$/.test(s) || /^\s*\\\[/.test(s) || LATEX_IMG.test(s);

  const consumeEnv = (startIdx: number, startOff: number, envName: string, stripComments: boolean) => {
    const endToken = `\\end{${envName}}`;
    let j = startIdx;
    let end = startOff;
    while (j < lines.length) {
      end += lineLen(lines[j]);
      const probe = stripComments ? stripLatexComment(lines[j]) : lines[j];
      if (probe.includes(endToken)) { j++; break; }
      j++;
    }
    return { next: j, end: Math.min(end, text.length) };
  };

  let i = 0;
  let offset = 0;

  while (i < lines.length) {
    const line = lines[i];
    const lineStart = offset;
    const stripped = stripLatexComment(line);

    // blank line or pure % comment line
    if (!stripped.trim()) {
      offset += lineLen(line);
      i++;
      continue;
    }

    // code / verbatim environment
    const codeMatch = stripped.match(LATEX_CODE_ENV);
    if (codeMatch) {
      const { next, end } = consumeEnv(i, offset, codeMatch[1], false);
      push("code", text.slice(lineStart, end), lineStart, end);
      for (let k = i; k < next; k++) offset += lineLen(lines[k]);
      i = next;
      continue;
    }

    // table environment
    const tableMatch = stripped.match(LATEX_TABLE_ENV);
    if (tableMatch) {
      const { next, end } = consumeEnv(i, offset, tableMatch[1], true);
      push("table", text.slice(lineStart, end), lineStart, end);
      for (let k = i; k < next; k++) offset += lineLen(lines[k]);
      i = next;
      continue;
    }

    // math environment (\begin{equation|align|gather|multline}...)
    const mathEnvMatch = stripped.match(LATEX_MATH_ENV);
    if (mathEnvMatch) {
      const { next, end } = consumeEnv(i, offset, mathEnvMatch[1], true);
      push("math", text.slice(lineStart, end), lineStart, end);
      for (let k = i; k < next; k++) offset += lineLen(lines[k]);
      i = next;
      continue;
    }

    // display math $$ ... $$
    if (/^\s*\$\$/.test(stripped)) {
      let j = i;
      let end = offset;
      if (/\$\$.*\$\$\s*$/.test(stripped) && stripped.trim() !== "$$") {
        end = offset + lineLen(line);
        j = i + 1;
      } else {
        end += lineLen(line);
        j = i + 1;
        while (j < lines.length) {
          end += lineLen(lines[j]);
          if (/\$\$\s*$/.test(stripLatexComment(lines[j]))) { j++; break; }
          j++;
        }
      }
      const clampedEnd = Math.min(end, text.length);
      push("math", text.slice(lineStart, clampedEnd), lineStart, clampedEnd);
      for (let k = i; k < j; k++) offset += lineLen(lines[k]);
      i = j;
      continue;
    }

    // display math \[ ... \]
    if (/^\s*\\\[/.test(stripped)) {
      let j = i;
      let end = offset;
      if (stripped.includes("\\]")) {
        end = offset + lineLen(line);
        j = i + 1;
      } else {
        end += lineLen(line);
        j = i + 1;
        while (j < lines.length) {
          end += lineLen(lines[j]);
          if (stripLatexComment(lines[j]).includes("\\]")) { j++; break; }
          j++;
        }
      }
      const clampedEnd = Math.min(end, text.length);
      push("math", text.slice(lineStart, clampedEnd), lineStart, clampedEnd);
      for (let k = i; k < j; k++) offset += lineLen(lines[k]);
      i = j;
      continue;
    }

    // sectioning heading
    const headingMatch = stripped.match(LATEX_HEADING);
    if (headingMatch) {
      const openIdx = headingMatch[0].length - 1;
      const extracted = extractBraceContent(stripped, openIdx);
      const title = extracted ? extracted.content : stripped.slice(openIdx + 1).replace(/\}\s*$/, "");
      const startOff = lineStart + headingMatch[1].length;
      const endOff = lineStart + (extracted ? extracted.endIdx : stripped.trimEnd().length);
      push("heading", title, startOff, endOff);
      offset += lineLen(line);
      i++;
      continue;
    }

    // image (\includegraphics[...]{...})
    const imgMatch = stripped.match(LATEX_IMG);
    if (imgMatch) {
      const trimmedStart = stripped.length - stripped.trimStart().length;
      const trimmedEnd = stripped.trimEnd().length;
      push("image", stripped.trim(), lineStart + trimmedStart, lineStart + trimmedEnd, imgMatch[1].trim());
      offset += lineLen(line);
      i++;
      continue;
    }

    // prose paragraph: accumulate consecutive non-blank, non-comment, non-special lines
    let j = i;
    let curOff = offset;
    let clean = "";
    const origIdx: number[] = [];
    while (j < lines.length) {
      const sj = stripLatexComment(lines[j]);
      if (!sj.trim() || isSpecial(sj)) break;
      if (clean.length > 0) {
        clean += "\n";
        origIdx.push(curOff - 1);
      }
      for (let c = 0; c < sj.length; c++) {
        clean += sj[c];
        origIdx.push(curOff + c);
      }
      curOff += lineLen(lines[j]);
      j++;
    }
    if (clean) {
      for (const sent of splitSentences(clean)) {
        if (!norm(sent.text)) continue;
        let s = sent.start;
        let e = sent.end;
        while (s < e && /\s/.test(clean[s])) s++;
        while (e > s && /\s/.test(clean[e - 1])) e--;
        if (s >= e) continue;
        push("paragraph", clean.slice(s, e), origIdx[s], origIdx[e - 1] + 1);
      }
    }
    for (let k = i; k < j; k++) offset += lineLen(lines[k]);
    i = j;
  }
  return blocks;
}

export function figKind(type: string): string { return type === "image" ? "图" : type === "table" ? "表" : "公式"; }

export function figIndex(blocks: Block[], budget = Infinity): string {
  const heading = "\n\nFigures/tables/formulas index:\n";
  let available = budget - heading.length;
  if (available <= 0) return "";
  const figs: string[] = [];
  for (const b of blocks) {
    if ((b.type === "image" || b.type === "table" || b.type === "math") && hasLoc(b)) {
      const preview = b.text.slice(0, 60).replace(/\s+/g, " ").trim();
      const line = `[B${b.id} ${locLabel(b)}] ${figKind(b.type)}${preview ? ": " + preview : ""}`;
      if (line.length > available) break;
      figs.push(line);
      available -= line.length + 1;
      if (figs.length === 80) break;
    }
  }
  return figs.length ? heading + figs.join("\n") : "";
}

// Parsed arrays represent a single document revision. Citations and tools can
// share their lookup until that revision is no longer referenced.
const idsByRevision = new WeakMap<Block[], Map<number, Block>>();
export function indexBlocks(blocks: Block[]) {
  let index = idsByRevision.get(blocks);
  if (!index) {
    index = new Map<number, Block>();
    for (const block of blocks) index.set(block.id, block);
    idsByRevision.set(blocks, index);
  }
  return index;
}

// Group blocks into sections by preceding heading (ported from _buildSections).
export function buildSections(blocks: Block[]): Section[] {
  const sections: Section[] = []; let cur: Section | null = null;
  const start = (title: string, page: string) => { cur = { index: 0, title, page, blockIds: [] }; sections.push(cur); };
  for (const b of blocks || []) {
    if (b.type === "heading") { start((b.text || "（无标题）").slice(0, 80), b.pageLabel); continue; }
    if (b.type === "image") continue;
    if (!hasLoc(b) || !b.text) continue;
    if (!cur) start("前言 / 摘要", b.pageLabel);
    cur.blockIds.push(b.id);
  }
  const kept = sections.filter((s) => s.blockIds.length);
  kept.forEach((s, i) => { s.index = i; });
  return kept;
}

// A block is "locatable" (can be cited/jumped/annotated) if it has a position.
export function hasLoc(b: Block): boolean {
  return (b.startOffset != null && b.endOffset != null) || b.page != null;
}

// Badge label: "L12" for a markdown line, "p7" for a PDF page.
export function locLabel(b: Block): string {
  if (b.page != null) return "p" + (b.pageLabel || b.page);
  return "L" + (b.pageLabel || (b.line != null ? b.line + 1 : "?"));
}
