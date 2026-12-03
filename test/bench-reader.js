/* Run after npm test. The test bundle exercises the production algorithms. */
const {performance} = require("node:perf_hooks");
const assert = require("node:assert/strict");
const bundle = require(process.env.READER_BENCH_BUNDLE || "./_bundle.cjs");
const {buildRetrievedContext, createFormulaContext, runFormulaWithContext} = bundle;

const blocks = Array.from({length:1800}, (_, i) => ({
  id: i, type: i % 30 ? "paragraph" : "heading", line: i,
  text: "训练方法 reader model document scope ".repeat(6) + " section" + (i % 47) + (i === 1712 ? " raremarker" : ""),
}));
const query = q => {
  const start = performance.now();
  buildRetrievedContext(blocks, q, 6000);
  return performance.now() - start;
};
const cold = query("section23");
const warm = Array.from({length:50}, (_, i) => query("section" + i % 47)).sort((a,b) => a-b);
const common = Array.from({length:50}, () => query("训练 model")).sort((a,b) => a-b);
assert(buildRetrievedContext(blocks, "raremarker", 6000).includes("raremarker"));

const context = createFormulaContext(), paths = new Map(), spaces = {map:new Map(), invMap:new Map()};
const times = Array.from({length:8}, () => {
  const start = performance.now();
  for (let i = 0; i < 1000; i++) {
    assert.equal(Number(runFormulaWithContext(context, paths, spaces, "a * 2 + b", {}, {a:i,b:1})), 2*i+1);
  }
  return performance.now() - start;
});
console.table({
  "First retrieval (ms)": cold.toFixed(2),
  "Repeated retrieval median (ms)": warm[25].toFixed(2),
  "Repeated retrieval p95 (ms)": warm[47].toFixed(2),
  "Common-term retrieval median (ms)": common[25].toFixed(2),
  "1,000 formula rows median (ms)": times.slice(1).sort((a,b) => a-b)[3].toFixed(2),
});


// Add --catalog to compare actual local filesystem I/O. The first two runs
// prime the OS cache; "cold" refers only to the device-local metadata catalog.
async function benchmarkCatalog() {
  const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "reader-catalog-bench-"));
  const dir = ".obsidian/plugins/reader/conversations";
  const resolve = p => path.join(root, p);
  let state;
  const adapter = {
    exists: async p => {
      try { await fs.access(resolve(p)); return true; }
      catch (e) { if (e.code === "ENOENT") return false; throw e; }
    },
    list: async p => ({files: (await fs.readdir(resolve(p))).map(name => p + "/" + name)}),
    stat: async p => {
      const stat = await fs.stat(resolve(p));
      return {mtime: stat.mtimeMs, size: stat.size};
    },
    read: p => fs.readFile(resolve(p), "utf8"),
  };
  const app = {vault: {configDir: ".obsidian", adapter},
    loadLocalStorage: () => state && JSON.parse(state),
    saveLocalStorage: (_, value) => { state = JSON.stringify(value); }};
  try {
    await fs.mkdir(resolve(dir), {recursive: true});
    for (let i = 0; i < 1000; i++) {
      const id = "id" + i;
      const record = {version: 1, id, path: "Papers/A.md", title: "Question " + i, updated: i + 1,
        messages: [{role: "user", content: "Question " + i}, {role: "assistant", content: "The result. ".repeat(40)}]};
      await fs.writeFile(resolve(dir + "/" + id + ".json"), JSON.stringify(record));
    }
    const results = {};
    for (const warm of [false, true]) {
      const samples = [];
      for (let i = 0; i < 11; i++) {
        if (!warm) state = undefined;
        const start = performance.now();
        const catalog = new bundle.Conversations(app, "reader");
        await catalog.ready();
        assert.equal(catalog.items.size, 1000);
        if (i >= 2) samples.push(performance.now() - start);
      }
      samples.sort((a, b) => a - b);
      results[warm ? "Warm metadata (ms)" : "Cold metadata (ms)"] = {median: samples[4].toFixed(2), p95: samples[8].toFixed(2)};
    }
    console.table(results);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
}
if (process.argv.includes("--catalog")) benchmarkCatalog().catch(error => { console.error(error); process.exitCode = 1; });
