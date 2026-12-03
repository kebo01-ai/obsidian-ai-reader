/* Run after npm test. The test bundle exercises the production algorithms. */
const {performance} = require("node:perf_hooks");
const assert = require("node:assert/strict");
const {buildRetrievedContext, createFormulaContext, runFormulaWithContext} = require("./_bundle.cjs");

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
