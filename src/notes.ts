/* "存为笔记": append the conversation to a sibling "<title> — AI Reader.md"
 * note (or create it), ported in spirit from _appendOrCreateNote. */
import { App, TFile, normalizePath } from "obsidian";
import { ChatMessage } from "./types";

function clean(md: string): string {
  // drop annotation directives; keep [B<id>] citations as plain markers
  return (md || "")
    .replace(/\[\[(?:hl|note):B?\d+(?:\|[^\]]*)?\]\]/g, "")
    .replace(/\[\[fig:B?\d+\]\]/g, "");
}

function textOf(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p: any) => typeof p === "string" ? p : (p?.text || "")).filter(Boolean).join("\n");
  }
  return String(content ?? "");
}

function convoToMarkdown(hist: ChatMessage[]): string {
  const parts: string[] = [];
  for (const m of hist) {
    if (m.role === "user") parts.push("**问：** " + textOf(m.content));
    else if (m.role === "assistant") parts.push(clean(textOf(m.content)));
  }
  return parts.join("\n\n");
}

export async function saveConversationToNote(app: App, source: TFile, hist: ChatMessage[], model: string): Promise<TFile> {
  const base = source.basename;
  const folder = source.parent ? source.parent.path : "";
  const targetPath = normalizePath((folder ? folder + "/" : "") + base + " — AI Reader.md");
  const footer = "\n\n<small>— AI Reader · " + (model || "") + " · " + new Date().toLocaleString() + "</small>\n";
  const body = convoToMarkdown(hist) + footer;

  let target = app.vault.getAbstractFileByPath(targetPath);
  if (!target) {
    const header = "# AI Reader — [[" + base + "]]\n\n";
    try {
      return await app.vault.create(targetPath, header + body);
    } catch (error) {
      // Another pane may have created the same export while create was pending.
      target = app.vault.getAbstractFileByPath(targetPath);
      if (!(target instanceof TFile)) throw error;
    }
  }
  if (!(target instanceof TFile)) throw new Error("导出位置已有同名文件夹：" + targetPath);
  await app.vault.process(target, current => current + "\n\n---\n\n" + body);
  return target;
}
