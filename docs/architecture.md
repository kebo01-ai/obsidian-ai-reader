# AI-Reader 的架构与性能

**Make.md 已经合入工作台源码，并构成插件宿主。** Obsidian 按 manifest 中的 ID `ai-reader` 加载 `main.js`，其默认导出是从 Make.md 演化来的 `MakeMDPlugin`。这个类直接创建工作区引擎、注册首页，再通过 `new AIReaderPlugin(this)` 挂载文档对话与编辑命令。Editing Toolbar 单独作为子组件托管。主题 Reading Atlas由 Obsidian 的外观系统加载。[插件清单](../manifest.json) · [宿主入口](../src/main.ts) · [构建入口](../esbuild.config.mjs) · [独立主题](../themes/Reading%20Atlas)

[查看 README 中的架构图](../README.md#架构与开发)。

## Make.md 在哪里运行，数据归谁管

本地合并提交为 `725eb7e`。Make.md 源码在 `src/makemd/`，仓库内的版本标记为 `1.3.5`，保留了 MIT 许可证。对照 `bo-ke/makemd` 的 `cb9ca90` 快照，首次合并时两个源码目录有 618 个同路径文件，其中 579 个内容逐字节一致。后续对索引、缓存和生命周期的修复直接落在这份源码上，发布时与宿主一起打包。[本地源码](../src/makemd) · [版本标记](../src/makemd/version.ts) · [上游快照清单](https://github.com/bo-ke/makemd/blob/cb9ca900d419ac9294d90adfed4140ad0a9675f2/manifest.json) · [许可证](../THIRD_PARTY_LICENSES/MAKE-MD-MIT.txt)

1. **启动。** 宿主读取工作区设置，创建 `SpaceManager`、`Superstate` 和 Vault、Markdown、MDB 适配器，注册 Spaces、文件树、上下文、MDB/HTML/MKit 等视图。部分视图受设置控制。布局就绪后恢复缓存和索引，在后台初始化空间、路径与上下文。卸载时由同一宿主释放引擎和缓存。[插件生命周期](../src/main.ts) · [Superstate](../src/makemd/core/superstate/superstate.ts)
2. **打开空间。** Spaces 和 Flow 视图使用 Make.md 的空间与上下文数据。文件系统适配器定位空间定义和表，索引 Worker 计算路径归属和成员关系，更新结果交给视图。首页的「数据库书架」走另一条路径，由 Obsidian 自己渲染嵌入的 `.base`。两处表格的格式、数据接口和耗时各自独立。[空间适配器](../src/makemd/core/spaceManager/filesystemAdapter/filesystemAdapter.ts) · [索引 Worker](../src/makemd/core/superstate/workers/indexer/impl.ts) · [首页模板](../templates/research-home.md)

| 数据 | 存放位置与用途 |
| --- | --- |
| 工作区偏好 | `<configDir>/plugins/ai-reader/data.json` 的顶层。首次启动且缺少工作区设置时从旧 `plugins/make-md/data.json` 导入已知键。编辑小工具偏好单列为 `editorTools`。[设置读写](../src/main.ts) |
| 空间定义、数据和布局 | 空间数据子目录中的 `def.json` 描述空间。启用隐藏存储时，`context.mdb`、`views.mdb` 和 `commands.mdb` 也位于该子目录，分别承载上下文表、视图与命令。目录名可配置，当前库用 `.space`。[路径生成](../src/makemd/core/spaceManager/filesystemAdapter/spaceInfo.ts) · [MDB 路径选项](../src/makemd/core/utils/spaces/space.ts) |
| 可重建索引 | Vault 内的 `.makemd/superstate.mdc` 和 `.makemd/fileCache.mdc` 用于恢复工作区状态和文件元数据。[文件缓存](../src/makemd/adapters/obsidian/filesystem/filesystem.ts) · [缓存持久化](../src/makemd/adapters/mdb/localCache/localCache.ts) |
| AI 对话 | `<configDir>/plugins/ai-reader/conversations/<id>.json` 保存每段完整历史，设备本地的 `ai-reader:conversations-v1` 缓存目录和上次会话 ID。首页热图订阅有内容的会话，和侧栏共用上次选中的 ID。流式回答的中间保存只更新正文，避免触发热图重绘。[会话存储](../src/ai-reader/conversations.ts) · [活动索引](../src/ai-reader/home-pulse-source.ts) |
| LeafRS LaTeX | 工作台设置中以 `latexSettings` 保存 TeX 路径、默认引擎、作者名和自动编译偏好；各论文目录可选存放 `.leafrs-meta.json`（主文件与引擎）及项目内 `.git` 快照。[项目管理](../src/ai-reader/latex/projects.ts) · [工作台设置](../src/ai-reader/workbench-settings.ts) |

在当前 Vault 的 2026-12-03 配置快照中，独立的 `make-md` 已卸载，`ai-reader` 和 Notebook Navigator 都已启用。工作台内的 `spacesEnabled`、`contextEnabled` 为真，`navigatorEnabled` 为假，所以空间与属性正常运行，日常文件导航仍由 Notebook Navigator 提供。两者可以跟随 Obsidian 的同一个文件，使用各自的索引与界面。下文启动表里的「Spaces 初始化完成」指的就是内置 Make.md 工作区完成初始化。

## 其他插件怎样融入工作台

| 来源 | 工作台接管的能力 | 实现和兼容边界 |
| --- | --- | --- |
| 原 AI Reader | 文档对话、逐段引用、Markdown/PDF 批注及会话历史 | 作为宿主内的功能模块运行，旧配置和聊天缓存有兼容读取入口。[模块入口](../src/ai-reader/plugin.ts) · [会话存储](../src/ai-reader/conversations.ts) |
| Editing Toolbar | 可配置编辑工具栏、菜单和快捷键 | 仓库托管 4.1.14 源码，按布局就绪事件加载，保留 `editing-toolbar:` 命令 ID。配置写到 `ai-reader/editing-toolbar.json`，首次可读取旧配置。检测到独立版启用时跳过托管。[托管入口](../src/ai-reader/editing-toolbar.ts) · [源码与许可证](../vendor/editing-toolbar) |
| Homepage | 回到指定首页、复用已打开的标签、支持 Space 首页 | 本地实现依次解析工作台覆盖项、Obsidian 启动文件、`Home.md`。书本 SVG、热图、置顶链接、MCP 状态是工作台新增的面板。[返回入口](../src/ai-reader/homepage.ts) · [首页面板](../src/ai-reader/home-dashboard.ts) · [书本原画](../src/ai-reader/art/reading-atlas.svg) |
| Advanced Tables | 整理 Markdown 表格、按列排序、移动行列 | 首次执行命令才加载 `@tgrosinger/md-advanced-tables` 引擎。编辑的是笔记里的 Markdown 表格。[编辑命令](../src/ai-reader/markdown-tables.ts) · [许可证](../THIRD_PARTY_LICENSES/md-advanced-tables.txt) |
| Emoji Toolbar、Auto Card Link | 插入 Unicode 表情、显示和创建 `cardlink` 卡片 | 两个本地实现首次导入表情显示、卡片菜单及粘贴偏好。若独立 Auto Card Link 已启用，工作台让它注册代码块处理器。[表情](../src/ai-reader/emoji-picker.ts) · [链接卡片](../src/ai-reader/card-links.ts) · [偏好迁移](../src/ai-reader/editor-preferences.ts) |
| Table of Contents、Highlightr | 按当前章节或下一层标题插入目录，给选区添加、换色或移除高亮 | 工作台命令直接编辑 Markdown 标题链接与高亮标记，换色和移除命令也识别原有的 `hltr-*` 标记。[编辑实现](../src/ai-reader/editor-tools.ts) |
| Callout Manager、Image Context Menus | 插入和转换提示块，配置颜色和图标，复制图片来源、嵌入或打开原图 | 分别接入 Obsidian 的 Markdown 提示块和图片上下文菜单。[提示块](../src/ai-reader/callouts.ts) · [样式](../src/ai-reader/callout-styles.ts) · [图片菜单](../src/ai-reader/image-menu.ts) |
| Tasks、Hover Editor | 查找全库未完成待办并跳到原行，在独立窗口编辑当前文档引用的笔记 | 复用 Obsidian 元数据和原生编辑窗口。迁入范围是这两个工作流，Tasks 查询语言和悬停编辑器的完整交互仍属原插件。[导航命令](../src/ai-reader/reading-navigation.ts) |
| Image Converter | 为本地 PNG/JPEG 生成较小的 WebP 副本 | 工作台图片菜单按需触发转换并保存副本。[转换实现](../src/ai-reader/image-conversion.ts) |
| LeafRS LaTeX 协作 | 三栏 LaTeX IDE、本机 TeX 编译与 SyncTeX、Git 快照/Diff、6 套会议模板及统一 Vault MCP 协作工具 | 注册 `.tex/.bib/.sty/.cls` 视图，依赖桌面端 `FileSystemAdapter`；与 AI 对话共享 `parseLatexBlocks`，在统一 MCP 下默认暴露 18 个读写/编译/锁/快照工具。[写作台视图](../src/ai-reader/latex/studio-view.ts) · [MCP 工具](../src/ai-reader/latex/mcp-tools.ts) |

**独立联动。** Notebook Navigator 保持独立导航。图板选择器识别 Canvas 和 Excalidraw 文件，通过 Obsidian 打开到对应视图。PDF++ 可以读取工作台写入 PDF 的标准批注。Style Settings 等外部插件仍自行管理配置。模板中的数据库书架使用原生 Bases，分栏由工作台 CSS 实现。历史清理中的 Templater、Calendar、Metadata Menu、Projects、AnyBlock、Slides Extended、Terminal、VSCode Editor 和 Multi-Column Markdown 均未作为运行模块接入。[工作台文件选择器](../src/ai-reader/workbench-tools.ts) · [PDF 写入](../src/pdf-annotate.ts) · [首页布局](../src/ai-reader/home-library.css)

## 用户操作的成本

- **打开首页**　热图进入视口后，从 Obsidian 内存中的文件元数据取更新时间。首批排到下一个任务，最多处理 600 个文件，每 32 个检查一次 5 ms 时间预算，剩余批次交给空闲回调。首页与另一篇笔记同时展示热图，只枚举一次 Markdown 文件。热图表示各文件和会话最近一次更新的日期。
- **打开空间**　批量计算成员时，路径只访问可能命中的父目录、显式链接和查询根，再计算相关动态条件。普通上下文任务减少发送给 Worker 的数据，公式任务保留计算所需上下文。Explorer 属性面板只查询列定义。笔记页头和完整表视图要显示行值，仍会计算 `Created` 等公式。同一次完整表读取按目标表和字段建立反向关系索引，计算结束即释放。阅读页的多个渲染分段共享一个页头，最后一个分段卸载时释放 React portal 和等待中的监听器。[属性面板](../src/makemd/core/react/components/Explorer/PropertiesView.tsx)
- **恢复对话**　恢复选中的会话仍需读取并解析完整 JSON。分页限制的是首屏 Markdown 渲染和 DOM 数量。首次建立目录最多同时检查四个会话文件，后续优先复用修改时间和大小匹配的缓存。只有打开历史、使用阅读器、给来源文件或目录改名等相关操作才需要初始化会话目录。普通图片改名直接返回。
- **研究证据**　Markdown 的公式、表格在解析时保留全文。模型先获得有长度上限的上下文，再按章节游标、表格或公式 ID 补读。新回答保存引用块类型、原文摘录和修订指纹；无法确认位置时，界面显示引用状态。通读标注将运行状态和已写入的 UID 存入发起会话，供恢复和撤销。[证据读取](../src/ai-reader/evidence.ts) · [引用定位](../src/ai-reader/citation-evidence.ts) · [批注运行](../src/ai-reader/annotation-run.ts)
- **安装与加载**　桌面端继续分发 `main.js`、`styles.css`、`manifest.json` 三个文件。构建时压缩内嵌的 Worker 脚本和 SQLite WASM，首次使用时在本机解压。Worker 创建后立即释放临时 URL。[构建脚本](../esbuild.config.mjs)

后续合入工具时，命令和视图入口可以在插件加载时注册，依赖的数据和运行时留给实际使用它的功能加载。比如，首页上的绘图入口可以直接打开 Vault 文件，一个只显示字段名的面板只需要表结构，另一个活动图表则可以订阅已有索引。纯视觉变化放在主题层即可。

## 性能验证

对照版本是 `checkpoint/reading-atlas`（`d387d4f`）。桌面验证在 Apple M3、macOS 26.6.2 上运行隔离的 Obsidian 1.15.1，使用固定的 397 篇 Markdown、170 个会话和 20 个 Space。两版交替启动，每次新建应用进程，恢复相同的测试库快照，操作系统文件缓存已预热。下表取每版七次的中位数。

| 桌面端测量项目 | 对照版 | 优化版 |
| --- | ---: | ---: |
| 主脚本执行顶层代码（不含解析、编译） | 83.4 ms | 39.1 ms |
| 进程启动至首页按钮有布局 | 834.7 ms | 774.0 ms |
| 进程启动至热图中的日期格显示数据 | 974.7 ms | 793.6 ms |
| 进程启动至首页按钮中心可命中 | 1,065.5 ms | 1,037.8 ms |
| 进程启动至有数据日期中心可命中 | 1,065.7 ms | 1,037.8 ms |
| 进程启动至 Spaces 初始化完成 | 1,310.2 ms | 1,265.0 ms |
| Spaces 文件缓存恢复阶段（包含同期触发的 UI 工作） | 120.7 ms | 176.0 ms |
| 首次初始化 SQLite | 4.7 ms | 17.0 ms |

按钮和日期格有布局后，Obsidian 的启动快照还可能短暂遮住它们。“中心可命中”按帧检查控件可用、中心点无遮挡。另行真实点击验证了文档选择器和日期详情。按钮可命中的单次范围分别为 1,035–1,104 ms 和 1,018–1,094 ms，有明显重叠。[14 次启动原始数据](startup-ab.csv)

主脚本由 7,704,249 缩至 6,628,078 字节。部分开销移到了首次使用，SQLite 初始化多花约 12 ms。笔记页头需要实际的公式值，数学库首次加载落在文件缓存恢复阶段。表中的阶段互相嵌套，不应相加。

长对话另用同一个 240 条消息、2,000 个文档块的样本，预热后复开五次，中位数从 42.8 ms 降至 6.4 ms，首次调用 Markdown 渲染器从 120 次减到 12 次，继续翻页可读完全部历史。真实桌面功能检查覆盖了历史翻页、热图日期明细、两个同时打开的热图、SQLite 读写、Worker 搜索、公式、PDF 批注写入与撤销，以及书本 SVG 导出。

| 离线专项基准 | 对照版 | 优化版 |
| --- | ---: | ---: |
| 4,000 文件、400 个文件夹、10 个显式空间，计算空间成员 | 142.8 ms | 9.5 ms |
| 2,000 个带出链的成员，合并并保留排序 | 46.6 ms | 1.5 ms |
| 1,000 个会话，本机 APFS，首次建目录 | 62.65 ms | 33.45 ms |
| 同一批会话，已有目录缓存 | 11.97 ms | 8.61 ms |

运行 `npm test` 后，可用 `node --expose-gc test/bench-workspace.cjs` 和 `node test/bench-reader.js --catalog` 复测专项基准。真实库的 iCloud 文件下载、其他插件以及首次模型响应时间未计入。桌面样本关闭了 Spaces 正文预览，开启预览后文件缓存初始化可能还要读取笔记正文。

### 相对 `3adae0c` 的回归验证

| 使用场景 | 评审版 | 本轮修复 |
| --- | ---: | ---: |
| 500×500 关系表，读取目标字段的次数 | 250,000 | 500 |
| 500 个会话，首次把 PNG 改名，文件状态查询 / 正文读取 | 500 / 500 | 0 / 0 |
| 打开、关闭 32 个阅读容器后，页头仍持有的 portal / 活跃订阅 | 32 / 32 | 0 / 0 |

表中为隔离环境下的操作计数。可用 `npm test` 运行关系表、React 生命周期和会话目录的回归用例。[关系与页头测试](../test/makemd-regressions.tsx) · [会话目录测试](../test/conversations.js)

另用同一个 397 篇 Markdown、20 个 Spaces 的隔离库，在 Obsidian 1.15.1 中交错启动两个版本，各五个全新进程。首页按钮可点击的中位数从 1,091 ms 到 1,073 ms，热图从 1,091 ms 到 1,073 ms，Spaces 就绪从 1,320 ms 到 1,303 ms。首页按钮的新旧范围分别为 1,048–1,100 ms 和 1,017–1,131 ms，各组测量均有重叠，未观察到明显启动回退。

## 维护边界

- 已打开的完整对话仍由内存中的 `chatStore` 持有。分页降低了 DOM 和渲染成本，长时间连续切换许多大对话的内存峰值需要另外测量。
- 完整表视图还有一处重复计算。本地适配器返回的行已计算过，通用 React Provider 会再次处理这些行。Web 适配器返回原始行，MKit 又有自己的求值上下文。要消除重复，需先在适配器接口上区分原始行和计算行。[表视图数据入口](../src/makemd/core/react/context/SpaceManagerContext.tsx)
- 审查时发现，既有的上下文刷新代码先覆盖表对象再比较新旧值，非强制刷新可能因此跳过缓存更新。修正比较会同时改变自动写回 MDB、同步笔记属性的触发条件，需要用含有真实关联和公式的副本单独验证。[比较位置](../src/makemd/core/superstate/cacheParsers.ts) · [写回条件](../src/makemd/core/superstate/superstate.ts)
