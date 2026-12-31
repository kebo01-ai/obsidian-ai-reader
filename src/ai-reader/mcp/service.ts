import { ui } from "../ui-language";
import type { App, FileSystemAdapter } from 'obsidian';
import { createServer, type Server } from 'http';
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from 'crypto';
import { mkdir, realpath, readFile } from 'fs/promises';
import { homedir } from 'os';
import { join, dirname } from 'path';
import { probeEndpoint } from '../home-mcp';
import { isPrivateIP } from '../../net';
import { writeAtomicJson } from '../local-reader-settings';
import type { Envelope, ToolEvent } from './protocol';
import { inside, safePath, validWriteFolder, vaultRootScope } from './scope';
import { mcpHttp, fail } from '../../../relay/http.cjs';
import type { LatexProjectManager } from '../latex/projects';
import type AIReaderPlugin from '../plugin';
import type { ReviewJobManager } from './review';

type Grant = {name:string; folder:string; hash:string};
export type Options = {local:boolean; port:number; remote:boolean; url:string; deviceKey:string; caPem?:string};
type Share = {folder: string; writeFolder?: string; pdf?: boolean; latex?: boolean; review?: boolean; token: string};
type Config = Options & {grants: Grant[]; share?: Share};
export type Connection = 'local' | 'remote';
export type ClientFormat = 'json' | 'toml';
const newToken = () => 'air_' + randomBytes(32).toString('hex');
const tokenPattern = /^air_[0-9a-f]{64}$/;

function relayHashes(config: Config) {
  const hashes = config.grants.map(grant => grant.hash);
  if (config.share) hashes.push(hash(config.share.token));
  return hashes;
}
const defaults: Config = {local:false, port:27125, remote:false, url:'', deviceKey:'', grants:[]};
const hash = (s:string) => createHash('sha256').update(s).digest('hex');
const sameHash = (a: string, b: string) => a.length === 64 && b.length === 64 && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

export function deviceAddress(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && (url.hostname === '127.0.0.1' || isPrivateIP(url.hostname)))) {
    throw Error(ui("中继地址须使用 wss://，本机或内网 IP 可用 ws://", "Use wss:// for the relay, or ws:// for localhost and private LAN IPs."));
  }
  if (url.pathname !== '/device' || url.username || url.password || url.search || url.hash) throw Error(ui("请填写以 /device 结尾的中继地址", "Enter a relay URL ending in /device."));
  return url.href;
}

export class VaultMcp {
  config: Config = {...defaults, grants:[]};
  localState = '已关闭';
  remoteState = '已关闭';
  readonly recentCalls: (ToolEvent & {at:string; connection:Connection})[] = [];
  lastRead?: {agent:string; at:Date};
  private listeners = new Set<() => void>();
  private base: string;
  private configPath: string;
  private chain: Promise<void>;
  private closed = false;
  private server?: Server;
  private socket?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private active = 0;
  private editing = new Set<string>();
  private latexManager?: LatexProjectManager;
  private reader?: AIReaderPlugin;
  private reviewManager?: ReviewJobManager;
  constructor(private app: App, private configDir = join(homedir(), '.ai-reader', 'mcp')) {
    this.chain = this.load().catch(() => { this.localState = '无法载入本机授权配置'; this.notify(); });
  }
  attachLatexManager(manager: LatexProjectManager) { this.latexManager = manager; }
  attachReader(reader: AIReaderPlugin) { this.reader = reader; }
  ready() { return this.chain; }
  watch(fn: () => void) { this.listeners.add(fn); fn(); return () => { this.listeners.delete(fn); }; }
  private notify() { for (const fn of this.listeners) fn(); }
  private async load() {
    this.base = await realpath((this.app.vault.adapter as FileSystemAdapter).getBasePath());
    const path = join(this.configDir, hash(this.base) + '.json');
    let config = this.config;
    try { config = JSON.parse(await readFile(path,'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!Array.isArray(config.grants) || typeof config.local !== 'boolean' || typeof config.remote !== 'boolean' ||
        !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 ||
        config.grants.some(g => !g || typeof g.hash !== 'string' || !/^[a-f0-9]{64}$/.test(g.hash) || typeof g.folder !== 'string')) throw Error('Invalid settings');
    if (config.share && (!tokenPattern.test(config.share.token) || (config.share.folder !== vaultRootScope && !safePath(config.share.folder)))) throw Error('Invalid shared access');
    if (relayHashes(config).length > 256) throw Error('Too many grants');
    if (config.remote) deviceAddress(config.url);
    this.configPath = path;
    this.config = config;
    if (!this.closed) this.start();
  }

  private update(change:(current:Config) => Config, restart=false) {
    const action = this.chain.then(async () => {
      if (!this.configPath || this.closed) throw Error(ui("本机配置不可用", "Local configuration is unavailable."));
      const next = change(this.config);
      await mkdir(dirname(this.configPath),{recursive:true, mode:0o700});
      await writeAtomicJson(this.configPath, JSON.stringify(next));
      if (this.closed) return;
      const localChanged = restart && (this.config.local !== next.local || this.config.port !== next.port || (next.local && !this.server?.listening));
      const remoteChanged = restart && (this.config.remote !== next.remote || this.config.url !== next.url || this.config.deviceKey !== next.deviceKey || this.config.caPem !== next.caPem);
      if (localChanged) this.stopLocal();
      if (remoteChanged) this.stopRemote();
      this.config = next;
      if (localChanged || remoteChanged) this.start(localChanged, remoteChanged);
      if (!remoteChanged && this.socket?.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({grants:relayHashes(next)}));
      }
      this.notify();
    });
    this.chain = action.catch(() => {});
    return action;
  }

  configure(options: Options, folder: string, writeFolder = '', pdf = false, latex = true, review = false) {
    if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) throw Error(ui("端口范围为 1024–65535", "Choose a port from 1024 to 65535."));
    if (options.remote || options.url) deviceAddress(options.url);
    if (options.caPem) {
      if (options.caPem.length > 16384 || !options.caPem.startsWith('-----BEGIN CERTIFICATE-----')) throw Error(ui("请使用 PEM 格式的公开证书", "Use a public certificate in PEM format."));
      new X509Certificate(options.caPem);
    }
    if (options.remote && !/^[a-f0-9]{64}$/.test(options.deviceKey)) throw Error(ui("设备密钥应为服务器生成的 64 位十六进制字符串", "Use the 64-character hexadecimal device key generated by the server."));
    if ((options.local || options.remote || (folder && folder !== this.config.share?.folder)) &&
        folder !== vaultRootScope && (!safePath(folder) || inside(folder, this.app.vault.configDir) || !this.app.vault.getFolderByPath(folder))) {
      throw Error(ui("请选择要共享的文件夹，或用 / 选择整个笔记库", "Choose a shared folder or enter / for the entire vault."));
    }
    if (writeFolder && (!validWriteFolder(writeFolder, folder, this.app.vault.configDir) ||
        (writeFolder !== vaultRootScope && !this.app.vault.getFolderByPath(writeFolder)))) {
      throw Error(ui("可写范围须在共享文件夹内。整库写入请将两个文件夹都设为 /。", "The writable folder must be inside the share. To allow writing across the vault, set both folders to /."));
    }
    const normalizedOptions = {...options, caPem: options.caPem || undefined};
    return this.update(current => {
      let share = current.share;
      const prevLatex = share?.latex !== false;
      const prevReview = share?.review === true;
      if (folder && (folder !== share?.folder || writeFolder !== (share?.writeFolder ?? '') || pdf !== !!share?.pdf || latex !== prevLatex || review !== prevReview)) {
        if (current.grants.length >= 256) throw Error(ui("旧授权已满，请先撤销一项", "Revoke an old grant before adding another."));
        share = {folder, writeFolder: writeFolder || undefined, pdf, latex, ...(review ? {review: true} : {}), token: share?.token ?? newToken()};
      }
      const next = {...current, ...normalizedOptions, share};
      if (relayHashes(next).length > 256) throw Error(ui("旧授权已满，请先撤销一项", "Revoke an old grant before adding another."));
      return next;
    }, true);
  }

  private clientEndpoint(connection: Connection) {
    const {share, port, url} = this.config;
    if (!share || !this.config[connection]) throw Error(ui("请先选择共享文件夹，启用并保存连接", "Choose a shared folder, then enable and save a connection."));
    let address = new URL('http://127.0.0.1:' + port + '/mcp');
    if (connection === 'remote') {
      address = new URL(deviceAddress(url));
      address.protocol = address.protocol === 'wss:' ? 'https:' : 'http:';
      address.pathname = '/mcp';
    }
    const headers = {Authorization: 'Bearer ' + share.token};
    return {address, headers};
  }

  testConnection(connection: Connection, signal: AbortSignal) {
    if (connection === 'local' && !this.server?.listening) throw Error(ui("本机未监听，请检查端口并保存连接", "Local server is offline. Check the port and save the connection."));
    const {address, headers} = this.clientEndpoint(connection);
    return probeEndpoint(address, signal, {authorization: headers.Authorization,
      ca: connection === 'remote' ? this.config.caPem : undefined});
  }

  clientConfig(connection: Connection, format: ClientFormat, latexQuery?: {project?: string; author?: string}) {
    const {address, headers} = this.clientEndpoint(connection);
    if (latexQuery?.project) address.searchParams.set('project', latexQuery.project);
    if (latexQuery?.author) address.searchParams.set('author', latexQuery.author);
    if (format === 'toml') return [
      '[mcp_servers.ai-reader]',
      'url = ' + JSON.stringify(address.href),
      'http_headers = { Authorization = ' + JSON.stringify(headers.Authorization) + ' }'
    ].join('\n');
    return JSON.stringify({mcpServers: {'ai-reader': {type: 'http', url: address.href, headers}}}, null, 2);
  }

  rotateToken() {
    return this.update(config => {
      if (!config.share) throw Error(ui("请先设置共享文件夹", "Choose a shared folder first."));
      return {...config, share: {...config.share, token: newToken()}};
    });
  }
  revoke(id:string) { return this.update(c => ({...c,grants:c.grants.filter(g => g.hash !== id)})); }

  private authorizeToken(token: string) {
    const credential = hash(token);
    const {share, grants} = this.config;
    if (share && sameHash(hash(share.token), credential)) return share;
    return grants.find(g => sameHash(g.hash, credential) && safePath(g.folder));
  }

  private async dispatch(request: Envelope, connection: Connection) {
    if (!request || typeof request.token !== 'string' || !tokenPattern.test(request.token)) return fail(401,'Invalid agent credential');
    const grant = this.authorizeToken(request.token);
    if (!grant) return fail(401,'Invalid agent credential');
    if (typeof request.body !== 'string' || Buffer.byteLength(request.body) > 8 * 1024 * 1024 ||
        typeof request.accept !== 'string' || request.accept.length > 256 ||
        (request.version !== undefined && (typeof request.version !== 'string' || request.version.length > 64))) return fail(400,'Invalid request');
    if (this.active >= 8) return fail(429,'Vault busy');
    const allowed = () => !this.closed && ('token' in grant ? this.config.share === grant : this.config.grants.includes(grant));
    this.active++;
    try {
      const {serveRequest}: typeof import('./protocol') = require('./protocol');
      const {SharedNotes}: typeof import('./notes') = require('./notes');
      const writeFolder = 'token' in grant && validWriteFolder(grant.writeFolder, grant.folder, this.app.vault.configDir)
        ? grant.writeFolder : undefined;
      const notes = new SharedNotes(this.app, this.base, grant.folder, allowed, writeFolder, this.editing, 'token' in grant && grant.pdf === true);
      let latexCtx;
      if ('token' in grant && grant.latex !== false) {
        if (!this.latexManager) {
          const {LatexLockManager}: typeof import('../latex/locks') = require('../latex/locks');
          const {LatexProjectManager}: typeof import('../latex/projects') = require('../latex/projects');
          this.latexManager = new LatexProjectManager(this.base, new LatexLockManager(), () => '', this.app.vault.configDir);
        }
        latexCtx = {
          manager: this.latexManager,
          scope: { readFolder: grant.folder, writeFolder, configDir: this.app.vault.configDir },
        };
      }
      let reviewCtx;
      if ('token' in grant && grant.review === true && !!this.reader?.settings.apiKey) {
        if (!this.reviewManager) {
          const {ReviewJobManager}: typeof import('./review') = require('./review');
          this.reviewManager = new ReviewJobManager(this.base, this.reader);
        }
        reviewCtx = {
          manager: this.reviewManager,
          scope: {
            readFolder: grant.folder,
            pdfEnabled: grant.pdf === true,
            configDir: this.app.vault.configDir,
          },
        };
      }
      const result = await serveRequest(request, notes, () => {
        if (allowed()) { this.lastRead = {agent:'name' in grant ? grant.name : '共享连接', at:new Date()}; this.notify(); }
      }, event => {
        this.recentCalls.push({...event, at:new Date().toISOString(), connection});
        if (this.recentCalls.length > 100) this.recentCalls.shift();
      }, latexCtx, reviewCtx);
      return allowed() ? result : fail(401,'Access revoked');
    } catch { return fail(500,'MCP request failed'); }
    finally { this.active--; }
  }

  private start(local=true, remote=true) {
    if (local && this.config.local) {
      this.localState = '正在监听';
      const port = this.config.port;
      const server = this.server = createServer({requestTimeout:95000, headersTimeout:10000}, mcpHttp(r => this.dispatch(r,'local'), port, token => this.authorizeToken(token) ? undefined : fail(401, 'Invalid agent credential')));
      server.on('error', () => { if (this.server === server) { this.localState = '监听失败，请检查端口'; this.notify(); } });
      server.listen(port,'127.0.0.1', () => { if (this.server === server) { this.localState = '已就绪'; this.notify(); } });
    }
    if (remote && this.config.remote) this.connect(1000);
    this.notify();
  }

  private connect(delay:number) {
    this.remoteState = '连接中';
    let ws:WebSocket;
    try {
      const url = deviceAddress(this.config.url);
      const Socket = require('ws');
      ws = new Socket(url, {maxPayload: 16 * 1024 * 1024, perMessageDeflate: false, ...(this.config.caPem ? {ca: this.config.caPem} : {})});
      ws.onerror = () => {}; // The close event drives reconnection.
      this.socket = ws;
    }
    catch { this.remoteState = '连接失败，请检查中继地址'; this.notify(); return; }
    let ready = false;
    const timeout = setTimeout(() => ws.close(), 10000);
    ws.onopen = () => {
      if (this.socket !== ws) return;
      try { ws.send(JSON.stringify({key:this.config.deviceKey,grants:relayHashes(this.config)})); }
      catch { ws.close(); }
    };
    ws.onmessage = async e => {
      if (this.socket !== ws) return;
      try {
        if (typeof e.data !== 'string' || e.data.length > 16 * 1024 * 1024) return ws.close();
        const msg = JSON.parse(e.data);
        if (msg.ready === true) {
          clearTimeout(timeout); ready = true; this.remoteState = '已连接'; this.notify(); return;
        }
        if (!ready || typeof msg.id !== 'string' || msg.id.length > 80) return ws.close();
        const result = await this.dispatch(msg.request,'remote');
        const payload = JSON.stringify({id:msg.id,...result});
        setTimeout(() => {
          if (this.socket === ws && ws.readyState === WebSocket.OPEN) {
            try { ws.send(payload); } catch { ws.close(); }
          }
        }, 0);
      } catch { ws.close(); }
    };
    ws.onclose = event => {
      clearTimeout(timeout);
      if (this.socket !== ws) return;
      this.socket = undefined;
      this.remoteState = event.code === 1008 ? '设备认证失败或已有设备在线' : '等待重连';
      this.notify();
      if (event.code === 1008) return;
      const next = ready ? 1000 : Math.min(delay * 2, 30000);
      this.retry = setTimeout(() => this.connect(next), next);
    };
    this.notify();
  }
  private stopRemote() {
    clearTimeout(this.retry);
    const ws = this.socket; this.socket = undefined; ws?.close();
    this.remoteState = '已关闭';
  }
  private stopLocal() {
    this.server?.close(); this.server?.closeAllConnections?.(); this.server = undefined;
    this.localState = '已关闭';
  }
  close() { this.closed = true; this.reviewManager?.abortAll(); this.stopLocal(); this.stopRemote(); this.listeners.clear(); }
}
