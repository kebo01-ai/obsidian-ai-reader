/*
 * Transport layer.
 *
 * Obsidian's renderer `fetch` is subject to CORS, and LLM API hosts don't send
 * CORS headers, so a naive fetch() port fails ("Failed to fetch"). We therefore:
 *   - do non-streaming calls through Obsidian's `requestUrl` (bypasses CORS), and
 *   - do streaming through Node's `https`/`http` (desktop only) to read SSE.
 *
 * Both preserve the Zotero plugin's behaviour: an idle timeout and ONE automatic
 * retry on a *network* failure (not on an HTTP error with a body).
 */
import { requestUrl } from "obsidian";

export interface HttpResult {
  ok: boolean;
  status: number;
  statusText: string;
  text: string;
  headers?: Record<string, string>;
}

// Non-streaming request via requestUrl (no CORS). Retries once on a thrown
// (network) error; HTTP errors come back as a result, not a throw.
export async function httpText(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string },
  cfg?: { timeoutMs?: number; retries?: number; signal?: AbortSignal }
): Promise<HttpResult> {
  const retries = cfg && cfg.retries != null ? cfg.retries : 1;
  const timeoutMs = cfg?.timeoutMs;
  const signal = cfg?.signal;
  let lastErr: any;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw new Error("已取消");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const req = requestUrl({
        url,
        method: opts.method || "GET",
        headers: opts.headers,
        body: opts.body,
        throw: false,
      });
      const guards: Promise<never>[] = [];
      if (timeoutMs && timeoutMs > 0) {
        guards.push(new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("请求超时")), timeoutMs); }));
      }
      if (signal) {
        guards.push(new Promise((_, rej) => {
          onAbort = () => rej(new Error("已取消"));
          signal.addEventListener("abort", onAbort, { once: true });
        }));
      }
      const resp = guards.length ? await Promise.race([req, ...guards]) : await req;
      const text = resp.text != null ? resp.text : "";
      return {
        ok: resp.status >= 200 && resp.status < 300,
        status: resp.status,
        statusText: "",
        text,
        headers: (resp as any).headers || undefined,
      };
    } catch (e) {
      lastErr = e;
      if (signal?.aborted) throw e;
      if (attempt < retries) continue;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }
  throw new Error("网络请求失败（已重试）：" + (lastErr && lastErr.message ? lastErr.message : lastErr));
}

export function isPrivateIP(ip: string): boolean {
  const s = ip.replace(/^\[|\]$/g, "").toLowerCase();
  if (s === "::1" || s === "::" || s.startsWith("fe80:") || s.startsWith("fc") || s.startsWith("fd")) return true;
  const v4 = s.startsWith("::ffff:") ? s.slice(7) : s;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  const u = new URL(rawUrl);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("仅允许 http(s) 地址");
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || isPrivateIP(host)) {
    throw new Error("拒绝访问本机或内网地址");
  }
  try {
    const dns = require("dns") as typeof import("dns");
    const addrs = await dns.promises.lookup(host, { all: true });
    if (addrs.some(a => isPrivateIP(a.address))) throw new Error("拒绝访问本机或内网地址");
  } catch (e: any) {
    if (e?.message === "拒绝访问本机或内网地址") throw e;
  }
  return u;
}

const MAX_STREAM_LINE_CHARS = 4 * 1024 * 1024;

// Streaming request via Node. Calls onLine() for every complete line of the
// response body (the caller parses SSE `data:` frames). Resolves when the
// stream ends; destroys the socket if shouldStop() turns true.
export function httpStreamLines(
  url: string,
  headers: Record<string, string>,
  body: string,
  onLine: (line: string) => void,
  shouldStop: () => boolean,
  timeoutMs = 120000,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    let mod: any, u: any;
    try {
      u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("仅支持 http(s) 协议");
      mod = u.protocol === "http:" ? require("http") : require("https");
    } catch (e) {
      reject(new Error("无法解析地址：" + (e && (e as any).message)));
      return;
    }
    const opts = {
      method: "POST", signal,
      hostname: u.hostname,
      port: u.port || (u.protocol === "http:" ? 80 : 443),
      path: u.pathname + u.search,
      headers: Object.assign({}, headers, { "Content-Length": Buffer.byteLength(body) }),
    };
    const req = mod.request(opts, (res: any) => {
      const status: number = res.statusCode || 0;
      let buf = "";
      let raw = "";
      const ok = status >= 200 && status < 300;
      res.setEncoding("utf8");
      let handlerErr: any = null;
      res.on("data", (chunk: string) => {
        if (handlerErr) return;
        if (shouldStop()) { req.destroy(); resolve(); return; }
        if (!ok) { raw = (raw + chunk).slice(0, 1200); return; } // collect the full error body, surface it on end
        buf += chunk;
        if (buf.length > MAX_STREAM_LINE_CHARS) {
          handlerErr = new Error("流式响应单行过大");
          try { req.destroy(); } catch (_) {}
          reject(handlerErr);
          return;
        }
        try {
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            onLine(line);
          }
        } catch (e) { handlerErr = e; try { req.destroy(); } catch (_) {} reject(e); }
      });
      res.on("end", () => {
        if (handlerErr) return;
        if (!ok) { reject(new Error("HTTP " + status + "\n" + raw.slice(0, 1200))); return; }
        try { if (buf.trim()) onLine(buf); } catch (e) { reject(e); return; }
        resolve();
      });
      res.on("error", (e: any) => reject(e));
    });
    req.on("error", (e: any) => reject(new Error("网络请求失败：" + (e && e.message ? e.message : e))));
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error("请求超时")); } catch (e) {} });
    req.write(body);
    req.end();
  });
}
