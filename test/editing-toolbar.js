const assert = require("node:assert/strict");
const { mkdtemp, readFile, writeFile, stat, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

module.exports = async ({ ToolbarSettingsStore }) => {
  const dir = await mkdtemp(join(tmpdir(), "ai-reader-toolbar-"));
  try {
    const current = join(dir, "editing-toolbar.json"), legacy = join(dir, "data.json");
    const initial = { menuCommands: [{ id: "editing-toolbar:toggle-bold" }], enableTopToolbar: true };
    const store = new ToolbarSettingsStore(current, legacy);
    assert.equal(await store.load(), null);
    await writeFile(legacy, JSON.stringify(initial));
    const settings = await store.load();
    assert.deepEqual(settings, initial);
    const first = store.save(settings);
    settings.enableTopToolbar = false;
    await Promise.all([first, store.save(settings)]);
    const inode = (await stat(current)).ino;
    await store.save(settings);
    assert.equal((await stat(current)).ino, inode, "Unchanged settings should not replace the file");
    await rm(legacy);
    assert.deepEqual(await new ToolbarSettingsStore(current, legacy).load(), settings);
    await writeFile(current, "invalid json");
    await assert.rejects(store.load(), SyntaxError);
    assert.equal(await readFile(current, "utf8"), "invalid json");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
