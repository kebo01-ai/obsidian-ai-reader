const assert = require("node:assert/strict");

module.exports = async ({ registerHomepage, TFile }) => {
  const files = new Map(["Home.md", "Index.canvas"].map(path => [path, Object.assign(new TFile(), { path })]));
  const leaves = [];
  const commands = {};
  const spaces = new Map([["spaces://inbox", {}]]);
  let startup = "file:Index.canvas", focused, ribbon;
  const plugin = {
    superstate: { settings: { homepagePath: "" }, spacesIndex: spaces },
    addRibbonIcon: (_icon, _title, callback) => { ribbon = callback; },
    addCommand: command => { commands[command.id] = command.callback; },
    openPath: async (leaf, path) => { leaf.state = { path }; },
    app: {
      vault: { getAbstractFileByPath: path => files.get(path), getConfig: () => startup },
      workspace: {
        iterateAllLeaves: visit => leaves.forEach(visit),
        getLeaf(mode) {
          assert.equal(mode, "tab");
          const leaf = { getRoot: () => "main", getViewState() { return { state: this.state }; },
            async openFile(file) { this.state = { file: file.path }; } };
          leaves.push(leaf);
          return leaf;
        },
        revealLeaf: async () => {},
        setActiveLeaf: leaf => { focused = leaf; },
      },
    },
  };
  registerHomepage(plugin);
  await Promise.all([ribbon(), commands["open-homepage"]()]);
  assert.equal(focused.state.file, "Index.canvas");
  assert.equal(leaves.length, 1);
  startup = "daily";
  await ribbon();
  assert.equal(focused.state.file, "Home.md");
  assert.equal(leaves.length, 2);
  startup = "file:Index.canvas";
  await ribbon();
  assert.equal(focused, leaves[0]);
  plugin.superstate.settings.homepagePath = "spaces://inbox";
  await ribbon();
  await ribbon();
  assert.equal(focused.state.path, "spaces://inbox");
  assert.equal(leaves.length, 3);
  plugin.superstate.settings.homepagePath = "Deleted.md";
  await ribbon();
  assert.equal(leaves.length, 3);
  console.log("  ✓ Homepage follows the vault startup file, preserves tabs, reuses spaces and handles missing targets");
};
