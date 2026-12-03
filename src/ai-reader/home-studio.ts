import { App, FuzzySuggestModal, TFile, setIcon } from "obsidian";

// A static contour print. Draw once at a fixed resolution when this block mounts.
function drawContours(canvas: HTMLCanvasElement) {
  canvas.width = 800;
  canvas.height = 360;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const surface = (x: number, y: number) =>
    94 * Math.exp(-((x - 295 + y * .39) ** 2 / 10300 + (y - 152) ** 2 / 8100)) +
    126 * Math.exp(-((x - 535 - y * .15) ** 2 / 16700 + (y - 102) ** 2 / 7200)) +
    17 * Math.sin(x / 98 + y / 61);
  const stroke = ctx.createLinearGradient(12, 0, 730, 220);
  stroke.addColorStop(0, "rgba(104,177,158,0)");
  stroke.addColorStop(.32, "#71af9a");
  stroke.addColorStop(.74, "#cef4c2");
  stroke.addColorStop(1, "#68bcb6");
  ctx.strokeStyle = stroke;
  for (let y = -60; y <= 320; y += 5) {
    ctx.beginPath();
    for (let x = 0; x <= 800; x += 4) {
      const height = 74 + y * .86 - surface(x, y) + .00014 * (x - 450) ** 2;
      if (x === 0) ctx.moveTo(x, height);
      else ctx.lineTo(x, height);
    }
    ctx.lineWidth = y % 25 === 0 ? 1.6 : 1;
    ctx.stroke();
  }
}

class DocumentPicker extends FuzzySuggestModal<TFile> {
  private files: TFile[];

  constructor(app: App, home: TFile, private selectFile: (file: TFile) => void) {
    super(app);
    this.files = app.vault.getFiles().filter(f => f !== home && (f.extension === "md" || f.extension === "pdf"));
    this.setPlaceholder("搜索要提问的 Markdown 或 PDF 文档…");
    this.emptyStateText = "没有匹配的文档";
  }

  getItems() { return this.files; }

  getItemText(file: TFile) { return file.path; }
  onChooseItem(file: TFile) { this.selectFile(file); }
}

export function renderHomeStudio(root: HTMLElement, app: App, home: TFile, motto: string,
  openDocument: (file: TFile) => void, openHistory: () => void) {
  root.empty();
  const panel = root.createEl("section", {cls: "air-studio", attr: {"aria-label": "AI Reader 研究工作台"}});
  drawContours(panel.createEl("canvas", {cls: "air-studio-print", attr: {"aria-hidden": "true"}}));
  const body = panel.createDiv("air-studio-body");
  const brand = body.createDiv("air-studio-brand");
  setIcon(brand.createSpan(), "audio-waveform");
  brand.createSpan({text: "AI READER"});
  body.createEl("h1", {text: "研究工作台"});
  if (motto) body.createEl("p", {text: motto});
  const actions = body.createDiv("air-studio-actions");
  const ask = actions.createEl("button", {cls: "air-studio-ask", attr: {type: "button"}});
  setIcon(ask.createSpan(), "message-circle-plus");
  ask.createSpan({text: "选文档提问"});
  ask.onclick = () => new DocumentPicker(app, home, openDocument).open();
  const history = actions.createEl("button", {cls: "air-studio-history", attr: {type: "button"}});
  setIcon(history.createSpan(), "history");
  history.createSpan({text: "对话历史"});
  history.onclick = openHistory;
}
