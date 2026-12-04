import { App, setIcon, SuggestModal } from "obsidian";
import { Conversation } from "./conversations";

export class ConversationPicker extends SuggestModal<Conversation> {
  private currentOnly = false;

  constructor(app: App, private items: Conversation[], private path: string | undefined,
              private selected: string | undefined, private choose: (item: Conversation) => void) {
    super(app);
    this.modalEl.classList.add("air-history-picker");
    this.setPlaceholder("搜索话题或文档名…");
    this.emptyStateText = "没有匹配的对话";
    if (path) {
      const scope = this.modalEl.createEl("button", {text: "仅 " + path.split("/").pop(), cls: "air-history-filter"});
      scope.title = path;
      scope.setAttr("aria-label", "仅显示 " + path + " 的对话");
      this.resultContainerEl.before(scope);
      scope.setAttr("aria-pressed", "false");
      scope.onclick = () => {
        this.currentOnly = !this.currentOnly;
        scope.setAttr("aria-pressed", String(this.currentOnly));
        this.inputEl.dispatchEvent(new this.inputEl.ownerDocument.defaultView.Event("input"));
        this.inputEl.focus();
      };
    }
  }

  getSuggestions(query: string) {
    const normalized = query.trim().toLowerCase();
    const items = this.currentOnly ? this.items.filter(item => item.path === this.path) : this.items;
    if (!normalized) return items;
    const terms = normalized.split(/\s+/);
    return items.filter(item => {
      const text = (item.title + " " + item.path).toLowerCase();
      return terms.every(term => text.includes(term));
    });
  }

  renderSuggestion(item: Conversation, el: HTMLElement) {
    const row = el.createDiv("air-history-row");
    const selected = item.id === this.selected;
    const glyph = row.createSpan({cls: "air-history-glyph"});
    if (selected) glyph.setAttribute("aria-label", "上次选择的对话");
    setIcon(glyph, selected ? "message-circle-check" : "message-circle");
    const lines = row.createDiv("air-history-lines");
    lines.createSpan({cls: "air-history-name", text: item.title});
    lines.createSpan({cls: "air-history-source", text: item.path || "原文未找到"});
    const date = new Date(item.updated);
    const recent = date.toDateString() === new Date().toDateString();
    const label = recent ? date.toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"}) : date.toLocaleDateString();
    row.createEl("time", {cls: "air-history-date", text: label, attr: {title: date.toLocaleString()}});
  }

  onChooseSuggestion(item: Conversation) { this.choose(item); }
}
