/**
 * 文档批注中心键盘快捷键纯逻辑：
 * - 严格隔离 <input>/<textarea>/<select>/[contenteditable] 及 IME 输入法组合态
 * - 兼容 macOS (⌘ / ⇧) 与 Windows / Linux (Ctrl / Shift) 展示与匹配
 */

export type PdfShortcutAction =
  | 'tool_lasso'
  | 'tool_pen'
  | 'tool_highlighter'
  | 'tool_eraser'
  | 'tool_shape'
  | 'tool_text'
  | 'hand_pan_hold'
  | 'undo'
  | 'redo'
  | 'zoom_in'
  | 'zoom_out'
  | 'zoom_fit'
  | 'size_decrease'
  | 'size_increase'
  | 'prev_page'
  | 'next_page'
  | 'toggle_help'
  | 'close_help'
  | 'exit_edit'
  | 'prevent_save';

export interface KeyboardEventLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export interface EditableCheckOptions {
  fallbackActiveElement?: EventTarget | null;
}

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]';

export function isMacPlatform(platformOrUa?: string): boolean {
  if (typeof platformOrUa === 'string') {
    return /mac|iphone|ipad|ipod/i.test(platformOrUa);
  }
  if (typeof navigator === 'undefined') return false;
  const candidate = navigator.platform || navigator.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(candidate);
}

export function getModKeyLabel(isMac: boolean): string {
  return isMac ? '⌘' : 'Ctrl';
}

export function formatShortcutCombo(parts: string[], isMac: boolean): string {
  const ordered = isMac
    ? [
        ...parts.filter((p) => p === 'Shift'),
        ...parts.filter((p) => p === 'Mod'),
        ...parts.filter((p) => p !== 'Shift' && p !== 'Mod'),
      ]
    : parts;
  const mapped = ordered.map((part) => {
    if (part === 'Mod') return getModKeyLabel(isMac);
    if (part === 'Shift') return isMac ? '⇧' : 'Shift';
    return part;
  });
  if (isMac) {
    const hasLongToken = mapped.some(
      (token) => token.length > 1 && token !== '⌘' && token !== '⇧',
    );
    return hasLongToken ? mapped.join(' + ') : mapped.join('');
  }
  return mapped.join('+');
}

function isElementEditable(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  const candidate = el as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  if (typeof candidate.tagName === 'string') {
    const tag = candidate.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
  }
  if (candidate.isContentEditable === true) {
    return true;
  }
  if (typeof candidate.getAttribute === 'function') {
    const ce = candidate.getAttribute('contenteditable');
    if (ce === 'true' || ce === '') return true;
    if (candidate.getAttribute('role') === 'textbox') return true;
  }
  if (typeof candidate.closest === 'function') {
    try {
      if (candidate.closest(EDITABLE_SELECTOR) !== null) return true;
    } catch {
      // 忽略异常选择器实现
    }
  }
  return false;
}

export function isEditableEventTarget(
  target: EventTarget | null,
  options?: EditableCheckOptions,
): boolean {
  if (isElementEditable(target)) return true;
  const fallback =
    options?.fallbackActiveElement !== undefined
      ? options.fallbackActiveElement
      : typeof document !== 'undefined'
        ? document.activeElement
        : null;
  if (
    target === null ||
    isElementEditable(fallback) ||
    (typeof document !== 'undefined' && target === document) ||
    (typeof window !== 'undefined' && target === window)
  ) {
    return isElementEditable(fallback);
  }
  return false;
}

export function resolvePdfShortcutAction(
  e: KeyboardEventLike,
  opts: {
    isEditable: boolean;
    helpOpen: boolean;
    otherModalOpen?: boolean;
    hasSelection?: boolean;
  },
): { action: PdfShortcutAction; preventDefault: boolean } | null {
  if (e.isComposing || e.keyCode === 229) return null;

  const mod = Boolean(e.ctrlKey || e.metaKey);
  const alt = Boolean(e.altKey);
  const shift = Boolean(e.shiftKey);
  const repeat = Boolean(e.repeat);
  const key = e.key;
  const keyLower = key.toLowerCase();
  const code = e.code ?? '';

  if (opts.helpOpen) {
    if (repeat) return null;
    if (
      key === 'Escape' ||
      (!mod && !alt && key === 'F1') ||
      (!mod && !alt && (key === '?' || (shift && key === '/')))
    ) {
      return { action: 'close_help', preventDefault: true };
    }
    return null;
  }

  if (opts.otherModalOpen) {
    return null;
  }

  if (opts.isEditable) {
    // 编辑态仅放行 Escape 退出当前编辑，其余全部禁用并保留原生 Ctrl/Cmd+Z/Y/A/C/V
    if (!mod && !alt && !repeat && key === 'Escape') {
      return { action: 'exit_edit', preventDefault: false };
    }
    return null;
  }

  if (!mod && !alt && !repeat && key === 'F1') {
    return { action: 'toggle_help', preventDefault: true };
  }
  if (!mod && !alt && !repeat && (key === '?' || (shift && key === '/'))) {
    return { action: 'toggle_help', preventDefault: true };
  }

  if (mod && !alt) {
    if (keyLower === 'z' && !shift) {
      return { action: 'undo', preventDefault: true };
    }
    if ((keyLower === 'z' && shift) || (keyLower === 'y' && !shift)) {
      return { action: 'redo', preventDefault: true };
    }
    if (key === '=' || key === '+' || code === 'Equal' || code === 'NumpadAdd') {
      return { action: 'zoom_in', preventDefault: true };
    }
    if (key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract') {
      return { action: 'zoom_out', preventDefault: true };
    }
    if (key === '0' || code === 'Digit0' || code === 'Numpad0') {
      return { action: 'zoom_fit', preventDefault: true };
    }
    if (keyLower === 's' && !shift) {
      return { action: 'prevent_save', preventDefault: true };
    }
    return null;
  }

  if (!mod && !alt) {
    if (code === 'Space' || key === ' ') {
      return { action: 'hand_pan_hold', preventDefault: true };
    }
    if (!shift) {
      if (!repeat) {
        if (keyLower === 'v') return { action: 'tool_lasso', preventDefault: false };
        if (keyLower === 'p') return { action: 'tool_pen', preventDefault: false };
        if (keyLower === 'h') return { action: 'tool_highlighter', preventDefault: false };
        if (keyLower === 'e') return { action: 'tool_eraser', preventDefault: false };
        if (keyLower === 's') return { action: 'tool_shape', preventDefault: false };
        if (keyLower === 't') return { action: 'tool_text', preventDefault: false };
      }
      if (key === '[' || code === 'BracketLeft') {
        return { action: 'size_decrease', preventDefault: true };
      }
      if (key === ']' || code === 'BracketRight') {
        return { action: 'size_increase', preventDefault: true };
      }
      if (key === 'PageUp') {
        return { action: 'prev_page', preventDefault: true };
      }
      if (key === 'PageDown') {
        return { action: 'next_page', preventDefault: true };
      }
      if (!opts.hasSelection) {
        if (key === 'ArrowLeft') {
          return { action: 'prev_page', preventDefault: true };
        }
        if (key === 'ArrowRight') {
          return { action: 'next_page', preventDefault: true };
        }
      }
    }
  }

  return null;
}
