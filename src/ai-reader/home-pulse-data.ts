import type { TFile } from "obsidian";
import type { Conversation } from "./conversations";
import { homeWidgetIncludesPath } from "./home-widget-config";

const DAY_MS = 86_400_000;
export const dayNumber = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
// The ordinal encodes the local calendar date, independent of DST and UTC offsets.
export const dayDate = (day: number) => new Date(day * DAY_MS);
export type PulseRange = 90 | 365;

const moreRecent = (a: Conversation, b?: Conversation) =>
  !b || a.updated > b.updated || (a.updated === b.updated && a.id < b.id);

function countInFolder(records: Iterable<{path: string}>, folder: string) {
  let count = 0;
  for (const record of records) if (homeWidgetIncludesPath(record.path, folder)) count++;
  return count;
}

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
      if (moreRecent(record, latest)) latest = record;
    }
    this.resume ??= latest;
  }

  resumeFor(folder?: string) {
    if (!folder || !this.resume || homeWidgetIncludesPath(this.resume.path, folder)) return this.resume;
    let latest: Conversation | undefined;
    for (const records of this.chats.values()) {
      for (const record of records) {
        if (homeWidgetIncludesPath(record.path, folder) && moreRecent(record, latest)) latest = record;
      }
    }
    return latest;
  }

  notesOn(day: number, folder?: string): Iterable<TFile> {
    const files = this.notes.get(day);
    if (!files) return [];
    return folder ? Array.from(files).filter(file => homeWidgetIncludesPath(file.path, folder)) : files;
  }

  chatsOn(day: number, folder?: string): readonly Conversation[] {
    const records = this.chats.get(day);
    if (!records) return [];
    return folder ? records.filter(record => homeWidgetIncludesPath(record.path, folder)) : records;
  }

  calendar(today: number, range: PulseRange, folder?: string) {
    const start = today - range + 1;
    // Obsidian activity is shown in Monday-to-Sunday columns.
    const offset = (dayDate(start).getUTCDay() + 6) % 7;
    const weeks = Math.ceil((offset + range) / 7);
    let notes = 0, chats = 0, active = 0, latestDay = today;
    const days = Array.from({length: range}, (_, i) => {
      const day = start + i;
      const notesToday = this.notes.get(day);
      const chatsToday = this.chats.get(day);
      const files = folder && notesToday ? countInFolder(notesToday, folder) : notesToday?.size ?? 0;
      const conversations = folder && chatsToday ? countInFolder(chatsToday, folder) : chatsToday?.length ?? 0;
      const count = files + conversations;
      if (count) { active++; latestDay = day; }
      notes += files;
      chats += conversations;
      return {day, files, conversations, count};
    });
    return {start, weeks, offset, days, notes, chats, active, latestDay};
  }
}
