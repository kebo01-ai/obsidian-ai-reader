import { ui } from "./ui-language";
import { request as http, type IncomingMessage } from "http";
import { request as https } from "https";
import { finished } from "stream/promises";

export function localEndpoint(text: string) {
  let url: URL;
  try { url = new URL(text.trim()); } catch { throw new Error(ui("请输入完整的本机 MCP 地址", "Enter the full local MCP URL.")); }
  if (!["http:", "https:"].includes(url.protocol) || !["localhost","127.0.0.1","[::1]"].includes(url.hostname)
    || url.username || url.password || url.search || url.hash) throw new Error(ui("使用本机 HTTP 地址，凭据请勿填入网址", "Use a local HTTP address without credentials in the URL."));
  return url;
}

interface ProbeResult { state: "ready" | "auth" | "error"; text: string; }
const version = "2025-11-25";

function exchange(url: URL, method: string, body: unknown, signal: AbortSignal, headers: Record<string, string>, ca?: string) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const request = url.protocol === "https:" ? https : http;
    const req = request(url, {method, signal, ca, headers: {Accept: "application/json, text/event-stream",
      "Content-Type": "application/json", ...headers}}, resolve);
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function readReply(res: IncomingMessage, id: number) {
  const type = String(res.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (!["application/json", "text/event-stream"].includes(type)) throw new Error(ui("响应不是 MCP 消息", "The response is not an MCP message."));
  let bytes = 0, buffer = "";
  res.setEncoding("utf8");
  for await (const chunk of res) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > 131072) throw new Error(ui("握手响应超出大小限制", "Handshake response is too large."));
    buffer += chunk;
    if (type === "text/event-stream") {
      let boundary: RegExpExecArray;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const data = buffer.slice(0, boundary.index).split(/\r?\n/).filter(l => l.startsWith("data:"))
          .map(l => l.slice(5).replace(/^ /, "")).join("\n");
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (!data) continue;
        const message = JSON.parse(data);
        if (message.id === id) return message;
      }
    }
  }
  if (type === "application/json") return JSON.parse(buffer);
  throw new Error(ui("未收到 MCP 响应", "No MCP response."));
}

/** Short-lived Streamable HTTP handshake. Never lists or reads notes. */
export async function probeMcp(endpoint: string, parent: AbortSignal): Promise<ProbeResult> {
  return probeEndpoint(localEndpoint(endpoint), parent);
}

interface McpProbeOptions { authorization: string; ca?: string; }

export async function probeEndpoint(url: URL, parent: AbortSignal, client?: McpProbeOptions): Promise<ProbeResult> {
  const started = performance.now();
  const controller = new AbortController();
  const abort = () => controller.abort();
  parent.addEventListener("abort", abort, {once: true});
  if (parent.aborted) abort();
  const timer = setTimeout(abort, client ? 8000 : 3500);
  const headers: Record<string,string> = client ? { Authorization: client.authorization } : {};
  let res: IncomingMessage;
  try {
    res = await exchange(url, "POST", {jsonrpc:"2.0", id:1, method:"initialize", params:{
      protocolVersion:version, capabilities:{}, clientInfo:{name:"ai-reader-home",version:"1"}}}, controller.signal, headers, client?.ca);
    if (res.statusCode === 401 || res.statusCode === 403) return {state:"auth", text:ui(`访问受限，请检查凭据（HTTP ${res.statusCode}）`, `Access denied. Check credentials (HTTP ${res.statusCode})`)};
    if (client && res.statusCode === 503) return {state:"error", text:ui("端点暂不可用（HTTP 503），请检查中继和笔记库是否在线", "Endpoint unavailable (HTTP 503). Check that the relay and vault are online.")};
    if (res.statusCode !== 200) return {state:"error", text:ui(`握手失败（HTTP ${res.statusCode}）`, `Handshake failed (HTTP ${res.statusCode})`)};
    const message = await readReply(res, 1);
    const info = message?.result;
    if (message?.jsonrpc !== "2.0" || message.id !== 1 || typeof info?.serverInfo?.name !== "string" || !info.serverInfo.name ||
        typeof info.serverInfo.version !== "string" || !info.capabilities || typeof info.capabilities !== "object" || Array.isArray(info.capabilities) ||
        !["2025-03-26", "2025-06-18", version].includes(info.protocolVersion)) {
      return {state:"error",text:ui("未确认 MCP 协议", "MCP protocol was not confirmed.")};
    }
    if (client && info.serverInfo.name !== "ai-reader") return {state:"error", text:ui("端点未返回 AI-Reader 服务", "Endpoint did not identify itself as AI-Reader.")};
    headers["MCP-Protocol-Version"] = info.protocolVersion;
    const session = res.headers["mcp-session-id"];
    if (typeof session === "string") headers["Mcp-Session-Id"] = session;
    res.destroy();
    res = await exchange(url, "POST", {jsonrpc:"2.0",method:"notifications/initialized"}, controller.signal, headers, client?.ca);
    if (res.statusCode !== 202) return {state:"error",text:ui("服务未确认初始化通知", "Server did not acknowledge initialization.")};
    if (client) {
      // Let the 202 response finish (bounded) so tools/list can reuse the authenticated TLS connection.
      let drained = 0;
      for await (const chunk of res) {
        drained += chunk.length;
        if (drained > 65536) { res.destroy(); break; }
      }
      res = await exchange(url, "POST", {jsonrpc:"2.0", id:2, method:"tools/list"}, controller.signal, headers, client.ca);
      if (res.statusCode !== 200) return {state:"error",text:ui(`获取工具失败（HTTP ${res.statusCode}）`, `Could not list tools (HTTP ${res.statusCode})`)};
      const list = await readReply(res, 2);
      const tools = list?.result?.tools;
      if (list?.jsonrpc !== "2.0" || list.id !== 2 || !Array.isArray(tools) ||
          !tools.some(tool => tool?.name === "read_note")) return {state:"error",text:ui("端点未返回笔记工具", "Endpoint did not return the note tools.")};
      return {state:"ready",text:ui("可用 · ", "Ready · ") + tools.length + ui(" 个工具 · 全程 ", " tools · ") + Math.round(performance.now() - started) + " ms"};
    }
    return {state:"ready",text:ui("握手成功，", "Connected to ") + String(info.serverInfo.name).slice(0,80)};
  } catch (error) {
    let text = ui("未能完成 MCP 请求", "MCP request failed.");
    if (controller.signal.aborted) text = parent.aborted ? ui("测试已取消", "Test canceled.") : ui("连接超时", "Connection timed out.");
    else if (error.code === "ECONNREFUSED") text = ui("连接被拒绝，请检查服务和端口", "Connection refused. Check the server and port.");
    else if (error.code === "ENOTFOUND") text = ui("无法解析服务器域名", "Could not resolve the server hostname.");
    else if (/CERT|ISSUER|SELF_SIGNED/.test(error.code ?? "")) text = ui("TLS 证书验证失败，请检查域名和 CA 证书", "TLS verification failed. Check the hostname and CA certificate.");
    return {state:"error",text};
  } finally {
    res?.destroy();
    if (headers["Mcp-Session-Id"] && !controller.signal.aborted) {
      try { (await exchange(url, "DELETE", undefined, controller.signal, headers, client?.ca)).destroy(); } catch { /* Session expiry is server-managed. */ }
    }
    clearTimeout(timer);
    parent.removeEventListener("abort", abort);
  }
}
