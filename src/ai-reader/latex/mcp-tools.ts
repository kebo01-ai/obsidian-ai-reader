import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isAutoSnapshot, listSnapshots } from "./history";
import type { LatexProjectManager, ProjectScope } from "./projects";

export interface LatexMcpDefaults {
  project?: string;
  author?: string;
}

type ResultWrapper = (
  tool: string,
  work: Promise<object>,
  onRead?: () => void
) => Promise<{
  isError?: boolean;
  structuredContent?: { code: string; message: string };
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
}>;

const readAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const writeAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const destructiveAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

export function buildLatexInstructions(defaults: LatexMcpDefaults, writable: boolean): string {
  const parts: string[] = [
    `LaTeX Studio (LeafRS-compatible) MCP tools enabled${defaults.project ? ` (default project_id: '${defaults.project}')` : ""}${defaults.author ? ` (default author: '${defaults.author}')` : ""}.`,
  ];
  if (writable) {
    parts.push(
      "CRITICAL WORKFLOW (Lock -> Sync -> Write -> Release): ALWAYS call sync_before_edit BEFORE modifying any .tex or project file! It acquires a per-file write lock (10-min TTL), returns the latest SHA-256 version_hash, recent Git snapshots, and auto-loads AGENTS.md. Then call edit_file / write_file (which enforce lock ownership & stale-overwrite conflict checks), call release_lock when finished, and call compile_project + render_pdf_page to verify PDF layout."
    );
  } else {
    parts.push("LaTeX projects are currently read-only. Configure a writable folder in AI-Reader MCP settings to enable edits and compilation.");
  }
  return parts.join(" ");
}

export function registerLatexMcpTools(
  mcp: McpServer,
  latex: LatexProjectManager,
  scope: ProjectScope,
  defaults: LatexMcpDefaults,
  wrapResult: ResultWrapper,
  onRead: () => void
) {
  const resolveProject = (provided?: string) => {
    const id = provided?.trim() || defaults.project?.trim();
    if (!id) throw Error("PROJECT_REQUIRED: Provide project_id (or connect with ?project=<folder>). Call list_projects to discover available LaTeX projects.");
    return id;
  };
  const resolveAuthor = (provided?: string) => provided?.trim() || defaults.author?.trim() || "AGY-MCP";

  const projectIdSchema = z.string().trim().min(1).max(1024).optional().describe(
    defaults.project
      ? `Vault-relative LaTeX project folder (optional; defaults to '${defaults.project}')`
      : "Vault-relative LaTeX project folder from list_projects (e.g. 'Papers/VeriForge')"
  );
  const authorSchema = z.string().trim().min(1).max(128).optional().describe(
    `Agent or collaborator name (default '${defaults.author || "AGY-MCP"}')`
  );

  // ---- Read-only tools (9) ----
  mcp.registerTool(
    "list_projects",
    {
      description: "List all LaTeX projects in the shared Obsidian vault with their id (folder path), name, main_file, engine, and updated_at timestamp.",
      annotations: readAnnotations,
      inputSchema: {},
    },
    () => wrapResult("list_projects", latex.listProjects(scope).then(projects => ({ projects })))
  );

  mcp.registerTool(
    "list_files",
    {
      description: "List all files and directories recursively inside a LaTeX project, surfacing active write locks and project AGENTS.md rules if present.",
      annotations: readAnnotations,
      inputSchema: { project_id: projectIdSchema },
    },
    a => wrapResult("list_files", latex.listFiles(resolveProject(a.project_id), scope))
  );

  mcp.registerTool(
    "read_agents_md",
    {
      description: "Read the project's AGENTS.md collaboration rules (checks AGENTS.md, then agents.md / CLAUDE.md). Returns exists, path, version, and full content.",
      annotations: readAnnotations,
      inputSchema: { project_id: projectIdSchema },
    },
    a => wrapResult("read_agents_md", latex.readAgentsMd(resolveProject(a.project_id), scope), onRead)
  );

  mcp.registerTool(
    "read_file",
    {
      description: "Read a UTF-8 text file from a LaTeX project. Returns line-numbered text with total line count and SHA-256 version_hash (default lines 1..400, max 800 lines per call).",
      annotations: readAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        path: z.string().min(1).max(1024).describe("Project-relative file path (e.g. main.tex or sections/01_intro.tex)"),
        start_line: z.number().int().min(1).optional().describe("1-indexed start line (default 1)"),
        end_line: z.number().int().min(1).optional().describe("1-indexed end line inclusive (default start_line + 399, max 800 lines)"),
      },
    },
    a => wrapResult("read_file", latex.readFile(resolveProject(a.project_id), a.path, a.start_line, a.end_line, scope), onRead)
  );

  mcp.registerTool(
    "search_files",
    {
      description: "Case-insensitive regex or substring search across project LaTeX/text files (.tex, .bib, .sty, .cls, .md, .py).",
      annotations: readAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        query: z.string().min(1).max(512).describe("Search pattern (regex or literal substring)"),
        path: z.string().trim().min(1).max(1024).optional().describe("Optional file or subdirectory path to restrict search"),
        max_results: z.number().int().min(1).max(200).optional().describe("Maximum matching lines to return (default 50)"),
      },
    },
    a => wrapResult("search_files", latex.searchFiles(resolveProject(a.project_id), a.query, a.path, a.max_results, scope))
  );

  mcp.registerTool(
    "render_pdf_page",
    {
      description: "Render a 1-indexed page of the project's compiled PDF as a PNG image for visual layout inspection.",
      annotations: readAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        page: z.number().int().min(1).describe("1-indexed PDF page number"),
        dpi: z.number().int().min(72).max(150).optional().describe("Render resolution in DPI (72–150, default 120)"),
      },
    },
    async a => {
      try {
        const res = await latex.renderPdfPage(resolveProject(a.project_id), a.page, a.dpi, scope);
        onRead();
        return {
          content: [
            { type: "image" as const, data: res.base64, mimeType: res.mimeType },
            {
              type: "text" as const,
              text: JSON.stringify({ project_id: res.project_id, pdf_path: res.pdf_path, page: res.page, dpi: res.dpi }),
            },
          ],
        };
      } catch (e: any) {
        return wrapResult("render_pdf_page", Promise.reject(e));
      }
    }
  );

  mcp.registerTool(
    "list_history",
    {
      description: "List Git version history snapshots for a LaTeX project (auto-initializes repo if needed). Supports filtering to manual/labeled snapshots only.",
      annotations: readAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        limit: z.number().int().min(1).max(100).optional().describe("Maximum snapshots to return (default 30)"),
        filter: z.enum(["all", "manual"]).optional().describe("Filter snapshots: 'all' (default) or 'manual' (exclude auto-snapshots and auto-backups)"),
      },
    },
    a => wrapResult(
      "list_history",
      (async () => {
        const filter = a.filter ?? "all";
        const { id, dir } = await latex.resolveProjectDir(resolveProject(a.project_id), scope, false);
        const snapshots = await listSnapshots(dir, a.limit ?? 30, filter);
        return {
          project_id: id,
          filter,
          snapshots: snapshots.map(s => ({ ...s, is_auto: isAutoSnapshot(s) })),
        };
      })()
    )
  );

  mcp.registerTool(
    "list_locks",
    {
      description: "List active per-file write locks in a LaTeX project (read-only; does not acquire or mutate locks).",
      annotations: readAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
      },
    },
    a => wrapResult(
      "list_locks",
      (async () => {
        const { id } = await latex.resolveProjectDir(resolveProject(a.project_id), scope, false);
        const locks = latex.locks.list(id);
        return { project_id: id, count: locks.length, locks };
      })()
    )
  );

  mcp.registerTool(
    "get_project_stats",
    {
      description: "Get lightweight statistics for a LaTeX project: file counts by type, total bytes, approximate .tex line/word counts, active lock count, and AGENTS.md presence.",
      annotations: readAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
      },
    },
    a => wrapResult(
      "get_project_stats",
      (async () => {
        const listing = await latex.listFiles(resolveProject(a.project_id), scope);
        const files = listing.files.filter(f => !f.is_dir);
        const texFiles = files.filter(f => f.path.toLowerCase().endsWith(".tex"));
        const bibFiles = files.filter(f => f.path.toLowerCase().endsWith(".bib"));
        const assetFiles = files.filter(f => /\.(png|jpe?g|pdf|svg|eps|webp)$/i.test(f.path));
        const totalBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);

        let texLines = 0;
        let approxWords = 0;
        const sampledTex = texFiles.slice(0, 30);
        for (const tf of sampledTex) {
          try {
            const { content } = await latex.readRawText(listing.project_id, tf.path, scope);
            const lines = content.split(/\r?\n/);
            texLines += lines.length;
            const stripped = lines
              .map(l => l.replace(/(^|[^\\])%.*/, "$1"))
              .join(" ")
              .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, " ");
            const words = stripped.match(/[A-Za-z0-9]+|[\u4e00-\u9fff]/g);
            if (words) approxWords += words.length;
          } catch {
            // skip unreadable files
          }
        }

        return {
          project_id: listing.project_id,
          file_count: files.length,
          tex_file_count: texFiles.length,
          bib_file_count: bibFiles.length,
          asset_file_count: assetFiles.length,
          total_bytes: totalBytes,
          tex_lines: texLines,
          approx_words: approxWords,
          sampled_tex_files: sampledTex.length,
          active_locks_count: listing.active_locks.length,
          has_agents_md: Boolean(listing.agents_md),
        };
      })(),
      onRead
    )
  );

  // ---- Write & compile tools (9, only when writeFolder is configured) ----
  if (!scope.writeFolder) return;

  mcp.registerTool(
    "create_project",
    {
      description:
        "Create a new LaTeX project folder inside the writable MCP scope, optionally initialized from a built-in template (article-en, neurips, icml, cvpr, ieeetran, chinese-xelatex) or as an empty Git-initialized directory ready for write_file. Refuses to overwrite existing .tex files.",
      annotations: writeAnnotations,
      inputSchema: {
        project_id: z.string().trim().min(1).max(1024).describe(
          "Vault-relative folder path for the new LaTeX project (e.g. 'Papers/MyPaper'), must be inside the writable folder"
        ),
        template: z.enum(["empty", "article-en", "neurips", "icml", "cvpr", "ieeetran", "chinese-xelatex"]).optional().describe(
          "Optional template ID to initialize the project with (default 'empty' creates an empty Git-initialized folder)"
        ),
        author: authorSchema,
      },
    },
    a => wrapResult(
      "create_project",
      latex.createProject(a.project_id, { template: a.template, author: resolveAuthor(a.author) }, scope)
    )
  );

  mcp.registerTool(
    "init_agents_md",
    {
      description: "Create or initialize the project's AGENTS.md rules file. Refuses to overwrite an existing AGENTS.md unless overwrite=true.",
      annotations: writeAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        author: authorSchema,
        content: z.string().max(60000).optional().describe("Custom AGENTS.md Markdown content (uses starter template if omitted)"),
        overwrite: z.boolean().optional().describe("Allow overwriting an existing AGENTS.md (default false)"),
        reason: z.string().max(500).optional().describe("Optional short reason for creating/updating AGENTS.md"),
      },
    },
    a => wrapResult("init_agents_md", latex.initAgentsMd(resolveProject(a.project_id), resolveAuthor(a.author), a.content, a.overwrite, a.reason, scope))
  );

  mcp.registerTool(
    "sync_before_edit",
    {
      description: "REQUIRED before editing any file: acquires/renews a per-file lease write lock (10-min TTL, rejecting if another agent holds it), returns the latest SHA-256 version_hash + file content (or range hint if >250 lines) + active locks + recent 3 Git snapshots + auto-loaded project AGENTS.md rules.",
      annotations: writeAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        path: z.string().min(1).max(1024).describe("Project-relative file path to lock and sync"),
        author: authorSchema,
        intent: z.string().max(500).optional().describe("Short description of planned edits"),
        ttl_seconds: z.number().int().min(30).max(3600).optional().describe("Lock lease duration in seconds (default 600)"),
      },
    },
    a => wrapResult("sync_before_edit", latex.syncBeforeEdit(resolveProject(a.project_id), a.path, resolveAuthor(a.author), a.intent, a.ttl_seconds, scope))
  );

  mcp.registerTool(
    "release_lock",
    {
      description: "Release per-file write lock(s) held by this author (or force-unlock if force=true) after finishing edits.",
      annotations: writeAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        path: z.string().trim().min(1).max(1024).optional().describe("Specific file path to unlock (omit to release all locks held by author in this project)"),
        author: authorSchema,
        force: z.boolean().optional().describe("Force release even if owned by another author (default false)"),
      },
    },
    a => wrapResult("release_lock", latex.releaseLock(resolveProject(a.project_id), resolveAuthor(a.author), a.path, a.force, scope))
  );

  mcp.registerTool(
    "edit_file",
    {
      description: "Replace an exact string in a project text file. Enforces per-file write lock and optimistic SHA-256 conflict protection (call sync_before_edit first!).",
      annotations: writeAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        path: z.string().min(1).max(1024).describe("Project-relative file path"),
        old_str: z.string().min(1).max(100000).describe("Exact existing text to replace"),
        new_str: z.string().max(100000).describe("Replacement text"),
        expected_hash: z.string().regex(/^[a-f0-9]{64}$/).optional().describe("SHA-256 version_hash from sync_before_edit"),
        replace_all: z.boolean().optional().describe("Replace all occurrences (default false)"),
        author: authorSchema,
        intent: z.string().max(500).optional().describe("Short summary of this edit"),
      },
    },
    a => wrapResult(
      "edit_file",
      latex.editFile(resolveProject(a.project_id), a.path, a.old_str, a.new_str, resolveAuthor(a.author), a.expected_hash, a.replace_all, a.intent, scope, true)
    )
  );

  mcp.registerTool(
    "write_file",
    {
      description: "Create or overwrite a text file (via content) or binary asset such as a PNG/PDF figure (via base64_content). Enforces per-file write lock and optimistic SHA-256 conflict protection.",
      annotations: writeAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        path: z.string().min(1).max(1024).describe("Project-relative target path (e.g. figures/plot.png or sections/intro.tex)"),
        content: z.string().max(500_000).optional().describe("UTF-8 text file contents (mutually exclusive with base64_content)"),
        base64_content: z.string().max(7_500_000).optional().describe("Base64-encoded binary contents for images/PDFs (mutually exclusive with content)"),
        expected_hash: z.string().regex(/^[a-f0-9]{64}$/).optional().describe("Optional SHA-256 version_hash from sync_before_edit"),
        author: authorSchema,
        intent: z.string().max(500).optional().describe("Optional short description of this write"),
      },
    },
    a => wrapResult(
      "write_file",
      latex.writeFile(resolveProject(a.project_id), a.path, { content: a.content, base64_content: a.base64_content }, resolveAuthor(a.author), a.expected_hash, a.intent, scope, true)
    )
  );

  mcp.registerTool(
    "compile_project",
    {
      description: "Compile the LaTeX project with the local TeX toolchain, create an auto-snapshot on success, and return structured diagnostics & page count.",
      annotations: writeAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        engine: z.enum(["pdflatex", "xelatex", "lualatex", "tectonic"]).optional().describe("Optional TeX engine override"),
        main_file: z.string().trim().min(1).max(256).optional().describe("Optional main .tex file to switch to before compiling"),
      },
    },
    a => wrapResult(
      "compile_project",
      latex.compileProject(resolveProject(a.project_id), { engine: a.engine, mainFile: a.main_file, author: defaults.author }, scope)
    )
  );

  mcp.registerTool(
    "create_snapshot",
    {
      description: "Create a named manual Git snapshot (label) of the current project state. Recommended before major edits.",
      annotations: writeAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        message: z.string().min(1).max(500).describe("Snapshot label / commit message"),
        author: authorSchema,
      },
    },
    a => wrapResult("create_snapshot", latex.createManualSnapshot(resolveProject(a.project_id), a.message, resolveAuthor(a.author), scope))
  );

  mcp.registerTool(
    "restore_snapshot",
    {
      description: "Restore a single file or the entire project to a previous Git snapshot (auto-backs up uncommitted edits first).",
      annotations: destructiveAnnotations,
      inputSchema: {
        project_id: projectIdSchema,
        hash: z.string().regex(/^[a-f0-9]{4,40}$/i).describe("Git commit hash from list_history"),
        file: z.string().trim().min(1).max(1024).optional().describe("Optional single file path to restore (omit to restore entire project)"),
        author: authorSchema,
      },
    },
    a => wrapResult("restore_snapshot", latex.restoreProjectSnapshot(resolveProject(a.project_id), a.hash, resolveAuthor(a.author), a.file, scope))
  );
}
