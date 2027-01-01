import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SNAPSHOT_CONFIG_CHANGED_EVENT,
  getLocalSnapshotConfig,
  runDailyAutoSnapshotIfDue,
} from '../services/snapshots/snapshotService';

function msUntilNextLocalDay(now = Date.now()): number {
  const current = new Date(now);
  const nextMidnight = new Date(
    current.getFullYear(),
    current.getMonth(),
    current.getDate() + 1,
    0,
    1,
    0,
    0,
  );
  return Math.max(60_000, nextMidnight.getTime() - now);
}

/**
 * 在 App 根部挂载的每日自动快照调度器：
 * - 首屏就绪后延迟到空闲时间执行，绝不阻塞首屏渲染；
 * - 跨日（本机时区午夜）与从后台切回前台时自动补跑；
 * - 关闭或切换为「云端恢复前」模式时立即取消待执行的定时/空闲任务；
 * - 处理 React StrictMode 重复挂载与同日并发去重；
 * - 失败时返回可展示与重试的错误状态。
 */
export function useDailySnapshotScheduler(ready: boolean) {
  const [autoSnapshotFailed, setAutoSnapshotFailed] = useState(false);
  const idleHandleRef = useRef<number | null>(null);
  const idleKindRef = useRef<'idle' | 'timeout' | null>(null);
  const rolloverTimerRef = useRef<number | null>(null);

  const cancelPending = useCallback(() => {
    if (idleHandleRef.current !== null) {
      const win = window as Window & { cancelIdleCallback?: (handle: number) => void };
      if (
        idleKindRef.current === 'idle' &&
        typeof win.cancelIdleCallback === 'function'
      ) {
        win.cancelIdleCallback(idleHandleRef.current);
      } else {
        window.clearTimeout(idleHandleRef.current);
      }
      idleHandleRef.current = null;
      idleKindRef.current = null;
    }
    if (rolloverTimerRef.current !== null) {
      window.clearTimeout(rolloverTimerRef.current);
      rolloverTimerRef.current = null;
    }
  }, []);

  const triggerCheck = useCallback(
    (alive: () => boolean) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      cancelPending();

      const execute = () => {
        idleHandleRef.current = null;
        idleKindRef.current = null;
        if (!alive()) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        void (async () => {
          const cfg = await getLocalSnapshotConfig().catch(() => null);
          if (!alive() || !cfg || !cfg.enabled || cfg.mode !== 'daily') {
            setAutoSnapshotFailed(false);
            return;
          }
          const result = await runDailyAutoSnapshotIfDue();
          if (!alive()) return;
          if (result.skippedReason === 'error') {
            setAutoSnapshotFailed(true);
          } else {
            setAutoSnapshotFailed(false);
          }
          // 排定次日本地零点后 1 分钟补跑
          rolloverTimerRef.current = window.setTimeout(() => {
            if (alive()) triggerCheck(alive);
          }, msUntilNextLocalDay());
        })();
      };

      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleKindRef.current = 'idle';
        idleHandleRef.current = win.requestIdleCallback(execute, { timeout: 4000 });
      } else {
        idleKindRef.current = 'timeout';
        idleHandleRef.current = window.setTimeout(execute, 1500);
      }
    },
    [cancelPending],
  );

  useEffect(() => {
    if (!ready || typeof window === 'undefined') return undefined;
    let mounted = true;
    const alive = () => mounted;

    triggerCheck(alive);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerCheck(alive);
      }
    };
    const onConfigChanged = () => {
      cancelPending();
      setAutoSnapshotFailed(false);
      triggerCheck(alive);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener(SNAPSHOT_CONFIG_CHANGED_EVENT, onConfigChanged);

    return () => {
      mounted = false;
      cancelPending();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener(SNAPSHOT_CONFIG_CHANGED_EVENT, onConfigChanged);
    };
  }, [ready, triggerCheck, cancelPending]);

  const retry = useCallback(async () => {
    const res = await runDailyAutoSnapshotIfDue();
    setAutoSnapshotFailed(res.skippedReason === 'error');
    return res;
  }, []);

  const dismissError = useCallback(() => {
    setAutoSnapshotFailed(false);
  }, []);

  return { autoSnapshotFailed, retry, dismissError };
}
