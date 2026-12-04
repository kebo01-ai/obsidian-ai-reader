import { request as http, type IncomingMessage } from "http";
import { request as https } from "https";
import { finished } from "stream/promises";

export function localEndpoint(text: string) {
  let url: URL;
  try { url = new URL(text.trim()); } catch { throw new Error("请输入完整的本机 MCP 地址"); }
  if (!["http:", "https:"].includes(url.protocol) || !["localhost","127.0.0.1","[::1]"].includes(url.hostname)
    || url.username || url.password || url.search || url.hash) throw new Error("使用本机 HTTP 地址，凭据请勿填入网址");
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
  const type = String(res.headers["content-type"] || "").split(";")[0].trim();
  if (!["application/json", "text/event-stream"].includes(type)) throw new Error("响应不是 MCP 消息");
  let bytes = 0, buffer = "";
  res.setEncoding("utf8");
  for await (const chunk of res) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > 131072) throw new Error("握手响应超出大小限制");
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
  throw new Error("未收到 MCP 响应");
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
    if (res.statusCode === 401 || res.statusCode === 403) return {state:"auth", text:"访问受限，请检查凭据（HTTP " + res.statusCode + "）"};
    if (client && res.statusCode === 503) return {state:"error", text:"端点暂不可用（HTTP 503），请检查中继和笔记库是否在线"};
    if (res.statusCode !== 200) return {state:"error", text:"握手失败（HTTP " + res.statusCode + "）"};
    const message = await readReply(res, 1);
    const info = message?.result;
    if (message?.jsonrpc !== "2.0" || message.id !== 1 || typeof info?.serverInfo?.name !== "string" || !info.serverInfo.name ||
        typeof info.serverInfo.version !== "string" || !info.capabilities || typeof info.capabilities !== "object" || Array.isArray(info.capabilities) ||
        !["2025-03-26", "2025-06-18", version].includes(info.protocolVersion)) {
      return {state:"error",text:"未确认 MCP 协议"};
    }
    if (client && info.serverInfo.name !== "ai-reader") return {state:"error", text:"端点未返回 AI-Reader 服务"};
    headers["MCP-Protocol-Version"] = info.protocolVersion;
    const session = res.headers["mcp-session-id"];
    if (typeof session === "string") headers["Mcp-Session-Id"] = session;
    res.destroy();
    res = await exchange(url, "POST", {jsonrpc:"2.0",method:"notifications/initialized"}, controller.signal, headers, client?.ca);
    if (res.statusCode !== 202) return {state:"error",text:"服务未确认初始化通知"};
    if (client) {
      // Let the 202 response finish so tools/list can reuse the authenticated TLS connection.
      await finished(res.resume());
      res = await exchange(url, "POST", {jsonrpc:"2.0", id:2, method:"tools/list"}, controller.signal, headers, client.ca);
      if (res.statusCode !== 200) return {state:"error",text:"获取工具失败（HTTP " + res.statusCode + "）"};
      const list = await readReply(res, 2);
      const tools = list?.result?.tools;
      if (list?.jsonrpc !== "2.0" || list.id !== 2 || !Array.isArray(tools) ||
          !tools.some(tool => tool?.name === "read_note")) return {state:"error",text:"端点未返回笔记工具"};
      return {state:"ready",text:"可用 · " + tools.length + " 个工具 · 全程 " + Math.round(performance.now() - started) + " ms"};
    }
    return {state:"ready",text:"握手成功，" + String(info.serverInfo.name).slice(0,80)};
  } catch (error) {
    let text = "未能完成 MCP 请求";
    if (controller.signal.aborted) text = parent.aborted ? "测试已取消" : "连接超时";
    else if (error.code === "ECONNREFUSED") text = "连接被拒绝，请检查服务和端口";
    else if (error.code === "ENOTFOUND") text = "无法解析服务器域名";
    else if (/CERT|ISSUER|SELF_SIGNED/.test(error.code ?? "")) text = "TLS 证书验证失败，请检查域名和 CA 证书";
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
