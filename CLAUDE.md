# AI-Reader for Obsidian — developer notes

An Obsidian desktop plugin (TypeScript + esbuild) with stable plugin ID `ai-reader` and a standalone theme in `themes/Reading Atlas/`. It combines the AI Reader feature set with the vendored Make.md workspace implementation. The AI Reader layer is under `src/ai-reader/`; Make.md sources are under `src/makemd/`; the unified entry point is `src/main.ts`.
The panel is an `ItemView` in `src/view.ts`; the AI Reader feature adapter is `src/ai-reader/plugin.ts`; the LeafRS collaborative LaTeX Studio and its 18 MCP tools live under `src/ai-reader/latex/`; the unified Vault MCP server (Markdown, PDF, and LeafRS) lives under `src/ai-reader/mcp/`; the provider layer is `src/llm.ts`;
document parsing is `src/source.ts` (`parseMarkdownBlocks` + `parseLatexBlocks`); highlights-into-note are `src/annotate.ts`;
the tool-calling agent is `src/agent.ts`. Run the headless test suite with `npm test`.

## Workflow (read before committing)

- **Release only after the user says OK.** Between confirmations: run tests and
  rebuild (`npm run build`) with the version in `manifest.json` **unchanged**;
  do not bump the version and do not push. Only when the user confirms do you
  bump `manifest.json` + `versions.json`, commit, and push.
- Run `npm test` and `npm run build` before deployment. The build type-checks and bundles the plugin.
- Use `--with-theme` or `--theme-only` to install the companion theme. Theme selection belongs to the vault.
- Run `npm run deploy` to install into the single registered vault. Select a target explicitly with `npm run deploy -- --vault "/path/to/vault"` when multiple vaults exist. A positional plugin directory supports a custom Obsidian configuration folder.
- **Scan for secrets before every commit.** Never commit an API key.
  ```bash
  grep -rnEi "sk-[A-Za-z0-9]{20,}" . --exclude-dir=.git --exclude-dir=node_modules
  ```

## Platform pitfalls (don't relearn these)

- **CORS.** The renderer `fetch` is CORS-blocked for LLM hosts. Non-streaming
  calls go through Obsidian's `requestUrl` (bypasses CORS); streaming goes
  through Node `https`/`http` (`src/net.ts`). This is why the plugin is
  `isDesktopOnly`.
- **Directive tokens vs Obsidian syntax.** `[[hl:B3]]` looks like a wikilink and
  `==x==` is highlight syntax, so assistant tokens are masked to private-use
  placeholders BEFORE `MarkdownRenderer.render`, then swapped for real elements
  (`src/render.ts` `maskTokens`). Don't feed raw tokens to the renderer.
- **Writing into the note.** Highlights are `<mark data-air="UID" …>text</mark>`
  + a hidden `%%air:UID …%%` comment, written via `vault.process` so they're
  atomic and Ctrl+Z-able. Removal/undo is by UID. `applyMany` splices from the
  END of the document so earlier offsets stay valid in a batch; it skips text
  already wrapped (idempotent).
- **Block offsets drift** if the user edits after parsing. `Annotator.locate`
  tolerates this: trust the recorded offset, else search for the sentence, else
  a whitespace-insensitive regex.
- **PDF is best-effort.** Text is read from the open viewer's pdf.js document
  (`view.viewer.child.pdfViewer…`), which is internal and version-fragile — all
  access is feature-detected. PDF blocks carry a page and text quads. `src/pdf-annotate.ts` writes native
  highlight annotations with optional comments, which PDF++ can also use.
- **MarkdownRenderer** is `MarkdownRenderer.render(app, md, el, sourcePath, component)`.
  Pass a real `Component` (the view or the plugin) so child renders are cleaned up.
- **LeafRS LaTeX Studio** (`src/ai-reader/latex/`) requires desktop `FileSystemAdapter` for local TeX compilation, Git snapshots, and `pdftoppm` (`render_pdf_page`). `.tex` files are guarded against HTML `<mark>` highlight writes in `src/view.ts`.

## Mapping to the Zotero original

| Zotero (`content/aireader.js`) | Obsidian |
|---|---|
| PDF structured text + pageRects | `parseMarkdownBlocks` → line + char offsets (`src/source.ts`) |
| `Zotero.Reader.open({position})` | scroll editor + flash (`view.navigateTo`) |
| `Zotero.Annotations.saveFromJSON` | `<mark>`/`%%` via `vault.process` (`src/annotate.ts`) |
| marked + KaTeX (vendored) | Obsidian `MarkdownRenderer` (`src/render.ts`) |
| `_fetchLLM` (fetch) | `requestUrl` + Node https (`src/net.ts`) |
| everything else (providers, agent, retrieval) | ported ~verbatim (`src/llm.ts`, `src/agent.ts`, `src/retrieval.ts`) |
