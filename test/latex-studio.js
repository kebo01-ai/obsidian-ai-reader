const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { once } = require("node:events");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");

module.exports = async ({ VaultMcp, LatexLockManager, LatexProjectManager, parseLatexOutline, parseLatexLog }) => {
  // 1. Outline & log parser unit checks
  const outline = parseLatexOutline([
    "\\section{Introduction}",
    "% \\section{Commented Out}",
    "\\subsection[Short]{Detailed Method}",
    "\\subsubsection*{Ablation Study}",
  ].join("\n"));
  assert.equal(outline.length, 3);
  assert.equal(outline[0].title, "Introduction");
  assert.equal(outline[1].title, "Detailed Method");
  assert.equal(outline[2].line, 4);

  const diags = parseLatexLog([
    "./sections/01_intro.tex:12: Undefined control sequence.",
    "LaTeX Warning: Reference `tab:foo' on page 2 undefined on input line 34.",
    "Overfull \\hbox (14.2pt too wide) in paragraph at lines 50--55",
  ].join("\n"));
  assert.equal(diags.length, 3);
  assert.equal(diags[0].severity, "error");
  assert.equal(diags[0].file, "sections/01_intro.tex");
  assert.equal(diags[0].line, 12);
  assert.equal(diags[1].severity, "warning");
  assert.equal(diags[1].line, 34);
  assert.equal(diags[2].severity, "overfull");
  assert.equal(diags[2].line, 50);

  // 2. Project creation from template, zip roundtrip, locks, Git snapshots & MCP E2E
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ai-reader-latex-"));
  const base = path.join(root, "vault");
  const prefs = path.join(root, "prefs");
  await fs.mkdir(base, { recursive: true });
  await fs.mkdir(prefs, { recursive: true });

  const locks = new LatexLockManager();
  const manager = new LatexProjectManager(base, locks);

  const proj = await manager.createProjectFromTemplate("Papers/VeriForge", "article-en");
  assert.equal(proj.id, "Papers/VeriForge");
  assert.equal(proj.main_file, "main.tex");

  // Subfolder sections/ must collapse into parent project Papers/VeriForge
  const projects = await manager.listProjects();
  assert.equal(projects.length, 1);
  assert.equal(projects[0].id, "Papers/VeriForge");

  // Zip export + import roundtrip
  const zipBytes = await manager.exportProjectZip("Papers/VeriForge");
  const imported = await manager.importZipProject("Papers/ImportedCopy", Buffer.from(zipBytes));
  assert.equal(imported.id, "Papers/ImportedCopy");

  // End-to-end LeafRS MCP via VaultMcp (with ?project=...&author=...)
  const app = {
    vault: {
      configDir: ".obsidian",
      adapter: { getBasePath: () => base },
      getFolderByPath: p => ["Papers", "Papers/VeriForge", "Papers/ImportedCopy"].includes(p),
      getFiles: () => [],
      getMarkdownFiles: () => [],
    },
    metadataCache: { resolvedLinks: {}, getCache: () => null },
  };

  const srv = net.createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port = srv.address().port;
  await new Promise(r => srv.close(r));

  const mcp = new VaultMcp(app, prefs);
  mcp.attachLatexManager(manager);
  let client;
  try {
    await mcp.ready();
    // LeafRS tools must be served by default without passing latex=true
    await mcp.configure({ local: true, remote: false, port, url: "", deviceKey: "" }, "/", "/");
    for (let i = 0; mcp.localState !== "已就绪" && i < 100; i++) await new Promise(r => setTimeout(r, 20));

    const cfgJson = mcp.clientConfig("local", "json", { project: "Papers/VeriForge", author: "kebo01" });
    const entry = JSON.parse(cfgJson).mcpServers["ai-reader"];
    assert.ok(entry.url.includes("project=Papers%2FVeriForge"));
    assert.ok(entry.url.includes("author=kebo01"));

    client = new Client({ name: "leafrs-test-client", version: "1.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(entry.url), { requestInit: { headers: entry.headers } })
    );

    const { tools } = await client.listTools();
    const names = new Set(tools.map(t => t.name));
    for (const expected of [
      "list_projects", "list_files", "read_agents_md", "init_agents_md",
      "read_file", "sync_before_edit", "release_lock", "edit_file", "write_file",
      "search_files", "compile_project", "render_pdf_page",
      "list_history", "create_snapshot", "restore_snapshot", "create_project",
    ]) {
      assert.ok(names.has(expected), `Missing LeafRS MCP tool: ${expected}`);
    }

    const callJson = async (name, args = {}) => {
      const res = await client.callTool({ name, arguments: args });
      return { isError: Boolean(res.isError), data: res.isError ? res.content[0].text : JSON.parse(res.content[0].text) };
    };

    // init_agents_md & read_agents_md
    const initAgents = await callJson("init_agents_md", { reason: "Bootstrap rules" });
    assert.equal(initAgents.isError, false);
    assert.equal(initAgents.data.created, true);

    const noOverwrite = await callJson("init_agents_md", { content: "should not overwrite" });
    assert.equal(noOverwrite.data.overwritten, false);

    // edit_file without lock must fail
    const unlockedEdit = await callJson("edit_file", {
      path: "sections/01_intro.tex",
      old_str: "Introduction",
      new_str: "Overview",
    });
    assert.equal(unlockedEdit.isError, true);
    assert.match(unlockedEdit.data, /LOCK_REQUIRED/);

    // sync_before_edit acquires lock and returns version_hash + AGENTS.md
    const synced = await callJson("sync_before_edit", {
      path: "sections/01_intro.tex",
      intent: "Refine intro heading",
    });
    assert.equal(synced.isError, false);
    assert.equal(synced.data.lock.author, "kebo01");
    assert.ok(synced.data.agents_md && synced.data.agents_md.content.includes("AGENTS.md"));
    const hash = synced.data.version_hash;

    // Second author attempting sync_before_edit on locked file must fail
    const blocked = await callJson("sync_before_edit", {
      path: "sections/01_intro.tex",
      author: "other-agent",
    });
    assert.equal(blocked.isError, true);
    assert.match(blocked.data, /FILE_LOCKED/);

    // Stale hash must be rejected
    const stale = await callJson("edit_file", {
      path: "sections/01_intro.tex",
      old_str: "Introduction",
      new_str: "Overview",
      expected_hash: "0".repeat(64),
    });
    assert.equal(stale.isError, true);
    assert.match(stale.data, /STALE_VERSION/);

    // Valid edit_file succeeds
    const edited = await callJson("edit_file", {
      path: "sections/01_intro.tex",
      old_str: "Introduction",
      new_str: "Problem Statement",
      expected_hash: hash,
    });
    assert.equal(edited.isError, false);
    assert.equal(edited.data.replacements, 1);

    // search_files finds the new text
    const search = await callJson("search_files", { query: "Problem Statement" });
    assert.equal(search.isError, false);
    assert.equal(search.data.matches.length, 1);
    assert.equal(search.data.matches[0].path, "sections/01_intro.tex");

    // release_lock frees the lock
    const released = await callJson("release_lock", { path: "sections/01_intro.tex" });
    assert.equal(released.isError, false);
    assert.deepEqual(released.data.released, ["sections/01_intro.tex"]);

    // create_snapshot, list_history, restore_snapshot
    const snap = await callJson("create_snapshot", { message: "After intro rename" });
    assert.equal(snap.isError, false);
    assert.equal(snap.data.created, true);

    const hist = await callJson("list_history", { limit: 10 });
    assert.equal(hist.isError, false);
    assert.ok(hist.data.snapshots.length >= 2);

    const initialHash = hist.data.snapshots[hist.data.snapshots.length - 1].hash;
    const restored = await callJson("restore_snapshot", { hash: initialHash, file: "sections/01_intro.tex" });
    assert.equal(restored.isError, false);
    const afterRestore = await callJson("read_file", { path: "sections/01_intro.tex" });
    assert.ok(afterRestore.data.content.includes("Introduction"));

    // create_project (empty) -> sync_before_edit -> write_file (text + >250KB base64 binary figure)
    const createdEmpty = await callJson("create_project", { project_id: "Papers/AgentCreated" });
    assert.equal(createdEmpty.isError, false);
    assert.equal(createdEmpty.data.created, true);
    assert.equal(createdEmpty.data.project_id, "Papers/AgentCreated");
    assert.equal(createdEmpty.data.template, "empty");
    const gitStat = await fs.stat(path.join(base, "Papers/AgentCreated/.git"));
    assert.ok(gitStat.isDirectory());

    const syncMain = await callJson("sync_before_edit", {
      project_id: "Papers/AgentCreated",
      path: "main.tex",
      intent: "Write initial manuscript",
    });
    assert.equal(syncMain.isError, false);
    assert.equal(syncMain.data.exists, false);

    const writeMain = await callJson("write_file", {
      project_id: "Papers/AgentCreated",
      path: "main.tex",
      content: "\\documentclass{article}\n\\begin{document}\nHello Agent!\n\\end{document}\n",
    });
    assert.equal(writeMain.isError, false);

    // Refuses to overwrite existing .tex files when create_project is called again
    const dupProj = await callJson("create_project", {
      project_id: "Papers/AgentCreated",
      template: "article-en",
    });
    assert.equal(dupProj.isError, false);
    assert.equal(dupProj.data.created, false);
    assert.equal(dupProj.data.already_exists, true);
    const mainAfterDup = await fs.readFile(path.join(base, "Papers/AgentCreated/main.tex"), "utf8");
    assert.ok(mainAfterDup.includes("Hello Agent!"));

    // Upload a >250KB base64 binary asset (simulating a 400 DPI PNG figure)
    const syncFig = await callJson("sync_before_edit", {
      project_id: "Papers/AgentCreated",
      path: "figures/fig1_400dpi.png",
      intent: "Upload 400 DPI figure",
    });
    assert.equal(syncFig.isError, false);
    const binaryPayload = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80]),
      Buffer.alloc(260 * 1024, 0x5a),
    ]);
    const base64Payload = binaryPayload.toString("base64");
    assert.ok(base64Payload.length > 340_000);
    const writeFig = await callJson("write_file", {
      project_id: "Papers/AgentCreated",
      path: "figures/fig1_400dpi.png",
      base64_content: base64Payload,
    });
    assert.equal(writeFig.isError, false, String(writeFig.data));
    assert.equal(writeFig.data.bytes, binaryPayload.byteLength);
    const writtenFig = await fs.readFile(path.join(base, "Papers/AgentCreated/figures/fig1_400dpi.png"));
    assert.equal(Buffer.compare(writtenFig, binaryPayload), 0);

    // Overwriting an existing binary file using sync_before_edit's version_hash must NOT hit STALE_VERSION
    const resyncFig = await callJson("sync_before_edit", {
      project_id: "Papers/AgentCreated",
      path: "figures/fig1_400dpi.png",
      intent: "Overwrite existing PNG with expected_hash",
    });
    assert.equal(resyncFig.isError, false);
    assert.equal(resyncFig.data.is_binary, true);
    assert.equal(resyncFig.data.version_hash, writeFig.data.version_hash);
    const updatedBin = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xfe, 0xed, 0x00, 0x01]);
    const overwriteFig = await callJson("write_file", {
      project_id: "Papers/AgentCreated",
      path: "figures/fig1_400dpi.png",
      base64_content: updatedBin.toString("base64"),
      expected_hash: resyncFig.data.version_hash,
    });
    assert.equal(overwriteFig.isError, false, String(overwriteFig.data));
    assert.equal(overwriteFig.data.bytes, updatedBin.byteLength);

    // create_project with built-in template
    const createdTmpl = await callJson("create_project", {
      project_id: "Papers/NeuripsDraft",
      template: "neurips",
    });
    assert.equal(createdTmpl.isError, false);
    assert.equal(createdTmpl.data.created, true);
    assert.equal(createdTmpl.data.template, "neurips");
    assert.ok(createdTmpl.data.files.includes("main.tex"));

    console.log("  ✓ LaTeX Studio & LeafRS MCP suite passed");
  } finally {
    await client?.close().catch(() => {});
    mcp.close();
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
};
