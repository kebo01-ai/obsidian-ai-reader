import type { FileLockInfo } from "./types";

interface LockEntry {
  projectId: string;
  path: string;
  author: string;
  intent?: string;
  acquiredAt: number;
  expiresAt: number;
}

const DEFAULT_TTL_SECONDS = 600;
const MIN_TTL_SECONDS = 30;
const MAX_TTL_SECONDS = 3600;

export class LatexLockManager {
  private locks = new Map<string, LockEntry>();
  private listeners = new Set<() => void>();

  private key(projectId: string, relPath: string) {
    return `${projectId}\0${relPath}`;
  }

  private prune(now = Date.now()) {
    let changed = false;
    for (const [k, entry] of this.locks) {
      if (entry.expiresAt <= now) {
        this.locks.delete(k);
        changed = true;
      }
    }
    if (changed) this.notify();
  }

  private toInfo(entry: LockEntry, now = Date.now()): FileLockInfo {
    return {
      project_id: entry.projectId,
      path: entry.path,
      author: entry.author,
      ...(entry.intent ? { intent: entry.intent } : {}),
      acquired_at: new Date(entry.acquiredAt).toISOString(),
      expires_at: new Date(entry.expiresAt).toISOString(),
      remaining_seconds: Math.max(0, Math.ceil((entry.expiresAt - now) / 1000)),
    };
  }

  watch(fn: () => void) {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private notify() {
    for (const fn of this.listeners) {
      try { fn(); } catch { /* ignore listener errors */ }
    }
  }

  get(projectId: string, relPath: string): FileLockInfo | undefined {
    const now = Date.now();
    this.prune(now);
    const entry = this.locks.get(this.key(projectId, relPath));
    return entry ? this.toInfo(entry, now) : undefined;
  }

  list(projectId?: string): FileLockInfo[] {
    const now = Date.now();
    this.prune(now);
    const out: FileLockInfo[] = [];
    for (const entry of this.locks.values()) {
      if (!projectId || entry.projectId === projectId) {
        out.push(this.toInfo(entry, now));
      }
    }
    return out;
  }

  acquire(
    projectId: string,
    relPath: string,
    author: string,
    intent?: string,
    ttlSeconds = DEFAULT_TTL_SECONDS
  ): { ok: true; lock: FileLockInfo; renewed: boolean } | { ok: false; holder: FileLockInfo } {
    const now = Date.now();
    this.prune(now);
    const k = this.key(projectId, relPath);
    const existing = this.locks.get(k);
    if (existing && existing.author !== author) {
      return { ok: false, holder: this.toInfo(existing, now) };
    }
    const clampedTtl = Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.floor(ttlSeconds || DEFAULT_TTL_SECONDS)));
    const entry: LockEntry = {
      projectId,
      path: relPath,
      author,
      intent: intent || existing?.intent,
      acquiredAt: existing ? existing.acquiredAt : now,
      expiresAt: now + clampedTtl * 1000,
    };
    this.locks.set(k, entry);
    this.notify();
    return { ok: true, lock: this.toInfo(entry, now), renewed: Boolean(existing) };
  }

  /**
   * Enforce per-file write lock before edit_file / write_file.
   * Rejects if held by a different author.
   * If `requireLock` is true, also rejects if no lock is held by `author`.
   */
  checkWrite(projectId: string, relPath: string, author: string, requireLock = false): FileLockInfo | undefined {
    const now = Date.now();
    this.prune(now);
    const existing = this.locks.get(this.key(projectId, relPath));
    if (existing && existing.author !== author) {
      const info = this.toInfo(existing, now);
      throw Error(
        `FILE_LOCKED: "${relPath}" is currently locked by "${info.author}" (${info.remaining_seconds}s remaining${info.intent ? `, intent: ${info.intent}` : ""}). Wait or coordinate before editing.`
      );
    }
    if (requireLock && !existing) {
      throw Error(
        `LOCK_REQUIRED: Call sync_before_edit on "${relPath}" to acquire a write lock and latest version_hash before editing.`
      );
    }
    return existing ? this.toInfo(existing, now) : undefined;
  }

  release(projectId: string, author: string, relPath?: string, force = false): string[] {
    const now = Date.now();
    this.prune(now);
    const released: string[] = [];
    if (relPath) {
      const k = this.key(projectId, relPath);
      const existing = this.locks.get(k);
      if (existing) {
        if (!force && existing.author !== author) {
          throw Error(`LOCK_OWNED_BY_OTHER: "${relPath}" is locked by "${existing.author}". Pass force=true to override.`);
        }
        this.locks.delete(k);
        released.push(relPath);
      }
    } else {
      for (const [k, entry] of this.locks) {
        if (entry.projectId === projectId && (force || entry.author === author)) {
          this.locks.delete(k);
          released.push(entry.path);
        }
      }
    }
    if (released.length) this.notify();
    return released;
  }
}
