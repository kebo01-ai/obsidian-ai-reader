import type { ChatMessage } from "../types";

/** Keep recent durable histories warm. Open views, unfinished operations and failed writes own their copies. */
export class ChatHistoryCache {
  private histories = new Map<string, ChatMessage[]>();
  private owners = new Map<string, number>();
  private clean = new Set<string>();
  private writes = new Map<string, symbol>();

  constructor(private onEvict?: (id: string) => void, private limit = 8) {}

  get(id: string) { return this.histories.get(id); }

  set(id: string, history: ChatMessage[]) {
    this.clean.delete(id);
    this.writes.delete(id);
    this.histories.set(id, history);
  }

  restore(id: string, history: ChatMessage[]) {
    if (this.histories.has(id)) return;
    this.histories.set(id, history);
    this.clean.add(id);
    this.trim();
  }

  retain(id: string) {
    this.owners.set(id, (this.owners.get(id) ?? 0) + 1);
    if (this.clean.delete(id)) this.clean.add(id);
  }

  release(id: string) {
    const remaining = (this.owners.get(id) ?? 1) - 1;
    if (remaining) this.owners.set(id, remaining);
    else this.owners.delete(id);
    this.trim();
  }

  async persist(id: string, history: ChatMessage[], save: () => Promise<void>) {
    const revision = Symbol();
    this.clean.delete(id);
    this.writes.set(id, revision);
    try {
      await save();
      if (this.writes.get(id) === revision && this.histories.get(id) === history) this.clean.add(id);
    } finally {
      if (this.writes.get(id) === revision) this.writes.delete(id);
      this.trim();
    }
  }

  delete(id: string) {
    this.histories.delete(id);
    this.clean.delete(id);
    this.writes.delete(id);
    this.onEvict?.(id);
  }

  private trim() {
    if (this.clean.size > this.limit) {
      for (const id of this.clean) {
        if (!this.owners.has(id)) this.delete(id);
        if (this.clean.size <= this.limit) break;
      }
    }
    const hardLimit = this.limit * 2;
    if (this.histories.size > hardLimit) {
      for (const id of this.histories.keys()) {
        if (!this.owners.has(id) && !this.writes.has(id)) this.delete(id);
        if (this.histories.size <= hardLimit) break;
      }
    }
  }
}
