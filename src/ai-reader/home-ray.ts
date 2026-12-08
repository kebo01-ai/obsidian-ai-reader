import { App, MarkdownRenderChild, Modal, Notice, setIcon } from 'obsidian';
import { get as httpGet } from 'http';
import { get as httpsGet } from 'https';
import { isIP } from 'net';

type Connection = {dashboard: string; join: string};

function address(value: string, httpsOnly = false) {
  const url = new URL(value.trim());
  const protocols = httpsOnly ? ['https:'] : ['http:', 'https:'];
  if (!protocols.includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Error(httpsOnly ? '入群脚本地址必须使用不含凭据与参数的 HTTPS 地址' : '请填写不含凭据、查询参数或片段的 HTTP(S) 地址');
  }
  return url.href;
}

export function raySettings(source: string): Connection {
  const settings = {dashboard: '', join: ''};
  for (const line of source.trim().split(/\r?\n/).slice(1).filter(line => line.trim())) {
    const match = /^(dashboard|join):\s*(.+)$/.exec(line.trim());
    if (!match) throw Error('Ray 配置仅支持 dashboard 和 join 地址');
    const key = match[1] as keyof Connection;
    settings[key] = address(match[2], key === 'join');
  }
  return settings;
}

async function nodes(dashboard: string, signal: AbortSignal) {
  const endpoint = new URL('nodes?view=summary', dashboard.replace(/\/?$/, '/'));
  const get = endpoint.protocol === 'https:' ? httpsGet : httpGet;
  const response = await new Promise<import('http').IncomingMessage>((resolve, reject) =>
    get(endpoint, {signal, headers:{Accept:'application/json'}}, resolve).on('error', reject));
  try {
    if (response.statusCode !== 200) throw Error('Dashboard 返回 HTTP ' + response.statusCode);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw Error('节点列表超过 4 MiB');
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (!data.result || !Array.isArray(data.data?.summary)) throw Error('无法识别 Ray Dashboard 响应');
    const count = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
    return data.data.summary.filter(n => n?.raylet?.state === 'ALIVE').map(n => {
      const quota = n.raylet.resourcesTotal;
      return {
        host: String(n.hostname || ''), ip: String(n.ip || ''), head: !!n.raylet.isHeadNode,
        cpu: count(n.cpus?.[0]), gpu: Array.isArray(n.gpus) ? n.gpus.length : null,
        quotaCpu: quota ? count(quota.CPU ?? 0) : null, quotaGpu: quota ? count(quota.GPU ?? 0) : null,
      };
    }) as RayNode[];
  } finally { response.destroy(); }
}

interface RayNode {
  host: string; ip: string; head: boolean;
  cpu: number | null; gpu: number | null; quotaCpu: number | null; quotaGpu: number | null;
}

function total(rows: RayNode[], field: 'cpu' | 'gpu' | 'quotaCpu' | 'quotaGpu') {
  if (rows.some(row => row[field] === null)) return '未完整上报';
  return String(rows.reduce((sum, row) => sum + row[field], 0));
}

function showResources(parent: HTMLElement, rows: RayNode[]) {
  const metrics = parent.createEl('dl', {cls:'air-ray-metrics', attr:{'aria-label':'在线节点资源总览'}});
  for (const [label, hardware, quota] of [['逻辑 CPU','cpu','quotaCpu'], ['可见 GPU','gpu','quotaGpu']] as const) {
    const group = metrics.createDiv('air-ray-metric');
    group.createEl('dt', {text:label});
    const value = group.createEl('dd');
    const reported = total(rows, hardware);
    value.createSpan({cls:reported === '未完整上报' ? 'air-ray-incomplete' : 'air-ray-value', text:reported});
    value.createEl('small', {text:'Ray 调度配额 ' + total(rows,quota)});
  }
}

function showNodes(details: HTMLDetailsElement, rows: RayNode[]) {
  const table = details.createEl('table', {cls:'air-ray-table', attr:{'aria-label':'在线节点上报的硬件'}});
  const header = table.createEl('thead').createEl('tr');
  for (const label of ['主机', '逻辑 CPU', '可见 GPU']) header.createEl('th', {text:label, attr:{scope:'col'}});
  const body = table.createEl('tbody');
  for (const node of rows) {
    const tr = body.createEl('tr');
    const cell = tr.createEl('th', {attr:{scope:'row'}});
    const name = node.host && !isIP(node.host) ? node.host.split('.')[0] : node.host || node.ip;
    const host = cell.createSpan({cls:'air-ray-node-name', attr:{title:node.host || node.ip}});
    const suffix = name?.match(/-\d+$/)?.[0] ?? '';
    host.createSpan({text:suffix ? name.slice(0,-suffix.length) : name || '未上报'});
    if (suffix) host.createSpan({cls:'air-ray-host-suffix',text:suffix});
    cell.createEl('small', {text:[node.head ? '主节点' : '工作节点', node.ip && node.ip !== name ? node.ip : ''].filter(Boolean).join(' · ')});
    tr.createEl('td', {text:String(node.cpu ?? '—')});
    tr.createEl('td', {cls:node.gpu === 0 ? 'air-ray-zero' : '', text:String(node.gpu ?? '—')});
  }
}

class RaySettingsModal extends Modal {
  constructor(app: App, private initial: Connection, private save: (source:string) => Promise<void>) { super(app); }
  onOpen() {
    this.modalEl.addClass('air-dialog');
    this.titleEl.setText('配置 Ray 集群');
    const form = this.contentEl.createEl('form', {cls: 'air-widget-form'});
    const field = (name: string, value: string, placeholder: string) => {
      const label = form.createEl('label', {cls: 'air-widget-field'});
      label.createSpan({text: name});
      const input = label.createEl('input', {type: 'url', placeholder});
      input.value = value;
      input.spellcheck = false;
      return input;
    };
    const dashboard = field('Dashboard 地址', this.initial.dashboard, 'http://host:8265');
    dashboard.required = true;
    const join = field('入群脚本地址（可选）', this.initial.join, 'https://host/join_ray.sh');
    const error = form.createDiv({cls: 'air-widget-error', attr: {role: 'alert'}});
    const actions = form.createDiv('modal-button-container');
    actions.createEl('button', {text: '取消', attr: {type: 'button'}}).onclick = () => this.close();
    const save = actions.createEl('button', {text: '保存', cls: 'mod-cta', attr: {type: 'submit'}});
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      try {
        const source = ['ray', 'dashboard: ' + address(dashboard.value)];
        if (join.value.trim()) source.push('join: ' + address(join.value, true));
        await this.save(source.join('\n'));
        this.close();
      } catch (e) { error.setText(e.message); } finally { save.disabled = false; }
    };
  }
}

export class HomeRay extends MarkdownRenderChild {
  private controller?: AbortController;
  constructor(el: HTMLElement, private app: App, private source: string,
    private prepare: () => Promise<(updated: string) => Promise<void>>) { super(el); }

  onload() {
    const panel = this.containerEl.createDiv('air-home-ray');
    const header = panel.createDiv('air-ray-header');
    setIcon(header.createSpan(), 'network');
    header.createEl('strong', {text:'Ray 集群'});
    const headerActions = header.createDiv('air-ray-header-actions');
    const configure = headerActions.createEl('button', {cls:'clickable-icon', attr:{'aria-label':'配置 Ray 集群', title:'配置 Ray 集群'}});
    setIcon(configure, 'settings-2');
    const status = panel.createDiv({cls:'air-ray-status', attr:{role:'status'}});
    let config: Connection = {dashboard:'', join:''};
    try { config = raySettings(this.source); } catch (e) { status.setText(e.message); }
    configure.onclick = async () => {
      if (configure.disabled) return;
      configure.disabled = true;
      try { new RaySettingsModal(this.app, config, await this.prepare()).open(); } catch (e) { new Notice(e.message); }
      finally { configure.disabled = false; }
    };
    if (!config.dashboard) {
      if (!status.textContent) status.setText('配置 Dashboard 地址以连接集群');
      return;
    }
    status.setText(new URL(config.dashboard).host);
    const refresh = headerActions.createEl('button', {cls:'clickable-icon', attr:{type:'button',title:'刷新节点','aria-label':'刷新节点'}});
    setIcon(refresh, 'refresh-cw');
    const dashboard = headerActions.createEl('a', {href: config.dashboard, cls: 'air-ray-dashboard',
      attr: {target: '_blank', rel: 'noopener noreferrer', 'aria-label': '打开 Ray Dashboard'}});
    dashboard.createSpan({text: 'Dashboard'});
    setIcon(dashboard.createSpan(), 'arrow-up-right');
    headerActions.insertBefore(dashboard, configure);
    headerActions.insertBefore(refresh, configure);
    if (config.join) {
      const copy = headerActions.createEl('button', {cls:'clickable-icon', attr:{type:'button',title:'复制入群命令','aria-label':'复制入群命令'}});
      setIcon(copy, 'copy');
      headerActions.insertBefore(copy,configure);
      copy.onclick = async () => {
        try {
          const quoted = "'" + config.join.replace(/'/g, "'\\''") + "'";
          await navigator.clipboard.writeText('curl -fsS -- ' + quoted + ' | bash');
          new Notice('已复制，请在要加入的机器上运行');
        } catch { new Notice('无法写入剪贴板'); }
      };
    }
    const list = panel.createDiv('air-ray-content');
    refresh.onclick = async () => {
      refresh.disabled = true;
      const expanded = list.querySelector('details')?.open;
      status.setText('正在读取节点…');
      const controller = this.controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const rows = await nodes(config.dashboard, controller.signal);
        if (this.controller !== controller) return;
        rows.sort((a, b) => Number(b.head) - Number(a.head) || (b.gpu ?? -1) - (a.gpu ?? -1) || a.host.localeCompare(b.host) || a.ip.localeCompare(b.ip));
        list.empty();
        if (!rows.length) { status.setText('目前没有在线 Ray 节点'); return; }
        status.setText('');
        showResources(list, rows);
        const details = list.createEl('details');
        const summary = details.createEl('summary');
        summary.createSpan({text:'在线节点'});
        summary.createSpan({cls:'air-ray-node-count', text:String(rows.length)});
        details.ontoggle = () => {
          if (!details.open) return;
          details.ontoggle = null;
          showNodes(details, rows);
        };
        details.open = !!expanded;
      } catch (e) {
        if (this.controller === controller) status.setText((controller.signal.aborted ? '连接超时' : '读取失败 · ' + e.message) + (list.childElementCount ? ' · 下方为上次结果' : ''));
      } finally { clearTimeout(timer); refresh.disabled = false; }
    };
  }
  onunload() { this.controller?.abort(); this.controller = undefined; }
}
