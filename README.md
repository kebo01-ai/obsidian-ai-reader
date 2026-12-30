<p align="center">
  <img src="docs/images/ai-reader-logo.svg" width="180" alt="AI-Reader 青玉绿手绘书标识">
</p>

<h1 align="center">AI-Reader for Obsidian</h1>

<p align="center">
  集成<strong>带引用的 AI 文档问答</strong>、<strong>LeafRS 协作 LaTeX 写作台</strong>、<strong>Vault MCP 服务</strong>、<strong>研究首页</strong>与 <strong>Make.md 工作区</strong>的 Obsidian 桌面插件。
</p>

<p align="center">
  <a href="#核心能力">核心能力</a> ·
  <a href="#安装">安装</a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="#leafrs-协作-latex-写作台">LeafRS 写作台</a> ·
  <a href="#agent-接入mcp">Agent 接入（MCP）</a> ·
  <a href="#研究首页">研究首页</a> ·
  <a href="#架构与开发">架构与开发</a>
</p>

![研究首页中的手绘书本、知识脉冲和书架，以及右侧带原文行号引用的对话](docs/images/workbench.webp)

*截图使用演示库和离线示例回答。点击右侧引用标记（如 `L14`）即可跳回原文并高亮定位。*

---

## 核心能力

- **带引用的文档问答与批注**：支持 Markdown、`.tex` 与文本型 PDF，支持整篇问答、划词追问与按章节深读（含长表与公式）；点引用回原文核对，一键 **应用划线** 或运行 **阅读并标注文档** 批量写入批注（可随时撤销），对话可导出为 Markdown。
- **LeafRS 协作 LaTeX 写作台**：内置三栏 LaTeX IDE（文件树/大纲/搜索/Git 历史｜CodeMirror 6 编辑器｜PDF.js 实时预览与 SyncTeX 跳转），自带 6 套学术模板、`.zip` 导入导出与本地 TeX 工具链检测，并与 AI 诊断/审阅深度联动。
- **Vault MCP 服务**：将指定目录或整库安全暴露给外部 Agent（Claude Code / Codex 等），默认同时提供笔记读写与 LeafRS LaTeX 协作工具（文件锁、Git 快照、本地编译与 PDF 页面渲染），支持本机 HTTP 与自托管远程中继，按目录隔离读写权限与 PDF 访问。
- **研究首页与小组件**：手绘最近文档书本、活动热图（知识脉冲）、置顶网址、Obsidian 原生 Bases 书架与 MCP 状态面板。
- **一体化工作台**：内置 Make.md Spaces/属性/视图与托管版 Editing Toolbar（含表格、高亮、Callout、链接卡片等编辑命令），可与 Canvas、Excalidraw 及 Notebook Navigator 协同使用。

---

## 安装

仅支持 **Obsidian 桌面端**（需要 Node.js 与 npm）：

```sh
npm ci
npm run build
npm run deploy -- --vault "/path/to/your/vault"
```

1. 在 Obsidian 打开 **设置 → 第三方插件**，启用 **AI-Reader**。
2. *(可选)* 安装配套主题 **Reading Atlas**（支持浅/深色）：在部署命令后加上 `--with-theme`，然后在 **设置 → 外观 → 主题** 中启用。
3. *(手动安装)* 也可将构建产物 `main.js`、`manifest.json`、`styles.css` 复制到 Vault 的 `.obsidian/plugins/ai-reader/`。

<details>
<summary>外观、语言与编辑工具栏说明</summary>

- **配色与语言**：在 **设置 → AI-Reader → 首页与外观 → 工作台配色** 可切换石墨灰（默认）、墨水蓝、琥珀棕、青玉绿或跟随强调色（导出手绘书 SVG 时会保留当前配色）。设置界面跟随 Obsidian 语言（中/英），AI 回复语言由 **模型与对话 → 回答语言** 单独控制。
- **编辑工具栏**：默认复用「模型与对话」中的模型做 AI 补全与改写，也可在「编辑工具栏 → AI」里单独指定。格式命令集中在工具栏，仍可在快捷键设置中搜索绑定；绑定快捷键或固定后的命令会出现在命令面板。

</details>

---

## 快速上手

1. **配置模型**：打开 **设置 → AI-Reader → 模型与对话**，填写服务地址、API 密钥与模型 ID，点 **测试连接**。兼容 OpenAI Chat Completions、OpenAI Responses 与 Anthropic Messages 接口。
2. **开始读文档**：打开任意 Markdown、`.tex` 或 PDF，运行命令 **问这篇文档**（PDF 页签栏也可直接点 **问这份 PDF**，或划词后点 **引用提问 / 解释 / 高亮**）。
3. **继续与导出**：运行 **打开 AI 对话面板** 续聊，点对话标题可检索历史，通过 **对话选项 → 将对话存为笔记** 导出。

> 对话记录保存在 `<配置目录>/plugins/ai-reader/conversations/`。提问时仅发送当前问题、相关原文与对话上下文给所配模型；首页、空间与编辑工具均可离线使用。

---

## LeafRS 协作 LaTeX 写作台

在 Obsidian 桌面端直接编写、编译并与外部 Agent 协同打磨 LaTeX 论文，所有源码与资产均保存在本地 Vault 中。

![LeafRS 协作 LaTeX 写作台：左侧文件树与 Agent 写锁标识、中间语法高亮编辑器与快捷工具条、右侧本地编译 PDF 实时预览](docs/images/leafrs.webp)

- **三栏一体化 IDE**：
  - **左侧导航**：文件树（支持行内新建、重命名与删除）、章节大纲、全项目正则/子串搜索、Git 版本历史与 Diff 对比。
  - **中间编辑器**：基于 CodeMirror 6，提供 LaTeX 语法高亮、快捷插入栏、状态栏与文件内操作。
  - **右侧实时预览**：基于 PDF.js，支持缩放、重编后保持滚动位置、SyncTeX 正反向跳转（`Alt+Click` / `Cmd+Click`）、结构化错误/警告诊断以及一键清理辅助文件（`.aux`/`.log`/`.synctex.gz` 等）。
- **学术模板与 `.zip` 互操作**：内置 6 套可直接编译的模板（`article-en`、`neurips`、`icml`、`cvpr`、`ieeetran`、`chinese-xelatex`），支持导入会议官网 `.zip` 包、导出 `.zip` 以及一键切换模板。
- **本地 TeX 工具链自动检测**：自动识别 `pdflatex`、`xelatex`、`lualatex`、`latexmk`、`tectonic`、`bibtex`、`biber`、`synctex` 与 `pdftoppm`（支持 TinyTeX / MacTeX / Homebrew）；可在 **设置 → AI-Reader → LeafRS** 中指定自定义二进制路径、默认编译引擎与自动编译。
- **AI Reader 原生协同**：AI 对话直接理解 `.tex` 文件并支持行号引用跳转；编译报错时可一键触发 **AI 诊断**，编译后的 PDF 可一键触发 **AI 审阅**；研究首页最近文档（Reading Atlas）同样包含 `.tex` 文件。

---

## Agent 接入（MCP）

通过 MCP 让外部 Coding Agent（Claude Code、Codex 等）安全读写你的笔记库，并协作编辑、编译和检查 LeafRS LaTeX 项目。

### 快速配置

1. 打开 **设置 → AI-Reader → Agent 访问 · MCP**（或运行命令 **配置 MCP Server**）。
2. 设置 **共享文件夹**（填 `/` 共享整库），按需开启 **允许读取 PDF** 或指定 **可写文件夹**（留空即只读）。
3. 开启本机连接（或配置远程中继，详见 [中继部署指南](relay/README.md)）并保存，点 **测试连接** 确认握手成功。
4. 选择 JSON 或 Codex TOML，点 **复制本机配置** / **复制远程配置** 贴入客户端即可。端点 URL 支持 `?project=<folder>&author=<name>` 查询参数，用于为外部 Agent 预设默认 LaTeX 项目与协作者署名。

### 提供的工具（最多 34 个，按权限动态开放）

| 类别 | 工具 | 说明 |
| --- | --- | --- |
| **Markdown 只读**（默认开放） | `list_notes`、`search_notes`、`get_document_context`、`read_note`、`read_section` | 目录枚举、按路径/正文搜索（跳过代码块与 Excalidraw 压缩数据）、大纲与双链查询、按行/标题分节读取 |
| **PDF 只读**（开启 PDF 权限后开放） | `list_pdfs`、`read_pdf`、`search_pdf` | 查找共享 PDF、读取单页或批量页码（单次最多 12 页，单文件上限 32 MiB）、搜索文本层 |
| **Markdown 写入**（配置可写目录后开放） | `create_note`、`append_to_section`、`insert_text`、`replace_text`、`delete_text`、`delete_section`、`delete_range`、`trash_note` | 需携带最新整篇 `etag` 防止覆盖冲突，全部支持 `dry_run: true` 预览；删除移入库内 `.trash` |
| **LeafRS LaTeX 只读**（默认开放） | `list_projects`、`list_files`、`read_agents_md`、`read_file`、`search_files`、`render_pdf_page`、`list_history`、`list_locks`、`get_project_stats` | 枚举 LaTeX 项目与文件、读取 `AGENTS.md` 协作规范与源码、全项目搜索、将编译后 PDF 单页渲染为 PNG 检查排版、查询 Git 快照历史/文件锁/字数统计 |
| **LeafRS LaTeX 写入与编译**（配置可写目录后开放） | `create_project`、`init_agents_md`、`sync_before_edit`、`release_lock`、`edit_file`、`write_file`、`compile_project`、`create_snapshot`、`restore_snapshot` | 按 `sync_before_edit → edit_file / write_file → release_lock` 协议加锁并校验 SHA-256 防覆盖（`write_file` 支持 `base64_content` 写入图片/PDF 资产），支持本地编译与 Git 快照创建/回滚 |

> 可在 MCP 设置的「最近工具调用」中查看或复制本次运行的诊断日志；服务端通过 `initialize.instructions` 与完整 `inputSchema` 参数描述自动引导 Agent 调用。

---

## 研究首页

### 使用示例首页

1. 将 [首页模板](templates/research-home.md) 复制为库内笔记，并将 [工作台.base](templates/工作台.base) 放入 `Bases/工作台.base`。
2. 启用 Obsidian 核心插件 **Bases**，打开该笔记并运行 **将当前文件或空间设为首页**，之后用 **回到首页** 打开。

### 添加小组件

在任意 Markdown 笔记运行 **添加首页小组件** 即可插入 `ai-reader-home` 代码块，点小组件右上角图标可调整标题与数据目录：

| 小组件 | 用途与数据源 |
| --- | --- |
| **最近打开** (`studio`) | 展示手绘书本最近文档（最多 3 项，可按目录筛选，可勾选内嵌知识脉冲） |
| **知识脉冲** (`pulse`) | 按日期统计笔记与对话更新时间的热图，可按文件夹筛选 |
| **置顶网址** (`pins`) | 快捷外链集合，支持在面板内增删排序 |
| **Bases 数据库** | 嵌入库内 `.base` 视图（如 `![[Bases/工作台.base#最近更新]]`） |
| **MCP 状态** (`mcp`) | 显示本机 MCP 与远程中继连接状态，提供配置快捷入口 |

示例——在项目笔记中嵌入单目录活动热图：

````markdown
```ai-reader-home
pulse
title: 项目活动
folder: Research
```
````

---

## 架构与开发

```mermaid
flowchart LR
    obs["Obsidian 桌面端"] --> host["ai-reader 插件宿主<br/>MakeMDPlugin"]
    obs --> theme["可选主题<br/>Reading Atlas"]
    host --> spaces["Make.md 工作区<br/>Spaces · Flow · 属性"]
    host --> reader["AI Reader<br/>对话 · 引用 · 批注"]
    host --> latex["LeafRS LaTeX 写作台<br/>CM6 · PDF.js · SyncTeX"]
    host --> home["研究首页<br/>书架 · 知识脉冲"]
    host --> toolbar["编辑工具栏<br/>Editing Toolbar"]
    spaces --> index["空间文件与 MDB<br/>索引 Worker"]
    reader --> commands["编辑命令<br/>表格 · 表情 · 链接卡片"]
    reader --> chats[("会话 JSON 与目录")]
    host --> mcp["Vault MCP · 笔记与 LeafRS"]
    mcp -.-> latex
    local["本机 agent"] -->|HTTP| mcp
    remote["服务器 agent"] -->|HTTPS| relay["自托管中继"]
    mcp -->|主动建立 WSS| relay
    home --> bases["Obsidian 原生 Bases"]
    home -.->|读取会话目录| chats
```

- **目录入口**：阅读器与编辑命令在 [src/ai-reader](src/ai-reader/)，LeafRS 写作台与 MCP 工具在 [src/ai-reader/latex](src/ai-reader/latex/) 与 [src/ai-reader/mcp](src/ai-reader/mcp/)，对话面板在 [src/view.ts](src/view.ts)，空间引擎在 [src/makemd](src/makemd/)，中继服务在 [relay](relay/)。详细模块边界与性能基准见 [docs/architecture.md](docs/architecture.md)。
- **开发验证**：修改后运行 `npm test` 做回归测试，`npm run build` 做类型检查与生产打包。

---

## 许可与致谢

本项目采用 [Apache-2.0](LICENSE) 许可。文档阅读工作流源自 AI Reader for Zotero；集成了 [Make.md](THIRD_PARTY_LICENSES/MAKE-MD-MIT.txt)、[Advanced Tables 引擎](THIRD_PARTY_LICENSES/md-advanced-tables.txt) 与 [Editing Toolbar](vendor/editing-toolbar/LICENSE)（各沿用原许可证）；可选的 [Twemoji](https://github.com/jdecked/twemoji) 表情按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权。
