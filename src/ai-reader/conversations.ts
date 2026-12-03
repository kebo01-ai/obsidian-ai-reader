import { App, Notice } from "obsidian";
import { createHash, randomUUID } from "crypto";
import { ChatMessage } from "../types";
import { legacyCacheKey } from "../persist";

export interface Conversation {
  id: string;
  path: string;
  title: string;
  updated: number;
}
interface RecordOnDisk extends Conversation {
  version: 1;
  messages: ChatMessage[];
}

function titleFor(messages: ChatMessage[]) {
  const question = String(messages.find(m => m.role === "user")?.content || "");
  // The composer puts the user's own question after the quoted passage.
  const text = question.startsWith("引用原文：\n") ? question.split("\n\n").at(-1) : question;
  return (text || question).replace(/\s+/g, " ").trim().slice(0, 64) || "新对话";
}

// Each JSON is independently recoverable. The device-local catalog only accelerates listing.
export class Conversations {
  readonly items = new Map<string, Conversation>();
  private readonly dir: string;
  private readonly stateKey: string;
  private cache: Record<string, {mtime: number; size: number; item: Conversation}> = {};
  private queue: Promise<unknown> = Promise.resolve();
  private opening?: Promise<void>;
  lastId = "";

  constructor(private app: App, private pluginId: string) {
    this.dir = app.vault.configDir + "/plugins/" + pluginId + "/conversations";
    this.stateKey = pluginId + ":conversations-v1";
  }

  private localState(value?: object) {
    if (this.app.loadLocalStorage && this.app.saveLocalStorage) {
      if (value) this.app.saveLocalStorage(this.stateKey, value);
      else return this.app.loadLocalStorage(this.stateKey);
    } else {
      const key = this.stateKey + ":" + this.app.vault.adapter.getResourcePath(this.dir);
      if (value) localStorage.setItem(key, JSON.stringify(value));
      else return JSON.parse(localStorage.getItem(key) || "null");
    }
  }

  private saveState() {
    try { this.localState({lastId: this.lastId, cache: this.cache}); }
    catch (err) { console.warn("AI Reader: local history index unavailable", err); }
  }

  select(id: string) {
    if (id !== this.lastId && this.items.has(id)) { this.lastId = id; this.saveState(); }
  }

  recent(path?: string) {
    return [...this.items.values()].filter(t => path === undefined || t.path === path)
      .sort((a,b) => b.updated - a.updated || a.id.localeCompare(b.id));
  }

  draft(path: string): Conversation {
    return {id: randomUUID(), path, title: "新对话", updated: Date.now()};
  }

  ready() {
    return this.opening ??= this.initialize().catch(error => { this.opening = undefined; throw error; });
  }

  private async initialize() {
    const a = this.app.vault.adapter;
    let state;
    try { state = this.localState(); } catch { /* The catalog can be rebuilt. */ }
    this.lastId = state?.lastId || "";
    this.cache = {};
    if (!(await a.exists(this.dir))) await a.mkdir(this.dir);
    for (const file of (await a.list(this.dir)).files) {
      const name = file.split("/").pop()!;
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0,-5);
      const stat = await a.stat(file);
      const cached = state?.cache?.[id];
      try {
        const item = cached?.item?.id === id && stat && cached.mtime === stat.mtime && cached.size === stat.size
          ? cached.item : this.metadata(await this.readRecord(id));
        this.items.set(id, item);
        if (stat) this.cache[id] = {mtime: stat.mtime, size: stat.size, item};
      } catch (e) { this.report(file, e); }
    }
    await this.importLegacy();
    this.saveState();
  }

  private metadata({id, path, title, updated}: Conversation) { return {id, path, title, updated}; }
  private report(path: string, error: unknown) {
    console.error("AI Reader: conversation file", path, error);
    new Notice("AI Reader 无法读取对话：" + path.split("/").pop());
  }

  private async importLegacy() {
    const a = this.app.vault.adapter;
    const seen = new Set<string>();
    let paths: Map<string, string> | undefined;
    for (const plugin of [this.pluginId, "obsidian-ai-reader"]) {
      const dir = this.app.vault.configDir + "/plugins/" + plugin + "/cache";
      if (!(await a.exists(dir))) continue;
      for (const file of (await a.list(dir)).files) {
        const name = file.split("/").pop()!;
        if (!name.endsWith("-chat.json") || seen.has(name)) continue;
        seen.add(name);
        const id = "legacy-" + createHash("sha256").update(name).digest("hex").slice(0,32);
        if (this.items.has(id) || await a.exists(this.dir + "/" + id + ".json")) continue;
        try {
          const data = JSON.parse(await a.read(file));
          if (!Array.isArray(data.messages)) throw new Error("Invalid message list");
          if (!data.messages.length) continue;
          paths ??= new Map(this.app.vault.getFiles().map(f => [legacyCacheKey(f.path) + "-chat.json", f.path]));
          const item = {id, path: paths.get(name) || "", title: titleFor(data.messages),
            updated: Date.parse(data.date) || (await a.stat(file))?.mtime || Date.now()};
          await this.write(item, data.messages);
        } catch (e) { this.report(file, e); }
      }
    }
  }

  private async readRecord(id: string): Promise<RecordOnDisk> {
    const data = JSON.parse(await this.app.vault.adapter.read(this.dir + "/" + id + ".json"));
    if (data.version !== 1 || data.id !== id || typeof data.path !== "string" ||
        typeof data.title !== "string" || !Number.isFinite(data.updated) || !Array.isArray(data.messages)) {
      throw new Error("无效的对话记录");
    }
    return data;
  }

  async messages(item: Conversation): Promise<ChatMessage[]> {
    await this.queue;
    return this.items.has(item.id) ? (await this.readRecord(item.id)).messages : [];
  }

  private enqueue<T>(fn: () => Promise<T>) {
    const result = this.queue.then(fn);
    this.queue = result.catch(() => {});
    return result;
  }

  private async write(item: Conversation, messages: ChatMessage[]) {
    const path = this.dir + "/" + item.id + ".json";
    const a = this.app.vault.adapter;
    await a.write(path, JSON.stringify({...item, version: 1, messages}));
    this.items.set(item.id, item);
    const stat = await a.stat(path);
    if (stat) this.cache[item.id] = {mtime: stat.mtime, size: stat.size, item};
  }

  save(item: Conversation, messages: ChatMessage[]) {
    const snapshot = messages.slice();
    return this.enqueue(async () => {
      item.title = titleFor(snapshot);
      item.updated = Date.now();
      await this.write(item, snapshot);
      this.saveState();
    });
  }

  async rename(oldPath: string, newPath: string) {
    await this.ready();
    await this.enqueue(async () => {
      const affected = [...this.items.values()].filter(item => item.path === oldPath || item.path.startsWith(oldPath + "/"));
      if (!affected.length) return;
      for (const item of affected) {
        const {messages} = await this.readRecord(item.id);
        const next = {...item, path: newPath + item.path.slice(oldPath.length)};
        await this.write(next, messages);
        Object.assign(item, next);
        this.items.set(item.id, item);
      }
      this.saveState();
    });
  }
}
