import { App, Notice, TFile } from "obsidian";

const pendingPaths = new Set<string>();

export async function saveWebpCopy(app: App, file: TFile, doc: Document) {
  const bytes = await app.vault.readBinary(file);
  const bitmap = await doc.defaultView.createImageBitmap(new Blob([bytes], {
    type: file.extension.toLowerCase() === "png" ? "image/png" : "image/jpeg",
  }));
  const canvas = doc.createElement("canvas");
  let blob: Blob;
  try {
    const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => {
      if (value?.type === "image/webp") resolve(value);
      else reject(new Error("WebP encoding unavailable"));
    }, "image/webp", 0.85));
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
  if (blob.size >= bytes.byteLength) { new Notice("原图已经更小，已保留原图。"); return; }
  const data = await blob.arrayBuffer();
  const stem = file.path.slice(0, -file.extension.length - 1);
  for (let n = 1; ; n++) {
    const path = stem + (n === 1 ? "" : " (" + n + ")") + ".webp";
    if (pendingPaths.has(path)) continue;
    pendingPaths.add(path);
    try {
      if (await app.vault.adapter.exists(path)) continue;
      await app.vault.createBinary(path, data);
    } catch (error) {
      if (app.vault.getAbstractFileByPath(path)) continue;
      throw error;
    } finally {
      pendingPaths.delete(path);
    }
    new Notice("已保存 " + path + "（节省 " + Math.round((1 - blob.size / bytes.byteLength) * 100) + "%）");
    return;
  }
}
