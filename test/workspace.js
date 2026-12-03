const sqlJS = require("sql.js");
const tick = () => new Promise(resolve => setImmediate(resolve));

module.exports = async function workspaceTests(m, ok, eq) {
  const win = require("linkedom").parseHTML("<html><body></body></html>");
  const previousWindow = global.window;
  global.window = win;
  try { await m.testReadingHeaders(win.document); }
  finally {
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
  }
  m.testRelationIndex();
  ok(true, "32 Reading View cycles release portals/listeners, 500 × 500 context rows read the target field 500 times");

  const links = new m.IndexMap();
  links.set("A", new Set(["A", "B"]));
  links.set("A", new Set(["A"]));
  ok(!links.getInverse("B").has("A"), "removing a backlink works even when the source links to itself");
  links.setInverse("B", new Set(["B", "C"]));
  links.setInverse("B", new Set(["B"]));
  ok(!links.get("C").has("B"), "removing an incoming link updates the forward index");

  const cleanups = [];
  const nativeLeaf = { view: {getViewType: () => "file-explorer"} };
  let navigators = [];
  class Workspace {
    rootSplit = {};
    getLeavesOfType(type) { return type === "mk-path-view" ? navigators : [nativeLeaf]; }
    getLeaf(mode) {
      return mode === "split" ? nativeLeaf : {view: {getViewType: () => "mk-ever-view"}, getRoot: () => this.rootSplit};
    }
    openLinkText(...args) { return args; }
  }
  const workspace = new Workspace();
  const unrelated = new Workspace();
  const host = {app: {workspace}, superstate: {settings: {}, spacesIndex: new Map()}, register: f => cleanups.push(f)};
  m.patchFilesPlugin(host);
  m.patchWorkspace(host);
  ok(workspace.getLeavesOfType("file-explorer")[0] === nativeLeaf, "file explorer remains available before navigator attachment");
  navigators = [{}];
  ok(workspace.getLeavesOfType("file-explorer") === navigators, "explicit navigator redirection applies to its workspace");
  ok(unrelated.getLeavesOfType("file-explorer")[0] === nativeLeaf, "a second workspace retains native lookup");
  ok(workspace.getLeaf() === nativeLeaf, "Ever View redirects through the original split method");
  eq(workspace.openLinkText("A#heading", "B", "tab", {active: false}), ["A#heading", "B", "tab", {active: false}], "regular links retain their open options");
  cleanups.forEach(remove => remove());
  ok(workspace.getLeaf === unrelated.getLeaf && workspace.getLeavesOfType === unrelated.getLeavesOfType, "unload removes both workspace patches");

  const settings = {hiddenExtensions: [], hiddenFiles: [], spacesFolder: "Spaces", spaceSubFolder: ".space"};
  const space = (path, definition = {}, dependencies = []) => ({
    path, name: path, contexts: [], dependencies, space: {path, notePath: path + "/Index.md"}, metadata: definition,
  });
  const states = new Map([
    ["Deep", space("Deep", {joins: [{path: "Shelf", recursive: true, groups: []}]}, ["Cycle"])],
    ["Unrelated", space("Unrelated")],
    ["Cycle", space("Cycle", {links: ["Shelf/Sub/A.md"]}, ["Deep"])],
    ["Shelf/Sub", space("Shelf/Sub")],
    ["Direct", space("Direct", {joins: [{path: "Shelf", recursive: false, groups: []}]})],
    ["Anywhere", space("Anywhere", {joins: [{path: "/", recursive: true, groups: []}]})],
  ]);
  const fixtures = ["Shelf/Sub/A.md", "Shelf/A.md", "ShelfExtra/A.md", "Shelf/Sub/Index.md"];
  const filesByPath = new Map(fixtures.map(path => [path, {parent: path.slice(0,path.lastIndexOf("/")), type:"file", subtype:"md", label:{name:path}}]));
  const all = m.parseAllMetadata(filesByPath, settings, states, new Map());
  for (const [path, metadata] of filesByPath) {
    const single = m.parseMetadata(path, settings, states, metadata, metadata.label.name, "file", "md", metadata.parent);
    eq(all[path], single, "batch membership equals a single-file reload for " + path);
  }
  eq(all[fixtures[0]].cache.spaces, ["Cycle","Deep","Shelf/Sub","Anywhere"], "overlapping membership keeps dependency order through cycles");
  eq(all[fixtures[1]].cache.spaces, ["Deep","Direct","Anywhere"], "direct-child joins exclude grandchildren");
  eq(all[fixtures[2]].cache.spaces, ["Anywhere"], "similar folder prefixes do not match a join root");

  const source = fixtures[1];
  filesByPath.get(source).property = {status:"ready"};
  states.set("Follow", space("Follow", {joins:[{path:"/", recursive:true, type:"all",
    groups:[{type:"all", filters:[{type:"context", field:"Source.status", fn:"is", value:"ready"}]}]}]}, ["Source"]));
  states.set("Source", space("Source", {links:[source]}));
  const dependent = m.parseAllMetadata(filesByPath, settings, states, new Map());
  eq(dependent[source].cache.spaces.slice(-2), ["Source", "Follow"], "a calculated join sees matching membership from its later-inserted dependency");
  ok(!dependent[fixtures[0]].cache.spaces.includes("Follow"), "a non-member fails the same calculated join");

  filesByPath.set("Shelf/Sub", {parent:"Shelf", type:"space", subtype:"folder", file:{path:"Shelf/Sub"}});
  const folderNote = {...filesByPath.get(fixtures[3]), file:{path:fixtures[3]}};
  filesByPath.delete(fixtures[3]); // process the folder before its note
  filesByPath.set(fixtures[3], folderNote);
  const folders = m.parseAllMetadata(filesByPath, {...settings,enableFolderNote:true}, states, new Map());
  eq([folders["Shelf/Sub"].cache.metadata.file.path, folders[fixtures[3]].cache.metadata.file.path], ["Shelf/Sub", fixtures[3]],
    "hydrating a folder does not replace its note's file metadata");
  ok(folders[fixtures[3]].cache.hidden, "folder note visibility survives indexing");

  const contextPayload = {
    space: {path:"Shelf"}, paths:["Shelf/A","Shelf/B","Shelf/C"], dbExists:true,
    mdb:{files:{schema:{id:"files"},cols:[{name:"Ref",type:"link"},{name:"Group",type:"context"}],
      rows:[{File:"./B",Ref:'["[[Link|alias]]","[[Link2]]"]', Group:"group"},
            {File:"gone",Ref:"removed"},{File:"Shelf/A",Ref:"Link",Group:"group"}]}},
  };
  const batch = {map:new Map([["Shelf",contextPayload]]), pathsIndex:new Map([["Shelf",{path:"Shelf", type:"space"}]]),
    spacesMap:links, contextsIndex:new Map(), settings};
  let formulaCreates = 0;
  const context = m.parseAllContexts(batch, () => { formulaCreates++; }).get("Shelf").cache;
  eq(context.paths, ["Shelf/B","Shelf/A","Shelf/C"], "relative database ranks resolve once and new members appear once");
  eq(context.contextTable.rows.map(r => r.File), ["./B","Shelf/A","Shelf/C"], "ranked context rows keep their authored file references");
  eq(context.spaceMap.Group.group, ["./B","Shelf/A"], "context groups retain database row order");
  eq(context.outlinks, ["group","Link","Link2"], "unique context and link references retain encounter order");
  eq(formulaCreates, 0, "initial context indexing never creates the formula engine");
  contextPayload.options = {calculate:true};
  m.parseAllContexts(batch, () => { formulaCreates++; });
  eq(formulaCreates, 0, "relation-only rows can be calculated without a formula context");
  const table = contextPayload.mdb.files;
  table.cols.push({name:"Tags", type:"text"}, {name:"Blank", type:"fileprop"}, {name:"Flexible", type:"flex"},
    {name:"Total", type:"aggregate", value:JSON.stringify({schema:"numbers", field:"Points", fn:"sum"})});
  batch.contextsIndex.set("Shelf", {mdb:{numbers:{cols:[{name:"Points", type:"number"}], rows:[{Points:"4"},{Points:"5"}]}}});
  table.rows[0].Flexible = JSON.stringify({type:"fileprop", config:{value:""}, value:"old"});
  const noFormula = m.parseAllContexts(batch, () => { formulaCreates++; }).get("Shelf").cache;
  eq([formulaCreates, noFormula.contextTable.rows[0].Blank, JSON.parse(noFormula.contextTable.rows[0].Flexible).value, noFormula.contextTable.rows[0].Total],
    [0, "", "", "9"], "ordinary aggregation and empty regular/flex formulas do not need a formula context");
  contextPayload.mdb.files.rows[0].Flexible = JSON.stringify({type:"fileprop", config:{value:"4 + 3"}});
  const formula = (name, value) => ({name, type:"fileprop", value:JSON.stringify({value, type:"number"})});
  table.cols.push(formula("Dependent", "number(prop('Computed')) + 1"), formula("Computed", "1 + 2"));
  const engine = m.createFormulaContext();
  const calculated = m.parseAllContexts(batch, () => { formulaCreates++; return engine; }).get("Shelf").cache;
  eq(calculated.contextTable.rows.map(row => row.Computed), ["3","3","3"], "regular formulas evaluate for every row");
  eq(calculated.contextTable.rows.map(row => row.Dependent), ["4","4","4"], "property references still evaluate in dependency order");
  eq([formulaCreates, JSON.parse(calculated.contextTable.rows[0].Flexible).value], [7, "7"],
    "the provider is accessed only for six real regular formulas and one flex formula");

  let builds = 0;
  const paths = new Map(["Alpha", "Beta", "Gamma"].map(name => [name, {path: name, name, hidden: false}]));
  const search = new m.PathSearch(async () => {
    builds++;
    return m.indexVisiblePaths(m.searchDocuments(paths));
  });
  for (let i = 0; i < 1000; i++) search.invalidate();
  eq(builds, 0, "1,000 path changes trigger no background search builds");
  const pendingSearch = search.search("Beta", paths, 10);
  const parallelSearch = search.search("Gamma", paths, 10);
  paths.delete("Alpha");
  search.invalidate();
  eq((await pendingSearch).map(item => item.path), ["Beta"], "deleting an earlier path cannot shift a pending match onto another note");
  eq((await parallelSearch).map(item => item.path), ["Gamma"], "concurrent queries share the worker snapshot");
  eq(builds, 1, "the first pair of queries builds the index once");
  await search.search("Beta", paths, 10);
  await search.search("Gamma", paths, 10);
  eq(builds, 2, "a pending mutation rebuilds once on the next query");
  const workers = [];
  const originalWorker = globalThis.Worker;
  globalThis.Worker = class {
    messages = [];
    constructor() { workers.push(this); }
    postMessage(message) { this.messages.push(message); }
    reply(result) { this.onmessage({data: {result}}); }
    terminate() { this.terminated = true; }
  };
  let release;
  const slowRead = new Promise(resolve => { release = resolve; });
  const state = {
    spacesIndex: new Map(), pathsIndex: new Map(), spacesMap: links,
    spaceManager: { allCaches: () => slowRead },
  };
  try {
    const pool = new m.Indexer(1, state);
    eq(workers.length, 0, "the indexer creates no worker before the first job");
    const first = pool.reload({type: "paths", path: ""});
    const duplicate = pool.reload({type: "paths", path: ""});
    const next = pool.reload({type: "index", path: ""});
    await tick();
    eq(workers[0].messages.length, 0, "pending payload I/O reserves the only worker slot");
    release(new Map());
    await tick();
    workers[0].reply({complete: true});
    eq(await Promise.all([first, duplicate]), [{complete: true}, {complete: true}], "duplicate jobs share one result");
    await tick();
    eq(workers[0].messages.map(item => item.job.type), ["paths", "index"], "queued index work starts after the first job");
    workers[0].onerror({message: "worker stopped"});
    eq(await next.catch(String), "worker stopped", "a worker failure settles the caller");
    const retry = pool.reload({type: "index", path: ""});
    await tick();
    eq(workers.length, 2, "a later request replaces the failed worker");
    workers[1].reply(123);
    eq(await retry, 123, "replacement worker completes the retry");
    let releaseLate;
    state.spaceManager.allCaches = () => new Promise(resolve => { releaseLate = resolve; });
    const inFlight = pool.reload({type: "paths", path: ""});
    const queued = pool.reload({type: "index", path: ""});
    pool.dispose();
    ok((await inFlight) === undefined && (await queued) === undefined, "unload settles queued and preparing requests");
    releaseLate(new Map());
    await tick();
    ok(workers.every(worker => worker.terminated) && workers[1].messages.length === 1, "late I/O cannot post to a terminated worker");
    const oneSpace = new Map([["Shelf", space("Shelf")]]);
    const payloads = new m.Indexer(1, {...state, spacesIndex:oneSpace, allSpaces:() => [...oneSpace.values()],
      contextsIndex:new Map(), spaceManager:{contextInitiated:async () => true, readAllTables:async () => ({})}});
    for (const job of [{type:"contexts", path:""}, {type:"context", path:"Shelf"}, {type:"context", path:"Shelf", payload:{calculate:true}}]) {
      const request = payloads.reload(job);
      await tick();
      const worker = workers.at(-1), payload = worker.messages.at(-1).payload;
      const calculated = !!job.payload?.calculate;
      eq(["spacesMap" in payload, "contextsIndex" in payload], [calculated, calculated], "clone only the indexes needed for " + JSON.stringify(job));
      if (payload.map) eq(Object.keys(payload.map.get("Shelf")).sort(), ["dbExists","mdb","paths","space"], "batch table inputs do not repeat shared indexes");
      worker.reply(true);
      await request;
    }
    payloads.dispose();
  } finally {
    if (originalWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = originalWorker;
  }

  const filesInVault = Array.from({length: 99}, (_, i) => ({
    name: String(i), path: i + ".md", filename: i + ".md", extension: "md", ctime: 1, parent: "/", isFolder: false,
  }));
  let thumbnailListings = 0;
  const thumbnailSnapshots = new Set();
  let stats = 0, activeReads = 0, peakReads = 0, completedReads = 0;
  const savedLabels = new Map([["0.md", JSON.stringify({label: {sticker: "star"}, ctime: 17})]]);
  const listeners = new Map();
  const hostFile = {
    disposed: false, settingsPath: "custom/plugins/ai-reader/data.json",
    app: { vault: {files: filesInVault, on: (name, fn) => listeners.set(name, fn),
      adapter: { list: async () => { thumbnailListings++; return {files:[".makemd/thumbnails/123.jpeg"]}; }, stat: async () => { stats++; return {mtime: 123}; } }},
      metadataCache: {on: () => {}}},
    superstate: {settings: {noteThumbnails:true, hiddenExtensions: [], spaceSubFolder: ".space", spacesFolder: "Spaces", hiddenFiles: []}},
    markdownAdapter: {cacheDirectory:".makemd/thumbnails", forgetPath() {}}, registerEvent() {},
  };
  const filesystem = new m.ObsidianFileSystem(hostFile, {
    async createFileCache(_path, thumbnails) {
      thumbnailSnapshots.add(thumbnails);
      peakReads = Math.max(peakReads, ++activeReads);
      await tick();
      activeReads--;
      completedReads++;
    },
    eventDispatch: {dispatchEvent() {}}, onDelete() {}, onRename() {},
  });
  const removed = [];
  filesystem.persister = {
    async initialize() {},
    loadAll: async () => [...savedLabels].map(([path, cache]) => ({path, cache})),
    store: async (path, cache) => savedLabels.set(path, cache),
    remove: async path => { removed.push(path); savedLabels.delete(path); },
  };
  await filesystem.loadCacheFromObsidianCache();
  eq([thumbnailListings, thumbnailSnapshots.size, [...thumbnailSnapshots][0]?.size], [1, 1, 1], "startup shares a single thumbnail directory listing");
  eq([completedReads, peakReads], [99, 32], "startup processes every file with at most 32 concurrent adapter reads");
  eq(removed, [], "valid filenames do not remove saved cache rows during startup");
  eq([filesystem.cache.get("0.md").ctime, filesystem.cache.get("0.md").label.sticker], [17, "star"], "legacy timestamps and custom labels survive hydration");
  await listeners.get("raw")("0.md");
  eq(stats, 0, "an ordinary raw vault event requires no disk stat");
  const renamed = {...filesInVault[0], name: "updated", path: "updated.md", filename: "updated.md"};
  await listeners.get("rename")(renamed, "0.md");
  ok(!savedLabels.has("0.md") && JSON.parse(savedLabels.get("updated.md")).label.sticker === "star", "rename moves custom metadata to its new cache key");
  await listeners.get("delete")(renamed);
  ok(!savedLabels.has("updated.md") && !filesystem.cache.has("updated.md"), "deletion evicts both persisted and live cache entries");

  const sql = await sqlJS();
  const files = new Map();
  const adapter = {
    sqlJS: async () => sql,
    middleware: {
      fileExists: async path => path === ".makemd" || files.has(path),
      writeBinaryToFile: async (path, bytes) => { files.set(path, bytes); },
      readBinaryToFile: async path => files.get(path),
    },
    plugin: {app: {vault: {getName: () => "fixture"}}, superstate: {ui: {error: error => { throw error; }}}},
  };
  const cachePath = ".makemd/fileCache.mdc";
  const tableDb = new sql.Database();
  tableDb.run("CREATE TABLE m_schema (id TEXT); INSERT INTO m_schema VALUES ('files'), ('empty');" +
    "CREATE TABLE m_fields (name TEXT, type TEXT, schemaId TEXT);" +
    "INSERT INTO m_fields VALUES ('Created','fileprop','files'), ('','text','files'), ('Other','text','elsewhere');" +
    "CREATE TABLE files (Created TEXT); INSERT INTO files VALUES ('cached value');");
  files.set("context.mdb", tableDb.export());
  tableDb.close();
  const queries = [];
  let openCount = 0;
  const countingAdapter = {...adapter, sqlJS: async () => ({Database: class extends sql.Database {
    constructor(bytes) { super(bytes); openCount++; }
    exec(statement) { queries.push(statement); return super.exec(statement); }
    close() { openCount--; super.close(); }
  }})};
  const full = await m.getMDBTable(adapter, "context.mdb", "files");
  const schemaOnly = await m.getMDBTable(countingAdapter, "context.mdb", "files", false);
  eq(schemaOnly.cols, full.cols, "column reads retain the same schema filters, field order and blank-name exclusion as table reads");
  eq([schemaOnly.rows, full.rows], [[], [{Created:"cached value"}]], "schema-only reads leave actual table data intact");
  eq((await m.getMDBTable(countingAdapter, "context.mdb", "empty", false)).cols, [],
    "an authored empty schema is distinct from a missing one");
  eq(await m.getMDBTable(countingAdapter, "context.mdb", "missing", false), null, "a missing schema supports the default column fallback");
  ok(queries.every(query => !query.includes('FROM "files"')) && openCount === 0, "column reads avoid row SELECTs and close every database");
  const cache = new m.LocalStorageCache(cachePath, adapter, ["file"]);
  await cache.initialize();
  await cache.store("A's note", "custom label", "file");
  await cache.unload();
  const restored = new m.LocalStorageCache(cachePath, adapter, ["file"]);
  await restored.initialize();
  eq((await restored.loadAll("file")).map(({path, cache}) => [path, cache]),
    [["A's note", "custom label"]], "unload flushes a pending SQLite snapshot that a fresh cache can read");
  const oldVersion = restored.indexVersion;
  restored.indexVersion = oldVersion + "-next";
  await restored.store("A's note", "custom label", "file");
  await restored.store("second", "edited", "file");
  restored.db.run("INSERT INTO file VALUES (?, ?, ?)", ["stale", "orphan", "previous"]);
  restored.cleanType("file");
  restored.cleanType("file");
  eq((await restored.loadAll("file")).map(row => row.path).sort(), ["A's note", "second"], "cleanup retains confirmed identical rows and prunes stale rows");
  await restored.store("A's note", "updated", "file");
  await restored.remove("second", "file");
  eq((await restored.loadAll("file")).map(row => row.cache), ["updated"], "a changed or deleted row supersedes its warm-cache confirmation");
  await restored.unload();

  const snapshot = files.get(cachePath);
  const warm = new m.LocalStorageCache(cachePath, adapter, ["file", "extra"]);
  await warm.initialize();
  await warm.store("A's note", "updated", "file");
  warm.cleanType("file");
  eq((await warm.loadAll("file")).length, 1, "adding a cache table preserves existing rows");
  ok(warm.db.exec("SELECT name FROM sqlite_schema WHERE name = 'extra'")[0]?.values.length === 1, "older caches support new table types");
  await warm.unload();
  ok(files.get(cachePath) === snapshot, "replaying identical metadata skips the compressed snapshot");

};
