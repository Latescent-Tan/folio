import { Component, type ErrorInfo, type ReactNode } from 'react';
import { translate } from '../i18n';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
  stack?: string;
}

/**
 * 顶层异常兜底：老旧 WebView 或意外运行错误时立即撤掉开屏层并显示高对比中文诊断卡。
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    (window as { __hideFolioSplash?: (immediate?: boolean) => void }).__hideFolioSplash?.(true);
    return {
      hasError: true,
      message: error?.message || '页面遇到未知运行异常',
      stack: error?.stack,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    (window as { __hideFolioSplash?: (immediate?: boolean) => void }).__hideFolioSplash?.(true);
    console.error('[AppErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown';
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-base)] p-4 text-[var(--text-primary)]">
        <div className="m3-modal-enter w-full max-w-md rounded-3xl bg-[var(--surface-container)] p-6 shadow-xl">
          <h1 className="text-base font-semibold text-[var(--sem-danger-fg)]">
            {translate('error.boundaryTitle')}
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            {translate('error.boundaryDesc')}
          </p>
          <div className="mt-3 break-words rounded-2xl bg-[var(--surface-base)] p-3 font-mono text-[11px] text-[var(--text-primary)]">
            {this.state.message}
          </div>
          <p className="mt-2 break-all text-[10px] text-[var(--text-tertiary)]">UA：{ua}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 w-full rounded-full bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-medium text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)] active:scale-[0.97]"
          >
            {translate('common.reload')}
          </button>
        </div>
      </div>
    );
  }
}
