const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

module.exports = async function testLocalReaderSettings(api) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ai-reader-settings-"));
  try {
    const link = path.join(dir, "reader-settings.local.json");
    const file = path.join(dir, "private.json");
    assert.equal(await api.readerSettingsTarget(link), null);
    await fs.symlink("private.json", link);
    await assert.rejects(api.readerSettingsTarget(link), {code: "ENOENT"});
    await fs.writeFile(file, JSON.stringify({model: "before"}), {mode: 0o600});
    const target = await api.readerSettingsTarget(link);
    assert.deepEqual(await api.readLocalReaderSettings(target), {model: "before"});
    await api.writeLocalReaderSettings(target, {model: "after"});
    assert.deepEqual(await api.readLocalReaderSettings(link), {model: "after"});
    assert((await fs.lstat(link)).isSymbolicLink());
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    console.log("Local reader settings remain external across saves");
  } finally { await fs.rm(dir, {recursive: true, force: true}); }
};
