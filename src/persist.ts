import { App } from "obsidian";
import { Block } from "./types";

const BLOCK_FORMAT_VERSION = 2;

export class Persist {
  constructor(private app: App, private pluginId: string, private legacyPluginId?: string) {}

  private blockWrites = new Map<string, Promise<void>>();

  private dir(): string { return this.app.vault.configDir + "/plugins/" + this.pluginId + "/cache"; }
  private legacyDir(): string | null { return this.legacyPluginId ? this.app.vault.configDir + "/plugins/" + this.legacyPluginId + "/cache" : null; }
  private blockPath(path: string): string { return this.dir() + "/" + legacyCacheKey(path) + "-blocks.json"; }
  private legacyBlockPath(path: string): string | null { const dir = this.legacyDir(); return dir ? dir + "/" + legacyCacheKey(path) + "-blocks.json" : null; }

  private async ensureDir() {
    const a = this.app.vault.adapter;
    if (!(await a.exists(this.dir()))) { try { await a.mkdir(this.dir()); } catch (e) {} }
  }

  async loadBlocks(path: string, mtime: number, size?: number): Promise<Block[] | null> {
    try {
      await this.blockWrites.get(path);
      const current = this.blockPath(path);
      const legacy = this.legacyBlockPath(path);
      const p = (await this.app.vault.adapter.exists(current)) ? current : (legacy && await this.app.vault.adapter.exists(legacy) ? legacy : null);
      if (!p) return null;
      const obj = JSON.parse(await this.app.vault.adapter.read(p));
      if (obj.version !== BLOCK_FORMAT_VERSION || obj.mtime !== mtime || (size !== undefined && obj.size !== undefined && size !== obj.size)) return null;
      return Array.isArray(obj.blocks) ? obj.blocks : null;
    } catch (e) { return null; }
  }
  async saveBlocks(path: string, mtime: number, blocks: Block[], size?: number): Promise<void> {
    const previous = this.blockWrites.get(path) ?? Promise.resolve();
    const write = previous.then(async () => {
      await this.ensureDir();
      await this.app.vault.adapter.write(this.blockPath(path), JSON.stringify({version: BLOCK_FORMAT_VERSION, mtime, size, blocks}));
    }).catch(() => { /* The source remains authoritative if the optional cache cannot be written. */ });
    this.blockWrites.set(path, write);
    await write;
    if (this.blockWrites.get(path) === write) this.blockWrites.delete(path);
  }
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function legacyCacheKey(path: string): string {
  return path.replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 120) + "_" + hash(path);
}
