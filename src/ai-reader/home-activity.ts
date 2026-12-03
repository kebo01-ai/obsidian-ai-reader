import { App, Events, MarkdownRenderChild, Notice, setIcon } from "obsidian";
import type AIReaderPlugin from "./plugin";
import { cachedConversationMetadata, Conversation, CONVERSATION_CATALOG_CHANGED } from "./conversations";

const DAYS = 14;
const localDay = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;

export function conversationActivity(items: Iterable<Conversation>, now: Date) {
  const counts: number[] = Array(DAYS).fill(0);
  const today = localDay(now);
  let latest: Conversation | undefined, total = 0;
  for (const item of items) {
    if (!latest || item.updated > latest.updated || (item.updated === latest.updated && item.id < latest.id)) latest = item;
    const index = DAYS - 1 - (today - localDay(new Date(item.updated)));
    if (index >= 0 && index < DAYS) { counts[index]++; total++; }
  }
  return {counts, latest, total};
}

export class HomeActivity extends MarkdownRenderChild {
  private body: HTMLElement;
  private records?: ReadonlyMap<string, Conversation> | Conversation[];

  constructor(el: HTMLElement, private app: App, private pluginId: string,
    private getReader: () => AIReaderPlugin | undefined) { super(el); }

  onload() {
    this.containerEl.empty();
    const card = this.containerEl.createEl("section", {cls: "air-activity"});
    const head = card.createDiv("air-activity-head");
    head.createEl("h2", {text: "对话动态"});
    const history = head.createEl("button", {cls: "air-activity-history", attr: {type: "button"}});
    history.createSpan({text: "全部对话"});
    setIcon(history.createSpan({attr: {"aria-hidden": "true"}}), "chevron-right");
    history.onclick = async () => {
      const reader = this.reader();
      if (!reader) return;
      history.disabled = true;
      try {
        await reader.openHistory();
        if (!this.records && this.body.isConnected) {
          this.records = reader.conversations.items;
          this.draw();
        }
      } catch { new Notice("读取对话记录失败"); }
      finally { history.disabled = false; }
    };
    this.body = card.createDiv();
    this.records = cachedConversationMetadata(this.app, this.pluginId);
    this.registerEvent((this.app.workspace as Events).on(CONVERSATION_CATALOG_CHANGED, (items: Map<string, Conversation>) => {
      this.records = items;
      this.draw();
    }));
    this.draw();
    const win = this.containerEl.ownerDocument.defaultView;
    let timer: number;
    const schedule = () => {
      const next = new Date();
      next.setHours(24, 0, 0, 0);
      timer = win.setTimeout(() => { this.draw(); schedule(); }, next.getTime() - Date.now());
    };
    schedule();
    this.register(() => win.clearTimeout(timer));
  }

  private draw() {
    const body = this.body;
    const wasFocused = body.contains(body.ownerDocument.activeElement);
    body.empty();
    const now = new Date();
    const {counts, total, latest} = conversationActivity(this.records?.values() ?? [], now);
    if (!latest) {
      const empty = body.createDiv("air-activity-empty");
      setIcon(empty.createSpan({attr: {"aria-hidden": "true"}}), "messages-square");
      empty.createEl("strong", {text: this.records ? "还没有对话" : "最近的对话"});
      empty.createEl("p", {text: this.records ? "选一篇文档提问，就能在这里继续阅读。" : "打开全部对话后，这里会显示近 14 天的更新。"});
      return;
    }
    const metric = body.createDiv("air-activity-metric");
    metric.createEl("strong", {text: String(total)});
    metric.createSpan({text: "段对话更新 · 近 14 天"});

    const day = new Date(now);
    day.setDate(day.getDate() - DAYS + 1);
    const displayDate = () => (day.getMonth() + 1) + "/" + day.getDate();
    const start = displayDate();
    const chart = body.createDiv("air-activity-chart");
    const max = Math.max(1, ...counts);
    const details: string[] = [];
    for (const count of counts) {
      const label = displayDate() + " · " + count + " 段";
      const bar = chart.createSpan({cls: "air-activity-day", attr: {"aria-hidden": "true", "data-count": String(count)}});
      bar.style.setProperty("--bar-height", (count / max * 100) + "%");
      bar.title = label;
      details.push(label);
      day.setDate(day.getDate() + 1);
    }
    chart.setAttribute("role", "img");
    chart.setAttribute("aria-label", "按每段对话的最后更新日统计。" + details.join("，"));
    const axis = body.createDiv("air-activity-axis");
    axis.createSpan({text: start});
    axis.createSpan({text: "今天"});

    const resume = body.createEl("button", {cls: "air-activity-resume", attr: {type: "button"}});
    const title = latest.title === "新对话" && latest.path ? latest.path.split("/").pop()! : latest.title;
    resume.createEl("small", {text: "继续对话"});
    resume.createSpan({cls: "air-resume-title", text: title});
    setIcon(resume.createSpan({attr: {"aria-hidden": "true"}}), "chevron-right");
    resume.setAttribute("aria-label", "继续对话：" + title);
    resume.onclick = () => { const reader = this.reader(); if (reader) void reader.openStoredConversation(latest.id); };
    if (wasFocused) resume.focus({preventScroll: true});
  }

  private reader() {
    const reader = this.getReader();
    if (reader?.conversations) return reader;
    new Notice("AI 对话正在加载，请稍后再试。");
  }
}
