import { App, ButtonComponent, Modal, Notice, Setting } from 'obsidian';
import { connectionIndicators } from './status';
import type { ClientFormat, Connection, VaultMcp } from './service';
import { inside, safePath, validWriteFolder, vaultRootScope } from './scope';
import { folderSuggestions } from '../folder-suggestions';

declare const AI_READER_RELAY_INSTALLER: string;

export class McpSettings extends Modal {
  constructor(app: App, private service: VaultMcp) { super(app); }
  private unsubscribe?: () => void;
  private closed = false;
  private lifetime = new AbortController();
  onClose() { this.lifetime.abort(); this.closed = true; this.unsubscribe?.(); this.contentEl.empty(); }

  async onOpen() {
    this.modalEl.addClass('air-dialog', 'air-mcp-dialog');
    this.titleEl.setText('MCP Server');
    const service = this.service;
    await service.ready();
    if (this.closed) return;
    const root = this.contentEl, config = service.config;
    let folder = config.share?.folder ?? '';
    let pdf = !!config.share?.pdf;
    let writeFolder = config.share?.writeFolder ?? '';
    let {local, remote, url} = config;
    let port = String(config.port), key = '', format: ClientFormat = 'json';
    const suggest = folderSuggestions(this.app.vault);
    const section = (title: string) => {
      const group = root.createEl('section', {cls: 'air-dialog-section'});
      group.createEl('h3', {text: title});
      return group;
    };
    const scope = section('共享范围');
    scope.addClass('air-scope-fields');
    new Setting(scope).setName('共享文件夹').setDesc('输入 / 可共享整库 Markdown。').addText(t => {
      t.setPlaceholder('选择或输入文件夹').setValue(folder).onChange(v => { folder = v.trim(); refresh(); });
      suggest(t.inputEl, path => safePath(path) && !inside(path, this.app.vault.configDir), () => true);
    });
    new Setting(scope).setName('可写文件夹').setDesc('留空为只读。两个文件夹都填 /，持有共享令牌的客户端即可编辑整库 Markdown。').addText(t => {
      t.setPlaceholder('例如 MCP-Sandbox').setValue(writeFolder).onChange(v => { writeFolder = v.trim(); refresh(); });
      suggest(t.inputEl, path => validWriteFolder(path, folder, this.app.vault.configDir), () => folder === vaultRootScope);
    });
    new Setting(scope).setName('允许读取 PDF').setDesc('共享范围内的 PDF 可按文件名查找、按页读取正文。')
      .addToggle(t => t.setValue(pdf).onChange(v => { pdf = v; refresh(); }));
    const connections = section('连接');
    new Setting(connections).setName('本机 MCP').addToggle(t => t.setValue(local).onChange(v => { local = v; refresh(); }));
    const portRow = new Setting(connections).setName('本机端口')
      .addText(t => t.setValue(port).onChange(v => { port = v; refresh(); }));
    new Setting(connections).setName('远程中继').setDesc('供其他机器上的 Agent 访问此笔记库。')
      .addToggle(t => t.setValue(remote).onChange(v => { remote = v; refresh(); }));
    const relayFields = connections.createDiv();
    const install = new Setting(relayFields).setName('部署中继')
      .setDesc('在服务器终端执行，按提示输入域名。')
      .addButton(b => b.setButtonText('复制安装脚本').onClick(async () => {
        try {
          await navigator.clipboard.writeText(AI_READER_RELAY_INSTALLER);
          new Notice('已复制，请在中继服务器的终端执行');
        } catch {
          const field = fallback ??= install.settingEl.createEl('textarea', {cls: 'air-install-source',
            attr: {readonly: '', 'aria-label': '中继安装脚本'}});
          field.value = AI_READER_RELAY_INSTALLER;
          field.focus();
          field.select();
          new Notice('请手动复制选中的安装脚本');
        }
      }));
    let fallback: HTMLTextAreaElement | undefined;
    install.settingEl.addClass('air-relay-install');
    install.descEl.createEl('small', {text: '需要 Docker Compose v2、OpenSSL 和可用的 80/443 端口。'});
    new Setting(relayFields).setName('中继地址').setDesc('使用安装脚本输出的 wss://…/device。').addText(t => t.setPlaceholder('wss://mcp.example.com/device')
      .setValue(url).onChange(v => { url = v.trim(); refresh(); }));
    let keyInput: HTMLInputElement;
    new Setting(relayFields).setName('设备密钥').setDesc('取自中继服务器的 DEVICE_KEY，仅用于 Obsidian 配对。').addText(t => {
      keyInput = t.inputEl;
      t.inputEl.type = 'password';
      t.inputEl.autocomplete = 'off';
      t.setPlaceholder(config.deviceKey ? '已保存' : '由中继生成').onChange(v => { key = v.trim(); refresh(); });
    });
    let caPem: string | undefined;
    const tls = relayFields.createEl('details', {cls: 'air-dialog-details'});
    tls.createEl('summary', {text: '自定义 TLS 证书'});
    const caRow = new Setting(tls).setName('中继证书').setDesc(config.caPem ? '已配置专用证书' : '使用私有证书的中继可导入公开 PEM 文件');
    const picker = caRow.controlEl.createEl('input', {type:'file', attr:{accept:'.crt,.pem', 'aria-label':'导入中继证书'}});
    picker.onchange = async () => {
      const file = picker.files?.[0];
      if (!file) return;
      if (file.size > 16384) { new Notice('证书文件过大'); return; }
      try { caPem = await file.text(); caRow.setDesc(file.name); refresh(); } catch { new Notice('无法读取证书'); }
    };
    caRow.addButton(b => b.setButtonText('使用系统信任').onClick(() => {
      caPem = ''; picker.value = ''; caRow.setDesc('使用系统信任'); refresh();
    }));
    const status = connections.createDiv({cls: 'air-connection-status', attr: {role: 'status'}});
    const updateIndicators = connectionIndicators(status);
    new Setting(connections).setClass('air-dialog-actions').addButton(b => b.setButtonText('保存连接').setCta().onClick(async () => {
      b.setDisabled(true);
      try {
        const saved = service.config;
        await service.configure({local, remote, port: Number(port), url,
          deviceKey: key || (saved.url === url ? saved.deviceKey : ''),
          caPem: caPem ?? (saved.url === url ? saved.caPem : undefined)}, folder, writeFolder, pdf);
        caPem = undefined;
        key = '';
        keyInput.value = '';
        keyInput.placeholder = service.config.deviceKey ? '已保存' : '由中继生成';
        refresh();
        new Notice('连接设置已保存');
      } catch (e) { new Notice(e.message); } finally { b.setDisabled(false); }
    }));

    const clients = section('客户端配置');
    if (config.share && (config.local || config.remote)) root.prepend(clients);
    new Setting(clients).setName('配置格式').addDropdown(d => d.addOption('json', 'Claude Code 等 · JSON')
      .addOption('toml', 'Codex · TOML').onChange(v => { format = v as ClientFormat; }));
    const connectionRow = (connection: Connection, label: string) => {
      const row = new Setting(clients).setName(label + '端点').setClass('air-client-endpoint');
      const result = row.descEl.createSpan({attr: {role: 'status'}});
      let running: AbortController | undefined;
      let enabled: boolean | undefined;
      let snapshot = service.config;
      let test: ButtonComponent, copy: ButtonComponent;
      row.addButton(b => {
        test = b;
        b.setButtonText('测试连接').onClick(async () => {
          if (!enabled || running) return;
          const request = running = new AbortController();
          const cancel = () => request.abort();
          this.lifetime.signal.addEventListener('abort', cancel, {once: true});
          test.setDisabled(true);
          result.setText('测试中…');
          delete result.dataset.state;
          try {
            const response = await service.testConnection(connection, request.signal);
            if (!request.signal.aborted) {
              result.setText(response.text);
              result.dataset.state = response.state;
            }
          } catch (error) {
            if (!request.signal.aborted) { result.setText(error.message); result.dataset.state = 'error'; }
          } finally {
            this.lifetime.signal.removeEventListener('abort', cancel);
            if (running === request) { running = undefined; test.setDisabled(!enabled); }
          }
        });
      }).addButton(b => {
        copy = b;
        b.setButtonText('复制' + label + '配置').onClick(async () => {
          try {
            await navigator.clipboard.writeText(service.clientConfig(connection, format));
            new Notice('已复制' + label + '配置');
          } catch (error) { new Notice('复制失败：' + error.message); }
        });
      });
      return (visible: boolean, saved: boolean) => {
        row.settingEl.toggle(visible);
        const next = visible && saved;
        if (enabled !== next || snapshot !== service.config) {
          running?.abort(); running = undefined;
          enabled = next;
          snapshot = service.config;
          result.setText(enabled ? '' : '保存连接后可测试');
          delete result.dataset.state;
        }
        test.setDisabled(!enabled || !!running);
        copy.setDisabled(!enabled);
      };
    };
    const localRow = connectionRow('local', '本机');
    const remoteRow = connectionRow('remote', '远程');
    const log = root.createEl('details', {cls:'air-dialog-details'});
    log.createEl('summary', {text:'最近工具调用'});
    const snapshot = log.createEl('pre');
    const refreshLog = () => snapshot.setText(service.recentCalls.slice(-12).reverse().map(e => [
      e.at.slice(11,19) + ' UTC', e.connection === 'local' ? '本机' : '中继', e.tool,
      e.outcome === 'ok' ? '成功' : '失败 ' + e.reason, e.ms + ' ms',
      e.count === undefined ? '' : e.count + ' 项' + (e.nextCursor != null ? '，还有下一页' : '，已搜完')
    ].filter(Boolean).join(' · ')).join('\n') || '本次运行暂无工具调用');
    log.ontoggle = () => { if (log.open) refreshLog(); };
    new Setting(log).setDesc('本次运行保留最近 100 次调用。仅记录工具、耗时和结果数量。')
      .addButton(b => b.setButtonText('刷新').onClick(refreshLog))
      .addButton(b => b.setButtonText('复制日志').onClick(async () => {
        try { await navigator.clipboard.writeText(JSON.stringify(service.recentCalls,null,2)); new Notice('已复制工具日志'); }
        catch { new Notice('无法写入剪贴板'); }
      }));
    const credentials = clients.createEl('details', {cls: 'air-dialog-details'});
    credentials.createEl('summary', {text: '管理访问令牌'});
    new Setting(credentials).setName('更换共享令牌').setDesc('更换后，已连接的客户端需要重新复制配置。')
      .addButton(b => b.setButtonText('更换令牌').onClick(async () => {
        if (!window.confirm('更换共享令牌？所有使用共享配置的客户端都需要重新复制。')) return;
        try { await service.rotateToken(); new Notice('共享令牌已更换'); } catch (e) { new Notice(e.message); }
      }));
    function refresh() {
      portRow.settingEl.toggle(local);
      relayFields.toggle(remote);
      const saved = service.config;
      updateIndicators(service.localState, service.remoteState);
      const ready = !!saved.share && saved.share.folder === folder && (saved.share.writeFolder ?? '') === writeFolder && !!saved.share.pdf === pdf;
      localRow(local, ready && saved.local && Number(port) === saved.port);
      remoteRow(remote, ready && saved.remote && saved.url === url && (caPem === undefined || caPem === saved.caPem) && (!key || key === saved.deviceKey));
      credentials.toggle(!!saved.share);
    }
    this.unsubscribe = service.watch(refresh);

    if (config.grants.length) {
      const legacy = root.createEl('details');
      legacy.createEl('summary', {text: '旧版独立授权'});
      for (const grant of config.grants) {
        const row = new Setting(legacy).setName(grant.name).setDesc(grant.folder).addButton(b => b.setButtonText('撤销').onClick(async () => {
          try {
            await service.revoke(grant.hash);
            row.settingEl.remove();
            if (!service.config.grants.length) legacy.remove();
          } catch (e) { new Notice(e.message); }
        }));
      }
    }
  }
}
