import assert from "node:assert/strict";
import React, {useLayoutEffect} from "react";
import {flushSync} from "react-dom";
import {createRoot} from "react-dom/client";
import {mountReadingHeader} from "../src/makemd/adapters/obsidian/ui/editors/readingMode";
import {useInTreeCreateRoot} from "../src/makemd/core/react/hooks/useInTreeCreateRoot";
import {parseAllContexts} from "../src/makemd/core/superstate/workers/indexer/impl";
import {linkContextRow, linkContextRows} from "../src/makemd/core/utils/contexts/linkContextRow";
import {IndexMap} from "../src/makemd/shared/types/indexMap";

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function testReadingHeaders(doc: Document) {
  doc.body.innerHTML = '<div id="host"></div><div class="workspace"><div class="markdown-reading-view"><div class="mod-header"></div></div></div>';
  const view = doc.querySelector(".markdown-reading-view");
  const header = doc.querySelector(".mod-header");
  let portals: ReturnType<typeof useInTreeCreateRoot>;
  function Host() {
    portals = useInTreeCreateRoot();
    return <>{portals.portals}</>;
  }
  let subscribers = 0;
  function Header({name}: {name: string}) {
    useLayoutEffect(() => {
      subscribers++;
      return () => { subscribers--; };
    }, []);
    return <strong>{name}</strong>;
  }
  const host = createRoot(doc.querySelector("#host"));
  flushSync(() => host.render(<Host/>));
  let ready = true;
  let mounts = 0;
  const listeners = new Set<() => void>();
  const ui = {
    createRoot(el: HTMLElement) {
      if (!ready) return null;
      mounts++;
      return flushSync(() => portals.createRoot(el));
    },
    manager: {eventsDispatch: {
      addListener: (_, callback) => listeners.add(callback),
      removeListener: (_, callback) => listeners.delete(callback),
    }},
  };
  const section = (path: string, docId = path, attached = true) => {
    let child;
    const el = doc.createElement("div");
    if (attached) view.append(el);
    const ctx = {sourcePath: path, docId, addChild(c) { child = c; c.onload(); }};
    mountReadingHeader(ui as any, el, ctx as any, root => {
      flushSync(() => root.render(<Header name={docId}/>));
    });
    return {
      el, close() { flushSync(() => { el.remove(); child.onunload(); }); },
    };
  };
  try {
    for (let i = 0; i < 32; i++) {
      const first = section("A");
      const second = section("A");
      await delay(0);
      assert.equal(subscribers, 1);
      assert.equal(mounts, i + 1);
      const container = header.firstElementChild;
      first.close();
      assert.equal(subscribers, 1);
      second.close();
      assert.equal(subscribers, 0);
      assert.equal(portals.getRoot(container), undefined);
      assert.equal(listeners.size, 0);
      assert.equal(header.childElementCount, 0);
    }
    ready = false;
    const cancelled = section("early");
    cancelled.close();
    const waiting = section("pending");
    await delay(0);
    assert.equal(listeners.size, 1);
    const [late] = listeners;
    waiting.close();
    assert.equal(listeners.size, 0);
    ready = true;
    late(); // A dispatcher may already have captured the removed callback.
    assert.equal(mounts, 32);

    const delayed = section("old", "old", false);
    await delay(0);
    ready = false;
    const first = section("A", "first document");
    await delay(0);
    const [oldCallback] = listeners;
    const second = section("A", "new document");
    await delay(0);
    view.append(delayed.el);
    ready = true;
    oldCallback();
    assert.equal(subscribers, 0);
    for (const cb of listeners) cb();
    first.close();
    await delay(65);
    assert.equal(header.textContent, "new document");
    delayed.close();
    assert.equal(subscribers, 1);
    second.close();
    assert.equal(subscribers, 0);
    assert.equal(listeners.size, 0);
  } finally {
    flushSync(() => host.unmount());
  }
}

export function testRelationIndex() {
  const field = (name, type, field = "Ref") => ({name, type, value: JSON.stringify({space: "Other", field})});
  const cols = [field("One", "context"), field("Many", "context-multi")];
  const space = {path: "Shelf", type: "space"};
  const rows = Array.from({length: 500}, (_, i) => ({File: 'Shelf/' + i}));
  const paths = new Map([[space.path, space as any]]);
  let reads = 0;
  let offset = 0;
  const targets = rows.map((_, i) => ({
    File: 'Other/' + i, get Ref() { reads++; return 'Shelf/' + (i + offset) % rows.length; },
  }));
  const index = new Map([["Other", {contextTable: {rows: targets}} as any]]);
  const spaces = new IndexMap();
  const settings = {} as any;
  const noMath = () => { throw new Error("unexpected formula engine"); };
  const calculate = () => parseAllContexts({
    map: new Map([["Shelf", {space, paths: rows.map(r => r.File), options: {calculate: true}, dbExists: true,
      mdb: {files: {schema: {id: "files"}, cols, rows}}}]]), pathsIndex: paths, contextsIndex: index, spacesMap: spaces, settings,
  } as any, noMath).get("Shelf").cache.contextTable.rows;
  const first = calculate();
  assert.equal(reads, 500, "two relation columns with the same target field should share one reverse index");
  assert.deepEqual(first.map(r => r.One), targets.map(r => r.File));
  offset++;
  assert.equal(calculate()[0].Many, '["Other/499"]');
  assert.equal(reads, 1000, "the next read rebuilds the index from current rows");

  index.set("Other", {contextTable: {rows: [
    {File: "t2", Ref: '["Shelf/B","Shelf/A","Shelf/A"]'},
    {File: "", Ref: "Shelf/B"},
    {File: "t1", Ref: "Shelf/A, Shelf/B"},
    {File: "t1", Ref: "Shelf/A"},
    {File: "unused", Ref: ""},
    {File: "t3", Ref: "Shelf/B"},
    {File: "array", Ref: ["X", "Y"]},
    {File: "comma", Ref: '["X,Y"]'},
    {File: "numeric", Ref: 42},
    {File: 7, Ref: "Legacy", Points: "12"},
  ]}});
  const cases = [{File:"./B", One:"pinned", Many:'["preset","t1"]'}, {File:"Shelf/A"}, {File:"unused"}];
  const args = [noMath, paths, index, spaces] as const;
  const end = [cols as any, space as any, settings] as const;
  const result = linkContextRows(...args, cases, ...end);
  assert.deepEqual(result.map(r => [r.File, r.One, r.Many]), [
    ["./B", "pinned", '["preset","t1","t2","t3"]'], ["Shelf/A", "t2", '["t2","t1"]'], ["unused", "", '[]'],
  ]);
  assert.deepEqual(result, cases.map(r => linkContextRow(...args, r, ...end)));
  const mixed = [{File: "X"}, {File: "X,Y"}, {File: "42", One: 17}, {File: "Legacy"}] as any;
  const aggregate = {name: "Total", type: "aggregate", value: JSON.stringify({ref:"Many", field:"Points", fn:"sum"})};
  const mixedEnd = [[...cols, aggregate] as any, space as any, settings] as const;
  const imported = linkContextRows(...args, mixed, ...mixedEnd);
  assert.deepEqual(imported.map(r => r.One), ["array", "comma", "numeric", 7]);
  assert.equal(imported[3].Total, "12");
  assert.deepEqual(imported, mixed.map(r => linkContextRow(...args, r, ...mixedEnd)));
}
