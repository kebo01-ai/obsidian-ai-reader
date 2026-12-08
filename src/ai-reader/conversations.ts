import { App, Notice } from "obsidian";
import { createHash, randomUUID } from "crypto";
import { ChatMessage } from "../types";
import { legacyCacheKey } from "../persist";

export interface Conversation {
  id: string;
  path: string;
  title: string;
  updated: number;
  messageCount?: number;
}
interface RecordOnDisk extends Conversation {
  version: 1;
  messages: ChatMessage[];
}

export const CONVERSATION_CATALOG_CHANGED = "ai-reader:catalog-changed";

function catalogState(app: App, pluginId: string, value?: object) {
  const key = pluginId + ":conversations-v1";
  if (app.loadLocalStorage && app.saveLocalStorage) {
    if (value) app.saveLocalStorage(key, value);
    else return app.loadLocalStorage(key);
  } else {
    const dir = app.vault.configDir + "/plugins/" + pluginId + "/conversations";
    const fallback = key + ":" + app.vault.adapter.getResourcePath(dir);
    if (value) localStorage.setItem(fallback, JSON.stringify(value));
    else return JSON.parse(localStorage.getItem(fallback) || "null");
  }
}

const emptyTitle = "新对话";

function validHeader(item: Conversation | undefined, id: string): item is Conversation {
  return item?.id === id && typeof item.path === "string" && typeof item.title === "string" &&
    Number.isFinite(item.updated) && (item.messageCount === undefined ||
      (Number.isSafeInteger(item.messageCount) && item.messageCount >= 0));
}

function hasMessages(item: Conversation) {
  return item.messageCount === undefined ? item.title !== emptyTitle : item.messageCount > 0;
}

export function cachedConversationCatalog(app: App, pluginId: string) {
  try {
    const state = catalogState(app, pluginId);
    const cache = state?.cache;
    if (!cache || typeof cache !== "object" || Array.isArray(cache)) return undefined;
    const items: Conversation[] = [];
    for (const [id, entry] of Object.entries(cache)) {
      const item = (entry as {item?: Conversation})?.item;
      if (!validHeader(item, id)) return undefined;
      if (hasMessages(item)) items.push(item);
    }
    return {items, lastId: typeof state.lastId === "string" ? state.lastId : ""};
  } catch { return undefined; }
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
  private cache: Record<string, {mtime: number; size: number; item: Conversation}> = {};
  private queue: Promise<unknown> = Promise.resolve();
  private opening?: Promise<void>;
  private selectedId?: string;
  lastId = "";

  constructor(private app: App, private pluginId: string) {
    this.dir = app.vault.configDir + "/plugins/" + pluginId + "/conversations";
  }

  private saveState() {
    try { catalogState(this.app, this.pluginId, {lastId: this.lastId, cache: this.cache}); }
    catch (err) { console.warn("AI Reader: local history index unavailable", err); }
  }

  select(id: string) {
    this.selectedId = id;
    if (id !== this.lastId && this.items.has(id)) {
      this.lastId = id;
      this.catalogChanged();
    }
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
    try { state = catalogState(this.app, this.pluginId); } catch { /* The catalog can be rebuilt. */ }
    this.lastId = state?.lastId || "";
    this.cache = {};
    if (!(await a.exists(this.dir))) await a.mkdir(this.dir);
    const files = (await a.list(this.dir)).files.filter(file => file.endsWith(".json"));
    const loadHeader = async (file: string) => {
      const id = file.slice(file.lastIndexOf("/") + 1, -5);
      try {
        const stat = await a.stat(file);
        const cached = state?.cache?.[id];
        const item = validHeader(cached?.item, id) && (cached.item.messageCount !== undefined || hasMessages(cached.item)) &&
          stat && cached.mtime === stat.mtime && cached.size === stat.size
          ? cached.item : this.metadata(await this.readRecord(id));
        return {id, item, stat};
      } catch (e) { this.report(file, e); }
    };
    // Bound in-flight reads of potentially large transcripts. Insert in listing
    // order so parallel filesystem responses cannot reorder the catalog.
    const batchSize = 4;
    for (let i = 0; i < files.length; i += batchSize) {
      const headers = await Promise.all(files.slice(i, i + batchSize).map(loadHeader));
      for (const entry of headers) {
        if (!entry) continue;
        const {id, item, stat} = entry;
        if (hasMessages(item)) this.items.set(id, item);
        if (stat) this.cache[id] = {mtime: stat.mtime, size: stat.size, item};
      }
    }
    await this.importLegacy();
    if (!this.items.has(this.lastId)) this.lastId = this.recent()[0]?.id ?? "";
    this.catalogChanged();
  }

  private catalogChanged() {
    this.saveState();
    this.app.workspace?.trigger(CONVERSATION_CATALOG_CHANGED, this.items, this.lastId);
  }

  private metadata({id, path, title, updated, messages}: RecordOnDisk) {
    return {id, path, title, updated, messageCount: messages.length};
  }
  private report(path: string, error: unknown) {
    console.error("AI Reader: conversation file", path, error);
    new Notice("无法读取对话：" + path.split("/").pop());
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

  private async write(item: Conversation, messages: ChatMessage[],
                      changes: Partial<Pick<Conversation, "title" | "updated" | "path">> = {}) {
    const path = this.dir + "/" + item.id + ".json";
    const a = this.app.vault.adapter;
    const header = {...item, ...changes, messageCount: messages.length};
    if (!messages.length && typeof a.remove === "function") {
      if (await a.exists(path)) await a.remove(path);
      Object.assign(item, header);
      this.items.delete(item.id);
      delete this.cache[item.id];
      return;
    }
    await a.write(path, JSON.stringify({...header, version: 1, messages}));
    Object.assign(item, header);
    if (messages.length) this.items.set(item.id, item);
    else this.items.delete(item.id);
    delete this.cache[item.id];
    try {
      const stat = await a.stat(path);
      if (stat) this.cache[item.id] = {mtime: stat.mtime, size: stat.size, item};
    } catch (error) { console.warn("AI Reader: conversation index stat failed", error); }
  }

  save(item: Conversation, messages: ChatMessage[], mode: "activity" | "checkpoint" = "activity") {
    const snapshot = structuredClone(messages);
    return this.enqueue(async () => {
      await this.ready();
      const title = titleFor(snapshot);
      const bodyOnly = mode === "checkpoint" && this.items.has(item.id) &&
        title === item.title && snapshot.length === item.messageCount;
      await this.write(item, snapshot, {title, updated: bodyOnly ? item.updated : Date.now()});
      // Partial text changes are durable without rebuilding the visible homepage.
      // On a crash its cached stat will cause just this transcript to be checked again.
      if (bodyOnly) return;
      if (this.selectedId === item.id && snapshot.length) this.lastId = item.id;
      else if (!this.items.has(this.lastId)) this.lastId = this.recent()[0]?.id ?? "";
      this.catalogChanged();
    });
  }

  async rename(oldPath: string, newPath: string, isFolder: boolean) {
    if (!isFolder && !/\.(?:md|pdf)$/i.test(oldPath) && !/\.(?:md|pdf)$/i.test(newPath)) return;
    await this.ready();
    await this.enqueue(async () => {
      const affected = [...this.items.values()].filter(item => item.path === oldPath || item.path.startsWith(oldPath + "/"));
      if (!affected.length) return;
      let updated = false;
      for (const item of affected) {
        try {
          const {messages} = await this.readRecord(item.id);
          await this.write(item, messages, {path: newPath + item.path.slice(oldPath.length)});
          updated = true;
        } catch (error) { console.warn("AI Reader: conversation rename skipped", item.id, error); }
      }
      if (updated) this.catalogChanged();
    });
  }
}
