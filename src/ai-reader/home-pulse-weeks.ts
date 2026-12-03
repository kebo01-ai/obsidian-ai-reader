import { dayDate, PulseIndex } from "./home-pulse-data";

type Calendar = ReturnType<PulseIndex["calendar"]>;
type Day = Calendar["days"][number];
const shortDate = (day: number) => {
  const d = dayDate(day);
  return (d.getUTCMonth() + 1) + "/" + d.getUTCDate();
};

/** Weeks use the same Monday-aligned columns and clipped date bounds as the calendar. */
export function summarizeWeeks(data: Calendar) {
  const weeks = Array.from({length: data.weeks}, () => ({files: 0, chats: 0, days: [] as Day[]}));
  data.days.forEach((d, i) => {
    const week = weeks[Math.floor((i + data.offset) / 7)];
    week.files += d.files;
    week.chats += d.conversations;
    week.days.push(d);
  });
  return weeks;
}

export class WeeklyPulse {
  private weekDay?: number;

  constructor(private root: HTMLElement, private openDay: (day: number) => void) {}

  draw(data: Calendar, hasChats: boolean) {
    const root = this.root;
    const focusKey = (root.ownerDocument.activeElement as HTMLElement)?.dataset.weekKey;
    root.empty();
    const weeks = summarizeWeeks(data);
    let index = weeks.findIndex(w => w.days.some(d => d.day === this.weekDay));
    if (index < 0) index = Math.floor((data.latestDay - data.start + data.offset) / 7);
    const last = weeks.length - 1;
    const max = Math.max(1, ...weeks.map(w => w.files + w.chats));
    const legend = root.createDiv("air-weeks-legend");
    legend.createSpan({text: "每周更新"});
    legend.createSpan({cls:"air-week-notes", text:"笔记"});
    if (hasChats) legend.createSpan({cls:"air-week-chats", text:"对话"});

    const chart = root.createDiv("air-weeks-plot");
    const axis = chart.createDiv({cls:"air-weeks-axis", attr:{"aria-hidden":"true"}});
    axis.createSpan({text:String(max)});
    axis.createSpan({text:"0"});
    const viewport = chart.createDiv("air-weeks-viewport");
    const bars = viewport.createDiv({cls:"air-weeks-bars", attr:{role:"group", "aria-label":"每周更新条数，方向键选择周"}});
    bars.style.setProperty("--weeks", String(weeks.length));
    const buttons = weeks.map((w, i) => {
      const label = shortDate(w.days[0].day) + " – " + shortDate(w.days[w.days.length-1].day);
      const title = label + " · " + w.files + " 篇笔记" + (hasChats ? "，" + w.chats + " 段对话" : "");
      const btn = bars.createEl("button", {cls:"air-week", attr:{type:"button", "data-week-key":"w" + w.days[0].day,
        title, "aria-label":title, "aria-pressed":String(i === index)}});
      btn.tabIndex = i === index ? 0 : -1;
      if (w.chats) btn.createSpan("air-week-chats").style.height = (100 * w.chats / max) + "%";
      if (w.files) btn.createSpan("air-week-notes").style.height = (100 * w.files / max) + "%";
      btn.onclick = () => choose(i);
      btn.onkeydown = e => {
        const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
        if (!step && e.key !== "Home" && e.key !== "End") return;
        e.preventDefault();
        e.stopPropagation();
        const next = step ? Math.max(0, Math.min(last, i + step)) : e.key === "Home" ? 0 : last;
        choose(next);
        buttons[next].focus();
      };
      return btn;
    });
    const labels = viewport.createDiv("air-weeks-dates");
    labels.style.setProperty("--weeks", String(weeks.length));
    let lastMonth: number, lastLabel = -8;
    weeks.forEach((w, i) => {
      const d = dayDate(w.days[0].day), month = d.getUTCMonth();
      if (month !== lastMonth && i-lastLabel >= (weeks.length > 40 ? 5 : 2) && i < weeks.length-1) {
        labels.createSpan({text: (month+1) + "月"}).style.gridColumn = String(i+1);
        lastLabel = i;
      }
      lastMonth = month;
    });
    const detail = root.createDiv("air-week-detail");
    const choose = (next: number) => {
      buttons[index].tabIndex = -1;
      buttons[index].setAttribute("aria-pressed","false");
      index = next;
      buttons[index].tabIndex = 0;
      buttons[index].setAttribute("aria-pressed","true");
      const {days, files, chats} = weeks[index];
      this.weekDay = days[0].day;
      detail.empty();
      const caption = detail.createDiv("air-week-caption");
      caption.createEl("strong", {text: shortDate(days[0].day) + " – " + shortDate(days[days.length-1].day)});
      caption.createSpan({text: files + " 篇笔记" + (hasChats ? " · " + chats + " 段对话" : "")});
      const daysEl = detail.createDiv("air-week-days");
      days.forEach(d => {
        const date = shortDate(d.day);
        const btn = daysEl.createEl("button", {attr:{type:"button", "data-week-key":"d" + d.day,
          "aria-label":date + "，查看 " + d.count + " 条记录"}});
        btn.createSpan({text: date});
        btn.createEl("strong", {text: String(d.count)});
        btn.onclick = () => this.openDay(d.day);
      });
    };
    choose(index);
    if (viewport.scrollWidth > viewport.clientWidth) {
      viewport.scrollLeft = Math.max(0, (index + .5) / weeks.length * viewport.scrollWidth - viewport.clientWidth / 2);
    }
    if (focusKey) root.querySelector<HTMLElement>('[data-week-key="' + focusKey + '"]')?.focus({preventScroll:true});
  }
}
