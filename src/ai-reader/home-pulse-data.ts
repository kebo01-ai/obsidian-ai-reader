import type { TFile } from "obsidian";
import type { Conversation } from "./conversations";

const DAY_MS = 86_400_000;
export const dayNumber = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
// The ordinal encodes the local calendar date, independent of DST and UTC offsets.
export const dayDate = (day: number) => new Date(day * DAY_MS);
export type PulseRange = 90 | 365;

export class PulseIndex {
  private noteDays = new Map<TFile, number>();
  private notes = new Map<number, Set<TFile>>();
  private chats = new Map<number, Conversation[]>();
  resume?: Conversation;

  updateNote(file: TFile, removed = false) {
    const oldDay = this.noteDays.get(file);
    const day = !removed && file.extension === "md" && Number.isFinite(file.stat.mtime)
      ? dayNumber(new Date(file.stat.mtime)) : undefined;
    if (day === oldDay) return false;
    if (oldDay !== undefined) {
      const old = this.notes.get(oldDay);
      old.delete(file);
      if (!old.size) this.notes.delete(oldDay);
      this.noteDays.delete(file);
    }
    if (day !== undefined) {
      const bucket = this.notes.get(day) ?? new Set<TFile>();
      bucket.add(file);
      this.notes.set(day, bucket);
      this.noteDays.set(file, day);
    }
    return true;
  }

  setConversations(records: Iterable<Conversation>, lastId?: string) {
    this.chats.clear();
    this.resume = undefined;
    let latest: Conversation | undefined;
    for (const record of records) {
      const day = dayNumber(new Date(record.updated));
      if (!Number.isFinite(day)) continue;
      const bucket = this.chats.get(day) ?? [];
      bucket.push(record);
      this.chats.set(day, bucket);
      if (record.id === lastId) this.resume = record;
      if (!latest || record.updated > latest.updated ||
          (record.updated === latest.updated && record.id < latest.id)) latest = record;
    }
    this.resume ??= latest;
  }

  notesOn(day: number): Iterable<TFile> { return this.notes.get(day) ?? []; }
  chatsOn(day: number): readonly Conversation[] { return this.chats.get(day) ?? []; }

  calendar(today: number, range: PulseRange) {
    const start = today - range + 1;
    // Obsidian activity is shown in Monday-to-Sunday columns.
    const offset = (dayDate(start).getUTCDay() + 6) % 7;
    const weeks = Math.ceil((offset + range) / 7);
    let notes = 0, chats = 0, active = 0, latestDay = today;
    const days = Array.from({length: range}, (_, i) => {
      const day = start + i;
      const files = this.notes.get(day)?.size ?? 0;
      const conversations = this.chats.get(day)?.length ?? 0;
      const count = files + conversations;
      if (count) { active++; latestDay = day; }
      notes += files;
      chats += conversations;
      return {day, files, conversations, count};
    });
    return {start, weeks, offset, days, notes, chats, active, latestDay};
  }
}
