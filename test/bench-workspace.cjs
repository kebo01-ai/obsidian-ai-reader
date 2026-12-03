// Run from the developer checkout: node --expose-gc test/bench-workspace.cjs [source-checkout]
// For a baseline, pass a clean checkout of the earlier revision. Dependencies come
// from this script's checkout. All fixtures are synthetic and live only in memory.
const {createHash} = require("node:crypto");
const {mkdtempSync, rmSync} = require("node:fs");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {performance} = require("node:perf_hooks");
const esbuild = require("esbuild");

const repo = path.resolve(__dirname, "..");
const source = process.argv[2] ? path.resolve(process.argv[2]) : repo;
const temp = mkdtempSync(path.join(tmpdir(), "ai-reader-workspace-bench-"));

function fixtures(parser) {
  const settings = {enableFolderNote: false, hiddenExtensions: [], hiddenFiles: [],
    spaceSubFolder: ".space", spacesFolder: "Spaces", fmKeyAlias: "aliases"};
  const spaces = new Map(), files = new Map();
  const addSpace = (p, metadata = {}) => spaces.set(p, {
    path: p, name: p, metadata, contexts: [], space: {path: p, notePath: p + "/" + p + ".md"},
  });
  for (let i = 0; i < 400; i++) addSpace("Shelf" + i);
  for (let i = 0; i < 4000; i++) {
    const parent = "Shelf" + i % 400, p = parent + "/N" + i + ".md";
    files.set(p, {file: {path:p, extension:"md"}, parent, type:"file", subtype:"md", label:{name:"N"+i}});
  }
  for (let i = 0; i < 10; i++) addSpace("Collection" + i, {links:[...files.keys()].filter((_,j) => j%10 === i)});

  const members = [...files.keys()].slice(0, 2000);
  return {
    "4000 files, 410 spaces": () => parser.parseAllMetadata(files, settings, spaces, new Map()),
    "2000 ranked rows with distinct links": () => {
      const rows = members.map((p,i) => ({File:p, Ref:JSON.stringify(["[[Source" + i + "]]"])}));
      const table = {schema:{id:"def"}, cols:[{name:"Ref",type:"link"}], rows};
      return parser.parseContextTableToCache({path:"Folder"}, {files:table}, [...members], true, new Map(), {}, undefined, settings, new Map(), {});
    },
  };
}

try {
  const bundle = path.join(temp, "parser.cjs");
  esbuild.buildSync({
    absWorkingDir: source,
    stdin: {contents:'export { parseAllMetadata, parseContextTableToCache } from "./src/makemd/core/superstate/cacheParsers";',
      sourcefile:"bench-entry.ts", resolveDir:source},
    tsconfig: path.join(source, "tsconfig.json"), nodePaths: [path.join(repo, "node_modules")],
    alias: {obsidian: path.join(source, "test/stub-obsidian.js")},
    bundle:true, format:"cjs", platform:"node", outfile:bundle, logLevel:"error",
  });
  console.log("Node", process.version, "|", source, "| explicit GC", !!global.gc);
  for (const [name, run] of Object.entries(fixtures(require(bundle)))) {
    let result = run();
    const times = [];
    for (let i = 0; i < 7; i++) {
      global.gc?.();
      const start = performance.now();
      result = run();
      times.push(performance.now() - start);
    }
    const median = [...times].sort((a,b) => a-b)[3];
    const hash = createHash("sha256").update(JSON.stringify(result)).digest("hex").slice(0,12);
    console.log(name, "| median", median.toFixed(1), "ms | all ms", times.map(t => t.toFixed(1)).join(", "),
      "| result sha256", hash);
  }
} finally {
  rmSync(temp, {recursive:true, force:true});
}
