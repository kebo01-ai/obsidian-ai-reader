# AI 工作台 for Obsidian

AI 工作台是一个面向研究笔记的 Obsidian 桌面插件。你可以从首页打开一篇论文，让 AI 带着引用回答问题，跳回 Markdown 原句或 PDF 页码核对，再把值得保留的批注写回原文。内置的 Make.md 管理 Spaces、属性和视图。同名主题可单独启用，提供浅色与深色外观。

**插件 ID** `ai-reader` · **维护者** `kebo-ai` · [架构图](#架构图) · [研究首页配置](#配置研究首页)

## 安装与第一次使用

在已安装 Git、Node.js 和 npm 的环境中，指定要安装到的现有 Vault。将最后一行的路径换成你的库目录。

```bash
git clone https://github.com/kebo01-ai/obsidian-ai-reader.git
cd obsidian-ai-reader
npm ci
npm run build
npm run deploy -- --vault "/path/to/vault"
```

1. 在 Obsidian 的「设置 → 第三方插件」启用 **AI 工作台**。打开命令面板，运行 **打开工作台工具**，即可新建笔记、浏览空间、打开数据库或图板。这些操作可以离线使用。
2. 要使用 AI，打开插件的 **模型与对话** 设置，填写服务地址、API 密钥和模型 ID，按服务端协议选择 **OpenAI · Chat Completions**、**OpenAI · Responses** 或 **Anthropic · Messages**，点击 **测试连接**。这里也可以调整回答语言、温度、上下文字符上限和输出长度。
3. 打开一篇 Markdown 笔记或文本型 PDF，运行 **问这篇文档**。按 Enter 发送，Shift+Enter 换行。下次运行 **打开 AI 对话面板**，即可回到上次选中的有内容会话。

要一起安装配套主题，在部署命令中加入 `--with-theme`，然后到「设置 → 外观 → 主题」选择 **AI 工作台**。只安装主题可用 `--theme-only`。如果 Vault 使用自定义配置目录，可直接指定插件目录，例如 `npm run deploy -- "/path/to/vault/.custom-config/plugins/ai-reader"`。

## 架构图

Obsidian 通过一个插件入口加载工作台。宿主 `MakeMDPlugin` 来自已合入仓库的 Make.md 源码，负责工作区生命周期，并挂载 AI Reader、首页和编辑工具栏。主题由 Obsidian 的外观系统独立加载。

```mermaid
flowchart LR
    obs["Obsidian 桌面端"] --> host["ai-reader 插件宿主<br/>MakeMDPlugin"]
    obs --> theme["可选主题<br/>AI 工作台"]
    host --> spaces["Make.md 工作区<br/>Spaces · Flow · 属性"]
    host --> reader["AI Reader<br/>对话 · 引用 · 批注"]
    host --> home["研究首页<br/>书架 · 知识脉冲"]
    host --> toolbar["编辑工具栏<br/>Editing Toolbar"]
    spaces --> index["空间文件与 MDB<br/>索引 Worker"]
    reader --> commands["编辑命令<br/>表格 · 表情 · 链接卡片"]
    reader --> chats[("会话 JSON 与目录")]
    home --> bases["Obsidian 原生 Bases"]
    home -.->|读取会话目录| chats
```

空间表由 Make.md 的 MDB 层处理，首页书架嵌入 Vault 里的原生 `.base` 文件。首页从会话目录读取活动与上次选中的会话，阅读器负责恢复对话正文。宿主、阅读器和性能测量方法分别见 [插件入口](src/main.ts)、[AI Reader 模块](src/ai-reader/plugin.ts) 和 [架构与性能报告](docs/architecture.md)。

## 阅读、引用与会话

| 想做的事 | 操作与结果 |
| --- | --- |
| 核对回答 | 普通问答只读原文。点击引用，Markdown 编辑器会选中对应句子，PDF 会跳到对应页。原文变动后会重新核对，无法唯一定位或缺少来源快照的引用会提示复核。 |
| 深读论文 | 阅读器先提供有长度上限的文档片段，模型可以按章继续读取，也可以按 ID 补读 Markdown 公式和表格。嵌入图片可交给支持视觉的模型解读。需要外部资料时可抓取网页，配置 Serper 密钥后可联网搜索。 |
| 标注原文 | 点击回答中的 **应用划线** 或 **应用批注**。也可运行 **阅读并标注文档** 让 AI 标注重点章节，开启 **深读** 后会尝试通读全文并显示实际覆盖范围。Markdown 使用带标识的 `<mark>`，PDF 写入标准高亮。回到发起批量标注的会话即可撤销。 |
| 带着选文追问 | 选中一段文字，可引用到当前对话、解释或翻译。阅读工具也能结合笔记里已有的高亮和批注生成摘要。 |
| 找回或导出对话 | 点击对话标题，按话题或文档名搜索历史。**＋** 为同一来源开启新会话。请求中断后可回到原回合重试。在 **对话选项 → 将对话存为笔记** 可导出到原文旁边。 |

每段对话独立保存在 Vault 的 `<配置目录>/plugins/ai-reader/conversations/<id>.json`，旧版聊天缓存会在首次使用时导入。需要将模型配置保存在 Vault 外时，可在插件目录创建名为 `reader-settings.local.json` 的符号链接，指向本机的私有配置文件。

## 配置研究首页

1. 把 [研究首页模板](templates/research-home.md) 复制到 Vault，命名为 `研究首页.md`，把 [工作台.base](templates/工作台.base) 复制到 Vault 的 `Bases/工作台.base`，并启用 Obsidian 核心插件 **Bases**。
2. 打开这篇笔记，运行 **将当前文件或空间设为首页**。之后 **回到首页** 会复用已打开的标签。若未设置工作台首页，命令优先使用 Obsidian 指定的启动文件，其次查找库根目录的 `Home.md`。要让 Obsidian 启动时也打开它，在「设置 → 文件与链接」中将启动文件指定为该笔记。
3. 在模板的 `studio` 下一行改座右铭，用 **管理置顶网址** 调整链接和顺序。研究书架展示最近更新的 8 篇匹配笔记。默认收录文件名以 `notes@` 开头的 Markdown，以及 `type` 为 `reading-note`、`paper`、`paper-note` 或 `model-note` 的 Markdown。可在 `.base` 中修改筛选规则。

书本插画可以打开最近文档，也可以导出为 SVG。**知识脉冲**提供 90 天和一年视图，点击日期可查看对应笔记和对话。每项按最近一次更新时间计数，因此同一篇笔记再次编辑后会移到新日期。在其他笔记中也可嵌入这张图表。

```ai-reader-home
pulse
```

首页的 **Obsidian MCP** 面板可以检查本机已有的 Streamable HTTP 端点。点设置图标填写回环地址，刷新即可查看握手结果。其他 Agent 能读取哪些笔记，由该 MCP 服务的工具与权限决定。

## 编辑工具与外部插件

| 工具 | 在工作台中的用法 |
| --- | --- |
| Editing Toolbar | 在 **AI 工作台 · 编辑工具栏** 配置按钮、位置和快捷键。保留原有 `editing-toolbar:` 命令 ID，首次可导入旧配置。独立版启用时由独立版运行。 |
| 表格、目录与高亮 | 在 Markdown 表格中运行 **整理当前 Markdown 表格**，或移动行列、按列排序。可按当前章节插入目录，也可对选区使用 **选色高亮**。 |
| 表情、链接、提示块与图片 | 可插入 Unicode 表情、粘贴链接卡片、转换提示块。图片菜单支持复制链接或嵌入语法，也可将本地 PNG/JPEG 保存为 WebP 副本。 |
| 待办与关联笔记 | **查找库中未完成待办** 可跳到任务所在行。**浮窗编辑本文引用的笔记** 可在独立窗口编辑关联文档。 |
| Notebook Navigator、Canvas、Excalidraw、PDF++ | Notebook Navigator 可继续承担日常文件导航。关闭 Make.md 导航树后，**浏览空间** 使用空间选择器。**打开图板** 通过 Obsidian 打开 Canvas 或 Excalidraw 文件。PDF++ 可读取工作台写入的标准 PDF 批注。 |

## 本地开发

`npm test` 运行工作区、阅读器、批注和部署回归。`npm run build` 执行 TypeScript 检查并生成桌面插件产物。部署脚本向插件目录安装 `main.js`、`styles.css` 和 `manifest.json`。更新后重新加载插件即可使用新构建。只有一个已登记的 Vault 时可直接运行 `npm run deploy`。测试完成后可用 `node test/bench-reader.js` 复测检索与公式基准。

## 许可证

项目采用 [Apache-2.0](LICENSE)。阅读工作流源自 AI Reader for Zotero。内置 Make.md 和 Advanced Tables 引擎分别保留各自的 [Make.md MIT 许可证](THIRD_PARTY_LICENSES/MAKE-MD-MIT.txt) 与 [Advanced Tables MIT 许可证](THIRD_PARTY_LICENSES/md-advanced-tables.txt)。托管的 Editing Toolbar 4.1.14 保留 [MPL-2.0](vendor/editing-toolbar/LICENSE)。可选的 Twitter 风格表情使用 Twitter 及贡献者制作的 [Twemoji](https://github.com/jdecked/twemoji) 图形，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权。
