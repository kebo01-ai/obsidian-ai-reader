const assert = require("node:assert/strict");

module.exports = async function researchEvidence(m) {
  const coefficient = String.raw`\lambda_{180}=0.00371`;
  const math = "$$\n" + String.raw`\sum_{k=1}^{512}\alpha_{k} x_{k} + `.repeat(600) + coefficient + "\n$$\n";
  const lastRow = "Ablation-499 | 0.21734 | 4096";
  const table = "Condition | Recall | Context\n--- | ---: | ---:\n" +
    Array.from({length: 499}, (_, i) => `Ablation-${i} | 0.00213 | 1024`).join("\n") + "\n" + lastRow + "\n";
  const paragraphs = Array.from({length: 180}, (_, i) =>
    `Experiment ${i} used controlled random seeds and examined the matched configuration.`);
  const document = "# Methods\n\n" + paragraphs.join("\n\n") + "\n## Equation\n" + math + "\n## Ablations\n" + table;
  const blocks = m.parseMarkdownBlocks(document), sections = m.buildSections(blocks);
  const formula = blocks.find(b => b.type === "math"), data = blocks.find(b => b.type === "table");
  assert.equal(formula.text, math);
  assert.equal(data.text, table);
  assert.equal(document.slice(data.startOffset, data.endOffset), table);
  assert.deepEqual(sections.map(s => s.blockIds.length), [180, 1, 1]);
  const ctx = {blocks, sections, reads: 0, byId: new Map(blocks.map(b => [b.id, b])),
    viewFigure: () => { throw Error("text evidence must not use the vision provider"); }};
  const tool = async (name, args) => JSON.parse((await m.execTool(ctx, {name, args})).output);
  assert.ok((await tool("read_section", {index: 0, cursor: "179:0"})).error);
  const found = await tool("list_figures", {});
  assert.deepEqual(found.map(f => f.id), [formula.id, data.id]);
  for (const section of sections) {
    let cursor, pages = 0, records = new Map();
    do {
      const page = await tool("read_section", {index: section.index, cursor});
      assert.equal(page.total, section.blockIds.length);
      assert.ok(page.blocks.reduce((n,b) => n + b.text.length, 0) <= 9000);
      assert.equal(page.coverage.complete, page.nextCursor === null);
      for (const b of page.blocks) {
        const prior = records.get(b.id) ?? "";
        assert.equal(prior.length, b.offset);
        records.set(b.id, prior + b.text);
      }
      cursor = page.nextCursor;
      if (!cursor) assert.equal(page.coverage.through, section.blockIds.length);
      assert.ok(++pages < 20);
    } while (cursor);
    assert.ok(pages >= 2);
    assert.deepEqual([...records.keys()], section.blockIds);
    assert.deepEqual([...records.values()], section.blockIds.map(id => ctx.byId.get(id).text));
  }
  for (const [b, tail] of [[formula, coefficient], [data, lastRow]]) {
    let offset, full = "", count = 0;
    do {
      const page = await tool("view_figure", {id: b.id, offset});
      assert.equal(page.offset, full.length);
      assert.ok(page.text.length + (page.header?.text.length ?? 0) <= 9000);
      full += page.text;
      offset = page.nextOffset;
      assert.ok(++count < 20);
    } while (offset !== null);
    assert.equal(full, b.text);
    assert.ok(full.includes(tail));
  }
  const row = await tool("view_figure", {id: data.id, line: data.endLine + 1});
  assert.equal(row.text.trimEnd(), lastRow);
  assert.deepEqual(row.header, {line:data.line + 1, text:"Condition | Recall | Context", totalChars:"Condition | Recall | Context".length, nextOffset:null});
  const wideHeader = "Field ".repeat(140) + "| Value";
  const wide = m.parseMarkdownBlocks(wideHeader + "\r\n---|---\r\nA | 0.75")[0];
  const wideCtx = {...ctx, byId:new Map([[wide.id,wide]])};
  const readWide = async args => JSON.parse((await m.execTool(wideCtx,{name:"view_figure",args:{id:wide.id,...args}})).output);
  const tail = await readWide({line:3});
  assert.equal(tail.text,"A | 0.75");
  assert.equal(tail.header.line,1);
  assert.equal(tail.header.totalChars,wideHeader.length);
  assert.equal(tail.header.nextOffset,512);
  const rest = await readWide({offset:tail.header.nextOffset});
  assert.equal(tail.header.text + rest.text.split("\r\n")[0],wideHeader);
  assert.equal(row.startLine, data.endLine + 1);
  for (const format of ["anthropic","chat","responses"]) {
    for (const highlight of [true, false]) {
      const schemas = m.toolSchemas(format, {highlight}).map(s => s.function ?? s);
      for (const [name, field] of [["read_section","cursor"],["view_figure","offset"],["view_figure","line"]]) {
        const schema = schemas.find(s => s.name === name);
        assert.ok((schema.input_schema ?? schema.parameters).properties[field]);
      }
    }
  }
  for (const budget of [20, 100, 512, 5000, 60000]) {
    assert.ok(m.buildContext(blocks, budget).length <= budget);
    assert.ok(m.buildContextBounded(blocks, budget).length <= budget);
    assert.ok(m.buildRetrievedContext(blocks, "lambda", budget).length <= budget);
  }
  assert.ok(m.buildRetrievedContext(blocks, "lambda", 500).includes(coefficient));
  assert.ok(m.buildRetrievedContext(blocks, "21734", 500).includes(lastRow));
  const persist = new m.Persist({vault:{configDir:".obsidian",adapter:{
    exists:async()=>true,read:async()=>JSON.stringify({version:1,mtime:3,size:400,blocks:[{text:"truncated"}]})
  }}}, "ai-reader");
  assert.equal(await persist.loadBlocks("paper.md",3,400),null);
  console.log("Full LaTeX, table tails, source-line lookup, 180-block coverage, provider schemas and bounded prompts OK");
};
