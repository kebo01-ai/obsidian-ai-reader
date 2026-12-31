import { ui } from "../ui-language";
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
    this.titleEl.setText(ui("MCP 服务", "MCP Server"));
    const service = this.service;
    await service.ready();
    if (this.closed) return;
    const root = this.contentEl, config = service.config;
    let folder = config.share?.folder ?? '';
    let pdf = !!config.share?.pdf;
    let review = config.share?.review === true;
    let writeFolder = config.share?.writeFolder ?? '';
    let {local, remote, url} = config;
    let port = String(config.port), key = '', format: ClientFormat = 'json';
    const suggest = folderSuggestions(this.app.vault);
    const section = (title: string) => {
      const group = root.createEl('section', {cls: 'air-dialog-section'});
      group.createEl('h3', {text: title});
      return group;
    };
    const scope = section(ui("共享范围", "Sharing scope"));
    scope.addClass('air-scope-fields');
    new Setting(scope).setName(ui("共享文件夹", "Shared folder")).setDesc(ui("输入 / 可共享整库 Markdown，并同时启用共享范围内的 LaTeX Studio (LeafRS) 协作。", "Enter / to share Markdown across the vault and enable LaTeX Studio (LeafRS) collaboration within the shared scope.")).addText(t => {
      t.setPlaceholder(ui("选择或输入文件夹", "Choose or enter a folder")).setValue(folder).onChange(v => { folder = v.trim(); refresh(); });
      suggest(t.inputEl, path => safePath(path) && !inside(path, this.app.vault.configDir), () => true);
    });
    new Setting(scope).setName(ui("可写文件夹", "Writable folder")).setDesc(ui("留空为只读。两个文件夹都填 /，持有共享令牌的客户端即可编辑整库 Markdown 与 LaTeX 项目。", "Leave blank for read-only access. Set both folders to / to let clients with the token edit Markdown and LaTeX projects throughout the vault.")).addText(t => {
      t.setPlaceholder(ui("例如 MCP-Sandbox", "e.g. MCP-Sandbox")).setValue(writeFolder).onChange(v => { writeFolder = v.trim(); refresh(); });
      suggest(t.inputEl, path => validWriteFolder(path, folder, this.app.vault.configDir), () => folder === vaultRootScope);
    });
    new Setting(scope).setName(ui("允许读取 PDF", "Allow PDF reading")).setDesc(ui("共享范围内的 PDF 可按文件名查找、按页读取正文。", "Clients can find shared PDFs by filename and read text by page."))
      .addToggle(t => t.setValue(pdf).onChange(v => { pdf = v; refresh(); }));
    new Setting(scope).setName(ui("允许外部 Agent 调用本地 AI 审查", "Allow local AI review via MCP")).setDesc(ui("默认关闭。开启后，外部 Agent 可通过异步任务调用你本机配置的模型审阅文档（会消耗本机 API 额度，仅只读访问，不修改笔记）。", "Off by default. When enabled, external agents can run async reviews using your locally configured model (uses your API quota; read-only, never modifies notes)."))
      .addToggle(t => t.setValue(review).onChange(v => { review = v; refresh(); }));
    const connections = section(ui("连接", "Connections"));
    new Setting(connections).setName(ui("本机 MCP", "Local MCP server")).addToggle(t => t.setValue(local).onChange(v => { local = v; refresh(); }));
    const portRow = new Setting(connections).setName(ui("本机端口", "Local port"))
      .addText(t => t.setValue(port).onChange(v => { port = v; refresh(); }));
    new Setting(connections).setName(ui("远程中继", "Remote relay")).setDesc(ui("供其他机器上的 Agent 访问此笔记库。", "Connect agents on other machines to this vault."))
      .addToggle(t => t.setValue(remote).onChange(v => { remote = v; refresh(); }));
    const relayFields = connections.createDiv();
    const install = new Setting(relayFields).setName(ui("部署中继", "Deploy relay"))
      .setDesc(ui("在服务器终端执行，按提示输入域名。", "Run the script on the server and enter your domain when prompted."))
      .addButton(b => b.setButtonText(ui("复制安装脚本", "Copy install script")).onClick(async () => {
        try {
          await navigator.clipboard.writeText(AI_READER_RELAY_INSTALLER);
          new Notice(ui("已复制，请在中继服务器的终端执行", "Script copied. Run it in your relay server terminal."));
        } catch {
          const field = fallback ??= install.settingEl.createEl('textarea', {cls: 'air-install-source',
            attr: {readonly: '', 'aria-label': ui("中继安装脚本", "Relay install script")}});
          field.value = AI_READER_RELAY_INSTALLER;
          field.focus();
          field.select();
          new Notice(ui("请手动复制选中的安装脚本", "Copy the selected install script."));
        }
      }));
    let fallback: HTMLTextAreaElement | undefined;
    install.settingEl.addClass('air-relay-install');
    install.descEl.createEl('small', {text: ui("需要 Docker Compose v2、OpenSSL 和可用的 80/443 端口。", "Requires Docker Compose v2, OpenSSL and available ports 80 and 443.")});
    new Setting(relayFields).setName(ui("中继地址", "Relay URL")).setDesc(ui("使用安装脚本输出的 wss://…/device。", "Use the wss://…/device URL printed by the installer.")).addText(t => t.setPlaceholder('wss://mcp.example.com/device')
      .setValue(url).onChange(v => { url = v.trim(); refresh(); }));
    let keyInput: HTMLInputElement;
    new Setting(relayFields).setName(ui("设备密钥", "Device key")).setDesc(ui("取自中继服务器的 DEVICE_KEY，仅用于 Obsidian 配对。", "Use the relay's DEVICE_KEY to pair Obsidian.")).addText(t => {
      keyInput = t.inputEl;
      t.inputEl.type = 'password';
      t.inputEl.autocomplete = 'off';
      t.setPlaceholder(config.deviceKey ? ui("已保存", "Saved") : ui("由中继生成", "Generated by the relay")).onChange(v => { key = v.trim(); refresh(); });
    });
    let caPem: string | undefined;
    const tls = relayFields.createEl('details', {cls: 'air-dialog-details'});
    tls.createEl('summary', {text: ui("自定义 TLS 证书", "Custom TLS certificate")});
    const caRow = new Setting(tls).setName(ui("中继证书", "Relay certificate")).setDesc(config.caPem ? ui("已配置专用证书", "A custom certificate is configured.") : ui("使用私有证书的中继可导入公开 PEM 文件", "Import the public PEM file for a relay using a private certificate."));
    const picker = caRow.controlEl.createEl('input', {type:'file', attr:{accept:'.crt,.pem', 'aria-label':ui("导入中继证书", "Import relay certificate")}});
    picker.onchange = async () => {
      const file = picker.files?.[0];
      if (!file) return;
      if (file.size > 16384) { new Notice(ui("证书文件过大", "Certificate file is too large.")); return; }
      try { caPem = await file.text(); caRow.setDesc(file.name); refresh(); } catch { new Notice(ui("无法读取证书", "Could not read the certificate.")); }
    };
    caRow.addButton(b => b.setButtonText(ui("使用系统信任", "Use system trust")).onClick(() => {
      caPem = ''; picker.value = ''; caRow.setDesc(ui("使用系统信任", "Use system trust")); refresh();
    }));
    const status = connections.createDiv({cls: 'air-connection-status', attr: {role: 'status'}});
    const updateIndicators = connectionIndicators(status);
    new Setting(connections).setClass('air-dialog-actions').addButton(b => b.setButtonText(ui("保存连接", "Save connection")).setCta().onClick(async () => {
      b.setDisabled(true);
      try {
        const saved = service.config;
        await service.configure({local, remote, port: Number(port), url,
          deviceKey: key || (saved.url === url ? saved.deviceKey : ''),
          caPem: caPem === undefined ? (saved.url === url ? saved.caPem : undefined) : (caPem || undefined)}, folder, writeFolder, pdf, saved.share?.latex !== false, review);
        caPem = undefined;
        key = '';
        keyInput.value = '';
        keyInput.placeholder = service.config.deviceKey ? ui("已保存", "Saved") : ui("由中继生成", "Generated by the relay");
        refresh();
        new Notice(ui("连接设置已保存", "Connection settings saved."));
      } catch (e) { new Notice(e.message); } finally { b.setDisabled(false); }
    }));

    const clients = section(ui("客户端配置", "Client configuration"));
    if (config.share && (config.local || config.remote)) root.prepend(clients);
    new Setting(clients).setName(ui("配置格式", "Configuration format")).addDropdown(d => d.addOption('json', ui("Claude Code 等 · JSON", "Claude Code and others · JSON"))
      .addOption('toml', 'Codex · TOML').onChange(v => { format = v as ClientFormat; }));
    const connectionRow = (connection: Connection, label: string) => {
      const row = new Setting(clients).setName(ui(label + "端点", label + " endpoint")).setClass('air-client-endpoint');
      const result = row.descEl.createSpan({attr: {role: 'status'}});
      let running: AbortController | undefined;
      let enabled: boolean | undefined;
      let snapshot = service.config;
      let test: ButtonComponent, copy: ButtonComponent;
      row.addButton(b => {
        test = b;
        b.setButtonText(ui("测试连接", "Test connection")).onClick(async () => {
          if (!enabled || running) return;
          const request = running = new AbortController();
          const cancel = () => request.abort();
          this.lifetime.signal.addEventListener('abort', cancel, {once: true});
          test.setDisabled(true);
          result.setText(ui("测试中…", "Testing…"));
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
        b.setButtonText(ui("复制" + label + "配置", "Copy " + label.toLowerCase() + " config")).onClick(async () => {
          try {
            await navigator.clipboard.writeText(service.clientConfig(connection, format));
            new Notice(ui("已复制" + label + "配置", label + " configuration copied."));
          } catch (error) { new Notice(ui("复制失败：", "Copy failed: ") + error.message); }
        });
      });
      let lastState: string | undefined;
      return (visible: boolean, saved: boolean, state: string) => {
        row.settingEl.toggle(visible);
        const next = visible && saved;
        // A reconnect or drop makes any earlier test result stale.
        if (enabled !== next || snapshot !== service.config || lastState !== state) {
          running?.abort(); running = undefined;
          enabled = next;
          snapshot = service.config;
          lastState = state;
          result.setText(enabled ? '' : ui("保存连接后可测试", "Save the connection to test it."));
          delete result.dataset.state;
        }
        test.setDisabled(!enabled || !!running);
        copy.setDisabled(!enabled);
      };
    };
    const localRow = connectionRow('local', ui("本机", "Local"));
    const remoteRow = connectionRow('remote', ui("远程", "Remote"));
    const log = root.createEl('details', {cls:'air-dialog-details'});
    log.createEl('summary', {text:ui("最近工具调用", "Recent tool calls")});
    const snapshot = log.createEl('pre');
    const refreshLog = () => snapshot.setText(service.recentCalls.slice(-12).reverse().map(e => [
      e.at.slice(11,19) + ' UTC', e.connection === 'local' ? ui("本机", "Local") : ui("中继", "Relay"), e.tool,
      e.outcome === 'ok' ? ui("成功", "OK") : ui("失败 ", "Failed ") + e.reason, e.ms + ' ms',
      e.count === undefined ? '' : e.count + ui(" 项", " results") + (e.nextCursor != null ? ui("，还有下一页", ", more available") : ui("，已搜完", ", complete"))
    ].filter(Boolean).join(' · ')).join('\n') || ui("本次运行暂无工具调用", "No tool calls this session."));
    log.ontoggle = () => { if (log.open) refreshLog(); };
    new Setting(log).setDesc(ui("本次运行保留最近 100 次调用。仅记录工具、耗时和结果数量。", "Shows the last 100 calls this session, including tool, duration and result count."))
      .addButton(b => b.setButtonText(ui("刷新", "Refresh")).onClick(refreshLog))
      .addButton(b => b.setButtonText(ui("复制日志", "Copy log")).onClick(async () => {
        try { await navigator.clipboard.writeText(JSON.stringify(service.recentCalls,null,2)); new Notice(ui("已复制工具日志", "Tool log copied.")); }
        catch { new Notice(ui("无法写入剪贴板", "Could not write to the clipboard.")); }
      }));
    const credentials = clients.createEl('details', {cls: 'air-dialog-details'});
    credentials.createEl('summary', {text: ui("管理访问令牌", "Manage access token")});
    new Setting(credentials).setName(ui("更换共享令牌", "Rotate shared token")).setDesc(ui("更换后，已连接的客户端需要重新复制配置。", "After rotating the token, copy the new configuration to each client."))
      .addButton(b => b.setButtonText(ui("更换令牌", "Rotate token")).onClick(async () => {
        if (!window.confirm(ui("更换共享令牌？所有使用共享配置的客户端都需要重新复制。", "Rotate the shared token? All clients using it will need the new configuration."))) return;
        try { await service.rotateToken(); new Notice(ui("共享令牌已更换", "Shared token rotated.")); } catch (e) { new Notice(e.message); }
      }));
    function refresh() {
      portRow.settingEl.toggle(local);
      relayFields.toggle(remote);
      const saved = service.config;
      updateIndicators(service.localState, service.remoteState);
      const ready = !!saved.share && saved.share.folder === folder && (saved.share.writeFolder ?? '') === writeFolder && !!saved.share.pdf === pdf && !!saved.share.review === review;
      localRow(local, ready && saved.local && Number(port) === saved.port, service.localState);
      remoteRow(remote, ready && saved.remote && saved.url === url && (caPem === undefined || (caPem || undefined) === (saved.caPem || undefined)) && (!key || key === saved.deviceKey), service.remoteState);
      credentials.toggle(!!saved.share);
    }
    this.unsubscribe = service.watch(refresh);

    if (config.grants.length) {
      const legacy = root.createEl('details');
      legacy.createEl('summary', {text: ui("旧版独立授权", "Legacy client grants")});
      for (const grant of config.grants) {
        const row = new Setting(legacy).setName(grant.name).setDesc(grant.folder).addButton(b => b.setButtonText(ui("撤销", "Revoke")).onClick(async () => {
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
