# AI 工作台 for Obsidian

AI 工作台 combines a workspace plugin (stable ID `ai-reader`) with an independently selectable Obsidian theme. Open **工作台工具** from the ribbon or command palette to create a note, browse Spaces, pick a Base or drawing, or ask about the active document. **AI 对话** resumes your document-grounded conversations.

Build with `npm run build`. Install both packages with `npm run deploy -- --with-theme --vault "/path/to/vault"`, or use `--theme-only` to install the theme independently. Select **AI 工作台** in Appearance → Themes. A regular plugin deploy leaves the theme selection to the vault.

[架构与性能报告](docs/architecture.md) maps the Make.md-derived host, the integrated plugins and their storage, and the measured desktop startup costs.

## Unified workspace features

The Make.md workspace is vendored into this repository and maintained as part of `ai-reader`: Spaces, the navigator, MDB/HTML/MKit viewers, context panels, flow views, and the associated indexing/cache layer are bundled into the same plugin lifecycle. Workspace settings are stored under the installed plugin directory. On first load, an existing Make.md configuration supplies the workspace preferences. The index reads the existing `.makemd` caches and per-space files directly. Startup does not require or migrate a legacy `make-md/Spaces.mdb`. The old AI Reader settings and chat cache remain readable as a migration fallback. A desktop installation can keep provider settings outside the vault by placing a symlink named `reader-settings.local.json` in the `ai-reader` plugin directory, pointing to its private provider settings JSON file.

The plugin is currently desktop-only because AI Reader streaming uses Node HTTP.

## What it is

Open a Markdown note (a paper note, a Clipping, your own writing) and ask
questions about it — the note's text is injected as context, so answers stay
grounded in the actual document. Two things make it more than a chat box:

- **Answers point back to the line.** Each claim can carry a badge (`L42`).
  Click it and the editor scrolls to that sentence and flashes it.
- **The model can write highlights.** It proposes "highlight this / note that",
  shown as buttons. Nothing changes until you click — then it wraps the
  sentence in a colour-coded `==`/`<mark>` highlight with a hidden `%%` note,
  which you can remove again from the panel.

## Features

| | |
|---|---|
| **Grounded chat** | The reader supplies a bounded excerpt and can retrieve more evidence by section, table, or formula. Streaming output rendered with Obsidian's own Markdown + math. Token / context usage per message. |
| **Click-to-source** | `[B<id>]` citations render as line badges. Click to scroll + flash the matching sentence. |
| **AI highlights/notes** | The model proposes highlights/notes; apply with one click as colour-coded `<mark>` + `%%` comment written into the note. `✕` removes it. |
| **Agentic read & annotate** | One click (**阅读并标注文档**) starts a reading run with section and figure coverage, applying category-coloured highlights — contribution (yellow), method (green), result (blue), limitation (red), key term (purple) — de-duplicated, with a live log and one-click **undo**. |
| **Figure vision** | Embedded images (`![[fig.png]]`) are sent to a multimodal model instead of reading only the caption. |
| **Web search & fetch** | Tools the model can call mid-answer: `web_search` (Google via Serper — set a Serper key) and `web_fetch` (read any page, always available) for background, latest work, or term definitions beyond the document. |
| **Selection popup** | Select text in the editor to quote it to the sidebar, explain it (streaming, grounded), or translate it — plus right-click menu entries. |
| **Your notes as context** | Reads your existing `==highlights==` / `<mark>` / `%%comments%%` so you can ask "summarize my highlights". |
| **Persistence** | Conversation history is saved per note and restored next time. Save a conversation as a sibling note. |
| **PDF (secondary)** | Open a text PDF in Obsidian’s reader for Q&A, page-jump citations, and native highlights with optional comments. PDF++ can interact with the resulting annotations. |
| **Provider-agnostic** | OpenAI `chat/completions`, OpenAI `responses`, Anthropic `messages`. Works with compatible gateways (DeepSeek, Moonshot, local Ollama / vLLM, …). |

## Install (manual)

```bash
git clone https://github.com/kebo01-ai/obsidian-ai-reader
cd obsidian-ai-reader
npm ci
npm run build
npm run deploy
```

Deployment uses the single existing vault in Obsidian’s desktop registry. With multiple vaults, select one with `npm run deploy -- --vault "/path/to/vault"`. For a custom Obsidian configuration directory, pass the full plugin directory with `npm run deploy -- "/path/to/vault/.custom-config/plugins/ai-reader"`. The installer copies `main.js`, `styles.css`, and `manifest.json`.

Enable **AI 工作台** under Settings → Community plugins, or reload the plugin to use an updated build.

## Configure

Settings → **AI 工作台** → **模型与对话**:

| Field | Notes | Example |
|---|---|---|
| API format | `chat-completions`, `responses`, or `anthropic` | OpenAI `/chat/completions` |
| Base URL | Root endpoint; a bare host gets `/v1`, `http` is upgraded to `https` | `https://api.openai.com/v1` |
| API Key | Your key | `sk-…` |
| Model | Model name | `gpt-5` · `deepseek-chat` · `claude-opus-5-5` |
| Output language | Reply language | 中文 / English / 日本語 |
| Temperature | Sampling temperature | `0.3` |
| Max characters | Upper bound on injected body text | `60000` |
| Max output tokens | `0` = no limit | `0` |
| Serper API Key | Enables `web_search` (serper.dev); empty = only `web_fetch` | `…` |

Use **Test connection** to check the setup.

## Usage

1. The ribbon **bot** icon or **打开 AI 对话面板** resumes your last conversation. To ask about a specific Markdown note or PDF, use its file menu or run **问这篇文档**.
2. Choose a starter question or type your own. Enter sends and Shift+Enter inserts a line break. Ordinary Q&A uses read-only document tools. Click a citation to select its passage. If the source has changed, the reader checks the saved excerpt against the current document before jumping.
3. Click **应用划线 / 应用批注** to write a suggested highlight into the note or PDF. Tab from an applied highlight to its undo button. For a batch reading run, reopen its conversation to undo the recorded annotations.
4. Select text → popup / right-click for **问 AI / 解释 / 翻译**.
5. Open **阅读工具和快捷提问** beside the model selector for **总结全文** or **阅读并标注重点章节**. Enabling **深读** changes the reading action to **深读并标注全文**.
6. Open **对话选项 → 将对话存为笔记** to save the conversation to a sibling note.
7. In a Markdown editor, run **插入目录（当前章节）** or **插入目录（仅下一层标题）** to insert links to the headings below the cursor.
8. Select text and choose **选色高亮** from the editor menu, or run a color command directly. To erase a manual highlight, place the cursor inside it and run **移除手动高亮**. Both tools work offline.

Home and the chat panel both resume the last selected conversation with content. Interrupted questions keep their quoted passage and the partial reply for retry. The title above the chat opens searchable recent conversations. Filter by the document named on the filter button, or use **+** for another conversation about the same source. Browsing other notes keeps the conversation and streaming reply in place. Choose **引用到当前对话** on selected Markdown text to bring a passage into the composer. Conversation files are stored under `<config>/plugins/ai-reader/conversations/`. Existing histories in the old cache are imported on first use.

Run **插入或转换提示块** or use the editor context menu to wrap selected lines in a native Obsidian callout. On a callout header the command changes its type while preserving the title and fold state. **管理提示块样式** assigns a color and icon to a built-in or custom type.

Right-click an image in a note or an image file in the vault to copy its source link or Markdown embed. Local attachments use an Obsidian link and can open in a new tab. Remote images retain their original URL.

With the cursor inside a Markdown table, use **整理当前 Markdown 表格**, sort by the current column, or move the active row or column. Formatting uses the MIT-licensed Advanced Tables engine. **查找库中未完成待办** searches indexed unchecked items and opens the selected line. **浮窗编辑本文引用的笔记** opens a linked Markdown note in an editable Obsidian window.

For a local PNG or JPEG, **保存压缩的 WebP 副本** saves a smaller static copy beside the original (quality 85%, up to 4096 px on the long edge). Existing attachments and embeds keep their paths.

Existing `cardlink` blocks render directly. Use **粘贴为链接卡片** or **将网址转换为链接卡片** in a Markdown editor to create cards. AI Reader imports the original plugins’ display and paste preferences on first use.

Click the ribbon **house** or run **回到首页** to return to the vault homepage. AI Reader reuses an open tab when possible. By default it follows Obsidian’s specific startup file, falling back to `Home.md`. **将当前文件或空间设为首页** sets a workspace override for the shortcut. Choose the startup file in Obsidian’s **Files and links** settings.

The [research homepage template](templates/research-home.md) opens with document selection and conversation history above a native Base. The `studio` block accepts a one-line personal motto. The illustrated notebook links to your three recent documents. Its download button saves a standalone SVG to the vault’s attachment folder. **知识脉冲** shows a daily heatmap, a 28-day sparkline and a weekly breakdown of notes and AI conversations. Choose 90 days or a year, then select a date to open the underlying notes or resume a conversation. Each Markdown file and saved conversation counts once on its latest update date. Earlier edits to the same item disappear from this snapshot. Visible charts share one index of in-memory file metadata. The first batch runs when the chart comes into view, with remaining batches scheduled during idle time. To embed this chart in any other note, add an `ai-reader-home` fenced code block containing the single word `pulse`.

Copy [工作台.base](templates/工作台.base) to `Bases/工作台.base` in your vault. The shelf shows eight recently modified research notes and includes views for the full collection and drawings. The workspace column stacks below the shelf in narrow panes. The shortcut bar keeps four links visible, with the remainder under **更多**. **管理置顶网址** edits their labels, URLs and order. The `ai-reader-home` block checks a manually configured local Streamable HTTP MCP endpoint on opening or refresh. The status includes the check time. The gear saves the endpoint on this device. A successful handshake confirms that the MCP server responds. Agent access to vault notes depends on the server's own permissions and tools.

## How it works

```
active note → parseMarkdownBlocks → blocks with line + char offsets → [B<id> L<line>]
      │  injected into the system prompt (cite with [B<id>], propose
      │  annotations with [[hl:id]] / [[note:id|text]], view images with [[fig:id]])
      ▼
  streaming reply → Obsidian MarkdownRenderer
      ├─ [B<id>]     → line badge → scroll + flash the sentence
      └─ [[hl|note]] → button     → <mark data-air> + %% note %% written into the note
```

## Build & test

```bash
npm run build     # tsc --noEmit + esbuild → main.js
npm test          # reader, workspace, annotation and deployment tests
node test/bench-reader.js  # local retrieval and formula benchmarks using the test bundle
```

## License

The reading workflow originated in AI Reader for Zotero. The project uses the [Apache License 2.0](LICENSE). The bundled Make.md sources retain their [MIT license](THIRD_PARTY_LICENSES/MAKE-MD-MIT.txt).

The editor command **插入表情** inserts Unicode. The optional Twitter Emoji rendering uses [Twemoji](https://github.com/jdecked/twemoji) graphics by Twitter and contributors under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

### Editing Toolbar

AI Reader hosts the editable toolbar from [Editing Toolbar 4.1.14](https://github.com/PKM-er/obsidian-editing-toolbar/tree/5fdb0fe04e646a2eb18e7e065fe4273f5715aca7). Its locally maintained sources and MPL-2.0 license are in `vendor/editing-toolbar/`. Open **AI 工作台 · 编辑工具栏** in Settings to change buttons, positions, or shortcuts. Existing `editing-toolbar:…` command IDs and the toolbar's provider settings remain compatible. The first load imports the standalone plugin's data when the host has no `editing-toolbar.json`. An enabled standalone copy takes precedence until the next AI Reader load after disabling it.
