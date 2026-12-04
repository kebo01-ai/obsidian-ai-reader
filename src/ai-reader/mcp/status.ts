// Subscribe to the service separately so rendering never initiates a connection.
export function connectionIndicators(container: HTMLElement) {
  container.addClass('air-mcp-indicators');
  const indicator = (label: string) => {
    const item = container.createSpan('air-mcp-indicator');
    item.createSpan({text: label});
    const value = item.createSpan();
    return (state: string) => {
      if (value.textContent === state) return;
      value.setText(state);
      switch (state) {
        case '已就绪': case '已连接': item.dataset.state = 'ready'; break;
        case '正在监听': case '连接中': case '等待重连': item.dataset.state = 'pending'; break;
        case '已关闭': item.dataset.state = 'off'; break;
        default: item.dataset.state = 'error';
      }
    };
  };
  const local = indicator('本机'), remote = indicator('远程');
  return (localState: string, remoteState: string) => { local(localState); remote(remoteState); };
}
