# AI 工作台的架构与性能

Obsidian 加载一个桌面插件 `ai-reader`。它有三个主要功能模块，共用宿主生命周期。配套主题「AI 工作台」是可独立选择的 CSS 主题。首页可以在 Spaces 建完索引之前使用，对话也能从自己的目录恢复。

```mermaid
flowchart TD
    O[Obsidian] --> H[插件入口与生命周期]
    O --> T[工作台主题]
    H --> W[Spaces 与数据库]
    H --> D[首页与编辑工具]
    H --> R[文档对话]
    W --> S[Superstate 与索引 Worker]
    W --> DB[文件适配器与 MDB / SQLite]
    D --> P[可见图表共享的活动索引]
    D --> B[原生 Bases 与文件视图]
    R --> C[会话目录与独立 JSON]
    R --> L[文档分块、模型与工具]
    C -->|目录变化| P
```

| 模块 | 谁拥有数据，什么时候做工作 |
| --- | --- |
| 宿主 | 注册 Obsidian 视图、命令、编辑器扩展和设置。布局就绪后启动 Spaces 初始化及托管编辑工具栏。Spaces 通过自己的就绪事件通知消费者。[入口](../src/main.ts) |
| Spaces | 文件适配器接入 Vault、Markdown 和 MDB。Superstate 维护路径、空间成员及上下文缓存。批量初始化在 Worker 内构建反向索引，按空间依赖顺序计算，单文件更新走增量路径。MDB 首次使用时解压、初始化 SQLite，后续调用复用同一个初始化结果。[索引实现](../src/makemd/core/superstate/workers/indexer/impl.ts) · [成员匹配](../src/makemd/core/superstate/spaceMembership.ts) · [数据库入口](../src/makemd/adapters/mdb/db/sqljs.js) |
| 首页与编辑工具 | 首页是 Markdown。渲染组件负责书本插画、置顶网址和本机 MCP 探测，数据库书架使用原生 Base。多个可见热图共用一个活动索引，各自保留选中的日期和时间范围。关闭最后一个实例时释放监听、计时器和索引。[首页](../src/ai-reader/home-dashboard.ts) · [活动索引](../src/ai-reader/home-pulse-source.ts) · [首页模板](../templates/research-home.md) |
| AI 对话 | 每个会话完整保存在 `<configDir>/plugins/ai-reader/conversations/<id>.json`。设备本地的 `ai-reader:conversations-v1` 保存标题等目录信息及上次打开的 ID。恢复长会话时先挂载最近 24 条消息，可向前翻页。引用需要时才取文档分块，PDF 写批注时才加载写入库。[会话存储](../src/ai-reader/conversations.ts) · [对话视图](../src/view.ts) · [渲染](../src/render.ts) |
| 主题 | Obsidian 加载主题 CSS，负责明暗配色、材质和原生界面。插件自己的样式随插件分发，书本原画在插件源码中单独维护。[主题](../themes/AI%20工作台) · [书本原画](../src/ai-reader/art/reading-atlas.svg) |

### 用户操作的成本

- **打开首页**　热图进入视口后，从 Obsidian 内存中的文件元数据取更新时间。首批排到下一个任务，最多处理 600 个文件，每 32 个检查一次 5 ms 时间预算，剩余批次交给空闲回调。首页与另一篇笔记同时展示热图，只枚举一次 Markdown 文件。热图表示各文件和会话最近一次更新的日期。
- **打开空间**　批量计算成员时，路径只访问可能命中的父目录、显式链接和查询根，再计算相关动态条件。普通上下文任务减少发送给 Worker 的数据，公式任务保留计算所需上下文。Explorer 属性面板只查询列定义。笔记页头和完整表视图要显示行值，仍会计算 `Created` 等公式。[属性面板](../src/makemd/core/react/components/Explorer/PropertiesView.tsx)
- **恢复对话**　恢复选中的会话仍需读取并解析完整 JSON。分页限制的是首屏 Markdown 渲染和 DOM 数量。首次建立目录最多同时检查四个会话文件，后续优先复用修改时间和大小匹配的缓存。
- **安装与加载**　桌面端继续分发 `main.js`、`styles.css`、`manifest.json` 三个文件。构建时压缩内嵌的 Worker 脚本和 SQLite WASM，首次使用时在本机解压。Worker 创建后立即释放临时 URL。[构建脚本](../esbuild.config.mjs)

后续合入工具时，命令和视图入口可以在插件加载时注册，依赖的数据和运行时留给实际使用它的功能加载。比如，首页上的绘图入口可以直接打开 Vault 文件，一个只显示字段名的面板只需要表结构，另一个活动图表则可以订阅已有索引。纯视觉变化放在主题层即可。

### 性能验证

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

### 维护边界

- 已打开的完整对话仍由内存中的 `chatStore` 持有。分页降低了 DOM 和渲染成本，长时间连续切换许多大对话的内存峰值需要另外测量。
- 完整表视图还有一处重复计算。本地适配器返回的行已计算过，通用 React Provider 会再次处理这些行。Web 适配器返回原始行，MKit 又有自己的求值上下文。要消除重复，需先在适配器接口上区分原始行和计算行。[表视图数据入口](../src/makemd/core/react/context/SpaceManagerContext.tsx)
- 审查时发现，既有的上下文刷新代码先覆盖表对象再比较新旧值，非强制刷新可能因此跳过缓存更新。修正比较会同时改变自动写回 MDB、同步笔记属性的触发条件，需要用含有真实关联和公式的副本单独验证。[比较位置](../src/makemd/core/superstate/cacheParsers.ts) · [写回条件](../src/makemd/core/superstate/superstate.ts)
