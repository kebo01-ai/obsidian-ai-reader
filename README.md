# AI 工作台 for Obsidian

AI 工作台是一款 Obsidian 桌面插件，集成研究首页、Make.md 项目空间和带引用的文档问答。读论文时可以直接追问某个结论的实验依据，点引用回到原句或 PDF 页码，核对后把批注留在原文里。

[安装](#安装) · [试一篇自己的文档](#试一篇自己的文档) · [架构图](#架构图)

![研究首页中的手绘书本、知识脉冲和书架，以及右侧带原文行号引用的对话](docs/images/workbench.webp)

*截图使用演示库和离线示例回答。在插件中点击右侧的 `L14`，即可选中《混合检索实验》里对应的原文。*

## 能做什么

- **文档问答**　打开 Markdown 或文本型 PDF，对整篇文档提问，也可以选中一段话追问。深读时可按章节补读，核对 Markdown 长表里的数据或公式中的系数。
- **研究首页**　点手绘书本打开最近文档，从活动热图按日期找回笔记和对话。研究书架使用 Obsidian 原生 Bases，可以自己选列、排序和筛选。
- **空间与图板**　用 Make.md Spaces、属性和视图组织项目。工作台可以打开 Canvas 和 Excalidraw 文件，也能和 Notebook Navigator 搭配使用。
- **批注与导出**　普通问答只读原文。点 **应用划线** 可以保留一处高亮，运行 **阅读并标注文档** 可以批量标注并在会话中撤销。整段对话也可以导出为 Markdown 笔记。

## 安装

支持 Obsidian 桌面版。要从源码安装，在包含本 README 的项目目录运行以下命令，把最后一行的路径换成你的 Vault 目录。需要 Node.js 和 npm。

```sh
npm ci
npm run build
npm run deploy -- --vault "/path/to/your/vault"
```

在 Obsidian 的 **设置 → 第三方插件** 启用 **AI 工作台**。如果已有本版本的构建产物，也可以把 `main.js`、`manifest.json` 和 `styles.css` 复制到 Vault 的 `.obsidian/plugins/ai-reader/`。

配套主题支持浅色与深色。在部署命令中加入 `--with-theme` 即可一并安装，然后在 **设置 → 外观 → 主题** 中选择 **Reading Atlas**。在 **设置 → AI 工作台 · 工作空间 → 工作台配色** 默认使用石墨灰，也可以选择墨水蓝、琥珀棕、青玉绿（原配色）或跟随 Obsidian 强调色。手绘书导出为 SVG 时会保存当时的配色。

## 试一篇自己的文档

1. 在 **模型与对话** 中填入服务地址、API 密钥和模型 ID，点 **测试连接**。支持 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages 兼容接口。
2. 打开笔记或 PDF，从命令面板运行 **问这篇文档**。试着问「主要结论是什么？请引用原文。」点击回答中的引用核对出处。
3. 下次运行 **打开 AI 对话面板** 即可继续。点击对话标题可以搜索历史，从 **对话选项 → 将对话存为笔记** 可以导出这段交流。

对话记录保存在 Vault 的 `<配置目录>/plugins/ai-reader/conversations/`。提问时，插件会把问题、相关原文和对话上下文发给你配置的模型服务。首页、空间和编辑工具可以离线使用。

## 用上示例首页

把 [首页模板](templates/research-home.md) 复制为库中的一篇笔记，再把 [工作台.base](templates/工作台.base) 放到库中的 `Bases/工作台.base`。启用 Obsidian 核心插件 **Bases**，打开模板笔记，运行 **将当前文件或空间设为首页**。之后用 **回到首页** 即可打开它。

点首页标题旁的铅笔可以修改标题、副标题，选择数据源文件夹，以及分别开关手绘最近文档和知识脉冲。每个设置都保存在当前笔记对应的代码块里。

在任意 Markdown 笔记的命令面板运行 **添加首页小组件**，选择小组件后会追加到笔记末尾。在源码里移动整个代码块即可调整顺序。

| 小组件 | 数据从哪里来 |
| --- | --- |
| 最近打开 | Obsidian 自带的最近访问记录，可限定文件夹及其子目录，最多三项 |
| 知识脉冲 | 笔记和对话的最后更新时间，可按笔记或对话关联文档的文件夹筛选 |
| 置顶网址 | 当前代码块里的链接，点右侧设置按钮增删、排序 |
| Bases 数据库 | 选择库内的 `.base` 文件，使用原生视图筛选和排序。也可以写 `![[Bases/工作台.base#最近更新]]` 指定视图 |
| MCP 状态 | 本机配置的端点，可在组件中修改。选择「本机资料与 MCP」可同时放置资料入口 |

例如在项目笔记里单独显示一张热图，把 `Research` 改成自己的库内目录。

```ai-reader-home
pulse
title: 项目活动
folder: Research
```

## 架构图

```mermaid
flowchart LR
    obs["Obsidian 桌面端"] --> host["ai-reader 插件宿主<br/>MakeMDPlugin"]
    obs --> theme["可选主题<br/>Reading Atlas"]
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

Make.md 的工作区源码随插件一起维护。Obsidian 单独加载配套主题。模块入口、各项集成的范围和启动性能数据见 [架构文档](docs/architecture.md)。

## 开发与贡献

阅读器和编辑命令在 [src/ai-reader](src/ai-reader/)，对话视图在 [src/view.ts](src/view.ts)，空间引擎在 [src/makemd](src/makemd/)。修改后运行 `npm test` 做回归，再运行 `npm run build` 做类型检查和打包。欢迎提交修复、测试用例和文档改进。

## 许可与致谢

AI 工作台采用 [Apache-2.0](LICENSE)。文档阅读工作流源自 AI Reader for Zotero。项目集成了 [Make.md](THIRD_PARTY_LICENSES/MAKE-MD-MIT.txt)、[Advanced Tables 引擎](THIRD_PARTY_LICENSES/md-advanced-tables.txt) 和 [Editing Toolbar](vendor/editing-toolbar/LICENSE)，各组件沿用其原许可证。可选的 [Twemoji](https://github.com/jdecked/twemoji) 表情图形由 Twitter 及贡献者制作，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权。
