import { useEffect, useRef } from 'react';
import {
  isEditableEventTarget,
  resolvePdfShortcutAction,
  type PdfShortcutAction,
} from '../engine/shortcuts';

interface UsePdfStudioShortcutsParams {
  enabled: boolean;
  helpOpen: boolean;
  otherModalOpen?: boolean;
  hasSelection?: boolean;
  onAction: (action: PdfShortcutAction) => void;
  onSpacePanChange: (active: boolean) => void;
}

/**
 * 全局文档批注键盘快捷键监听：
 * - 通过 ref 保持最新回调，避免频繁解绑/重绑 window 事件监听器
 * - 失焦/切后台时自动释放 Space 抓手临时态，防止卡死
 */
export function usePdfStudioShortcuts(params: UsePdfStudioShortcutsParams): void {
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const spaceActiveRef = useRef(false);

  useEffect(() => {
    if (!params.enabled) {
      if (spaceActiveRef.current) {
        spaceActiveRef.current = false;
        paramsRef.current.onSpacePanChange(false);
      }
      return undefined;
    }

    const releaseSpacePan = () => {
      if (!spaceActiveRef.current) return;
      spaceActiveRef.current = false;
      paramsRef.current.onSpacePanChange(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const current = paramsRef.current;
      const isEditable = isEditableEventTarget(e.target);
      const hasDomModal =
        !current.helpOpen &&
        typeof document !== 'undefined' &&
        document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
      const match = resolvePdfShortcutAction(e, {
        isEditable,
        helpOpen: current.helpOpen,
        otherModalOpen: Boolean(current.otherModalOpen || hasDomModal),
        hasSelection: Boolean(current.hasSelection),
      });
      if (!match) return;

      if (match.action === 'hand_pan_hold') {
        e.preventDefault();
        if (!e.repeat && !spaceActiveRef.current) {
          spaceActiveRef.current = true;
          current.onSpacePanChange(true);
        }
        return;
      }

      if (match.action === 'exit_edit') {
        const active =
          typeof document !== 'undefined' ? document.activeElement : null;
        if (active && typeof (active as HTMLElement).blur === 'function') {
          (active as HTMLElement).blur();
        }
        current.onAction('exit_edit');
        return;
      }

      if (match.preventDefault) {
        e.preventDefault();
      }
      current.onAction(match.action);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        releaseSpacePan();
      }
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        releaseSpacePan();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseSpacePan);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseSpacePan);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      releaseSpacePan();
    };
  }, [params.enabled]);
}
