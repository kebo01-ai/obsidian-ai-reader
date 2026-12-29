import { Extension, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

export type LatexSnippetId =
  | "bold"
  | "italic"
  | "inline-math"
  | "equation"
  | "cite"
  | "ref"
  | "figure"
  | "table";

export interface LatexSnippetDef {
  id: LatexSnippetId;
  label: string;
  title: string;
}

export const LATEX_SNIPPETS: LatexSnippetDef[] = [
  { id: "bold", label: "B", title: "Bold (\\textbf{})" },
  { id: "italic", label: "I", title: "Italic (\\textit{})" },
  { id: "inline-math", label: "$x$", title: "Inline Math ($...$)" },
  { id: "equation", label: "Eq", title: "Equation (\\begin{equation})" },
  { id: "cite", label: "Cite", title: "Citation (\\cite{})" },
  { id: "ref", label: "Ref", title: "Reference (\\ref{})" },
  { id: "figure", label: "Fig", title: "Figure environment" },
  { id: "table", label: "Tbl", title: "Table environment" },
];

const SECTION_COMMANDS = new Set([
  "part",
  "chapter",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "subparagraph",
]);

const decoComment = Decoration.mark({ class: "cm-tex-comment" });
const decoCommand = Decoration.mark({ class: "cm-tex-command" });
const decoEnvCmd = Decoration.mark({ class: "cm-tex-env-cmd" });
const decoEnvName = Decoration.mark({ class: "cm-tex-env-name" });
const decoSectionCmd = Decoration.mark({ class: "cm-tex-section-cmd" });
const decoSectionTitle = Decoration.mark({ class: "cm-tex-section-title" });
const decoMath = Decoration.mark({ class: "cm-tex-math" });
const decoMathDisplay = Decoration.mark({ class: "cm-tex-math-display" });
const decoBrace = Decoration.mark({ class: "cm-tex-brace" });
const decoOption = Decoration.mark({ class: "cm-tex-option" });

interface TokenSpan {
  from: number;
  to: number;
  deco: Decoration;
}

/**
 * Determine whether position `targetLineStart` starts inside an unclosed
 * display math block (`$$...$$` or `\[...\]`) by scanning preceding lines.
 */
function computeDisplayMathStateBefore(view: EditorView, targetLineNum: number): "$$" | "\\[" | null {
  let mode: "$$" | "\\[" | null = null;
  const doc = view.state.doc;
  const limit = Math.min(targetLineNum - 1, doc.lines);
  for (let ln = 1; ln <= limit; ln++) {
    const text = doc.line(ln).text;
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "\\") {
        const next = text[i + 1];
        if (next === "[" && mode === null) {
          mode = "\\[";
          i += 2;
          continue;
        }
        if (next === "]" && mode === "\\[") {
          mode = null;
          i += 2;
          continue;
        }
        i += 2;
        continue;
      }
      if (ch === "%") {
        // Unescaped comment ends scanning for this line
        break;
      }
      if (ch === "$" && text[i + 1] === "$") {
        if (mode === null) mode = "$$";
        else if (mode === "$$") mode = null;
        i += 2;
        continue;
      }
      i++;
    }
  }
  return mode;
}

function findMatchingBrace(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === "[") depth++;
    else if (text[i] === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function tokenizeLatexLine(
  text: string,
  lineFrom: number,
  displayMathMode: "$$" | "\\[" | null,
  spans: TokenSpan[]
): "$$" | "\\[" | null {
  let i = 0;
  const len = text.length;

  while (i < len) {
    // 1. Inside multi-line display math
    if (displayMathMode !== null) {
      const start = i;
      let closed = false;
      while (i < len) {
        if (text[i] === "\\") {
          if (displayMathMode === "\\[" && text[i + 1] === "]") {
            i += 2;
            displayMathMode = null;
            closed = true;
            break;
          }
          i += 2;
          continue;
        }
        if (text[i] === "%") {
          // Comment inside display math
          if (i > start) {
            spans.push({ from: lineFrom + start, to: lineFrom + i, deco: decoMathDisplay });
          }
          spans.push({ from: lineFrom + i, to: lineFrom + len, deco: decoComment });
          return displayMathMode;
        }
        if (displayMathMode === "$$" && text[i] === "$" && text[i + 1] === "$") {
          i += 2;
          displayMathMode = null;
          closed = true;
          break;
        }
        i++;
      }
      if (i > start) {
        spans.push({ from: lineFrom + start, to: lineFrom + i, deco: decoMathDisplay });
      }
      if (!closed) return displayMathMode;
      continue;
    }

    const ch = text[i];

    // 2. Comment: % to end of line
    if (ch === "%") {
      spans.push({ from: lineFrom + i, to: lineFrom + len, deco: decoComment });
      return displayMathMode;
    }

    // 3. Display math $$...$$
    if (ch === "$" && text[i + 1] === "$") {
      const start = i;
      i += 2;
      displayMathMode = "$$";
      while (i < len) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === "$" && text[i + 1] === "$") {
          i += 2;
          displayMathMode = null;
          break;
        }
        i++;
      }
      spans.push({ from: lineFrom + start, to: lineFrom + i, deco: decoMathDisplay });
      continue;
    }

    // 4. Inline math $...$
    if (ch === "$") {
      const start = i;
      i++;
      let foundClose = false;
      while (i < len) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === "%") break;
        if (text[i] === "$") {
          i++;
          foundClose = true;
          break;
        }
        i++;
      }
      if (foundClose) {
        spans.push({ from: lineFrom + start, to: lineFrom + i, deco: decoMath });
      } else {
        // Highlight opening $ softly to avoid swallowing rest of line on unmatched $
        spans.push({ from: lineFrom + start, to: lineFrom + start + 1, deco: decoMath });
        i = start + 1;
      }
      continue;
    }

    // 5. Backslash commands, \[...\], \(...\)
    if (ch === "\\") {
      const next = text[i + 1];
      // Display math \[ ... \]
      if (next === "[") {
        const start = i;
        i += 2;
        displayMathMode = "\\[";
        while (i < len) {
          if (text[i] === "\\" && text[i + 1] === "]") {
            i += 2;
            displayMathMode = null;
            break;
          }
          if (text[i] === "\\") {
            i += 2;
            continue;
          }
          i++;
        }
        spans.push({ from: lineFrom + start, to: lineFrom + i, deco: decoMathDisplay });
        continue;
      }

      // Inline math \( ... \)
      if (next === "(") {
        const start = i;
        i += 2;
        let closed = false;
        while (i < len) {
          if (text[i] === "\\" && text[i + 1] === ")") {
            i += 2;
            closed = true;
            break;
          }
          if (text[i] === "\\") {
            i += 2;
            continue;
          }
          i++;
        }
        if (closed) {
          spans.push({ from: lineFrom + start, to: lineFrom + i, deco: decoMath });
        } else {
          spans.push({ from: lineFrom + start, to: lineFrom + start + 2, deco: decoMath });
          i = start + 2;
        }
        continue;
      }

      // Named command: \letters (plus optional * for starred commands)
      if (next && /[A-Za-z@]/.test(next)) {
        const start = i;
        let end = i + 1;
        while (end < len && /[A-Za-z@*]/.test(text[end])) end++;
        const rawName = text.slice(start + 1, end);
        const baseName = rawName.endsWith("*") ? rawName.slice(0, -1) : rawName;

        // \begin{env} / \end{env}
        if ((baseName === "begin" || baseName === "end") && text[end] === "{") {
          spans.push({ from: lineFrom + start, to: lineFrom + end, deco: decoEnvCmd });
          const closeIdx = findMatchingBrace(text, end);
          if (closeIdx !== -1) {
            spans.push({ from: lineFrom + end, to: lineFrom + end + 1, deco: decoBrace });
            if (closeIdx > end + 1) {
              spans.push({ from: lineFrom + end + 1, to: lineFrom + closeIdx, deco: decoEnvName });
            }
            spans.push({ from: lineFrom + closeIdx, to: lineFrom + closeIdx + 1, deco: decoBrace });
            i = closeIdx + 1;
            continue;
          }
          i = end;
          continue;
        }

        // Sectioning commands: \section[short]{Title}
        if (SECTION_COMMANDS.has(baseName)) {
          spans.push({ from: lineFrom + start, to: lineFrom + end, deco: decoSectionCmd });
          let cursor = end;
          // Optional [short title]
          if (text[cursor] === "[") {
            const closeBr = findMatchingBracket(text, cursor);
            if (closeBr !== -1) {
              spans.push({ from: lineFrom + cursor, to: lineFrom + closeBr + 1, deco: decoOption });
              cursor = closeBr + 1;
            }
          }
          if (text[cursor] === "{") {
            const closeBrace = findMatchingBrace(text, cursor);
            if (closeBrace !== -1) {
              spans.push({ from: lineFrom + cursor, to: lineFrom + cursor + 1, deco: decoBrace });
              if (closeBrace > cursor + 1) {
                spans.push({ from: lineFrom + cursor + 1, to: lineFrom + closeBrace, deco: decoSectionTitle });
              }
              spans.push({ from: lineFrom + closeBrace, to: lineFrom + closeBrace + 1, deco: decoBrace });
              i = closeBrace + 1;
              continue;
            }
          }
          i = cursor;
          continue;
        }

        // Regular \command
        spans.push({ from: lineFrom + start, to: lineFrom + end, deco: decoCommand });
        i = end;
        continue;
      }

      // Single-character escaped symbol (\\, \%, \$, \{, \}, etc.)
      if (next !== undefined) {
        spans.push({ from: lineFrom + i, to: lineFrom + i + 2, deco: decoCommand });
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    // 6. Braces { and }
    if (ch === "{" || ch === "}") {
      spans.push({ from: lineFrom + i, to: lineFrom + i + 1, deco: decoBrace });
      i++;
      continue;
    }

    // 7. Optional arguments [...]
    if (ch === "[") {
      const closeBr = findMatchingBracket(text, i);
      if (closeBr !== -1) {
        spans.push({ from: lineFrom + i, to: lineFrom + closeBr + 1, deco: decoOption });
        i = closeBr + 1;
        continue;
      }
      spans.push({ from: lineFrom + i, to: lineFrom + i + 1, deco: decoOption });
      i++;
      continue;
    }

    i++;
  }

  return displayMathMode;
}

function buildLatexDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;

  for (const { from, to } of view.visibleRanges) {
    const startLine = doc.lineAt(from).number;
    const endLine = doc.lineAt(to).number;
    let displayMathMode = computeDisplayMathStateBefore(view, startLine);

    for (let ln = startLine; ln <= endLine; ln++) {
      const line = doc.line(ln);
      const spans: TokenSpan[] = [];
      displayMathMode = tokenizeLatexLine(line.text, line.from, displayMathMode, spans);
      for (const s of spans) {
        if (s.to > s.from) {
          builder.add(s.from, s.to, s.deco);
        }
      }
    }
  }

  return builder.finish();
}

const latexHighlighterPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildLatexDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildLatexDecorations(update.view);
      }
    }
  },
  {
    decorations: v => v.decorations,
  }
);

// --- Diagnostic / Search line flash decoration ---

export type FlashSeverity = "error" | "warning" | "overfull" | "search";

interface FlashState {
  line: number;
  severity: FlashSeverity;
}

const setFlashLineEffect = StateEffect.define<FlashState | null>();

const diagnosticFlashField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(setFlashLineEffect)) {
        if (!eff.value) {
          next = Decoration.none;
        } else {
          const clamped = Math.max(1, Math.min(eff.value.line, tr.state.doc.lines));
          const line = tr.state.doc.line(clamped);
          next = Decoration.set([
            Decoration.line({ class: `cm-tex-diag-flash is-${eff.value.severity}` }).range(line.from),
          ]);
        }
      }
    }
    return next;
  },
  provide: f => EditorView.decorations.from(f),
});

const flashTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

/** Briefly highlight a line in the CodeMirror editor (for diagnostic / search jumps). */
export function flashDiagnosticLine(
  view: EditorView,
  lineNum: number,
  severity: FlashSeverity = "error",
  durationMs = 1800
): void {
  const prev = flashTimers.get(view);
  if (prev) clearTimeout(prev);

  view.dispatch({
    effects: setFlashLineEffect.of({ line: lineNum, severity }),
  });

  const timer = setTimeout(() => {
    flashTimers.delete(view);
    try {
      view.dispatch({ effects: setFlashLineEffect.of(null) });
    } catch {
      // view may have been destroyed
    }
  }, durationMs);
  flashTimers.set(view, timer);
}

/** Combined CM6 extension for LaTeX syntax highlighting and diagnostic line flash. */
export function latexHighlightExtension(): Extension {
  return [latexHighlighterPlugin, diagnosticFlashField];
}

// --- Quick-Insert LaTeX Snippets ---

interface SnippetBuild {
  insert: string;
  cursorOffset: number;
  selectLength?: number;
}

function buildSnippet(snippet: LatexSnippetId | string, selected: string): SnippetBuild {
  const normalized = snippet.trim();
  const sel = selected;

  // Match either named ID or template string
  if (normalized === "bold" || normalized === "\\textbf{}") {
    return { insert: `\\textbf{${sel}}`, cursorOffset: 8 + sel.length };
  }
  if (normalized === "italic" || normalized === "\\textit{}") {
    return { insert: `\\textit{${sel}}`, cursorOffset: 8 + sel.length };
  }
  if (normalized === "inline-math" || normalized === "$...$") {
    return { insert: `$${sel}$`, cursorOffset: 1 + sel.length };
  }
  if (normalized === "cite" || normalized === "\\cite{}") {
    return { insert: `\\cite{${sel}}`, cursorOffset: 6 + sel.length };
  }
  if (normalized === "ref" || normalized === "\\ref{}") {
    return { insert: `\\ref{${sel}}`, cursorOffset: 5 + sel.length };
  }
  if (normalized === "equation" || normalized === "\\begin{equation}...\\end{equation}") {
    const body = sel || "";
    const prefix = "\\begin{equation}\n  ";
    const suffix = "\n  \\label{eq:}\n\\end{equation}";
    return { insert: `${prefix}${body}${suffix}`, cursorOffset: prefix.length + body.length };
  }
  if (normalized === "figure" || normalized === "\\begin{figure}...\\end{figure}") {
    const caption = sel || "Caption";
    const beforeImg = "\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{";
    const imgPlaceholder = "figures/example.pdf";
    const afterImg = `}\n  \\caption{${caption}}\n  \\label{fig:example}\n\\end{figure}`;
    return {
      insert: `${beforeImg}${imgPlaceholder}${afterImg}`,
      cursorOffset: beforeImg.length,
      selectLength: imgPlaceholder.length,
    };
  }
  if (normalized === "table" || normalized === "\\begin{table}...\\end{table}") {
    const caption = sel || "Table caption";
    const beforeCap = "\\begin{table}[htbp]\n  \\centering\n  \\caption{";
    const afterCap =
      "}\n  \\label{tab:example}\n  \\begin{tabular}{lcc}\n    \\toprule\n    Method & Metric A & Metric B \\\\\n    \\midrule\n    Ours & 0.0 & 0.0 \\\\\n    \\bottomrule\n  \\end{tabular}\n\\end{table}";
    return {
      insert: `${beforeCap}${caption}${afterCap}`,
      cursorOffset: beforeCap.length,
      selectLength: sel ? 0 : caption.length,
    };
  }

  // Generic fallback: if snippet contains `{}`, wrap selection inside braces
  const braceIdx = normalized.indexOf("{}");
  if (braceIdx !== -1) {
    const insert = normalized.slice(0, braceIdx + 1) + sel + normalized.slice(braceIdx + 1);
    return { insert, cursorOffset: braceIdx + 1 + sel.length };
  }
  return { insert: normalized, cursorOffset: normalized.length };
}

/**
 * Wrap selected text or insert a LaTeX snippet at the current cursor position.
 */
export function insertLatexSnippet(view: EditorView, snippet: LatexSnippetId | string): void {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  const built = buildSnippet(snippet, selected);
  const anchor = from + built.cursorOffset;
  const head = built.selectLength ? anchor + built.selectLength : anchor;

  view.dispatch({
    changes: { from, to, insert: built.insert },
    selection: { anchor, head },
    scrollIntoView: true,
  });
  view.focus();
}

/**
 * Approximate word count for a LaTeX document (ignores comments & commands,
 * counts Latin words and individual CJK characters).
 */
export function countLatexWords(text: string): number {
  if (!text) return 0;
  // Strip unescaped % comments
  const noComments = text.replace(/(^|[^\\])%.*/gm, "$1");
  // Strip \begin{...} / \end{...} and common structural commands
  const stripped = noComments
    .replace(/\\(?:begin|end)\{[^}]*\}/g, " ")
    .replace(/\\[A-Za-z@]+\*?/g, " ")
    .replace(/[{}[\]$\\^_~&]/g, " ");
  const cjkMatches = stripped.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = stripped.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ").trim();
  const latinCount = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
  return latinCount + cjkCount;
}
