import { App, SuggestModal } from "obsidian";
import { Conversation } from "./conversations";

export class ConversationPicker extends SuggestModal<Conversation> {
  private currentOnly = false;

  constructor(app: App, private items: Conversation[], private path: string | undefined,
              private selected: string | undefined, private choose: (item: Conversation) => void) {
    super(app);
    this.setPlaceholder("搜索话题或文档名…");
    this.emptyStateText = "没有匹配的对话";
    if (path) {
      const scope = this.modalEl.createEl("button", {text: "仅当前文档", cls: "air-history-filter"});
      scope.title = path;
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
    const terms = query.trim().toLowerCase().split(/\s+/);
    return this.items.filter(item => (!this.currentOnly || item.path === this.path) &&
      terms.every(term => (item.title + " " + item.path).toLowerCase().includes(term)));
  }

  renderSuggestion(item: Conversation, el: HTMLElement) {
    el.createDiv({text: item.title + (item.id === this.selected ? " ✓" : "")});
    el.createDiv({cls: "suggestion-note", text: (item.path || "原文未找到") + " · " +
      new Date(item.updated).toLocaleDateString()});
  }

  onChooseSuggestion(item: Conversation) { this.choose(item); }
}
