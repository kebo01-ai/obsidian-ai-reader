import { request as http, type IncomingMessage } from "http";
import { request as https } from "https";

export function localEndpoint(text: string) {
  let url: URL;
  try { url = new URL(text.trim()); } catch { throw new Error("请输入完整的本机 MCP 地址"); }
  if (!["http:", "https:"].includes(url.protocol) || !["localhost","127.0.0.1","[::1]"].includes(url.hostname)
    || url.username || url.password || url.search || url.hash) throw new Error("使用本机 HTTP 地址，凭据请勿填入网址");
  return url;
}

interface ProbeResult { state: "ready" | "auth" | "error"; text: string; }
const version = "2025-11-25";

function exchange(url: URL, method: string, body: unknown, signal: AbortSignal, headers: Record<string, string>) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const request = url.protocol === "https:" ? https : http;
    const req = request(url, {method, signal, headers: {Accept: "application/json, text/event-stream",
      "Content-Type": "application/json", ...headers}}, resolve);
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function readInitialize(res: IncomingMessage) {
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
        if (message.id === 1) return message;
      }
    }
  }
  if (type === "application/json") return JSON.parse(buffer);
  throw new Error("未收到初始化结果");
}

/** Short-lived Streamable HTTP handshake. Never lists or reads notes. */
export async function probeMcp(endpoint: string, parent: AbortSignal): Promise<ProbeResult> {
  const url = localEndpoint(endpoint);
  const controller = new AbortController();
  const abort = () => controller.abort();
  parent.addEventListener("abort", abort, {once: true});
  if (parent.aborted) abort();
  const timer = setTimeout(abort, 3500);
  const headers: Record<string,string> = {};
  let res: IncomingMessage;
  try {
    res = await exchange(url, "POST", {jsonrpc:"2.0", id:1, method:"initialize", params:{
      protocolVersion:version, capabilities:{}, clientInfo:{name:"ai-reader-home",version:"1"}}}, controller.signal, headers);
    if (res.statusCode === 401 || res.statusCode === 403) return {state:"auth", text:"访问受限（HTTP " + res.statusCode + "）"};
    if (res.statusCode !== 200) return {state:"error", text:"握手失败（HTTP " + res.statusCode + "）"};
    const message = await readInitialize(res);
    const info = message?.result;
    if (message?.jsonrpc !== "2.0" || message.id !== 1 || typeof info?.serverInfo?.name !== "string" || !info.serverInfo.name ||
        typeof info.serverInfo.version !== "string" || !info.capabilities || typeof info.capabilities !== "object" || Array.isArray(info.capabilities) ||
        !["2025-03-26", "2025-06-18", version].includes(info.protocolVersion)) {
      return {state:"error",text:"未确认 MCP 协议"};
    }
    headers["MCP-Protocol-Version"] = info.protocolVersion;
    const session = res.headers["mcp-session-id"];
    if (typeof session === "string") headers["Mcp-Session-Id"] = session;
    res = await exchange(url, "POST", {jsonrpc:"2.0",method:"notifications/initialized"}, controller.signal, headers);
    if (res.statusCode !== 202) return {state:"error",text:"服务未确认初始化通知"};
    return {state:"ready",text:"握手成功，" + String(info.serverInfo.name).slice(0,80)};
  } catch {
    return {state:"error",text:controller.signal.aborted ? "检测超时或已取消" : "未能完成握手"};
  } finally {
    res?.destroy();
    if (headers["Mcp-Session-Id"] && !controller.signal.aborted) {
      try { (await exchange(url, "DELETE", undefined, controller.signal, headers)).destroy(); } catch { /* Session expiry is server-managed. */ }
    }
    clearTimeout(timer);
    parent.removeEventListener("abort", abort);
  }
}
