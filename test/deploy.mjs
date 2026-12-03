import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "ai-reader-deploy-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const home = join(root, "home");
  const appData = join(home, "AppData", "Roaming");
  const xdg = join(home, ".config");
  const config = process.platform === "win32" ? appData :
    process.platform === "darwin" ? join(home, "Library", "Application Support") : xdg;
  const registry = join(config, "obsidian", "obsidian.json");
  mkdirSync(dirname(registry), {recursive: true});
  const script = join(root, "scripts", "deploy.mjs");
  mkdirSync(dirname(script));
  copyFileSync(new URL("../scripts/deploy.mjs", import.meta.url), script);
  writeFileSync(join(root, "manifest.json"), JSON.stringify({id: "ai-reader"}));
  writeFileSync(join(root, "main.js"), "built code");
  writeFileSync(join(root, "styles.css"), "built styles");
  return {
    root,
    vault(name, configDir = ".obsidian") {
      const vault = join(root, name);
      mkdirSync(join(vault, configDir), {recursive: true});
      return vault;
    },
    register(...paths) {
      writeFileSync(registry, JSON.stringify({vaults: Object.fromEntries(paths.map((path, i) => [i, {path}]))}));
    },
    run(...args) {
      return spawnSync(process.execPath, [script, ...args], {cwd: home, encoding: "utf8",
        env: {...process.env, HOME: home, USERPROFILE: home, APPDATA: appData, XDG_CONFIG_HOME: xdg}});
    },
  };
}
const pluginDir = (vault, config = ".obsidian") => join(vault, config, "plugins", "ai-reader");

test("one registered vault receives the build and keeps its settings", t => {
  const f = fixture(t);
  const vault = f.vault("my notes");
  f.register(vault, join(f.root, "removed vault"));
  const dest = pluginDir(vault);
  mkdirSync(dest, {recursive: true});
  writeFileSync(join(dest, "data.json"), "settings");
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  for (const file of ["main.js", "styles.css", "manifest.json"]) {
    assert.deepEqual(readFileSync(join(dest, file)), readFileSync(join(f.root, file)));
  }
  assert.equal(readFileSync(join(dest, "data.json"), "utf8"), "settings");
});

test("missing or ambiguous registration requires an explicit vault", t => {
  const f = fixture(t);
  const a = f.vault("first");
  const b = f.vault("second");
  assert.notEqual(f.run().status, 0);
  f.register(a, b);
  assert.notEqual(f.run().status, 0);
  assert.equal(existsSync(pluginDir(a)), false);
  assert.equal(existsSync(pluginDir(b)), false);
  assert.equal(f.run("--vault", b).status, 0);
  assert.equal(existsSync(pluginDir(b)), true);
  assert.equal(existsSync(pluginDir(a)), false);
  const typo = join(f.root, "typo");
  assert.notEqual(f.run("--vault", typo).status, 0);
  assert.equal(existsSync(typo), false);
});

test("explicit plugin directory supports a custom vault configuration", t => {
  const f = fixture(t);
  const dest = pluginDir(f.vault("research", ".desktop"), ".desktop");
  assert.equal(f.run(dest).status, 0);
  rmSync(join(f.root, "styles.css"));
  writeFileSync(join(f.root, "main.js"), "unfinished build");
  assert.notEqual(f.run(dest).status, 0);
  assert.equal(readFileSync(join(dest, "main.js"), "utf8"), "built code");
});

test("theme installs independently and coexists with plugin updates and vault appearance", t => {
  const f = fixture(t);
  const source = join(f.root, "themes", "AI 工作台");
  mkdirSync(source, {recursive: true});
  writeFileSync(join(source, "theme.css"), "body{}");
  writeFileSync(join(source, "manifest.json"), JSON.stringify({name: "AI 工作台"}));
  const vault = f.vault("theme");
  const config = join(vault, ".obsidian"), appearance = join(config, "appearance.json");
  writeFileSync(appearance, '{"cssTheme":"previous"}');
  assert.equal(f.run("--theme-only", "--vault", vault).status, 0);
  assert.equal(existsSync(pluginDir(vault)), false);
  assert.equal(readFileSync(join(config, "themes", "AI 工作台", "theme.css"), "utf8"), "body{}");
  assert.equal(f.run("--vault", vault, "--with-theme").status, 0);
  assert.equal(existsSync(join(pluginDir(vault), "main.js")), true);
  assert.equal(readFileSync(appearance, "utf8"), '{"cssTheme":"previous"}');
});
