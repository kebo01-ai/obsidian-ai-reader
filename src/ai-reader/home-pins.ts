export interface Pin { label: string; url: string; }

const start = "<!-- ai-reader:pins -->";
const end = "<!-- /ai-reader:pins -->";

export function hasPinMarker(text: string) {
  return text.includes(start) || text.includes(end);
}

export function validatePin(label: string, rawUrl: string): Pin {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new Error("请输入完整的网址"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      /[<>\s]/.test(rawUrl.trim())) throw new Error("请输入有效的 HTTP 或 HTTPS 网址");
  const title = label.trim() || url.hostname;
  if (/[\r\n]/.test(title)) throw new Error("名称需要写在一行内");
  return {label: title, url: url.href};
}

export function readPins(note: string) {
  const from = note.indexOf(start), to = note.indexOf(end);
  if (from < 0 || to < from || note.indexOf(start, from + start.length) !== -1 ||
      note.indexOf(end, to + end.length) !== -1) throw new Error("找不到唯一的置顶网址区域");
  const offset = from + start.length;
  const original = note.slice(offset, to);
  const pins: Pin[] = [];
  for (const line of original.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^\s*- \[((?:\\.|[^\]\\])*)\]\((?:<([^>]+)>|([^\s()]+))\)\s*$/.exec(line);
    if (!match) throw new Error("置顶区域含有其他 Markdown，请先在笔记中编辑该行");
    pins.push(validatePin(match[1].replace(/\\(.)/g,"$1"), match[2] || match[3]));
  }
  return {offset, to, original, pins, markerStart: from, markerEnd: to + end.length};
}

export function updatePins(note: string, original: string, pins: Pin[]) {
  const block = readPins(note);
  if (original !== block.original) throw new Error("网址已在其他窗口修改，请重新打开管理面板");
  const urls = new Set<string>();
  const lines = pins.map(p => {
    const {label, url} = validatePin(p.label, p.url);
    if (urls.has(url)) throw new Error("网址重复：" + label);
    urls.add(url);
    const name = label.replace(/[\\[\]*_`~<>]/g, c => "\\" + c);
    return "- [" + name + "](<" + url + ">)";
  });
  const newline = note.includes("\r\n") ? "\r\n" : "\n";
  return note.slice(0, block.offset) + ["", ...lines, ""].join(newline) + note.slice(block.to);
}
