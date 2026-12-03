import { readFile } from "fs/promises";
import { writeAtomicJson } from "./local-reader-settings";

async function readSettings(path: string): Promise<Record<string, unknown> | null> {
  try {
    const value = JSON.parse(await readFile(path, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid toolbar settings");
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export class ToolbarSettingsStore {
  private pending = Promise.resolve();
  private saved?: string;

  constructor(private path: string, private legacyPath: string) {}

  async load() {
    await this.pending;
    const current = await readSettings(this.path);
    this.saved = current ? JSON.stringify(current) : undefined;
    return current ?? readSettings(this.legacyPath);
  }

  save(settings: unknown) {
    const snapshot = JSON.stringify(settings);
    const write = this.pending.then(async () => {
      if (snapshot === this.saved) return;
      await writeAtomicJson(this.path, snapshot);
      this.saved = snapshot;
    });
    this.pending = write.catch(() => {});
    return write;
  }
}
