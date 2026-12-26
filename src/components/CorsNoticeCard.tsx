import { Globe, Info, ShieldCheck } from 'lucide-react';

interface CorsNoticeCardProps {
  providerName?: string;
  detailText?: string;
  onDismiss?: () => void;
}

export function CorsNoticeCard({
  providerName,
  detailText,
  onDismiss,
}: CorsNoticeCardProps) {
  return (
    <div className="rounded-2xl border border-[var(--accent-primary)]/25 bg-[var(--accent-container)]/45 p-4 text-sm text-[var(--text-primary)]">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-container)] text-[var(--accent-primary)]">
            <Globe className="h-4 w-4" />
          </div>
          <div>
            <h4 className="font-semibold text-[var(--accent-on-container)]">
              浏览器拦截了网页直连（跨域 CORS 说明）
            </h4>
            <p className="mt-1 leading-relaxed text-[#35544B]">
              {providerName
                ? `刚才直连「${providerName}」时被浏览器安全规则拦住了。`
                : '当纯网页直接请求部分 AI 官网或查余额接口时，可能会被浏览器安全规则拦住。'}
              这通常<strong>不是你的 API Key 填错了</strong>，而是对方服务器暂未开放网页端直接访问权限。
            </p>
          </div>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="shrink-0 rounded-lg px-2 py-1 text-xs text-[#35544B] hover:bg-[var(--accent-container)]"
          >
            知道了
          </button>
        )}
      </div>

      {detailText && (
        <p className="mt-2.5 rounded-lg bg-[var(--surface-container)]/80 px-3 py-1.5 font-mono text-xs text-[var(--text-secondary)] ring-1 ring-[#D7E6E0]">
          诊断摘要：{detailText}
        </p>
      )}

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <div className="flex items-start gap-2 rounded-xl bg-[var(--surface-container)]/90 p-3 text-xs leading-relaxed text-[var(--text-primary)] ring-1 ring-[#E2ECE8]">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <div>
            <div className="font-medium text-[var(--text-primary)]">当前 V1 怎么处理</div>
            <p className="mt-0.5 text-[var(--text-secondary)]">
              可先换用开放网页直连的渠道（如 OpenRouter 或兼容代理端点）；不支持主动查余额时可切换到「本地估算记账」。
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2 rounded-xl bg-[var(--surface-container)]/90 p-3 text-xs leading-relaxed text-[var(--text-primary)] ring-1 ring-[#E2ECE8]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <div>
            <div className="font-medium text-[var(--text-primary)]">后续无痛解决（已预留通道）</div>
            <p className="mt-0.5 text-[var(--text-secondary)]">
              ① 网页端可选轻量无状态代理（Key 仅内存透传，不落库不记日志）；② 后续打包安卓 APK / Windows EXE 后原生直连，彻底告别 CORS。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
