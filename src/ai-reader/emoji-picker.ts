import { Editor, Modal, Plugin, setIcon } from "obsidian";
import twemoji from "@twemoji/api";
import { emojis } from "../makemd/shared/assets/emoji";
import { unifiedToNative } from "../makemd/shared/utils/stickers";

const groups: Record<string, string> = {
  smileys_people: "表情与人物", animals_nature: "动物与自然", food_drink: "食物与饮品", travel_places: "旅行与地点",
  activities: "活动", objects: "物品", symbols: "符号", flags: "旗帜",
};
interface Choice { glyph: string; name: string; group: string; search: string; }
let choices: Choice[] | undefined;
function emojiChoices() {
  if (choices) return choices;
  const base: Choice[] = [], variants: Choice[] = [];
  for (const [group, items] of Object.entries(emojis)) {
    for (const {u, n, v} of items) {
      for (const code of [u, ...(v ?? [])]) {
        const glyph = unifiedToNative(code);
        (code === u ? base : variants).push({glyph, name: n[0].replace(/_/g, " "), group,
          search: [glyph, ...n, group, groups[group]].join(" ").toLowerCase().replace(/_/g, " ")});
      }
    }
  }
  return choices = [...base, ...variants];
}

const readingPicks = Array.from("📌💡📝🔗📚🔍⭐✅💬🧠🚀🎯📎🔖📅✨");
const recent: string[] = [];
const PAGE = 48;
class EmojiPicker extends Modal {
  private input!: HTMLInputElement;
  private category!: HTMLSelectElement;
  private grid!: HTMLElement;
  private name!: HTMLElement;
  private count!: HTMLElement;
  private prev!: HTMLButtonElement;
  private next!: HTMLButtonElement;
  private empty!: HTMLElement;
  private index = 0;
  private matches: Choice[] = [];

  constructor(plugin: Plugin, private editor: Editor, private twitter: boolean) { super(plugin.app); }

  onOpen() {
    this.modalEl.classList.add("air-emoji-modal");
    this.titleEl.textContent = "插入表情";
    const bar = this.contentEl.createDiv("air-emoji-toolbar");
    const search = bar.createDiv("air-emoji-search");
    setIcon(search.createSpan({attr: {"aria-hidden": "true"}}), "search");
    this.input = search.createEl("input", {type: "search", attr: {placeholder: "搜索名称或表情", "aria-label": "搜索表情",
      role: "combobox", "aria-autocomplete": "list", "aria-expanded": "true"}});
    this.category = bar.createEl("select", {cls: "dropdown", attr: {"aria-label": "表情分类"}});
    for (const [value, text] of Object.entries({"": "全部分类", ...groups})) {
      this.category.createEl("option", {value, text});
    }
    this.grid = this.contentEl.createDiv({cls: "air-emoji-grid", attr: {role: "listbox", tabindex: "0", "aria-label": "表情"}});
    this.grid.id = "air-emoji-" + crypto.randomUUID();
    this.input.setAttribute("aria-controls", this.grid.id);
    this.empty = this.contentEl.createDiv({cls: "air-emoji-empty", text: "没有匹配的表情", attr: {role: "status"}});
    const footer = this.contentEl.createDiv("air-emoji-footer");
    this.name = footer.createSpan("air-emoji-name");
    const page = footer.createDiv("air-emoji-pages");
    const pageButton = (label: string, icon: string, delta: number) => {
      const btn = page.createEl("button", {cls: "clickable-icon", attr: {"aria-label": label, title: label}});
      setIcon(btn, icon);
      btn.onclick = () => { this.select(this.pageStart() + delta * PAGE); this.input.focus(); };
      return btn;
    };
    this.prev = pageButton("上一页", "chevron-left", -1);
    this.count = page.createSpan("air-emoji-count");
    this.next = pageButton("下一页", "chevron-right", 1);
    this.input.oninput = () => this.filter();
    this.category.onchange = () => { this.filter(); this.input.focus(); };
    this.input.onkeydown = event => this.keydown(event);
    this.grid.onkeydown = event => this.keydown(event);
    this.filter();
    this.input.focus();
  }

  private pageStart() { return Math.floor(this.index / PAGE) * PAGE; }

  private filter() {
    const words = this.input.value.toLowerCase().replace(/[:_]/g, " ").trim().split(/\s+/);
    this.matches = emojiChoices().filter(c => (!this.category.value || c.group === this.category.value) &&
      words.every(w => c.search.includes(w)));
    if (!this.input.value.trim() && !this.category.value) {
      const order = new Map([...new Set([...recent, ...readingPicks])].map((glyph, i) => [glyph, i]));
      const first = this.matches.filter(c => order.has(c.glyph)).sort((a, b) => order.get(a.glyph)! - order.get(b.glyph)!);
      this.matches = [...first, ...this.matches.filter(c => !order.has(c.glyph))];
    }
    this.index = 0;
    this.renderPage();
  }

  private renderPage() {
    this.grid.replaceChildren();
    const start = this.pageStart(), total = this.matches.length;
    this.empty.hidden = total > 0;
    this.prev.disabled = start === 0;
    this.next.disabled = start + PAGE >= total;
    this.count.textContent = total ? (start / PAGE + 1) + " / " + Math.ceil(total / PAGE) : "0 / 0";
    this.matches.slice(start, start + PAGE).forEach((choice, offset) => {
      const index = start + offset;
      const cell = this.grid.createDiv({cls: "air-emoji-cell", text: choice.glyph,
        attr: {role: "option", "aria-label": choice.glyph + " " + choice.name, title: choice.name}});
      cell.id = this.grid.id + "-" + index;
      if (this.twitter) twemoji.parse(cell, {className: "air-twemoji"});
      cell.onpointerenter = e => { if (e.pointerType === "mouse") this.select(index); };
      cell.onmousedown = e => e.preventDefault();
      cell.onclick = () => this.insert(choice);
    });
    this.updateActive();
  }

  private updateActive() {
    const cell = this.grid.children[this.index - this.pageStart()];
    this.grid.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
    this.name.textContent = this.matches[this.index]?.name || "";
    if (cell) {
      cell.setAttribute("aria-selected", "true");
      this.input.setAttribute("aria-activedescendant", cell.id);
      this.grid.setAttribute("aria-activedescendant", cell.id);
    } else {
      this.input.removeAttribute("aria-activedescendant");
      this.grid.removeAttribute("aria-activedescendant");
    }
  }
  private select(index: number) {
    if (!this.matches.length) return;
    const oldPage = this.pageStart();
    this.index = Math.max(0, Math.min(index, this.matches.length - 1));
    if (this.pageStart() !== oldPage) this.renderPage();
    else this.updateActive();
  }
  private keydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === "Enter" && this.matches.length) {
      event.preventDefault();
      this.insert(this.matches[this.index]);
      return;
    }
    if (event.currentTarget === this.input) {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") return;
      if (event.key === "ArrowDown" && this.matches.length) {
        event.preventDefault();
        this.grid.focus();
        return;
      }
    }
    const columns = Number(this.grid.ownerDocument.defaultView.getComputedStyle(this.grid).getPropertyValue("--air-emoji-columns")) || 8;
    const steps: Record<string, number> = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns,
      PageUp: -PAGE, PageDown: PAGE};
    if (event.key in steps) {
      event.preventDefault();
      this.select(this.index + steps[event.key]);
      this.grid.children[this.index - this.pageStart()]?.scrollIntoView({block: "nearest"});
    }
  }
  private insert(choice: Choice) {
    this.close();
    const pos = this.editor.getCursor("from");
    this.editor.replaceRange(choice.glyph, pos);
    this.editor.setCursor({...pos, ch: pos.ch + choice.glyph.length});
    const old = recent.indexOf(choice.glyph);
    if (old >= 0) recent.splice(old, 1);
    recent.unshift(choice.glyph);
    if (recent.length > 8) recent.pop();
  }
}

export function registerEmojiPicker(plugin: Plugin, options: {twitterEmoji: boolean}) {
  plugin.addCommand({id: "insert-emoji", name: "插入表情", editorCallback: editor => new EmojiPicker(plugin, editor, options.twitterEmoji).open()});
  plugin.registerMarkdownPostProcessor(el => {
    if (options.twitterEmoji) twemoji.parse(el, {className: "air-twemoji"});
  });
}
