import { App, Events, Keymap, MarkdownRenderChild, Notice, setIcon, TAbstractFile, TFile, TFolder } from "obsidian";
import type AIReaderPlugin from "./plugin";
import { cachedConversationMetadata, Conversation, CONVERSATION_CATALOG_CHANGED } from "./conversations";
import { dayDate, dayNumber, PulseIndex, PulseRange } from "./home-pulse-data";

import { WeeklyPulse } from "./home-pulse-weeks";

type Calendar = ReturnType<PulseIndex["calendar"]>;
let formatter: Intl.DateTimeFormat;
function dayLabel(day: number) {
  formatter ??= new Intl.DateTimeFormat("zh-CN", {month: "long", day: "numeric", weekday: "short", year: "numeric", timeZone: "UTC"});
  return formatter.format(dayDate(day));
}
const chatTitle = (chat: Conversation) => chat.title === "新对话" && chat.path ? chat.path.split("/").pop()! : chat.title;
const pageSize = 5;

export class HomeActivity extends MarkdownRenderChild {
  private index = new PulseIndex();
  private range: PulseRange = 365;
  private selected?: number;
  private page = 0;
  private tabDay?: number;
  private start?: number;
  private ready = false;
  private hasCatalog = false;
  private closed = false;
  private win: Window & typeof globalThis;
  private visible = true;
  private dirty = false;
  private refresh?: number;
  private cells = new Map<number, HTMLButtonElement>();
  private switches: HTMLElement;
  private views: HTMLElement;
  private weekly: WeeklyPulse;
  private weeklyRoot: HTMLElement;
  private legend: HTMLElement;
  private showWeeks = false;
  private metrics: HTMLElement;
  private trend: HTMLElement;
  private viewport: HTMLElement;
  private chart: HTMLElement;
  private details: HTMLElement;
  private resume: HTMLButtonElement;
  private subtitle: HTMLElement;

  constructor(el: HTMLElement, private app: App, private pluginId: string,
    private getReader: () => AIReaderPlugin | undefined) { super(el); }

  onload() {
    const root = this.containerEl;
    this.win = root.ownerDocument.defaultView;
    root.empty();
    const card = root.createEl("section", {cls: "air-pulse", attr: {"aria-label": "知识脉冲", "aria-busy": "true"}});
    const head = card.createDiv("air-pulse-head");
    const title = head.createDiv("air-pulse-heading");
    setIcon(title.createSpan({cls: "air-pulse-glyph", attr: {"aria-hidden": "true"}}), "activity");
    title.createEl("h2", {text: "知识脉冲"});
    const controls = head.createDiv("air-pulse-controls");
    this.views = controls.createDiv({cls: "air-pulse-range", attr: {role: "group", "aria-label": "图表类型"}});
    for (const weekly of [false, true]) {
      const b = this.views.createEl("button", {text: weekly ? "周趋势" : "日历",
        attr: {type: "button", "aria-pressed": String(!weekly)}});
      b.onclick = () => this.changeView(weekly);
    }
    this.switches = controls.createDiv({cls: "air-pulse-range", attr: {role: "group", "aria-label": "统计范围"}});
    for (const value of [90, 365] as const) {
      const btn = this.switches.createEl("button", {text: value === 90 ? "90 天" : "一年",
        attr: {type: "button", "aria-pressed": String(this.range === value)}});
      btn.onclick = () => {
        if (this.range === value) return;
        this.range = value;
        if (this.ready) this.draw();
        this.syncSwitches();
      };
    }
    const summary = card.createDiv("air-pulse-summary");
    this.metrics = summary.createDiv("air-pulse-metrics");
    this.trend = summary.createDiv("air-pulse-trend");
    this.viewport = card.createDiv("air-pulse-viewport");
    this.chart = this.viewport.createDiv("air-pulse-chart");
    // Obsidian split panes change width without a window resize. Keep the latest
    // weeks in view until the user intentionally scrolls back through the year.
    let atRecentEnd = true;
    this.viewport.onscroll = () => {
      const el = this.viewport;
      atRecentEnd = el.scrollWidth - el.clientWidth - el.scrollLeft < 3;
    };
    if (this.win.ResizeObserver) {
      let lastWidth = 0;
      const resize = new this.win.ResizeObserver(([entry]) => {
        const width = entry.contentRect.width;
        if (width > 0 && width !== lastWidth && atRecentEnd) this.viewport.scrollLeft = this.viewport.scrollWidth;
        lastWidth = width;
      });
      resize.observe(this.viewport);
      this.register(() => resize.disconnect());
    }

    this.chart.onclick = e => {
      const btn = (e.target as Element).closest<HTMLButtonElement>(".air-pulse-cell");
      if (btn) this.select(Number(btn.dataset.day));
    };
    this.chart.onkeydown = e => this.navigateCalendar(e);
    this.weeklyRoot = card.createDiv("air-weeks");
    this.weeklyRoot.hidden = true;
    this.weekly = new WeeklyPulse(this.weeklyRoot, day => {
      this.changeView(false);
      this.select(day);
      this.cells.get(day)?.focus();
    });
    const caption = card.createDiv("air-pulse-caption");
    this.subtitle = caption.createSpan({text: "正在整理活动…"});
    const legend = caption.createSpan({cls: "air-pulse-legend", attr: {"aria-label": "每日记录从少到多"}});
    this.legend = legend;
    legend.createSpan({text: "少"});
    for (let n = 0; n < 5; n++) legend.createSpan({cls: "air-pulse-swatch", attr: {"data-level": String(n)}});
    legend.createSpan({text: "多"});
    this.details = card.createDiv("air-pulse-detail");
    const footer = card.createDiv("air-pulse-footer");
    this.resume = footer.createEl("button", {cls: "air-pulse-resume", attr: {type: "button"}});
    this.resume.hidden = true;
    this.resume.onclick = () => { if (this.index.latest) this.openChat(this.index.latest); };
    const history = footer.createEl("button", {cls: "air-pulse-history", attr: {type: "button"}});
    history.createSpan({text: "全部对话"});
    setIcon(history.createSpan(), "arrow-up-right");
    history.onclick = async () => {
      const reader = this.reader();
      if (!reader) return;
      history.disabled = true;
      try {
        await reader.openHistory();
        if (!this.closed && !this.hasCatalog) {
          this.index.setConversations(reader.conversations.items.values());
          this.hasCatalog = true;
          this.queueDraw();
        }
      }
      catch { new Notice("读取对话记录失败"); }
      finally { history.disabled = false; }
    };

    let idle: number, wake: number;
    this.register(() => {
      this.closed = true;
      this.win.clearTimeout(this.refresh);
      this.win.clearTimeout(wake);
      if (this.win.cancelIdleCallback) this.win.cancelIdleCallback(idle);
      else this.win.clearTimeout(idle);
    });
    const defer = (fn: () => void) => {
      idle = this.win.requestIdleCallback ? this.win.requestIdleCallback(fn, {timeout: 600}) : this.win.setTimeout(fn, 16);
    };
    // Let Obsidian restore the workspace first. Read only in-memory TFile metadata,
    // yielding between chunks so large vaults cannot monopolize a renderer frame.
    this.app.workspace.onLayoutReady(() => {
      if (this.closed) return;
      const begin = () => defer(() => {
        this.listen();
        const files = this.app.vault.getMarkdownFiles();
        let cursor = 0;
        const batch = () => {
          const end = Math.min(files.length, cursor + 600);
          for (; cursor < end; cursor++) {
            const file = files[cursor];
            if (this.app.vault.getAbstractFileByPath(file.path) === file) this.index.updateNote(file);
          }
          if (cursor < files.length) { defer(batch); return; }
          if (!this.hasCatalog) {
            const cache = cachedConversationMetadata(this.app, this.pluginId);
            if (cache) { this.index.setConversations(cache); this.hasCatalog = true; }
          }
          this.ready = true;
          card.setAttribute("aria-busy", "false");
          if (this.visible) this.draw();
          else this.dirty = true;
        };
        batch();
      });
      if (!this.win.IntersectionObserver) { begin(); return; }
      let started = false;
      const observer = new this.win.IntersectionObserver(entries => {
        if (this.closed) return;
        this.visible = entries[entries.length - 1].isIntersecting;
        if (!this.visible) return;
        if (!started) { started = true; begin(); }
        else if (this.dirty) this.queueDraw();
      }, {rootMargin: "160px"});
      observer.observe(card);
      this.register(() => observer.disconnect());
    });

    const midnight = () => {
      const next = new Date();
      next.setHours(24, 0, 0, 0);
      wake = this.win.setTimeout(() => { this.queueDraw(); midnight(); }, next.getTime() - Date.now());
    };
    midnight();
  }

  private queueDraw() {
    if (!this.ready) return;
    this.dirty = true;
    if (!this.visible || this.refresh !== undefined) return;
    this.refresh = this.win.setTimeout(() => {
      this.refresh = undefined;
      if (this.visible) this.draw();
    }, 120);
  }

  private syncSwitches() {
    Array.from(this.switches.children).forEach((btn, i) => btn.setAttribute("aria-pressed", String(this.range === (i ? 365 : 90))));
  }

  private changeView(weekly: boolean) {
    if (weekly === this.showWeeks) return;
    this.showWeeks = weekly;
    this.viewport.hidden = this.legend.hidden = weekly;
    this.weeklyRoot.hidden = !weekly;
    Array.from(this.views.children).forEach((btn, i) => btn.setAttribute("aria-pressed", String(weekly === (i === 1))));
    if (this.ready) this.draw();
  }

  private draw() {
    this.dirty = false;
    const today = dayNumber(new Date());
    const data = this.index.calendar(today, this.range);
    if (this.selected < data.start || this.selected > today) this.selected = undefined;
    if (this.tabDay === undefined || this.tabDay < data.start || this.tabDay > today) this.tabDay = data.latestDay;
    this.metrics.empty();
    const stat = (value: number, label: string) => {
      const el = this.metrics.createDiv("air-pulse-stat");
      el.createEl("strong", {text: value.toLocaleString("zh-CN")});
      el.createSpan({text: label});
    };
    stat(data.active, "有更新的天数");
    stat(data.notes, "笔记");
    if (this.hasCatalog) stat(data.chats, "对话");
    this.subtitle.textContent = "每篇笔记、每段对话只计最后一次更新" + (this.hasCatalog ? "" : " · 对话索引待载入");
    this.drawTrend(data);
    if (this.showWeeks) {
      this.weekly.draw(data, this.hasCatalog);
      this.details.hidden = true;
    } else {
      this.drawCalendar(data);
      this.drawDetails();
    }
    const latest = this.index.latest;
    if (latest) {
      const title = chatTitle(latest);
      this.resume.empty();
      setIcon(this.resume.createSpan(), "messages-square");
      this.resume.createSpan({text: "继续对话", cls: "air-pulse-resume-label"});
      this.resume.createSpan({text: title, cls: "air-pulse-resume-title"});
      this.resume.setAttribute("aria-label", "继续对话：" + title);
    }
    this.resume.hidden = !latest;
  }

  private drawTrend(data: Calendar) {
    this.trend.empty();
    const counts = data.days.slice(-28).map(d => d.count);
    const max = Math.max(1, ...counts);
    const points = counts.map((n, i) => (i * 4) + "," + (26 - n / max * 23).toFixed(1)).join(" ");
    const doc = this.trend.ownerDocument;
    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 108 29");
    svg.setAttribute("role", "img");
    const total = counts.reduce((a, b) => a + b, 0);
    svg.setAttribute("aria-label", "近 28 天共 " + total + " 条记录，单日最高 " + Math.max(...counts) + " 条");
    const line = doc.createElementNS(svg.namespaceURI, "polyline");
    line.setAttribute("points", points);
    const area = doc.createElementNS(svg.namespaceURI, "polygon");
    area.setAttribute("points", "0,29 " + points + " 108,29");
    svg.append(area, line);
    this.trend.append(svg);
    this.trend.createSpan({text: "近 28 天趋势"});
  }

  private drawCalendar(data: Calendar) {
    const rebuild = this.start !== data.start || this.cells.size !== this.range;
    const chart = this.chart;
    if (rebuild) {
      this.start = data.start;
      this.cells.clear();
      chart.empty();
      chart.style.setProperty("--weeks", String(data.weeks));
      chart.dataset.range = String(this.range);
      const monthLabels = chart.createDiv({cls: "air-pulse-months", attr: {"aria-hidden": "true"}});
      const yAxis = chart.createDiv({cls: "air-pulse-weekdays", attr: {"aria-hidden": "true"}});
      for (const [label, row] of [["一", 1], ["三", 3], ["五", 5], ["日", 7]] as const) {
        yAxis.createSpan({text: label}).style.gridRow = String(row);
      }
      const grid = chart.createDiv({cls: "air-pulse-grid", attr: {role: "group", "aria-label": "活动日历，方向键移动，回车查看当天记录"}});
      let lastLabel = -5;
      for (let i = 0; i < data.days.length; i++) {
        const day = data.days[i].day;
        const date = dayDate(day);
        const week = Math.floor((i + data.offset) / 7);
        const labelGap = this.range === 90 ? 2 : 3;
        if ((i === 0 || date.getUTCDate() === 1) && week - lastLabel >= labelGap && data.weeks - week >= labelGap) {
          monthLabels.createSpan({text: (date.getUTCMonth() + 1) + "月"}).style.gridColumn = String(week + 1);
          lastLabel = week;
        }
        const btn = grid.createEl("button", {cls: "air-pulse-cell", attr: {type: "button", "data-day": String(day)}});
        btn.style.gridArea = ((i + data.offset) % 7 + 1) + " / " + (week + 1);
        this.cells.set(day, btn);
      }
    }
    for (const d of data.days) {
      const btn = this.cells.get(d.day);
      const signature = d.files + "/" + (this.hasCatalog ? d.conversations : "?");
      if (btn.dataset.counts !== signature) {
        const label = dayLabel(d.day) + " · " + d.files + " 篇笔记" + (this.hasCatalog ? "，" + d.conversations + " 段对话" : "");
        btn.title = label;
        btn.setAttribute("aria-label", label);
        btn.dataset.counts = signature;
        btn.dataset.level = String(d.count === 0 ? 0 : d.count === 1 ? 1 : d.count < 4 ? 2 : d.count < 8 ? 3 : 4);
      }
      if (rebuild) {
        btn.tabIndex = d.day === this.tabDay ? 0 : -1;
        btn.setAttribute("aria-pressed", String(d.day === this.selected));
      }
    }
    if (rebuild) this.viewport.scrollLeft = this.viewport.scrollWidth;
  }

  private navigateCalendar(e: KeyboardEvent) {
    const btn = (e.target as Element).closest<HTMLButtonElement>(".air-pulse-cell");
    if (!btn || e.altKey || e.metaKey || e.ctrlKey) return;
    const day = Number(btn.dataset.day), end = this.start + this.range - 1;
    const shift: Record<string, number> = {ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1};
    const next = e.key === "Home" ? this.start : e.key === "End" ? end : day + shift[e.key];
    if (!Number.isFinite(next)) return;
    e.preventDefault();
    e.stopPropagation();
    this.setTabDay(Math.min(end, Math.max(this.start, next)));
    this.cells.get(this.tabDay).focus();
  }

  private setTabDay(day: number) {
    const previous = this.cells.get(this.tabDay);
    if (previous) previous.tabIndex = -1;
    this.tabDay = day;
    this.cells.get(day).tabIndex = 0;
  }

  private select(day: number) {
    this.setTabDay(day);
    this.cells.get(this.selected)?.setAttribute("aria-pressed", "false");
    this.selected = day;
    this.cells.get(day).setAttribute("aria-pressed", "true");
    this.page = 0;
    this.drawDetails();
  }

  private drawDetails() {
    const el = this.details;
    const focused = el.contains(el.ownerDocument.activeElement) && (el.ownerDocument.activeElement as HTMLElement).dataset.key;
    el.empty();
    el.hidden = this.selected === undefined;
    if (el.hidden) return;
    const day = this.selected;
    const files = [...this.index.notesOn(day)];
    const chats = this.index.chatsOn(day);
    const count = files.length + chats.length;
    const head = el.createDiv("air-pulse-detail-head");
    head.createEl("strong", {text: dayLabel(day)});
    head.createSpan({text: count ? count + " 条记录" : "这一天没有记录"});
    const close = head.createEl("button", {attr: {type: "button", "aria-label": "收起当天记录", "data-key": "close"}});
    setIcon(close, "x");
    close.onclick = () => {
      this.cells.get(day).setAttribute("aria-pressed", "false");
      this.selected = undefined;
      this.drawDetails();
      this.cells.get(day).focus();
    };
    this.page = Math.min(this.page, Math.max(0, Math.ceil(count / pageSize) - 1));
    const start = this.page * pageSize;
    for (let i = start; i < Math.min(count, start + pageSize); i++) {
      const file = files[i], chat = file ? undefined : chats[i - files.length];
      const row = el.createEl("button", {cls: "air-pulse-source", attr: {type: "button", "data-key": file ? file.path : chat.id}});
      setIcon(row.createSpan(), file ? "file-text" : "messages-square");
      row.createSpan({text: file ? file.basename : chatTitle(chat)});
      row.title = file ? file.path : chat.path || chatTitle(chat);
      row.createEl("small", {text: file ? "笔记" : "对话"});
      row.onclick = e => {
        if (file) void this.app.workspace.getLeaf(Keymap.isModEvent(e)).openFile(file).catch(() => new Notice("笔记打开失败"));
        else this.openChat(chat);
      };
    }
    if (count > pageSize) {
      const nav = el.createDiv("air-pulse-pages");
      const change = (text: string, step: number, disabled: boolean) => {
        const b = nav.createEl("button", {text, attr: {type: "button", "data-key": "page" + step}});
        b.disabled = disabled;
        b.onclick = () => { this.page += step; this.drawDetails(); };
      };
      change("上一页", -1, this.page === 0);
      nav.createSpan({text: (this.page + 1) + " / " + Math.ceil(count / pageSize)});
      change("下一页", 1, start + pageSize >= count);
    }
    if (focused) {
      const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      (buttons.find(b => b.dataset.key === focused) ?? close).focus({preventScroll: true});
    }
  }

  private openChat(item: Conversation) {
    const reader = this.reader();
    if (reader) void reader.openStoredConversation(item.id).catch(() => new Notice("对话打开失败"));
  }

  private reader() {
    const reader = this.getReader();
    if (reader?.conversations) return reader;
    new Notice("AI 对话正在加载，请稍后再试。");
  }

  private listen() {
    const update = (file: TAbstractFile, removed = false) => {
      if (file instanceof TFile) {
        if (this.index.updateNote(file, removed)) this.queueDraw();
      } else if (removed && file instanceof TFolder) {
        for (const child of file.children) update(child, true);
      }
    };
    const {vault, workspace} = this.app;
    this.registerEvent(vault.on("modify", f => update(f)));
    this.registerEvent(vault.on("create", f => update(f)));
    this.registerEvent(vault.on("delete", f => update(f, true)));
    this.registerEvent(vault.on("rename", f => {
      update(f);
      if (this.selected !== undefined) this.queueDraw();
    }));
    this.registerEvent((workspace as Events).on(CONVERSATION_CATALOG_CHANGED, (items: Map<string, Conversation>) => {
      this.index.setConversations(items.values());
      this.hasCatalog = true;
      this.queueDraw();
    }));
  }
}
