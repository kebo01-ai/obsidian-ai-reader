import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

const themeName = "Reading Atlas";
const oldThemeName = "AI 工作台";

function ownedManifest(directory, names, author) {
  try {
    if (!lstatSync(directory).isDirectory()) return;
    const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
    if (manifest.author === author && names.includes(manifest.name)) return manifest;
  } catch {
    // Other themes, including incomplete installations, stay where they are.
  }
}

function writeAtomic(path, content) {
  const staging = mkdtempSync(join(dirname(path), ".install-"));
  try {
    const temp = join(staging, basename(path));
    writeFileSync(temp, content);
    renameSync(temp, path);
  } finally {
    rmSync(staging, {recursive: true, force: true});
  }
}

function installTheme(config) {
  const source = join(project, "themes", themeName);
  const manifestText = readFileSync(join(source, "manifest.json"), "utf8");
  const published = JSON.parse(manifestText);
  const stylesheet = readFileSync(join(source, "theme.css"));
  const digest = data => createHash("sha256").update(data).digest("hex");
  const upstream = digest(stylesheet);
  const legacy = join(config, "themes", oldThemeName);
  const dest = join(config, "themes", themeName);
  const old = ownedManifest(legacy, [oldThemeName], published.author);
  // Also recognize a directory moved by an interrupted rename.
  let current = ownedManifest(dest, [themeName, oldThemeName], published.author);
  if (lstatSync(dest, {throwIfNoEntry: false}) && !current) {
    throw new Error(`A different theme already occupies ${dest}. Choose a different folder for it before installing ${themeName}.`);
  }
  const appearancePath = join(config, "appearance.json");
  const appearance = existsSync(appearancePath) && JSON.parse(readFileSync(appearancePath, "utf8"));
  const switchSelection = appearance?.cssTheme === oldThemeName && (old || !existsSync(legacy));

  if (old && !current) {
    renameSync(legacy, dest);
    current = old;
  } else {
    mkdirSync(dest, {recursive: true});
  }
  // A previous bundled hash distinguishes an upgrade from a locally edited stylesheet.
  const stampPath = join(dest, ".upstream-css-sha256");
  const previous = existsSync(stampPath) ? readFileSync(stampPath, "utf8").trim() : "";
  const cssPath = join(dest, "theme.css");
  const installed = existsSync(cssPath) ? digest(readFileSync(cssPath)) : "";
  if (!installed || (installed !== upstream && installed === previous)) writeAtomic(cssPath, stylesheet);
  else if (installed !== upstream) console.log(`Preserved local stylesheet in ${dest}`);
  const hasExtraFields = Object.keys(current ?? {}).some(key => !Object.hasOwn(published, key));
  writeAtomic(join(dest, "manifest.json"), hasExtraFields ? JSON.stringify({...current, ...published}, null, 2) + "\n" : manifestText);
  writeAtomic(stampPath, upstream + "\n");
  if (switchSelection) {
    appearance.cssTheme = themeName;
    writeAtomic(appearancePath, JSON.stringify(appearance, null, 2) + "\n");
  }
  console.log(`Installed ${themeName} in ${dest}`);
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
  if (mode.length) installTheme(dirname(dirname(dest)));
}

try {
  deploy(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
