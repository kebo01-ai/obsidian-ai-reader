import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const usage = "npm run deploy -- [--with-theme | --theme-only] [--vault <vault-root> | <vault-plugin-dir>]";

function registryPath() {
  const home = homedir();
  let config = process.env.XDG_CONFIG_HOME || join(home, ".config");
  if (process.platform === "darwin") config = join(home, "Library", "Application Support");
  if (process.platform === "win32") config = process.env.APPDATA || join(home, "AppData", "Roaming");
  return join(config, "obsidian", "obsidian.json");
}

function defaultVault() {
  const registry = registryPath();
  if (!existsSync(registry)) throw new Error("Obsidian has no vault registry. Use --vault <vault-root>.");
  const { vaults } = JSON.parse(readFileSync(registry, "utf8"));
  const roots = new Set(Object.values(vaults ?? {}).map(v => v?.path)
    .filter(path => typeof path === "string" && statSync(path, {throwIfNoEntry: false})?.isDirectory()));
  if (roots.size !== 1) {
    throw new Error(`Found ${roots.size} existing registered vaults. Select one with --vault <vault-root>.`);
  }
  return [...roots][0];
}

function destination(args, id) {
  if (args.length === 1 && !args[0].startsWith("-")) return resolve(args[0]);
  if (args.length && !(args.length === 2 && args[0] === "--vault" && args[1] && !args[1].startsWith("-"))) {
    throw new Error(usage);
  }
  const vault = args.length ? resolve(args[1]) : defaultVault();
  const config = join(vault, ".obsidian");
  if (!statSync(config, {throwIfNoEntry: false})?.isDirectory()) {
    throw new Error(`No .obsidian configuration directory in ${vault}. For a custom configuration directory, pass its plugins/${id} path.`);
  }
  return join(config, "plugins", id);
}

function install(source, dest, files) {
  for (const file of files) {
    if (!statSync(join(source, file), {throwIfNoEntry: false})?.isFile()) {
      throw new Error(`Missing ${file} in ${source}. Check sources and run npm run build for the plugin.`);
    }
  }
  mkdirSync(dest, {recursive: true});
  const staging = mkdtempSync(join(dest, ".install-"));
  try {
    for (const file of files) copyFileSync(join(source, file), join(staging, file));
    for (const file of files) renameSync(join(staging, file), join(dest, file));
  } finally {
    rmSync(staging, {recursive: true, force: true});
  }
  console.log(`Installed ${basename(dest)} in ${dest}`);
}

function deploy(args) {
  const mode = args.filter(x => x === "--theme-only" || x === "--with-theme");
  if (mode.length > 1) throw new Error(usage);
  const id = JSON.parse(readFileSync(join(project, "manifest.json"), "utf8")).id;
  const dest = destination(args.filter(x => x !== mode[0]), id);
  if (basename(dest) !== id || basename(dirname(dest)) !== "plugins" ||
      !statSync(dirname(dirname(dest)), {throwIfNoEntry: false})?.isDirectory()) {
    throw new Error(`Expected an existing vault configuration directory followed by plugins/${id}.`);
  }
  if (mode[0] !== "--theme-only") install(project, dest, ["main.js", "styles.css", "manifest.json"]);
  if (mode.length) {
    const theme = "AI 工作台";
    install(join(project, "themes", theme), join(dirname(dirname(dest)), "themes", theme), ["theme.css", "manifest.json"]);
  }
}

try {
  deploy(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
