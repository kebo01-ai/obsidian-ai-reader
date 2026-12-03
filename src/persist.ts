/* Per-file persistence: chat history + parsed-block cache, stored as JSON under
 * the plugin's cache dir. Ported from loadChat/saveChat/loadCache/saveCache. */
import { App } from "obsidian";
import { Block, ChatMessage } from "./types";

export class Persist {
  constructor(private app: App, private pluginId: string, private legacyPluginId?: string) {}

  private chatWrites = new Map<string, Promise<void>>();

  private blockWrites = new Map<string, Promise<void>>();

  private dir(): string { return this.app.vault.configDir + "/plugins/" + this.pluginId + "/cache"; }
  private legacyDir(): string | null { return this.legacyPluginId ? this.app.vault.configDir + "/plugins/" + this.legacyPluginId + "/cache" : null; }
  private key(path: string): string { return path.replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 120) + "_" + hash(path); }
  private chatPath(path: string): string { return this.dir() + "/" + this.key(path) + "-chat.json"; }
  private legacyChatPath(path: string): string | null { const dir = this.legacyDir(); return dir ? dir + "/" + this.key(path) + "-chat.json" : null; }
  private blockPath(path: string): string { return this.dir() + "/" + this.key(path) + "-blocks.json"; }
  private legacyBlockPath(path: string): string | null { const dir = this.legacyDir(); return dir ? dir + "/" + this.key(path) + "-blocks.json" : null; }

  private async ensureDir() {
    const a = this.app.vault.adapter;
    if (!(await a.exists(this.dir()))) { try { await a.mkdir(this.dir()); } catch (e) {} }
  }

  async loadChat(path: string): Promise<ChatMessage[] | null> {
    try {
      const current = this.chatPath(path);
      const legacy = this.legacyChatPath(path);
      const p = (await this.app.vault.adapter.exists(current)) ? current : (legacy && await this.app.vault.adapter.exists(legacy) ? legacy : null);
      if (!p) return null;
      const obj = JSON.parse(await this.app.vault.adapter.read(p));
      return Array.isArray(obj.messages) ? obj.messages : null;
    } catch (e) { return null; }
  }
  async saveChat(path: string, hist: ChatMessage[]): Promise<void> {
    const data = JSON.stringify({version: 1, date: new Date().toISOString(), messages: hist});
    const previous = this.chatWrites.get(path) ?? Promise.resolve();
    const write = previous.then(async () => {
      await this.ensureDir();
      await this.app.vault.adapter.write(this.chatPath(path), data);
    }).catch(error => console.error("AI Reader: could not save conversation", error));
    this.chatWrites.set(path, write);
    await write;
    if (this.chatWrites.get(path) === write) this.chatWrites.delete(path);
  }

  async loadBlocks(path: string, mtime: number, size?: number): Promise<Block[] | null> {
    try {
      await this.blockWrites.get(path);
      const current = this.blockPath(path);
      const legacy = this.legacyBlockPath(path);
      const p = (await this.app.vault.adapter.exists(current)) ? current : (legacy && await this.app.vault.adapter.exists(legacy) ? legacy : null);
      if (!p) return null;
      const obj = JSON.parse(await this.app.vault.adapter.read(p));
      if (obj.mtime !== mtime || (size !== undefined && obj.size !== undefined && size !== obj.size)) return null;
      return Array.isArray(obj.blocks) ? obj.blocks : null;
    } catch (e) { return null; }
  }
  async saveBlocks(path: string, mtime: number, blocks: Block[], size?: number): Promise<void> {
    const previous = this.blockWrites.get(path) ?? Promise.resolve();
    const write = previous.then(async () => {
      await this.ensureDir();
      await this.app.vault.adapter.write(this.blockPath(path), JSON.stringify({version: 1, mtime, size, blocks}));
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
