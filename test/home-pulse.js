const assert = require("node:assert/strict");

module.exports = async ({PulseIndex, dayNumber, HomeActivity, HomePulseSource, TFile, summarizeWeeks}) => {
  const now = new Date(2026, 10, 2, 9);
  const today = dayNumber(now);
  const pulse = new PulseIndex();
  const file = Object.assign(new TFile(), {extension: "md", basename: "A", path: "A.md", stat: {mtime: +now}});
  pulse.updateNote(file);
  assert.equal(pulse.updateNote(file), false);
  file.stat.mtime = +new Date(2026, 9, 31, 23);
  assert.equal(pulse.updateNote(file), true);
  pulse.setConversations([[0, 29], [1, 31], [2, 31]].map(([id, day]) => ({id: String(id), updated: +new Date(2026, 9, day)})));
  let calendar = pulse.calendar(today, 90);
  assert.deepEqual([calendar.notes, calendar.chats, calendar.active], [1, 3, 2]);
  assert.equal(calendar.days.at(-3).count, 3);
  assert.equal(calendar.days.at(-1).count, 0);
  assert.equal(calendar.offset, (new Date(2026, 7, 5).getDay() + 6) % 7);
  assert.equal(pulse.resume.id, "1");
  assert.equal(calendar.latestDay, today - 2);
  pulse.updateNote(file, true);
  assert.deepEqual([...pulse.notesOn(today - 2)], []);
  const year = pulse.calendar(dayNumber(new Date(2024, 11, 31)), 365);
  assert.equal(year.days.length, 365);
  assert.equal(year.days[0].day, dayNumber(new Date(2024, 0, 2)));
  assert.equal(year.weeks, 53);

  // Jan 1 2027 is Friday. The last bar spans both calendar years and only the first five days of this week.
  const boundary = new PulseIndex();
  const time = (month, date) => +new Date(2026, month, date, 12);
  const asNote = (name, mtime) => Object.assign(new TFile(), {extension: "md", basename: name, path: name + ".md", stat: {mtime}});
  [time(11,27), time(11,28), time(11,31), time(12,2)].forEach((mtime,i) => boundary.updateNote(asNote("Edge" + i, mtime)));
  boundary.setConversations([{id: "new-year", updated: time(12,1)}]);
  const clipped = boundary.calendar(dayNumber(new Date(time(12,1))), 90);
  const weeks = summarizeWeeks(clipped);
  assert.deepEqual(weeks.at(-1).days.map(d => d.day), [28,29,30,31,32].map(date => dayNumber(new Date(time(11,date)))));
  assert.deepEqual([weeks.at(-1).files, weeks.at(-1).chats], [2,1]);
  assert.equal(weeks[0].days[0].day, clipped.start);
  assert.equal(weeks.flatMap(w => w.days).length, 90);
  assert.equal(weeks.reduce((total, w) => total + w.files + w.chats, 0), clipped.notes + clipped.chats);

  // Exercise the real UI against Obsidian-style metadata + an on-demand conversation catalog.
  const {document, HTMLElement} = require("linkedom").parseHTML("<html><body></body></html>");
  function create(tag, options = {}) {
    const el = this.ownerDocument.createElement(tag);
    if (typeof options === "string") options = {cls: options};
    if (options.cls) el.className = options.cls;
    if (options.text) el.textContent = options.text;
    for (const [name, value] of Object.entries(options.attr || {})) el.setAttribute(name, value);
    this.append(el);
    return el;
  }
  Object.assign(HTMLElement.prototype, {createEl: create, empty() { this.replaceChildren(); },
    createDiv(o) { return create.call(this, "div", o); }, createSpan(o) { return create.call(this, "span", o); }});
  const handlers = new Map();
  const on = (event, fn) => { handlers.set(event, fn); return () => handlers.delete(event); };
  const cleanup = [];
  let layout, scans = 0, opened;
  file.stat.mtime = Date.now();
  const earlier = new Date();
  earlier.setDate(earlier.getDate() - 100);
  const archive = asNote("B", +earlier);
  const records = new Map([
    ["chat-1", {id: "chat-1", title: "A chat", updated: Date.now(), path: file.path}],
    ["chat-2", {id: "chat-2", title: "B chat", updated: +earlier, path: archive.path}],
  ]);
  const app = {loadLocalStorage() {}, saveLocalStorage() {},
    vault: {on, offref: release => release(), getMarkdownFiles() { scans++; return [file, archive]; }, getAbstractFileByPath: p => p === file.path ? file : archive},
    workspace: {on, offref: release => release(), onLayoutReady(f) { layout = f; }}};
  const reader = {conversations: {items: records},
    async openHistory() { handlers.get("ai-reader:catalog-changed")(records); },
    async openStoredConversation(id) { opened = id; }};
  const source = new HomePulseSource(app, "fixture");
  const panel = new HomeActivity(document.body, app, source, () => reader);
  panel.register = panel.registerEvent = f => cleanup.push(f);
  const find = s => document.querySelector(s);
  const cells = () => document.querySelectorAll(".air-pulse-cell");
  try {
    panel.onload();
    assert.equal(scans, 0);
    assert.equal(cells().length, 0);
    layout();
    await new Promise(r => setTimeout(r, 45));
    assert.equal(scans, 1);
    assert.equal(cells().length, 365);
    // A second visible embed shares live buckets and listeners. Its teardown must not cancel the first.
    let secondUpdates = 0;
    const unsubscribe = source.subscribe(() => secondUpdates++);
    assert.equal(secondUpdates, 1);
    assert.equal(scans, 1);
    unsubscribe();
    assert.ok(handlers.has("modify"));

    assert.match(find(".air-pulse-caption").textContent, /对话索引待载入/);
    find('[aria-label="统计范围"] button').click();
    assert.equal(cells().length, 90);
    const last = cells()[89];
    last.click();
    assert.match(find(".air-pulse-detail").textContent, /A笔记/);
    find(".air-pulse-history").click();
    await new Promise(r => setTimeout(r, 160));
    assert.equal(find(".air-pulse-resume").hidden, false);
    assert.match(find(".air-pulse-detail").textContent, /A chat/);
    find(".air-pulse-resume").click();
    assert.equal(opened, "chat-1");
    handlers.get("ai-reader:catalog-changed")(records, "chat-2");
    await new Promise(r => setTimeout(r, 160));
    assert.match(find(".air-pulse-resume").textContent, /B chat/);
    find(".air-pulse-resume").click();
    assert.equal(opened, "chat-2");
    assert.match(cells()[0].getAttribute("aria-label"), /0 段对话/);
    // Drill into a week that only the year range contains. Recover the exact date, note and conversation.
    find('[aria-label="图表类型"] button:last-child').click();
    assert.equal(find(".air-pulse-viewport").hidden, true);
    const quarterCols = document.querySelectorAll(".air-week").length;
    find('[aria-label="统计范围"] button:last-child').click();
    assert.ok(document.querySelectorAll(".air-week").length > quarterCols);
    const earlierDay = dayNumber(earlier);
    const monday = earlierDay - ((earlier.getDay() + 6) % 7);
    const bar = find('[data-week-key="w' + monday + '"]');
    bar.click();
    assert.match(bar.getAttribute("aria-label"), /1 篇笔记，1 段对话/);
    assert.equal(bar.getAttribute("aria-pressed"), "true");
    assert.equal(bar.querySelector(".air-week-notes").style.height, "50%");
    assert.equal(bar.querySelector(".air-week-chats").style.height, "50%");
    const drill = find('[data-week-key="d' + earlierDay + '"]');
    assert.match(drill.getAttribute("aria-label"), /查看 2 条记录/);
    drill.click();
    assert.equal(find(".air-weeks").hidden, true);
    assert.equal(find(".air-pulse-viewport").hidden, false);
    assert.equal(find('[data-day="' + earlierDay + '"]').getAttribute("aria-pressed"), "true");
    assert.deepEqual([...document.querySelectorAll(".air-pulse-source")].map(b => b.dataset.key), [archive.path, "chat-2"]);
    find('.air-pulse-source[data-key="chat-2"]').click();
    assert.equal(opened, "chat-2");
    find('[aria-label="统计范围"] button').click();
    assert.equal(find(".air-pulse-detail").hidden, true);
    const todayCell = cells()[89];
    todayCell.click();
    assert.equal(scans, 1);
    handlers.get("delete")(file);
    await new Promise(r => setTimeout(r, 160));
    assert.equal(find(".air-pulse-detail").querySelectorAll(".air-pulse-source").length, 1);
    assert.strictEqual(cells()[89], todayCell);
  } finally {
    cleanup.reverse().forEach(f => f());
  }
  assert.equal(handlers.size, 0);

  // Obsidian can retain Live Preview behind a visible Reading View.
  // A hidden duplicate must not scan the vault on startup.
  const win = document.defaultView, original = win.IntersectionObserver;
  let visibility, disconnected = false;
  win.IntersectionObserver = class {
    constructor(callback) { visibility = shown => callback([{isIntersecting: shown}]); }
    observe() {}
    disconnect() { disconnected = true; }
  };
  const hiddenPanel = new HomeActivity(document.body, app, source, () => reader);
  const hiddenCleanup = [];
  hiddenPanel.register = hiddenPanel.registerEvent = f => hiddenCleanup.push(f);
  try {
    hiddenPanel.onload();
    layout();
    visibility(false);
    await new Promise(r => setTimeout(r, 45));
    assert.equal(scans, 1);
    assert.equal(cells().length, 0);
    visibility(true);
    await new Promise(r => setTimeout(r, 45));
    assert.equal(scans, 2);
    assert.equal(cells().length, 365);
  } finally {
    hiddenCleanup.reverse().forEach(f => f());
    if (original) win.IntersectionObserver = original;
    else delete win.IntersectionObserver;
  }
  assert.ok(disconnected);
  console.log("Knowledge pulse date windows, metadata lifecycle, deferred render, partial weeks, weekly drill-down and exact session resume OK");
};
