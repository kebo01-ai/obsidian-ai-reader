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
exports.run = async ({Conversations, cachedConversationMetadata, legacyCacheKey}) => {
  const source = {path: "Library/论文 A.md"};
  const app = appFixture([source]), a = app.vault.adapter;
  // The homepage only reads cached headers, even before the plugin initializes.
  assert.equal(cachedConversationMetadata(app, "ai-reader"), undefined);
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
  // A warm catalog validates headers in bounded batches and rereads only files
  // whose size or mtime changed, without exposing filesystem completion order.
  for (let i = 0; i < 8; i++) await store.save(store.draft("Other.md"), messages);
  const order = [...store.items.keys()];
  const changed = store.items.get(order[2]);
  const changedPath = plugin + "/conversations/" + changed.id + ".json";
  const record = JSON.parse(await a.read(changedPath));
  await a.write(changedPath, JSON.stringify({...record, title: "Updated outside the plugin"}));
  const stat = a.stat, read = a.read, bodyReads = [];
  let inFlight = 0, peak = 0;
  a.stat = async path => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    try {
      await new Promise(resolve => setImmediate(resolve));
      return await stat(path);
    } finally { inFlight--; }
  };
  a.read = async path => { bodyReads.push(path); return read(path); };
  const catalog = new Conversations(app, "ai-reader");
  await catalog.ready();
  assert.equal(peak, 4);
  assert.deepEqual([...catalog.items.keys()], order);
  assert.deepEqual(bodyReads, [changedPath]);
  assert.equal(catalog.items.get(changed.id).title, "Updated outside the plugin");
  const unavailable = plugin + "/conversations/" + changed.id + ".json";
  const missing = new Error("ENOENT: removed after the directory listing");
  a.stat = async path => { if (path === unavailable) throw missing; return stat(path); };
  const partial = new Conversations(app, "ai-reader"), errors = [];
  partial.report = (file, error) => errors.push([file, error]);
  await partial.ready();
  assert.deepEqual([...partial.items.keys()], order.filter(id => id !== changed.id));
  assert.deepEqual(errors, [[unavailable, missing]]);
  console.log("Conversation migration, restart, folder rename and ordered writes OK");
};
