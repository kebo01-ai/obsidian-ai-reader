export const homeWidgetTitles = { studio: "知识工作台", pulse: "知识脉冲", atlas: "最近打开" } as const;
export type HomeWidgetKind = keyof typeof homeWidgetTitles;

export interface HomeWidgetOptions {
  title?: string;
  subtitle?: string;
  folder?: string;
  atlas?: boolean;
  pulse?: boolean;
}

export function normalizeWidgetFolder(value: string): string {
  const parts = value.trim().replace(/\\/g, "/").split("/").filter(segment => segment && segment !== ".");
  if (parts.includes("..") || /[\r\n]/.test(value)) throw new Error("请选择库内文件夹，例如 Research/Papers");
  return parts.join("/");
}

export function homeWidgetIncludesPath(path: string, folder?: string): boolean {
  return !folder || !!path && path.startsWith(folder + "/");
}

export function parseHomeWidget(source: string): {kind: HomeWidgetKind; options: HomeWidgetOptions} | null {
  const [name, ...body] = source.trim().split(/\r?\n/);
  if (name.trim() !== "studio" && name.trim() !== "pulse" && name.trim() !== "atlas") return null;
  const kind = name.trim() as HomeWidgetKind;
  const options: HomeWidgetOptions = {};
  const lines = body.map(line => line.trim()).filter(Boolean);
  // Early studio blocks stored just the motto as free text.
  if (kind === "studio" && !lines.some(line => /^(title|subtitle|folder|atlas|pulse)\s*:/.test(line))) {
    if (lines.length) options.subtitle = lines.join(" ");
    return {kind, options};
  }
  for (const line of lines) {
    const match = /^([a-z]+)\s*:(.*)$/.exec(line);
    if (!match) throw new Error("小组件配置每行写一个字段，例如 title: 我的研究室");
    const [, key, raw] = match;
    const value = raw.trim();
    if (Object.prototype.hasOwnProperty.call(options, key)) throw new Error("小组件配置中字段重复：" + key);
    if (key === "title" || (kind === "studio" && key === "subtitle")) options[key] = value;
    else if (key === "folder") options.folder = normalizeWidgetFolder(value);
    else if (kind === "studio" && (key === "pulse" || key === "atlas")) {
      if (value !== "true" && value !== "false") throw new Error(key + " 请填写 true 或 false");
      options[key] = value === "true";
    } else throw new Error("此小组件不支持字段：" + key);
  }
  return {kind, options};
}

export function serializeHomeWidget(kind: HomeWidgetKind, options: HomeWidgetOptions): string {
  const lines: string[] = [kind];
  for (const key of ["title", "subtitle", "folder", "atlas", "pulse"] as const) {
    if (kind !== "studio" && key !== "title" && key !== "folder") continue;
    const value = options[key];
    if (typeof value === "boolean") {
      if (!value) lines.push(key + ": false");
    } else if (value?.trim()) {
      if (/[\r\n]/.test(value)) throw new Error("小组件字段请写在一行内");
      lines.push(key + ": " + (key === "folder" ? normalizeWidgetFolder(value) : value.trim()));
    }
  }
  return lines.join("\n");
}
