import { createHash } from "crypto";
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "fs/promises";
import { basename, dirname, extname, join, relative, sep } from "path";
import JSZip from "jszip";
import { inside, safePath, vaultRootScope } from "../mcp/scope";
import {
  cleanAuxFiles as cleanCompilerAuxFiles,
  compileLatexProject,
  renderPdfPageToPng,
  resolveOutputStem,
  synctexForward,
  synctexInverse,
} from "./compiler";
import { createSnapshot, ensureGitRepo, getSnapshotDiff, listSnapshots, restoreSnapshot } from "./history";
import { LatexLockManager } from "./locks";
import { DEFAULT_AGENTS_MD, getTemplateById } from "./templates";
import type {
  CompileResult,
  LatexEngine,
  LatexFileEntry,
  LatexProject,
  LatexProjectMeta,
  OutlineItem,
} from "./types";

const META_FILE = ".leafrs-meta.json";

const IGNORED_DIRS = new Set([".git", ".obsidian", "node_modules", ".trash", "__pycache__"]);
const BUILD_ARTIFACT_EXTS = new Set([
  ".aux", ".bbl", ".blg", ".fdb_latexmk", ".fls", ".log", ".out",
  ".synctex.gz", ".toc", ".lof", ".lot", ".nav", ".snm", ".vrb", ".bcf", ".run.xml", ".fmt",
]);
const SEARCHABLE_EXTS = new Set([".tex", ".bib", ".sty", ".cls", ".md", ".py", ".txt", ".json", ".yaml", ".yml"]);

export function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function toPosix(p: string): string {
  return p.split(sep).join("/");
}

function isSafeRel(rel: string): boolean {
  if (!rel || rel.length > 1024 || /[\\:\x00-\x1f]/.test(rel)) return false;
  const parts = rel.split("/");
  return parts.every(part => part && part !== "." && part !== ".." && part !== ".git");
}

function isBuildArtifact(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith(".synctex.gz")) return true;
  return BUILD_ARTIFACT_EXTS.has(extname(lower));
}

export function parseLatexOutline(content: string): OutlineItem[] {
  const levels: Record<string, number> = {
    part: 0,
    chapter: 1,
    section: 2,
    subsection: 3,
    subsubsection: 4,
    paragraph: 5,
  };
  const items: OutlineItem[] = [];
  const lines = content.split(/\r?\n/);
  const re = /^\s*\\(part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{(.+)\}/;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    // Strip unescaped % comments
    const stripped = raw.replace(/(^|[^\\])%.*/, "$1");
    const m = re.exec(stripped);
    if (!m) continue;
    const cmd = m[1];
    // Trim trailing closing brace if balanced
    let title = m[2].trim();
    let depth = 1;
    let endIdx = title.length;
    for (let c = 0; c < title.length; c++) {
      if (title[c] === "{" && title[c - 1] !== "\\") depth++;
      else if (title[c] === "}" && title[c - 1] !== "\\") {
        depth--;
        if (depth === 0) { endIdx = c; break; }
      }
    }
    title = title.slice(0, endIdx).trim();
    items.push({ level: levels[cmd] ?? 2, command: cmd, title, line: i + 1 });
  }
  return items;
}

export interface ProjectScope {
  readFolder: string; // vaultRootScope ("/") or vault-relative folder
  writeFolder?: string;
  configDir: string; // e.g. ".obsidian"
}

export interface LatexProjectStats {
  project_id: string;
  tex_files: number;
  total_files: number;
  word_count: number;
  section_count: number;
  citation_count: number;
  figure_count: number;
  active_locks: number;
}

function countLatexWords(tex: string): number {
  // Strip comments
  let cleaned = tex.replace(/(^|[^\\])%.*/gm, "$1");
  // Drop preamble if \begin{document} exists
  const docStart = cleaned.indexOf("\\begin{document}");
  if (docStart !== -1) cleaned = cleaned.slice(docStart + "\\begin{document}".length);
  const docEnd = cleaned.indexOf("\\end{document}");
  if (docEnd !== -1) cleaned = cleaned.slice(0, docEnd);
  // Remove commands with non-prose arguments like \label{...}, \cite{...}, \ref{...}, \includegraphics[...]{...}, \input{...}
  cleaned = cleaned.replace(/\\(?:label|ref|eqref|pageref|autoref|cref|Cref|cite\w*|parencite|textcite|autocite|footcite|includegraphics|input|include|bibliography|bibliographystyle|usepackage|documentclass|begin|end)\*?(?:\[[^\]]*\])*\{[^}]*\}/g, " ");
  // Strip remaining control sequences (keep brace contents for prose like \textbf{word})
  cleaned = cleaned.replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, " ");
  // Replace braces/math delimiters/punctuation with spaces
  cleaned = cleaned.replace(/[{}$\\~^&_[\]()]/g, " ");
  // Count CJK characters individually + Latin/alphanumeric words
  const cjk = cleaned.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g)?.length ?? 0;
  const nonCjk = cleaned.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ");
  const words = nonCjk.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g)?.length ?? 0;
  return cjk + words;
}

export class LatexProjectManager {
  private changeListeners = new Set<(projectId: string, relPath?: string) => void>();

  constructor(
    private vaultBase: string,
    readonly locks: LatexLockManager,
    private getTexBinPath: () => string = () => "",
    private configDir = ".obsidian"
  ) {}

  watchChanges(fn: (projectId: string, relPath?: string) => void) {
    this.changeListeners.add(fn);
    return () => { this.changeListeners.delete(fn); };
  }

  private emitChange(projectId: string, relPath?: string) {
    for (const fn of this.changeListeners) {
      try { fn(projectId, relPath); } catch { /* ignore */ }
    }
  }

  private normalizeProjectId(projectId: string): string {
    const clean = toPosix(projectId.trim()).replace(/^\/+|\/+$/g, "");
    if (!clean || clean === ".") return ".";
    if (!safePath(clean)) throw Error("INVALID_PROJECT_ID: Project ID must be a safe vault-relative folder path.");
    if (inside(clean, this.configDir)) throw Error("INVALID_PROJECT_ID: Cannot access vault config directory.");
    return clean;
  }

  private checkScope(projectId: string, scope?: ProjectScope, requireWrite = false) {
    if (!scope) return;
    const norm = this.normalizeProjectId(projectId);
    const folder = requireWrite ? scope.writeFolder : scope.readFolder;
    if (!folder) throw Error("WRITE_DISABLED: Writable folder is not enabled in MCP settings.");
    if (folder === vaultRootScope) return;
    if (norm === ".") throw Error("OUTSIDE_SCOPE: Vault root project is outside the shared MCP folder.");
    if (!inside(norm, folder)) {
      throw Error(`OUTSIDE_SCOPE: Project "${norm}" is outside the allowed MCP ${requireWrite ? "writable" : "shared"} folder "${folder}".`);
    }
  }

  async resolveProjectDir(projectId: string, scope?: ProjectScope, requireWrite = false): Promise<{ id: string; dir: string }> {
    const id = this.normalizeProjectId(projectId);
    this.checkScope(id, scope, requireWrite);
    const rootReal = await realpath(this.vaultBase);
    const target = id === "." ? rootReal : join(rootReal, id);
    const targetReal = await realpath(target).catch(() => {
      throw Error(`PROJECT_NOT_FOUND: LaTeX project "${id}" does not exist.`);
    });
    if (targetReal !== rootReal && !targetReal.startsWith(rootReal + sep)) {
      throw Error("OUTSIDE_VAULT: Project path escapes vault root.");
    }
    const st = await stat(targetReal);
    if (!st.isDirectory()) throw Error(`PROJECT_NOT_FOUND: "${id}" is not a directory.`);
    return { id, dir: targetReal };
  }

  private async resolveFilePath(projectDir: string, relPath: string, allowMissing = false): Promise<{ rel: string; abs: string }> {
    const rel = toPosix(relPath.trim()).replace(/^\/+/, "");
    if (!isSafeRel(rel)) throw Error(`INVALID_PATH: Unsafe relative path "${relPath}".`);
    const abs = join(projectDir, rel);
    const parentAbs = dirname(abs);
    if (!allowMissing) {
      const real = await realpath(abs).catch(() => {
        throw Error(`FILE_NOT_FOUND: "${rel}" does not exist in project.`);
      });
      if (!real.startsWith(projectDir + sep)) throw Error("OUTSIDE_PROJECT: Path escapes project directory.");
      return { rel, abs: real };
    }
    // For new files, verify existing ancestor is inside projectDir
    let cursor = parentAbs;
    while (cursor !== projectDir && cursor.length > projectDir.length) {
      try {
        const realParent = await realpath(cursor);
        if (realParent !== projectDir && !realParent.startsWith(projectDir + sep)) {
          throw Error("OUTSIDE_PROJECT: Target path escapes project directory.");
        }
        break;
      } catch {
        cursor = dirname(cursor);
      }
    }
    return { rel, abs };
  }

  async readProjectMeta(projectDir: string): Promise<LatexProjectMeta> {
    try {
      const raw = await readFile(join(projectDir, META_FILE), "utf8");
      const parsed = JSON.parse(raw);
      return typeof parsed === "object" && parsed ? parsed : {};
    } catch {
      return {};
    }
  }

  async writeProjectMeta(projectDir: string, meta: LatexProjectMeta): Promise<void> {
    await writeFile(join(projectDir, META_FILE), JSON.stringify(meta, null, 2) + "\n", "utf8");
  }

  async detectMainFile(projectDir: string, meta?: LatexProjectMeta): Promise<string> {
    if (meta?.mainFile) {
      try {
        await stat(join(projectDir, meta.mainFile));
        return meta.mainFile;
      } catch { /* fall through */ }
    }
    const entries = await readdir(projectDir, { withFileTypes: true }).catch(() => []);
    const texFiles = entries
      .filter(e => e.isFile() && e.name.toLowerCase().endsWith(".tex"))
      .map(e => e.name)
      .sort();
    for (const preferred of ["main_arxiv.tex", "main.tex", "paper.tex", "manuscript.tex"]) {
      if (texFiles.includes(preferred)) return preferred;
    }
    for (const f of texFiles) {
      try {
        const head = (await readFile(join(projectDir, f), "utf8")).slice(0, 2000);
        if (/\\documentclass\b/.test(head)) return f;
      } catch { /* ignore */ }
    }
    return texFiles[0] || "main.tex";
  }

  /**
   * Discover all LaTeX projects in the vault (folders containing .tex files,
   * collapsing sub-folders like `sections/` into their parent project root).
   */
  async listProjects(scope?: ProjectScope): Promise<LatexProject[]> {
    const rootReal = await realpath(this.vaultBase);
    const startRel = scope && scope.readFolder !== vaultRootScope ? scope.readFolder : "";
    const startDir = startRel ? join(rootReal, startRel) : rootReal;
    const foldersWithTex = new Set<string>();

    const walk = async (dir: string, relPrefix: string, depth: number) => {
      if (depth > 8) return;
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      let hasTex = false;
      for (const e of entries) {
        if (e.isFile() && e.name.toLowerCase().endsWith(".tex")) {
          hasTex = true;
          break;
        }
      }
      if (hasTex) {
        foldersWithTex.add(relPrefix || ".");
      }
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        if (IGNORED_DIRS.has(e.name) || e.name.startsWith(".") || e.name === this.configDir) continue;
        const childRel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
        await walk(join(dir, e.name), childRel, depth + 1);
      }
    };

    await walk(startDir, startRel, 0);

    // Collapse child folders (e.g. `Paper/sections`) when parent (`Paper`) is already a project
    const sorted = Array.from(foldersWithTex).sort((a, b) => a.length - b.length);
    const projectIds: string[] = [];
    for (const folder of sorted) {
      if (folder === ".") {
        projectIds.push(folder);
        continue;
      }
      const hasParentProject = projectIds.some(p => p !== "." && folder.startsWith(p + "/"));
      if (!hasParentProject) projectIds.push(folder);
    }

    const projects: LatexProject[] = [];
    for (const id of projectIds) {
      const dir = id === "." ? rootReal : join(rootReal, id);
      const meta = await this.readProjectMeta(dir);
      const mainFile = await this.detectMainFile(dir, meta);
      const files = await this.collectFiles(dir, id, "", 0);
      const latestMtime = files.reduce((max, f) => (f.mtime > max ? f.mtime : max), "");
      const hasAgents = files.some(f => !f.is_dir && /^(agents|claude)\.md$/i.test(f.path));
      const pdfRel = await this.resolveCompiledPdf(dir, mainFile, meta);
      projects.push({
        id,
        name: id === "." ? basename(rootReal) : basename(id),
        main_file: mainFile,
        pdf_file: pdfRel,
        engine: meta.engine || "pdflatex",
        updated_at: latestMtime || new Date().toISOString(),
        has_agents_md: hasAgents,
        file_count: files.filter(f => !f.is_dir).length,
      });
    }
    return projects.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  /** Find the owning LaTeX project ID for a vault-relative file path (e.g. Papers/P1/sections/01.tex -> Papers/P1). */
  async findProjectForFile(vaultRelPath: string): Promise<{ projectId: string; relPath: string } | null> {
    const clean = toPosix(vaultRelPath).replace(/^\/+/, "");
    const projects = await this.listProjects();
    // Match longest project prefix first
    const bySpecificity = [...projects].sort((a, b) => (b.id === "." ? -1 : b.id.length) - (a.id === "." ? -1 : a.id.length));
    for (const p of bySpecificity) {
      if (p.id === ".") return { projectId: ".", relPath: clean };
      if (clean.startsWith(p.id + "/")) {
        return { projectId: p.id, relPath: clean.slice(p.id.length + 1) };
      }
    }
    // Fallback: folder containing this file
    const dir = toPosix(dirname(clean));
    return { projectId: dir === "." ? "." : dir, relPath: basename(clean) };
  }

  private async collectFiles(dir: string, projectId: string, relPrefix: string, depth: number): Promise<LatexFileEntry[]> {
    if (depth > 8) return [];
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return []; }
    const out: LatexFileEntry[] = [];
    for (const e of entries) {
      if (IGNORED_DIRS.has(e.name) || e.name === META_FILE || e.name === ".DS_Store" || e.name === this.configDir) continue;
      if (e.isDirectory() && e.name.startsWith(".")) continue;
      if (e.isFile() && isBuildArtifact(e.name)) continue;
      const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      const abs = join(dir, e.name);
      const st = await stat(abs).catch(() => null);
      if (!st) continue;
      if (e.isDirectory()) {
        out.push({ path: rel, name: e.name, is_dir: true, size: 0, mtime: st.mtime.toISOString() });
        out.push(...await this.collectFiles(abs, projectId, rel, depth + 1));
      } else if (e.isFile()) {
        const lock = this.locks.get(projectId, rel);
        out.push({
          path: rel,
          name: e.name,
          is_dir: false,
          size: st.size,
          mtime: st.mtime.toISOString(),
          ...(lock ? { lock } : {}),
        });
      }
    }
    return out;
  }

  async listFiles(projectId: string, scope?: ProjectScope) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, false);
    const files = await this.collectFiles(dir, id, "", 0);
    const agents = await this.readAgentsMd(id, scope);
    return {
      project_id: id,
      files,
      active_locks: this.locks.list(id),
      ...(agents.exists ? { agents_md: { path: agents.path, version: agents.version } } : {}),
    };
  }

  async readAgentsMd(projectId: string, scope?: ProjectScope): Promise<{
    exists: boolean;
    path?: string;
    version?: string;
    content?: string;
  }> {
    const { dir } = await this.resolveProjectDir(projectId, scope, false);
    for (const candidate of ["AGENTS.md", "agents.md", "CLAUDE.md"]) {
      const abs = join(dir, candidate);
      try {
        const content = await readFile(abs, "utf8");
        return { exists: true, path: candidate, version: sha256(content).slice(0, 16), content };
      } catch { /* try next */ }
    }
    return { exists: false };
  }

  async initAgentsMd(
    projectId: string,
    author = "AGY-MCP",
    content?: string,
    overwrite = false,
    reason?: string,
    scope?: ProjectScope
  ) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, true);
    const existing = await this.readAgentsMd(id, scope);
    if (existing.exists && !overwrite) {
      return {
        created: false,
        overwritten: false,
        message: "AGENTS.md already exists. Pass overwrite=true to replace it.",
        ...existing,
      };
    }
    const text = content && content.trim() ? content : DEFAULT_AGENTS_MD;
    await writeFile(join(dir, "AGENTS.md"), text, "utf8");
    this.emitChange(id, "AGENTS.md");
    return {
      created: !existing.exists,
      overwritten: existing.exists && overwrite,
      path: "AGENTS.md",
      version: sha256(text).slice(0, 16),
      author,
      ...(reason ? { reason } : {}),
    };
  }

  async readFile(projectId: string, relPath: string, startLine = 1, endLine?: number, scope?: ProjectScope) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, false);
    const { rel, abs } = await this.resolveFilePath(dir, relPath, false);
    const content = await readFile(abs, "utf8");
    const versionHash = sha256(content);
    const lines = content.split(/\r?\n/);
    const total = lines.length;
    const start = Math.max(1, Math.floor(startLine || 1));
    const requestedEnd = endLine ? Math.floor(endLine) : start + 399;
    const end = Math.min(total, Math.max(start, Math.min(requestedEnd, start + 799)));
    const numbered = lines
      .slice(start - 1, end)
      .map((line, idx) => `${start + idx}: ${line}`)
      .join("\n");
    return {
      project_id: id,
      path: rel,
      version_hash: versionHash,
      total_lines: total,
      start_line: start,
      end_line: end,
      content: numbered,
    };
  }

  async readRawText(projectId: string, relPath: string, scope?: ProjectScope): Promise<{ content: string; version_hash: string }> {
    const { dir } = await this.resolveProjectDir(projectId, scope, false);
    const { abs } = await this.resolveFilePath(dir, relPath, false);
    const content = await readFile(abs, "utf8");
    return { content, version_hash: sha256(content) };
  }

  async syncBeforeEdit(
    projectId: string,
    relPath: string,
    author = "AGY-MCP",
    intent?: string,
    ttlSeconds = 600,
    scope?: ProjectScope
  ) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, true);
    const { rel, abs } = await this.resolveFilePath(dir, relPath, true);
    const acquired = this.locks.acquire(id, rel, author, intent, ttlSeconds);
    if ("holder" in acquired) {
      throw Error(
        `FILE_LOCKED: "${rel}" is locked by "${acquired.holder.author}" (${acquired.holder.remaining_seconds}s remaining${acquired.holder.intent ? `, intent: ${acquired.holder.intent}` : ""}).`
      );
    }

    let exists = true;
    let isBinary = false;
    let content = "";
    let byteLength = 0;
    let versionHash = sha256("");
    try {
      const raw = await readFile(abs);
      byteLength = raw.byteLength;
      versionHash = sha256(raw);
      const ext = extname(rel).toLowerCase();
      const binaryExts = new Set([".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".eps", ".zip", ".ttf", ".otf", ".woff", ".woff2"]);
      isBinary = binaryExts.has(ext) || raw.subarray(0, 8192).includes(0);
      if (!isBinary) {
        content = raw.toString("utf8");
      }
    } catch {
      exists = false;
    }

    const lines = exists && !isBinary ? content.split(/\r?\n/) : [];
    const includeFull = exists && !isBinary && lines.length <= 250;
    const recentSnapshots = await listSnapshots(dir, 3).catch(() => []);
    const agents = await this.readAgentsMd(id, scope);

    return {
      project_id: id,
      path: rel,
      exists,
      ...(isBinary ? { is_binary: true, bytes: byteLength } : {}),
      lock: acquired.lock,
      renewed: acquired.renewed,
      version_hash: versionHash,
      total_lines: lines.length,
      ...(isBinary
        ? { content_hint: `Binary file (${byteLength} bytes). Use write_file with base64_content and this version_hash as expected_hash to overwrite.` }
        : includeFull
          ? { content: lines.map((l, idx) => `${idx + 1}: ${l}`).join("\n") }
          : exists
            ? { content_hint: `File has ${lines.length} lines (>250). Call read_file with start_line/end_line to inspect specific ranges.` }
            : { content_hint: "New file — ready to create with write_file." }),
      active_locks: this.locks.list(id),
      recent_snapshots: recentSnapshots,
      ...(agents.exists ? { agents_md: { path: agents.path, version: agents.version, content: agents.content } } : {}),
    };
  }

  async releaseLock(projectId: string, author = "AGY-MCP", relPath?: string, force = false, scope?: ProjectScope) {
    const { id } = await this.resolveProjectDir(projectId, scope, true);
    const cleanRel = relPath ? toPosix(relPath.trim()).replace(/^\/+/, "") : undefined;
    const released = this.locks.release(id, author, cleanRel, force);
    return { project_id: id, released, remaining_locks: this.locks.list(id) };
  }

  async editFile(
    projectId: string,
    relPath: string,
    oldStr: string,
    newStr: string,
    author = "AGY-MCP",
    expectedHash?: string,
    replaceAll = false,
    intent?: string,
    scope?: ProjectScope,
    requireLock = true
  ) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, true);
    const { rel, abs } = await this.resolveFilePath(dir, relPath, false);
    this.locks.checkWrite(id, rel, author, requireLock);
    const current = await readFile(abs, "utf8");
    const currentHash = sha256(current);
    if (expectedHash && expectedHash !== currentHash) {
      throw Error(
        `STALE_VERSION: "${rel}" changed since sync_before_edit (expected ${expectedHash.slice(0, 12)}, actual ${currentHash.slice(0, 12)}). Re-run sync_before_edit first.`
      );
    }
    if (!oldStr) throw Error("INVALID_EDIT: old_str must not be empty.");
    const first = current.indexOf(oldStr);
    if (first === -1) throw Error(`TEXT_NOT_FOUND: old_str was not found in "${rel}".`);
    let updated: string;
    let replacements = 1;
    if (replaceAll) {
      const parts = current.split(oldStr);
      replacements = parts.length - 1;
      updated = parts.join(newStr);
    } else {
      if (current.indexOf(oldStr, first + oldStr.length) !== -1) {
        throw Error(`AMBIGUOUS_TEXT: old_str appears multiple times in "${rel}". Provide more surrounding context or set replace_all=true.`);
      }
      updated = current.slice(0, first) + newStr + current.slice(first + oldStr.length);
    }
    await writeFile(abs, updated, "utf8");
    const newHash = sha256(updated);
    this.emitChange(id, rel);
    return {
      project_id: id,
      path: rel,
      replacements,
      version_hash: newHash,
      author,
      ...(intent ? { intent } : {}),
    };
  }

  async writeFile(
    projectId: string,
    relPath: string,
    payload: { content?: string; base64_content?: string },
    author = "AGY-MCP",
    expectedHash?: string,
    intent?: string,
    scope?: ProjectScope,
    requireLock = true
  ) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, true);
    const { rel, abs } = await this.resolveFilePath(dir, relPath, true);
    if (payload.content !== undefined && payload.base64_content !== undefined) {
      throw Error("INVALID_WRITE: Specify either content or base64_content, not both.");
    }
    if (payload.content === undefined && payload.base64_content === undefined) {
      throw Error("INVALID_WRITE: Must provide content or base64_content.");
    }
    this.locks.checkWrite(id, rel, author, requireLock);
    if (expectedHash) {
      const existing = await readFile(abs).catch(() => null);
      const currentHash = existing ? sha256(existing) : sha256("");
      if (expectedHash !== currentHash) {
        throw Error(
          `STALE_VERSION: "${rel}" changed since sync_before_edit (expected ${expectedHash.slice(0, 12)}, actual ${currentHash.slice(0, 12)}).`
        );
      }
    }
    await mkdir(dirname(abs), { recursive: true });
    let buf: Buffer;
    if (payload.base64_content !== undefined) {
      buf = Buffer.from(payload.base64_content, "base64");
      await writeFile(abs, buf);
    } else {
      buf = Buffer.from(payload.content!, "utf8");
      await writeFile(abs, payload.content!, "utf8");
    }
    this.emitChange(id, rel);
    return {
      project_id: id,
      path: rel,
      bytes: buf.byteLength,
      version_hash: sha256(buf),
      author,
      ...(intent ? { intent } : {}),
    };
  }

  async createFolder(projectId: string, relPath: string): Promise<void> {
    const { id, dir } = await this.resolveProjectDir(projectId);
    const { abs } = await this.resolveFilePath(dir, relPath, true);
    await mkdir(abs, { recursive: true });
    this.emitChange(id, relPath);
  }

  async renamePath(projectId: string, oldRel: string, newRel: string): Promise<void> {
    const { id, dir } = await this.resolveProjectDir(projectId);
    const src = await this.resolveFilePath(dir, oldRel, false);
    const dst = await this.resolveFilePath(dir, newRel, true);
    await mkdir(dirname(dst.abs), { recursive: true });
    await rename(src.abs, dst.abs);
    this.emitChange(id, dst.rel);
  }

  async deletePath(projectId: string, relPath: string): Promise<void> {
    const { id, dir } = await this.resolveProjectDir(projectId);
    const { rel, abs } = await this.resolveFilePath(dir, relPath, false);
    await rm(abs, { recursive: true, force: true });
    this.emitChange(id, rel);
  }

  async searchFiles(projectId: string, query: string, subPath?: string, maxResults = 50, scope?: ProjectScope) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, false);
    const limit = Math.max(1, Math.min(200, Math.floor(maxResults || 50)));
    let regex: RegExp;
    try {
      regex = new RegExp(query, "i");
    } catch {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      regex = new RegExp(escaped, "i");
    }
    const allFiles = await this.collectFiles(dir, id, "", 0);
    const cleanSub = subPath ? toPosix(subPath.trim()).replace(/^\/+|\/+$/g, "") : "";
    const targets = allFiles.filter(f =>
      !f.is_dir &&
      SEARCHABLE_EXTS.has(extname(f.name).toLowerCase()) &&
      (!cleanSub || f.path === cleanSub || f.path.startsWith(cleanSub + "/"))
    );
    const matches: { path: string; line: number; text: string }[] = [];
    for (const f of targets) {
      if (matches.length >= limit) break;
      const content = await readFile(join(dir, f.path), "utf8").catch(() => "");
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (regex.test(lines[i])) {
          matches.push({ path: f.path, line: i + 1, text: lines[i].slice(0, 300) });
          if (matches.length >= limit) break;
        }
      }
    }
    return { project_id: id, query, matches, truncated: matches.length >= limit };
  }

  async resolveCompiledPdf(projectDir: string, mainFile: string, meta?: LatexProjectMeta): Promise<string> {
    const outputStem = resolveOutputStem(projectDir, mainFile, meta?.outputName);
    const preferredRel = join(dirname(mainFile), outputStem + ".pdf").replace(/^\.\//, "");
    try {
      await stat(join(projectDir, preferredRel));
      return preferredRel;
    } catch { /* fall back to legacy <texStem>.pdf if present */ }
    const baseName = basename(mainFile);
    const texStem = baseName.slice(0, baseName.length - extname(baseName).length);
    const legacyRel = join(dirname(mainFile), texStem + ".pdf").replace(/^\.\//, "");
    if (legacyRel !== preferredRel) {
      try {
        await stat(join(projectDir, legacyRel));
        return legacyRel;
      } catch { /* prefer <projectName>.pdf as default display name */ }
    }
    return preferredRel;
  }

  async compileProject(
    projectId: string,
    opts?: { engine?: LatexEngine; mainFile?: string; author?: string },
    scope?: ProjectScope
  ): Promise<CompileResult> {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, true);
    const meta = await this.readProjectMeta(dir);
    const engine = opts?.engine || meta.engine || "pdflatex";
    const mainFile = opts?.mainFile || await this.detectMainFile(dir, meta);
    if (opts?.engine || opts?.mainFile) {
      await this.writeProjectMeta(dir, { ...meta, engine, mainFile });
    }
    const result = await compileLatexProject(dir, mainFile, engine, this.getTexBinPath(), undefined, meta.outputName);
    if (result.ok) {
      const snap = await createSnapshot(
        dir,
        `Auto-snapshot after compiling ${mainFile} (${result.page_count ?? "?"}p)`,
        opts?.author || "ai-reader"
      ).catch(() => null);
      if (snap?.snapshot) result.snapshot_hash = snap.snapshot.short_hash;
    }
    this.emitChange(id, result.pdf_path);
    return result;
  }

  async renderPdfPage(projectId: string, page: number, dpi = 150, scope?: ProjectScope) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, false);
    const meta = await this.readProjectMeta(dir);
    const mainFile = await this.detectMainFile(dir, meta);
    const pdfRel = await this.resolveCompiledPdf(dir, mainFile, meta);
    const pdfAbs = join(dir, pdfRel);
    try {
      await stat(pdfAbs);
    } catch {
      throw Error(`PDF_NOT_FOUND: Compiled PDF "${pdfRel}" not found. Run compile_project first.`);
    }
    const rendered = await renderPdfPageToPng(pdfAbs, page, dpi, this.getTexBinPath());
    return { project_id: id, pdf_path: pdfRel, ...rendered };
  }

  async forwardSync(projectId: string, texRelPath: string, line: number, col = 1) {
    const { dir } = await this.resolveProjectDir(projectId);
    const meta = await this.readProjectMeta(dir);
    const mainFile = await this.detectMainFile(dir, meta);
    const pdfRel = await this.resolveCompiledPdf(dir, mainFile, meta);
    return synctexForward(dir, pdfRel, texRelPath, line, col, this.getTexBinPath());
  }

  async inverseSync(projectId: string, page: number, x: number, y: number) {
    const { dir } = await this.resolveProjectDir(projectId);
    const meta = await this.readProjectMeta(dir);
    const mainFile = await this.detectMainFile(dir, meta);
    const pdfRel = await this.resolveCompiledPdf(dir, mainFile, meta);
    return synctexInverse(dir, pdfRel, page, x, y, this.getTexBinPath());
  }

  async listHistory(projectId: string, limit = 30, scope?: ProjectScope) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, false);
    const snapshots = await listSnapshots(dir, limit);
    return { project_id: id, snapshots };
  }

  async createManualSnapshot(projectId: string, message: string, author = "obsidian-user", scope?: ProjectScope) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, true);
    const res = await createSnapshot(dir, message, author);
    return { project_id: id, ...res };
  }

  async getDiff(projectId: string, hash: string, file?: string, scope?: ProjectScope) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, false);
    const diff = await getSnapshotDiff(dir, hash, file);
    return { project_id: id, hash, diff };
  }

  async restoreProjectSnapshot(projectId: string, hash: string, author = "obsidian-user", file?: string, scope?: ProjectScope) {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, true);
    const res = await restoreSnapshot(dir, hash, author, file);
    this.emitChange(id, file);
    return { project_id: id, ...res };
  }

  async createProject(
    projectId: string,
    opts?: { template?: string; author?: string },
    scope?: ProjectScope
  ): Promise<{
    created: boolean;
    already_exists: boolean;
    message?: string;
    project_id: string;
    name: string;
    template?: string;
    main_file: string;
    engine: LatexEngine;
    files: string[];
  }> {
    const id = this.normalizeProjectId(projectId);
    this.checkScope(id, scope, true);
    const rootReal = await realpath(this.vaultBase);
    const dir = id === "." ? rootReal : join(rootReal, id);

    // Ensure any existing ancestor does not escape the vault via symlink
    let cursor = dir;
    while (cursor !== rootReal && cursor.length > rootReal.length) {
      try {
        const realCursor = await realpath(cursor);
        if (realCursor !== rootReal && !realCursor.startsWith(rootReal + sep)) {
          throw Error("OUTSIDE_VAULT: Project path escapes vault root.");
        }
        break;
      } catch (err: any) {
        if (err?.message?.startsWith("OUTSIDE_VAULT:")) throw err;
        cursor = dirname(cursor);
      }
    }

    // Check if directory already exists and contains .tex files
    const existingStat = await stat(dir).catch(() => null);
    if (existingStat) {
      if (!existingStat.isDirectory()) {
        throw Error(`INVALID_PROJECT_ID: "${id}" already exists and is not a directory.`);
      }
      const existingFiles = await this.collectFiles(dir, id, "", 0);
      const hasTex = existingFiles.some(f => !f.is_dir && f.name.toLowerCase().endsWith(".tex"));
      if (hasTex) {
        const meta = await this.readProjectMeta(dir);
        const mainFile = await this.detectMainFile(dir, meta);
        return {
          created: false,
          already_exists: true,
          message: `Project "${id}" already contains .tex files; refusing to overwrite existing files.`,
          project_id: id,
          name: id === "." ? basename(rootReal) : basename(id),
          main_file: mainFile,
          engine: meta.engine || "pdflatex",
          files: existingFiles.filter(f => !f.is_dir).map(f => f.path),
        };
      }
    }

    const templateId = opts?.template?.trim();
    const author = opts?.author?.trim() || "AGY-MCP";

    if (templateId && templateId !== "empty") {
      const tmpl = getTemplateById(templateId);
      if (!tmpl) {
        throw Error(`UNKNOWN_TEMPLATE: "${templateId}". Use one of: empty, article-en, neurips, icml, cvpr, ieeetran, chinese-xelatex.`);
      }
      await mkdir(dir, { recursive: true });
      for (const [rel, content] of Object.entries(tmpl.files)) {
        const target = join(dir, rel);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
      }
      await this.writeProjectMeta(dir, { mainFile: tmpl.mainFile, engine: tmpl.engine });
      await createSnapshot(dir, `Initialize from template: ${tmpl.name}`, author).catch(() => {});
      this.emitChange(id);
      return {
        created: true,
        already_exists: false,
        project_id: id,
        name: id === "." ? basename(rootReal) : basename(id),
        template: tmpl.id,
        main_file: tmpl.mainFile,
        engine: tmpl.engine,
        files: Object.keys(tmpl.files),
      };
    }

    await mkdir(dir, { recursive: true });
    await ensureGitRepo(dir).catch(() => {});
    this.emitChange(id);
    return {
      created: true,
      already_exists: false,
      project_id: id,
      name: id === "." ? basename(rootReal) : basename(id),
      template: "empty",
      main_file: "main.tex",
      engine: "pdflatex",
      files: [],
    };
  }

  async createProjectFromTemplate(vaultRelFolder: string, templateId: string): Promise<LatexProject> {
    const tmpl = getTemplateById(templateId);
    if (!tmpl) throw Error(`UNKNOWN_TEMPLATE: "${templateId}"`);
    const id = this.normalizeProjectId(vaultRelFolder);
    const rootReal = await realpath(this.vaultBase);
    const dir = id === "." ? rootReal : join(rootReal, id);
    await mkdir(dir, { recursive: true });
    for (const [rel, content] of Object.entries(tmpl.files)) {
      const target = join(dir, rel);
      await mkdir(dirname(target), { recursive: true });
      // Auto-backup existing main.tex if overwriting
      try {
        const existing = await readFile(target, "utf8");
        if (existing) await writeFile(target + ".bak", existing, "utf8");
      } catch { /* no existing file */ }
      await writeFile(target, content, "utf8");
    }
    await this.writeProjectMeta(dir, { mainFile: tmpl.mainFile, engine: tmpl.engine });
    await createSnapshot(dir, `Initialize from template: ${tmpl.name}`, "obsidian-user").catch(() => {});
    this.emitChange(id);
    const list = await this.listProjects();
    return list.find(p => p.id === id) || {
      id,
      name: basename(id),
      main_file: tmpl.mainFile,
      engine: tmpl.engine,
      updated_at: new Date().toISOString(),
      has_agents_md: false,
      file_count: Object.keys(tmpl.files).length,
    };
  }

  async importZipProject(vaultRelFolder: string, zipBytes: ArrayBuffer | Buffer): Promise<LatexProject> {
    const id = this.normalizeProjectId(vaultRelFolder);
    const rootReal = await realpath(this.vaultBase);
    const dir = id === "." ? rootReal : join(rootReal, id);
    await mkdir(dir, { recursive: true });
    const zip = await JSZip.loadAsync(zipBytes);
    const entries = Object.values(zip.files).filter(f => !f.dir && !f.name.startsWith("__MACOSX/"));
    // Strip common single top-level directory if present
    const topDirs = new Set(entries.map(e => e.name.split("/")[0]).filter(Boolean));
    const stripPrefix = topDirs.size === 1 && entries.every(e => e.name.includes("/"))
      ? Array.from(topDirs)[0] + "/"
      : "";
    for (const entry of entries) {
      const rel = stripPrefix ? entry.name.slice(stripPrefix.length) : entry.name;
      if (!isSafeRel(rel)) continue;
      const abs = join(dir, rel);
      await mkdir(dirname(abs), { recursive: true });
      const data = await entry.async("uint8array");
      await writeFile(abs, Buffer.from(data));
    }
    await createSnapshot(dir, "Imported LaTeX project from .zip", "obsidian-user").catch(() => {});
    this.emitChange(id);
    const projects = await this.listProjects();
    const found = projects.find(p => p.id === id);
    if (found) return found;
    return {
      id,
      name: basename(id),
      main_file: await this.detectMainFile(dir),
      engine: "pdflatex",
      updated_at: new Date().toISOString(),
      has_agents_md: false,
      file_count: entries.length,
    };
  }

  async exportProjectZip(projectId: string): Promise<Uint8Array> {
    const { id, dir } = await this.resolveProjectDir(projectId);
    const files = await this.collectFiles(dir, id, "", 0);
    const zip = new JSZip();
    for (const f of files) {
      if (f.is_dir) continue;
      const data = await readFile(join(dir, f.path));
      zip.file(f.path, data);
    }
    return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  }

  async cleanAuxFiles(projectId: string, scope?: ProjectScope): Promise<{ project_id: string; removed: string[]; count: number }> {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, true);
    const removed = await cleanCompilerAuxFiles(dir);
    if (removed.length) this.emitChange(id);
    return { project_id: id, removed, count: removed.length };
  }

  async getProjectStats(projectId: string, scope?: ProjectScope): Promise<LatexProjectStats> {
    const { id, dir } = await this.resolveProjectDir(projectId, scope, false);
    const entries = await this.collectFiles(dir, id, "", 0);
    const files = entries.filter(f => !f.is_dir);
    const texEntries = files.filter(f => f.name.toLowerCase().endsWith(".tex"));

    let wordCount = 0;
    let sectionCount = 0;
    let figureCount = 0;
    const citationKeys = new Set<string>();

    const citeRe = /\\(?:[a-zA-Z]*cite[a-zA-Z]*)\*?(?:\[[^\]]*\])*\{([^}]+)\}/g;
    const figRe = /\\begin\{(?:figure\*?|wrapfigure)\}/g;

    for (const tf of texEntries) {
      const content = await readFile(join(dir, tf.path), "utf8").catch(() => "");
      if (!content) continue;
      wordCount += countLatexWords(content);
      sectionCount += parseLatexOutline(content).length;
      const stripped = content.replace(/(^|[^\\])%.*/gm, "$1");
      let cm: RegExpExecArray | null;
      citeRe.lastIndex = 0;
      while ((cm = citeRe.exec(stripped)) !== null) {
        for (const rawKey of cm[1].split(",")) {
          const key = rawKey.trim();
          if (key) citationKeys.add(key);
        }
      }
      const figs = stripped.match(figRe);
      if (figs) figureCount += figs.length;
    }

    return {
      project_id: id,
      tex_files: texEntries.length,
      total_files: files.length,
      word_count: wordCount,
      section_count: sectionCount,
      citation_count: citationKeys.size,
      figure_count: figureCount,
      active_locks: this.locks.list(id).length,
    };
  }

  async applyTemplateToProject(
    projectId: string,
    templateId: string,
    author = "obsidian-user",
    scope?: ProjectScope
  ): Promise<{
    project_id: string;
    template_id: string;
    template_name: string;
    main_file: string;
    engine: LatexEngine;
    backup_hash?: string;
    backed_up_files: string[];
    written_files: string[];
  }> {
    const tmpl = getTemplateById(templateId);
    if (!tmpl) throw Error(`UNKNOWN_TEMPLATE: "${templateId}"`);

    const { id, dir } = await this.resolveProjectDir(projectId, scope, true);
    const backup = await createSnapshot(
      dir,
      `Auto-backup before applying template: ${tmpl.name}`,
      author
    ).catch(() => null);

    const backedUpFiles: string[] = [];
    const writtenFiles: string[] = [];
    const styleExts = new Set([".sty", ".cls", ".bst"]);

    for (const [rel, content] of Object.entries(tmpl.files)) {
      const { abs } = await this.resolveFilePath(dir, rel, true);
      const isMainOrStyle =
        rel === "main.tex" ||
        rel === tmpl.mainFile ||
        styleExts.has(extname(rel).toLowerCase());

      let existingContent: string | null = null;
      try {
        existingContent = await readFile(abs, "utf8");
      } catch {
        existingContent = null;
      }

      if (existingContent !== null && !isMainOrStyle) {
        // Preserve existing user content files (e.g., references.bib, sections/*.tex)
        continue;
      }

      await mkdir(dirname(abs), { recursive: true });
      if (existingContent !== null && (rel === "main.tex" || rel === tmpl.mainFile)) {
        await writeFile(abs + ".bak", existingContent, "utf8");
        backedUpFiles.push(`${rel}.bak`);
      }
      await writeFile(abs, content, "utf8");
      writtenFiles.push(rel);
    }

    const prevMeta = await this.readProjectMeta(dir);
    await this.writeProjectMeta(dir, {
      ...prevMeta,
      mainFile: tmpl.mainFile,
      engine: tmpl.engine,
    });

    await createSnapshot(dir, `Apply template: ${tmpl.name}`, author).catch(() => {});
    this.emitChange(id, tmpl.mainFile);

    return {
      project_id: id,
      template_id: tmpl.id,
      template_name: tmpl.name,
      main_file: tmpl.mainFile,
      engine: tmpl.engine,
      backup_hash: backup?.created ? backup.snapshot?.short_hash : undefined,
      backed_up_files: backedUpFiles,
      written_files: writtenFiles,
    };
  }
}
