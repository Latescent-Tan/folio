/**
 * 安卓系统返回键 / 侧滑手势 LIFO 拦截栈：
 * 越晚打开的弹窗/抽屉/编辑态越先响应返回键，避免误退出整个应用。
 */
export type BackHandler = () => boolean;

const stack: Array<{ id: number; handler: BackHandler }> = [];
let nextId = 1;

export function registerBackHandler(handler: BackHandler): () => void {
  const id = nextId;
  nextId += 1;
  stack.push({ id, handler });
  return () => {
    const idx = stack.findIndex((item) => item.id === id);
    if (idx >= 0) stack.splice(idx, 1);
  };
}

/**
 * 触发一次返回拦截：从栈顶往下依次询问，首个返回 true 的拦截器消费本次返回事件。
 */
export function dispatchBackHandlers(): boolean {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    try {
      if (stack[i].handler()) return true;
    } catch {
      // 忽略单个异常监听器，继续向上派发
    }
  }
  return false;
}

export function getBackHandlerCount(): number {
  return stack.length;
}
