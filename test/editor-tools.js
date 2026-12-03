const assert = require("node:assert/strict");

module.exports = function testEditorTools(register) {
  const commands = new Map();
  const headings = [[0,1,"论文"],[3,2,"方法"],[5,3,"数据"],[8,2,"结果"],[10,1,"附录"]]
    .map(([line, level, heading]) => ({level, heading, position: {start: {line}}}));
  register({
    addCommand: c => commands.set(c.id, c.editorCallback),
    registerEvent() {},
    app: {workspace: {on() {}}, metadataCache: {getFileCache: () => ({headings})}},
  });
  for (const [id, expected] of [
    ["insert-toc", "- [[#论文#方法|方法]]\n\t- [[#论文#方法#数据|数据]]\n- [[#论文#结果|结果]]\n"],
    ["insert-toc-next-level", "- [[#论文#方法|方法]]\n- [[#论文#结果|结果]]\n"],
  ]) {
    let inserted;
    commands.get(id)({getCursor: () => ({line: 2, ch: 0}), replaceRange: text => { inserted = text; }}, {file:{}});
    assert.equal(inserted, expected);
  }

  let doc = "前文\n重点，后文", from = 3, to = 5;
  const editor = {getValue: () => doc, getCursor: side => side === "from" ? from : to,
    posToOffset: n => n, offsetToPos: n => n,
    replaceRange(s, a, b) { doc = doc.slice(0, a) + s + doc.slice(b); },
    replaceSelection(s) { this.replaceRange(s, from, to); }};
  commands.get("highlight-yellow")(editor);
  assert.equal(doc, '前文\n<mark style="background: #FFF3A3A6;">重点</mark>，后文');
  from = to = doc.indexOf("点");
  commands.get("highlight-green")(editor);
  assert.equal(doc, '前文\n<mark style="background: #BBFABBA6;">重点</mark>，后文');
  commands.get("remove-manual-highlight")(editor);
  assert.equal(doc, "前文\n重点，后文");
  const ai = '<mark class="air-hl" data-air="1">AI</mark>%%air:1 comment%%';
  doc = '<mark class="hltr-green">旧文</mark> ' + ai + ' <mark style="background: #FFFFFF;">文字</mark>';
  from = 0; to = doc.length;
  commands.get("remove-manual-highlight")(editor);
  assert.equal(doc, "旧文 " + ai + " 文字");
};
