import { execFile } from "child_process";
import { access, readdir, readFile, rename, stat, unlink } from "fs/promises";
import { homedir } from "os";
import { basename, dirname, extname, join } from "path";
import { promisify } from "util";
import { PDFDocument } from "pdf-lib";
import type {
  CompileDiagnostic,
  CompileResult,
  LatexEngine,
  SyncTeXForwardResult,
  SyncTeXInverseResult,
} from "./types";

const execFileAsync = promisify(execFile);

const COMMON_TEX_DIRS = [
  "/Library/TeX/texbin",
  join(homedir(), "Library/TinyTeX/bin/universal-darwin"),
  join(homedir(), ".TinyTeX/bin/universal-darwin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/usr/texbin",
];

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function buildTexEnv(customBinDir?: string): NodeJS.ProcessEnv {
  const dirs = [
    ...(customBinDir ? [customBinDir.trim()] : []),
    ...COMMON_TEX_DIRS,
    ...(process.env.PATH ? process.env.PATH.split(":") : []),
  ].filter(Boolean);
  const unique = Array.from(new Set(dirs));
  return { ...process.env, PATH: unique.join(":") };
}

export async function findBinary(name: string, customBinDir?: string): Promise<string | null> {
  const candidates: string[] = [];
  if (customBinDir?.trim()) candidates.push(join(customBinDir.trim(), name));
  for (const dir of COMMON_TEX_DIRS) candidates.push(join(dir, name));
  if (process.env.PATH) {
    for (const dir of process.env.PATH.split(":")) {
      if (dir) candidates.push(join(dir, name));
    }
  }
  for (const candidate of Array.from(new Set(candidates))) {
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

export async function detectToolchain(customBinDir?: string): Promise<Record<string, string | null>> {
  const bins = ["latexmk", "pdflatex", "xelatex", "lualatex", "tectonic", "bibtex", "biber", "synctex", "pdftoppm"];
  const entries = await Promise.all(bins.map(async b => [b, await findBinary(b, customBinDir)] as const));
  return Object.fromEntries(entries);
}

const AUX_IGNORED_DIRS = new Set([".git", ".obsidian", "node_modules", ".trash", "__pycache__"]);

const AUX_ARTIFACT_EXTS = new Set([
  ".aux", ".log", ".out", ".fls", ".fdb_latexmk", ".bbl", ".blg",
  ".toc", ".lof", ".lot", ".nav", ".snm", ".vrb", ".bcf", ".fmt",
  ".idx", ".ilg", ".ind", ".glo", ".gls", ".glg", ".acn", ".acr", ".alg",
  ".xdv", ".dvi", ".thm", ".mw", ".lol", ".brf", ".tdo",
]);

function isCleanableAuxFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (
    lower.endsWith(".synctex.gz") ||
    lower.endsWith(".synctex(busy)") ||
    lower.endsWith(".run.xml") ||
    lower.endsWith(".fdb_latexmk")
  ) {
    return true;
  }
  return AUX_ARTIFACT_EXTS.has(extname(lower));
}

export async function cleanAuxFiles(projectDir: string): Promise<string[]> {
  const removed: string[] = [];
  const walk = async (dir: string, relPrefix: string, depth: number) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (AUX_IGNORED_DIRS.has(e.name)) continue;
      if (e.isDirectory() && e.name.startsWith(".")) continue;
      const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        await walk(abs, rel, depth + 1);
      } else if (e.isFile() && isCleanableAuxFile(e.name)) {
        try {
          await unlink(abs);
          removed.push(rel);
        } catch {
          // ignore locked or already removed file
        }
      }
    }
  };
  await walk(projectDir, "", 0);
  return removed.sort();
}

function appendMissingPackageHint(message: string): string {
  const m = /File [`'"]([^`'"]+?\.(?:sty|cls))[`'"] not found/i.exec(message);
  if (!m) return message;
  const pkg = m[1].replace(/\.(?:sty|cls)$/i, "");
  if (message.includes("tlmgr install")) return message;
  return `${message} — Install with: tlmgr install ${pkg} (or switch engine to tectonic)`;
}

function isLogSectionBoundary(line: string): boolean {
  if (!line.trim()) return true;
  return (
    line.startsWith("! ") ||
    line.startsWith("Type  H <return>") ||
    line.startsWith("See the LaTeX manual") ||
    line.startsWith("For immediate help") ||
    line.startsWith("==> Fatal error") ||
    line.startsWith("Here is how much of TeX's memory") ||
    /^(?:LaTeX|Package [^\s]+|Class [^\s]+) Warning:/.test(line) ||
    /^(?:Overfull|Underfull) \\[hv]box /.test(line) ||
    /^[^:\s][^:]*\.(?:tex|sty|cls|bib):\d+:\s*/.test(line)
  );
}

export function parseLatexLog(logText: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const lines = logText.split(/\r?\n/);
  const seen = new Set<string>();
  const push = (d: CompileDiagnostic) => {
    const key = `${d.severity}:${d.file ?? ""}:${d.line ?? ""}:${d.message}`;
    if (seen.has(key) || diagnostics.length >= 200) return;
    seen.add(key);
    diagnostics.push(d);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // -file-line-error format: ./sections/01_intro.tex:42: Undefined control sequence.
    const fle = /^([^:\s][^:]*\.(?:tex|sty|cls|bib)):(\d+):\s*(.+)$/.exec(line);
    if (fle) {
      let msg = fle[3].trim();
      const contextParts: string[] = [];
      for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
        const next = lines[j];
        if (isLogSectionBoundary(next)) break;
        const lm = /^l\.(\d+)\s*(.*)$/.exec(next);
        if (lm) {
          const snippet = lm[2].trim();
          if (snippet) contextParts.push(`l.${lm[1]} ${snippet}`);
          const after = lines[j + 1];
          if (after && /^\s+\S/.test(after) && !isLogSectionBoundary(after)) {
            contextParts.push(after.trim());
          }
          break;
        }
      }
      if (contextParts.length) {
        msg = `${msg} (${contextParts.join(" ").slice(0, 180)})`;
      }
      msg = appendMissingPackageHint(msg);
      push({ severity: "error", file: fle[1].replace(/^\.\//, ""), line: Number(fle[2]), message: msg });
      continue;
    }

    // Standard TeX error: ! LaTeX Error: ... (with multi-line context capture)
    if (line.startsWith("! ")) {
      let lineNum: number | undefined;
      const mainMsg = line.slice(2).trim();
      const contextParts: string[] = [];
      for (let j = i + 1; j < Math.min(i + 7, lines.length); j++) {
        const next = lines[j];
        if (isLogSectionBoundary(next)) break;
        const lm = /^l\.(\d+)\s*(.*)$/.exec(next);
        if (lm) {
          lineNum = Number(lm[1]);
          const snippet = lm[2].trim();
          if (snippet) contextParts.push(`l.${lm[1]} ${snippet}`);
          const after = lines[j + 1];
          if (after && /^\s+\S/.test(after) && !isLogSectionBoundary(after)) {
            contextParts.push(after.trim());
          }
          break;
        }
        const trimmed = next.trim();
        if (trimmed && trimmed !== "..." && contextParts.length < 2) {
          contextParts.push(trimmed);
        }
      }
      let fullMsg = contextParts.length
        ? `${mainMsg} | ${contextParts.join(" ").slice(0, 220)}`
        : mainMsg;
      fullMsg = appendMissingPackageHint(fullMsg);
      push({ severity: "error", line: lineNum, message: fullMsg });
      continue;
    }

    // Overfull / Underfull hbox
    const overfull = /^(Overfull \\hbox .+?)(?:at lines? (\d+)(?:--\d+)?)?$/.exec(line);
    if (overfull) {
      push({
        severity: "overfull",
        line: overfull[2] ? Number(overfull[2]) : undefined,
        message: line.trim(),
      });
      continue;
    }

    // LaTeX / Package / Class Warning (join wrapped continuation lines when present)
    const warn = /^(?:LaTeX|Package [^\s]+|Class [^\s]+) Warning:\s*(.+)$/.exec(line);
    if (warn) {
      let warnText = warn[1].trim();
      let look = i + 1;
      while (
        look < Math.min(i + 4, lines.length) &&
        lines[look] &&
        !isLogSectionBoundary(lines[look]) &&
        (/^\s{2,}/.test(lines[look]) || /^\([a-zA-Z0-9_-]+\)\s+/.test(lines[look]) || /^on input line \d+/.test(lines[look].trim()))
      ) {
        const cont = lines[look].replace(/^\([a-zA-Z0-9_-]+\)\s+/, "").trim();
        if (cont) warnText = `${warnText} ${cont}`;
        look++;
      }
      const lm = /on input line (\d+)/.exec(warnText);
      push({
        severity: "warning",
        line: lm ? Number(lm[1]) : undefined,
        message: warnText,
      });
      continue;
    }

    // Standalone undefined citation / reference lines (e.g. from wrapped logs or natbib/biblatex)
    const undefCite = /Citation [`'"]([^`'"]+)[`'"] on page (\d+) undefined/.exec(line);
    if (undefCite) {
      const lm = /on input line (\d+)/.exec(line);
      push({
        severity: "warning",
        line: lm ? Number(lm[1]) : undefined,
        message: line.trim(),
      });
      continue;
    }
    const undefRef = /Reference [`'"]([^`'"]+)[`'"] on page (\d+) undefined/.exec(line);
    if (undefRef) {
      const lm = /on input line (\d+)/.exec(line);
      push({
        severity: "warning",
        line: lm ? Number(lm[1]) : undefined,
        message: line.trim(),
      });
    }
  }
  return diagnostics;
}

export function resolveOutputStem(projectDir: string, mainFile: string, outputName?: string): string {
  const baseName = basename(mainFile);
  const texStem = baseName.slice(0, baseName.length - extname(baseName).length) || "main";
  const candidate = (outputName?.trim() || basename(projectDir)).replace(/\.pdf$/i, "");
  const cleaned = candidate
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .trim();
  return cleaned || texStem;
}

export async function compileLatexProject(
  projectDir: string,
  mainFile: string,
  engine: LatexEngine,
  customBinDir?: string,
  timeoutMs = 120000,
  outputName?: string
): Promise<CompileResult> {
  const started = Date.now();
  const env = buildTexEnv(customBinDir);
  const mainAbs = join(projectDir, mainFile);
  const workDir = dirname(mainAbs);
  const baseName = basename(mainFile);
  const texStem = baseName.slice(0, baseName.length - extname(baseName).length);
  const outputStem = resolveOutputStem(projectDir, mainFile, outputName);
  const useJobname = engine !== "tectonic" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(outputStem);
  const activeStem = useJobname ? outputStem : texStem;
  const pdfRel = join(dirname(mainFile), outputStem + ".pdf").replace(/^\.\//, "");
  const pdfAbs = join(projectDir, pdfRel);

  const latexmkBin = engine !== "tectonic" ? await findBinary("latexmk", customBinDir) : null;
  const engineBin = await findBinary(engine, customBinDir);

  if (!engineBin) {
    return {
      ok: false,
      engine,
      main_file: mainFile,
      duration_ms: Date.now() - started,
      diagnostics: [{
        severity: "error",
        message: `TeX binary "${engine}" not found. Install MacTeX / BasicTeX / Tectonic or set the TeX bin path in AI-Reader LaTeX settings.`,
      }],
      log_excerpt: "",
      error: `TEX_NOT_FOUND: "${engine}" is not installed or not in PATH.`,
    };
  }

  let cmd: string;
  let args: string[];
  const jobnameArgs = useJobname ? [`-jobname=${outputStem}`] : [];
  if (engine === "tectonic") {
    cmd = engineBin;
    args = ["-X", "compile", baseName, "--synctex", "--keep-logs"];
  } else if (latexmkBin) {
    const engineFlag =
      engine === "xelatex" ? "-xelatex" :
      engine === "lualatex" ? "-lualatex" :
      "-pdf";
    cmd = latexmkBin;
    args = [engineFlag, ...jobnameArgs, "-interaction=nonstopmode", "-file-line-error", "-synctex=1", baseName];
  } else {
    cmd = engineBin;
    args = [...jobnameArgs, "-interaction=nonstopmode", "-file-line-error", "-synctex=1", baseName];
  }

  const runStep = async (stepCmd: string, stepArgs: string[]): Promise<{ ok: boolean; output: string; error: string }> => {
    try {
      const { stdout, stderr } = await execFileAsync(stepCmd, stepArgs, {
        cwd: workDir,
        env,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      });
      return { ok: true, output: (stdout + "\n" + stderr).trim(), error: "" };
    } catch (err: any) {
      return {
        ok: false,
        output: ((err?.stdout || "") + "\n" + (err?.stderr || "")).trim(),
        error: err?.message || "LaTeX compilation failed",
      };
    }
  };

  const pass1 = await runStep(cmd, args);
  let combinedOutput = pass1.output;
  let exitOk = pass1.ok;
  let execError = pass1.error;

  // When latexmk is unavailable (direct pdflatex/xelatex/lualatex), auto-run bibtex + follow-up passes
  if (engine !== "tectonic" && !latexmkBin) {
    const mainSource = await readFile(mainAbs, "utf8").catch(() => "");
    const strippedMain = mainSource.replace(/(^|[^\\])%.*/gm, "$1");
    const auxContent = await readFile(join(workDir, activeStem + ".aux"), "utf8").catch(() => "");
    const needsBibtex = /\\bibliography\s*\{/.test(strippedMain) || /\\bibdata\s*\{/.test(auxContent);

    if (needsBibtex) {
      const bibtexBin = await findBinary("bibtex", customBinDir);
      if (bibtexBin) {
        const bibRes = await runStep(bibtexBin, [activeStem]);
        if (bibRes.output) combinedOutput += "\n--- bibtex ---\n" + bibRes.output;
      }
      // Second engine pass to incorporate bibliography entries
      const pass2 = await runStep(cmd, args);
      if (pass2.output) combinedOutput += "\n--- pass 2 ---\n" + pass2.output;
      exitOk = pass2.ok;
      execError = pass2.error;

      // Third pass if cross-references or citations still need resolution
      const logAfterPass2 = await readFile(join(workDir, activeStem + ".log"), "utf8").catch(() => pass2.output);
      if (/Rerun to get cross-references right|Label\(s\) may have changed|Citation .* undefined/i.test(logAfterPass2)) {
        const pass3 = await runStep(cmd, args);
        if (pass3.output) combinedOutput += "\n--- pass 3 ---\n" + pass3.output;
        exitOk = pass3.ok;
        execError = pass3.error;
      }
    } else if (exitOk) {
      const logAfterPass1 = await readFile(join(workDir, activeStem + ".log"), "utf8").catch(() => pass1.output);
      if (/Rerun to get cross-references right|Label\(s\) may have changed/i.test(logAfterPass1)) {
        const pass2 = await runStep(cmd, args);
        if (pass2.output) combinedOutput += "\n--- pass 2 ---\n" + pass2.output;
        exitOk = pass2.ok;
        execError = pass2.error;
      }
    }
  }

  // Prefer reading the .log file if produced for complete diagnostics
  let logContent = combinedOutput;
  try {
    const logFile = await readFile(join(workDir, activeStem + ".log"), "utf8");
    if (logFile) logContent = logFile;
  } catch {
    // fallback to stdout/stderr
  }

  // For tectonic or non-ASCII project names where -jobname wasn't passed, rename built PDF & SyncTeX to <outputStem>
  if (!useJobname && outputStem !== texStem) {
    const builtPdf = join(workDir, texStem + ".pdf");
    try {
      const builtStat = await stat(builtPdf);
      if (builtStat.size > 0) {
        await rename(builtPdf, pdfAbs);
        await rename(join(workDir, texStem + ".synctex.gz"), join(workDir, outputStem + ".synctex.gz")).catch(() => {});
      }
    } catch { /* no built pdf */ }
  }

  const diagnostics = parseLatexLog(logContent);
  let pdfExists = false;
  let pageCount: number | undefined;
  try {
    const st = await stat(pdfAbs);
    if (st.size > 0) {
      pdfExists = true;
      const pdfBytes = await readFile(pdfAbs);
      const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
      pageCount = doc.getPageCount();
    }
  } catch {
    pdfExists = false;
  }

  const hasFatalError = diagnostics.some(d => d.severity === "error");
  const ok = exitOk && pdfExists && !hasFatalError;
  const excerptLines = logContent.split(/\r?\n/).slice(-80).join("\n");

  return {
    ok,
    engine,
    main_file: mainFile,
    ...(pdfExists ? { pdf_path: pdfRel } : {}),
    ...(pageCount !== undefined ? { page_count: pageCount } : {}),
    duration_ms: Date.now() - started,
    diagnostics,
    log_excerpt: excerptLines.slice(-8000),
    ...(!ok && execError ? { error: execError } : {}),
  };
}

export async function renderPdfPageToPng(
  pdfAbsPath: string,
  page: number,
  dpi = 120,
  customBinDir?: string
): Promise<{ base64: string; mimeType: "image/png"; page: number; dpi: number }> {
  const pdftoppm = await findBinary("pdftoppm", customBinDir);
  if (!pdftoppm) {
    throw Error("PDFTOPPM_NOT_FOUND: pdftoppm (poppler) is required to render PDF pages as PNG.");
  }
  // Clamp DPI to <=150 to keep PNG payloads bounded and avoid Electron HandleWrap::OnClose SIGSEGV on >1MB buffers.
  const clampedDpi = Math.max(72, Math.min(150, Math.floor(dpi || 120)));
  const pageNum = Math.max(1, Math.floor(page || 1));
  const { stdout } = await execFileAsync(
    pdftoppm,
    ["-png", "-r", String(clampedDpi), "-f", String(pageNum), "-l", String(pageNum), "-singlefile", pdfAbsPath],
    {
      env: buildTexEnv(customBinDir),
      encoding: "buffer" as any,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 30000,
    }
  );
  // Yield off the libuv child_process HandleWrap::OnClose callback tick before encoding/sending large buffers.
  await new Promise(resolve => setTimeout(resolve, 0));
  const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout as any);
  if (!buf.length) throw Error(`RENDER_FAILED: Page ${pageNum} produced empty image (out of range?).`);
  return {
    base64: buf.toString("base64"),
    mimeType: "image/png",
    page: pageNum,
    dpi: clampedDpi,
  };
}

export async function synctexForward(
  projectDir: string,
  pdfRelPath: string,
  texRelPath: string,
  line: number,
  col = 1,
  customBinDir?: string
): Promise<SyncTeXForwardResult> {
  const bin = await findBinary("synctex", customBinDir);
  if (!bin) return { ok: false, error: "synctex binary not found" };
  try {
    const { stdout } = await execFileAsync(
      bin,
      ["view", "-i", `${line}:${col}:${join(projectDir, texRelPath)}`, "-o", join(projectDir, pdfRelPath)],
      { cwd: projectDir, env: buildTexEnv(customBinDir), timeout: 10000 }
    );
    const pageM = /Page:(\d+)/.exec(stdout);
    const xM = /x:([\d.]+)/.exec(stdout);
    const yM = /y:([\d.]+)/.exec(stdout);
    const hM = /h:([\d.]+)/.exec(stdout);
    const vM = /v:([\d.]+)/.exec(stdout);
    if (!pageM) return { ok: false, error: "No SyncTeX match for line " + line };
    return {
      ok: true,
      page: Number(pageM[1]),
      x: xM ? Number(xM[1]) : undefined,
      y: yM ? Number(yM[1]) : undefined,
      h: hM ? Number(hM[1]) : undefined,
      v: vM ? Number(vM[1]) : undefined,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || "synctex forward failed" };
  }
}

export async function synctexInverse(
  projectDir: string,
  pdfRelPath: string,
  page: number,
  x: number,
  y: number,
  customBinDir?: string
): Promise<SyncTeXInverseResult> {
  const bin = await findBinary("synctex", customBinDir);
  if (!bin) return { ok: false, error: "synctex binary not found" };
  try {
    const { stdout } = await execFileAsync(
      bin,
      ["edit", "-o", `${page}:${x}:${y}:${join(projectDir, pdfRelPath)}`],
      { cwd: projectDir, env: buildTexEnv(customBinDir), timeout: 10000 }
    );
    const inputM = /Input:(.+)/.exec(stdout);
    const lineM = /Line:(\d+)/.exec(stdout);
    const colM = /Column:(-?\d+)/.exec(stdout);
    if (!inputM || !lineM) return { ok: false, error: "No SyncTeX inverse match" };
    const absFile = inputM[1].trim();
    const rel = absFile.startsWith(projectDir + "/") ? absFile.slice(projectDir.length + 1) : basename(absFile);
    return { ok: true, file: rel, line: Number(lineM[1]), column: colM ? Number(colM[1]) : undefined };
  } catch (err: any) {
    return { ok: false, error: err?.message || "synctex inverse failed" };
  }
}
