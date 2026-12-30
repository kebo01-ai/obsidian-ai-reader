# AI-Reader 中继

单台 Mac、一个笔记库、多个独立 agent。Mac 主动连接中继，服务器上的 agent 调用标准 Streamable HTTP MCP。笔记按请求读取；中继在内存中处理令牌、请求和读到的正文，因此部署在你信任的服务器上。无需 SSH 或 Ray SDK。

## 使用 Docker Compose 部署

在 Obsidian 的「配置 MCP Server」中启用「远程中继」，点 **复制安装脚本**，粘贴到你控制的服务器终端执行。在提示符输入指向该服务器的域名。服务器需要 Docker Compose v2、OpenSSL 和可供 Caddy 使用的 80/443 端口。脚本带有与当前插件配套的中继源码，安装在 `$XDG_DATA_HOME/ai-reader-relay`（默认 `~/.local/share/ai-reader-relay`）。重新运行会沿用该目录中的设备密钥。

从源码部署时，在项目的 `relay/` 目录运行 `sh install.sh 你的域名`。Caddy 自动申请并续期 TLS 证书。脚本输出实际设备地址和 MCP 端点，再次运行会沿用同目录的 `.env` 和设备密钥。

| 在哪里配置 | 使用什么 |
|---|---|
| Obsidian → 远程中继 | 安装输出的 `wss://你的域名/device` 和服务器 `.env` 中的 `DEVICE_KEY` |
| 服务器上的 Codex 或 Claude Code | 插件「复制远程配置」生成的配置，含 `https://你的域名/mcp` 和共享访问令牌 |

如果已有管理员部署的中继，直接向管理员获取设备地址和设备密钥，跳到下方「Mac 与 agent」。

## 已有 HTTPS 入口

若公司已提供 HTTPS 入口，可使用 Node.js 22+ 单独运行中继，将入口的 /mcp 和支持 WebSocket Upgrade 的 /device 指向该进程。默认仅监听 127.0.0.1:8787。

```sh
npm ci --omit=dev
export DEVICE_KEY="$(openssl rand -hex 32)"
node server.cjs
```

自管入口模式下，自行保管并持久化 DEVICE_KEY。中继重启会清空在途请求。一个中继只接受一个已配对的在线设备；连接丢失会释放设备，Mac 自动重连。

## Mac 与 agent

1. Obsidian → 设置 → AI-Reader → Agent 访问 · MCP，或运行 **配置 MCP Server**。
2. 选择共享子文件夹或输入 `/` 共享整库 Markdown，启用本机或远程连接，点 **保存连接**。本地地址默认为 `http://127.0.0.1:27125/mcp`。远程填 `wss://mcp.example.com/device` 和服务器 .env 内的 DEVICE_KEY。
3. 远程配对成功时面板显示绿灯和「远程 已连接」。在「客户端配置」的「远程端点」一行点 **测试连接**，从 Obsidian 通过中继执行 MCP 握手和工具发现。成功时显示工具数量和耗时。服务器上的客户端仍需能访问同一个地址并信任该地址的 TLS 证书。选择 Claude Code 等客户端使用的 JSON，或 Codex TOML。点 **复制远程配置**，合并到对应客户端的 MCP 配置中。复制内容带有共享令牌。同一份配置可以交给多个客户端。使用期间保持授权笔记库打开。
4. 插件把共享令牌和设备设置按库保存在本机 `~/.ai-reader/mcp/`，以便重复复制。更改共享文件夹会立即对所有共享客户端生效。使用 **更换令牌** 可以让旧的共享配置失效。旧版独立令牌沿用原有目录，也可以在 **旧版独立授权** 中撤销。

**读取 PDF。** 在共享范围中开启「允许读取 PDF」并保存。用 `list_pdfs` 查找文件，向 `read_pdf` 提供库内相对路径和从 1 开始的页码。Obsidian 在本机提取指定页的文本，返回总页数及分页偏移。批量读取传 `pages`（最多 12 页），用 `search_pdf` 可按词取回页码及摘录。支持 32 MiB 以内的 PDF。

**编辑笔记。** 在「配置 MCP Server」里选择共享范围内的可写子文件夹，留空即只读。启用后，客户端可新建笔记（`create_note`）、在指定章节末追加（`append_to_section`）、在唯一文本前后插入（`insert_text`）、原子替换唯一原文（`replace_text`）、按选区、章节或两个锚点删除（`delete_text`、`delete_section`、`delete_range`），或把笔记移入库内 `.trash`（`trash_note`）。对已有笔记的操作须携带上次读取或编辑返回的整篇 `etag`，冲突后需重新读取。写工具接受 `dry_run: true` 预览。旧版独立授权仍为只读。

**LeafRS LaTeX 协作与负载上限。** `/mcp` 端点默认同时开放 LeafRS LaTeX 协作工具（配置可写目录后解锁锁编辑、二进制写入、编译与快照工具），并支持在 URL 上附加 `?project=<folder>&author=<name>` 指定默认 LaTeX 项目与协作者名。中继对 HTTP `/mcp` 请求体上限为 **8 MiB**（支持 `write_file` 以 `base64_content` 上传图表等二进制资产），对 `/device` WebSocket 单帧上限为 **16 MiB**（支持 `render_pdf_page` 回传 PNG 页面图像），单次请求超时 85 秒以兼容本地 LaTeX 编译。

支持列举共享笔记（list_notes）、按目录搜索（search_notes），查询文档的一跳双链和标题大纲（get_document_context），以及按路径或章节读取（read_note、read_section）。支持 1 MiB 以内的 Markdown、分页读取和顶层 Markdown 标题（含子章节）。搜索按批读取已保存的文件，按 nextCursor 继续；正文按 nextOffset 继续。隐藏目录、符号链接和共享目录外的路径不可读。先共享测试文件夹验证，注意该文件夹内所有符合条件的 Markdown 都可被对应 agent 读取。Mac 离线时远端返回 HTTP 503，调用超时返回 504。设备关闭并重新启用或网络恢复后，agent 可重新调用。

## 直接运行 HTTPS 中继

将 `BIND_HOST` 设为服务的内网 IP，`PORT` 设为监听端口。`TLS_CERT_FILE` 指向含服务主机名或 IP 的 PEM 证书链，`TLS_KEY_FILE` 指向对应私钥，`DEVICE_KEY_FILE` 指向包含 64 位十六进制设备密钥的文件。用服务管理器运行 `node server.cjs` 即可同时提供 HTTPS /mcp 和 WSS /device。

使用私有 CA 时，在 Mac 的「配置 MCP Server」中为该中继导入公开 CA 证书。远端客户端也需要信任同一份 CA。Node 客户端可以在启动时指定 `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`。只分发公开 CA 证书和客户端配置。设备密钥由 Mac 和中继持有，TLS 私钥留在中继节点。
