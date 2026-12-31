export type LatexEngine = "pdflatex" | "xelatex" | "lualatex" | "tectonic";

export interface LatexProjectMeta {
  mainFile?: string;
  engine?: LatexEngine;
  autoCompile?: boolean;
  outputName?: string;
}

export interface LatexProject {
  id: string; // Vault-relative folder path (e.g. "Papers/VeriForge") or "." for vault root
  name: string;
  main_file: string;
  pdf_file?: string; // Project-relative compiled PDF path (defaults to "<name>.pdf")
  engine: LatexEngine;
  updated_at: string;
  has_agents_md: boolean;
  file_count: number;
}

export interface LatexFileEntry {
  path: string; // Project-relative POSIX path
  name: string;
  is_dir: boolean;
  size: number;
  mtime: string;
  lock?: FileLockInfo;
}

export interface FileLockInfo {
  project_id: string;
  path: string;
  author: string;
  intent?: string;
  acquired_at: string;
  expires_at: string;
  remaining_seconds: number;
}

export interface OutlineItem {
  level: number; // 0=part, 1=chapter, 2=section, 3=subsection, 4=subsubsection, 5=paragraph
  command: string;
  title: string;
  line: number; // 1-based
}

export interface CompileDiagnostic {
  severity: "error" | "warning" | "overfull";
  file?: string;
  line?: number;
  message: string;
}

export interface CompileResult {
  ok: boolean;
  engine: LatexEngine;
  main_file: string;
  pdf_path?: string; // Project-relative PDF path
  page_count?: number;
  duration_ms: number;
  diagnostics: CompileDiagnostic[];
  log_excerpt: string;
  snapshot_hash?: string;
  error?: string;
}

export interface GitSnapshot {
  hash: string;
  short_hash: string;
  author: string;
  date: string;
  message: string;
  files?: string[];
}

export interface LatexTemplate {
  id: string;
  name: string;
  description: string;
  engine: LatexEngine;
  mainFile: string;
  files: Record<string, string>;
}

export interface LatexSettings {
  texBinPath: string;
  defaultEngine: LatexEngine;
  autoCompile: boolean;
  autoCompileDelayMs: number;
  defaultAuthor: string;
}

export const DEFAULT_LATEX_SETTINGS: LatexSettings = {
  texBinPath: "",
  defaultEngine: "pdflatex",
  autoCompile: false,
  autoCompileDelayMs: 700,
  defaultAuthor: "obsidian-user",
};

export interface SyncTeXForwardResult {
  ok: boolean;
  page?: number;
  x?: number;
  y?: number;
  h?: number;
  v?: number;
  error?: string;
}

export interface SyncTeXInverseResult {
  ok: boolean;
  file?: string;
  line?: number;
  column?: number;
  error?: string;
}
