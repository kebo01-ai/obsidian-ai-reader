import { lstat, readFile, realpath, rename, unlink, writeFile } from "fs/promises";
import { randomUUID } from "crypto";
import type { AIReaderSettings } from "../types";

// A vault can opt into local-only provider settings by linking this file to
// private storage. Resolve the link before replacing its target atomically.
export async function readerSettingsTarget(link: string): Promise<string | null> {
  try {
    if (!(await lstat(link)).isSymbolicLink()) return null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  return realpath(link);
}

export async function readLocalReaderSettings(target: string): Promise<Partial<AIReaderSettings>> {
  const data = JSON.parse(await readFile(target, "utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid local reader settings");
  return data;
}

export async function writeLocalReaderSettings(target: string, settings: Partial<AIReaderSettings>) {
  return writeAtomicJson(target, JSON.stringify(settings));
}

export async function writeAtomicJson(target: string, json: string) {
  const temp = target + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, json, {flag: "wx", mode: 0o600});
    await rename(temp, target);
  } finally {
    await unlink(temp).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}
