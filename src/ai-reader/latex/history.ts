import { execFile } from "child_process";
import { access, writeFile } from "fs/promises";
import { join } from "path";
import { promisify } from "util";
import type { GitSnapshot } from "./types";

const execFileAsync = promisify(execFile);

const TEX_GITIGNORE = `# LaTeX build artifacts
*.aux
*.bbl
*.blg
*.fdb_latexmk
*.fls
*.log
*.out
*.synctex.gz
*.toc
*.lof
*.lot
*.nav
*.snm
*.vrb
*.bcf
*.run.xml
*.fmt
_minted-*/
.DS_Store
`;

async function runGit(cwd: string, args: string[], timeout = 15000): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync("git", args, {
      cwd,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (err: any) {
    const detail = (err?.stderr || err?.stdout || err?.message || "git command failed").toString().trim();
    throw Error(`GIT_ERROR: ${detail}`);
  }
}

export async function ensureGitRepo(projectDir: string): Promise<boolean> {
  try {
    await access(join(projectDir, ".git"));
    return false;
  } catch {
    await runGit(projectDir, ["init"]);
    const ignorePath = join(projectDir, ".gitignore");
    try {
      await access(ignorePath);
    } catch {
      await writeFile(ignorePath, TEX_GITIGNORE, "utf8");
    }
    await runGit(projectDir, ["add", "-A"]);
    try {
      await runGit(projectDir, [
        "-c", "user.name=AI-Reader LaTeX",
        "-c", "user.email=latex@ai-reader.local",
        "commit", "-m", "Initial LaTeX project snapshot", "--allow-empty",
      ]);
    } catch {
      // ignore if nothing to commit
    }
    return true;
  }
}

export type HistoryFilter = "all" | "manual";

const AUTO_SNAPSHOT_RE = /^(auto-snapshot|auto-backup|auto:)/i;

/**
 * Returns true if a snapshot was generated automatically (e.g. after compile or pre-restore backup),
 * as opposed to a user/agent-labeled manual snapshot.
 */
export function isAutoSnapshot(snap: Pick<GitSnapshot, "message"> | string): boolean {
  const msg = (typeof snap === "string" ? snap : snap.message || "").trim();
  return AUTO_SNAPSHOT_RE.test(msg);
}

export async function listSnapshots(
  projectDir: string,
  limit = 30,
  filter: HistoryFilter = "all"
): Promise<GitSnapshot[]> {
  await ensureGitRepo(projectDir);
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit || 30)));
  const fetchLimit = filter === "manual" ? Math.min(500, safeLimit * 5) : safeLimit;
  const sep = "\x1f";
  const recSep = "\x1e";
  const { stdout } = await runGit(projectDir, [
    "log",
    `-${fetchLimit}`,
    `--format=%H${sep}%h${sep}%an${sep}%aI${sep}%s${recSep}`,
    "--name-only",
  ]);
  const snapshots: GitSnapshot[] = [];
  const chunks = stdout.split(recSep);
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (!chunk.trim()) continue;
    // The header is at the end of chunk[i] and file names are at the start of chunk[i+1]
    const lines = chunk.split(/\r?\n/);
    const headerLine = lines.find(l => l.includes(sep));
    if (!headerLine) continue;
    const [hash, short_hash, author, date, message] = headerLine.split(sep);
    if (!hash) continue;
    const nextChunk = chunks[i + 1] || "";
    const fileLines = nextChunk
      .split(/\r?\n/)
      .filter(l => l.trim() && !l.includes(sep));
    const snap: GitSnapshot = {
      hash: hash.trim(),
      short_hash: (short_hash || hash.slice(0, 7)).trim(),
      author: (author || "unknown").trim(),
      date: (date || "").trim(),
      message: (message || "").trim(),
      ...(fileLines.length ? { files: fileLines } : {}),
    };
    if (filter === "manual" && isAutoSnapshot(snap)) continue;
    snapshots.push(snap);
    if (snapshots.length >= safeLimit) break;
  }
  return snapshots;
}

export async function createSnapshot(
  projectDir: string,
  message: string,
  author = "obsidian-user"
): Promise<{ created: boolean; snapshot?: GitSnapshot; reason?: string }> {
  await ensureGitRepo(projectDir);
  await runGit(projectDir, ["add", "-A"]);
  const { stdout: status } = await runGit(projectDir, ["status", "--porcelain"]);
  if (!status.trim()) {
    const latest = await listSnapshots(projectDir, 1);
    return { created: false, snapshot: latest[0], reason: "No changes since last snapshot" };
  }
  const safeAuthor = author.replace(/[\r\n<>]/g, "").trim() || "obsidian-user";
  const safeMsg = (message || "Manual snapshot").replace(/[\r\n]+/g, " ").trim();
  await runGit(projectDir, [
    "-c", `user.name=${safeAuthor}`,
    "-c", `user.email=${safeAuthor.replace(/\s+/g, ".").toLowerCase()}@ai-reader.local`,
    "commit", "-m", safeMsg,
  ]);
  const latest = await listSnapshots(projectDir, 1);
  return { created: true, snapshot: latest[0] };
}

export async function getSnapshotDiff(projectDir: string, hash: string, file?: string): Promise<string> {
  if (!/^[a-f0-9]{4,40}$/i.test(hash)) throw Error("INVALID_HASH: Snapshot hash must be hexadecimal.");
  await ensureGitRepo(projectDir);
  const args = ["show", "--stat", "--patch", hash];
  if (file) args.push("--", file);
  const { stdout } = await runGit(projectDir, args);
  return stdout.length > 100000 ? stdout.slice(0, 100000) + "\n... [diff truncated]" : stdout;
}

export async function restoreSnapshot(
  projectDir: string,
  hash: string,
  author = "obsidian-user",
  file?: string
): Promise<{ ok: boolean; backup_hash?: string; restored_hash: string; file?: string }> {
  if (!/^[a-f0-9]{4,40}$/i.test(hash)) throw Error("INVALID_HASH: Snapshot hash must be hexadecimal.");
  await ensureGitRepo(projectDir);
  // Auto-backup uncommitted edits before restoring
  const backup = await createSnapshot(
    projectDir,
    `Auto-backup before restoring ${file ? file + " to " : ""}${hash.slice(0, 7)}`,
    author
  );
  if (file) {
    await runGit(projectDir, ["checkout", hash, "--", file]);
  } else {
    // Restore working tree from target commit without rewriting history
    await runGit(projectDir, ["checkout", hash, "--", "."]);
  }
  await createSnapshot(
    projectDir,
    file ? `Restore ${file} to ${hash.slice(0, 7)}` : `Restore project to ${hash.slice(0, 7)}`,
    author
  );
  return {
    ok: true,
    backup_hash: backup.created ? backup.snapshot?.short_hash : undefined,
    restored_hash: hash,
    ...(file ? { file } : {}),
  };
}
