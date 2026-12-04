import { App, FileSystemAdapter, Modal, Notice } from "obsidian";
import { createHash } from "crypto";
import { mkdir, readFile, realpath, writeFile } from "fs/promises";
import { homedir } from "os";
import { dirname, join } from "path";
import { pathToFileURL } from "url";

// The note supplies no filesystem paths. Only an explicit click opens the local document.
export async function privateHomePath(vaultRoot: string) {
  const key = createHash("sha256").update(await realpath(vaultRoot)).digest("hex").slice(0, 24);
  return join(homedir(), ".ai-reader", "vaults", key, "home-private.txt");
}

export async function openPrivateHome(app: App) {
  const adapter = app.vault.adapter;
  if (!(adapter instanceof FileSystemAdapter)) { new Notice("本机资料仅在桌面端可用"); return; }
  try {
    const path = await privateHomePath(adapter.getBasePath());
    const modal = new Modal(app);
    modal.modalEl.addClass("air-dialog");
    modal.titleEl.setText("密钥与配置");
    try {
      const value = await readFile(path, "utf8");
      const field = modal.contentEl.createEl("textarea", {cls: "air-home-private", attr: {"aria-label": "本机资料", readonly: "", spellcheck: "false"}});
      field.value = value;
      const actions = modal.contentEl.createDiv("modal-button-container");
      const edit = actions.createEl("a", {text: "在本机编辑", href: pathToFileURL(path).href});
      edit.onclick = ev => {
        ev.preventDefault();
        void require("electron").shell.openPath(path).then((error: string) => {
          if (error) new Notice("未能打开本机文本编辑器");
        });
      };
      modal.onClose = () => { field.value = ""; modal.contentEl.empty(); };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      modal.contentEl.createEl("p", {text: "选择 Markdown 或文本文件，保存一份仅供此资料库使用的本机副本。"});
      const input = modal.contentEl.createEl("input", {attr: {type: "file", accept: ".md,.txt", "aria-label": "选择资料文件"}});
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          await mkdir(dirname(path), {recursive: true, mode: 0o700});
          await writeFile(path, await file.text(), {flag: "wx", mode: 0o600});
          modal.close();
          new Notice("本机资料已保存");
        } catch { new Notice("未能导入资料，请重新打开检查"); }
      };
    }
    modal.open();
  } catch { new Notice("无法读取本机资料"); }
}
