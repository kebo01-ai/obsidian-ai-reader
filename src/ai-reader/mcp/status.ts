import { ui } from "../ui-language";

const stateNames: Record<string, string> = {
  "已关闭": "Off", "已就绪": "Ready", "已连接": "Connected", "正在监听": "Starting",
  "连接中": "Connecting", "等待重连": "Reconnecting", "无法载入本机授权配置": "Could not load access settings",
  "监听失败，请检查端口": "Could not listen on the configured port",
  "连接失败，请检查中继地址": "Connection failed. Check the relay URL.",
  "设备认证失败或已有设备在线": "Device authentication failed or another device is connected.",
};
// Subscribe to the service separately so rendering never initiates a connection.
export function connectionIndicators(container: HTMLElement) {
  container.addClass('air-mcp-indicators');
  const indicator = (label: string) => {
    const item = container.createSpan('air-mcp-indicator');
    item.createSpan({text: label});
    const value = item.createSpan();
    return (state: string) => {
      const label = ui(state, stateNames[state] ?? state);
      if (value.textContent === label) return;
      value.setText(label);
      switch (state) {
        case '已就绪': case '已连接': item.dataset.state = 'ready'; break;
        case '正在监听': case '连接中': case '等待重连': item.dataset.state = 'pending'; break;
        case '已关闭': item.dataset.state = 'off'; break;
        default: item.dataset.state = 'error';
      }
    };
  };
  const local = indicator(ui('本机', 'Local')), remote = indicator(ui('远程', 'Remote'));
  return (localState: string, remoteState: string) => { local(localState); remote(remoteState); };
}
