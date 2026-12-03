const assert = require("node:assert/strict");

function appFixture(files = []) {
  const disk = new Map(), state = new Map();
  let clock = 0;
  const adapter = {
    async exists(p) { return disk.has(p); },
    async mkdir(p) { disk.set(p, null); },
    async list(p) { return {files: [...disk.keys()].filter(f => f.startsWith(p + "/") && !f.slice(p.length + 1).includes("/") && disk.get(f)), folders: []}; },
    async stat(p) { return disk.get(p)?.stat; },
    async write(p, data) { disk.set(p, {data, stat: {size: data.length, mtime: ++clock}}); },
    async read(p) { return disk.get(p).data; },
  };
  return {vault: {adapter, configDir: ".obsidian", getFiles: () => files, getFileByPath: path => files.find(f => f.path === path)},
    loadLocalStorage: k => state.get(k), saveLocalStorage: (k, v) => state.set(k, structuredClone(v))};
}
exports.appFixture = appFixture;
exports.run = async ({Conversations, cachedConversationMetadata, conversationActivity, legacyCacheKey}) => {
  const source = {path: "Library/论文 A.md"};
  const app = appFixture([source]), a = app.vault.adapter;
  // The homepage only reads cached headers, even before the plugin initializes.
  assert.equal(cachedConversationMetadata(app, "ai-reader"), undefined);
  const now = new Date(2026, 10, 2, 9);
  const dates = [[19, 23], [20, 0], [31, 0], [31, 23]];
  const records = dates.map(([date,hour],i) => ({id: String(i), path: source.path, title: "Topic", updated: +new Date(2026,9,date,hour)}));
  const {counts, latest, total} = conversationActivity(records, now);
  assert.equal(total, 3);
  assert.equal(counts[0], 1);
  assert.equal(counts[11], 2);
  assert.equal(latest.id, "3");
  const plugin = ".obsidian/plugins/ai-reader", cache = plugin + "/cache";
  await a.mkdir(cache);
  const old = cache + "/" + legacyCacheKey(source.path) + "-chat.json";
  const messages = [{role: "user", content: "机制是怎样的？"}, {role: "assistant", content: "回答"}];
  await a.write(old, JSON.stringify({date: "2026-11-01", messages}));
  await a.write(cache + "/missing-chat.json", JSON.stringify({messages: messages.slice(0,1)}));
  const store = new Conversations(app, "ai-reader");
  await Promise.all([store.ready(), store.ready()]);
  assert.equal(store.items.size, 2);
  const item = store.recent(source.path)[0];
  assert.deepEqual(await store.messages(item), messages);
  const more = store.draft(source.path);
  await store.save(more, messages.slice(0,1));
  assert.notEqual(more.id, item.id);
  store.select(item.id);
  const before = await a.read(old);
  const r = store.rename("Library", "Papers");
  await r;
  assert.equal(item.path, "Papers/论文 A.md");
  const w1 = store.save(item, messages), w2 = store.save(item, []);
  await Promise.all([w1, w2]);
  const cached = cachedConversationMetadata(app, "ai-reader");
  assert.equal(cached.length, 3);
  assert.ok(cached.every(header => !("messages" in header)));
  const reopened = new Conversations(app, "ai-reader");
  await reopened.ready();
  assert.equal(reopened.lastId, item.id);
  assert.equal(reopened.recent("Papers/论文 A.md").length, 2);
  assert.equal(reopened.items.size, 3);
  assert.deepEqual(await reopened.messages(item), []);
  assert.equal(await a.read(old), before);
  console.log("Conversation migration, restart, folder rename and ordered writes OK");
};
