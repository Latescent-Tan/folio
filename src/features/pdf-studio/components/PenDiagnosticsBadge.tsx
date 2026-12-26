import { useState } from 'react';
import { Activity, Check, ChevronDown, ChevronUp, Copy } from 'lucide-react';
import {
  detectWebViewSummary,
  formatDiagnosticsReport,
  type PenDiagnosticSnapshot,
} from '../services/penDiagnostics';

interface PenDiagnosticsBadgeProps {
  snapshot: PenDiagnosticSnapshot;
}

export function PenDiagnosticsBadge({ snapshot }: PenDiagnosticsBadgeProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [copied, setCopied] = useState(false);
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const kernel = detectWebViewSummary(ua);

  const handleCopy = async () => {
    const report = formatDiagnosticsReport(snapshot);
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = report;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
    }
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="pointer-events-auto fixed bottom-20 right-3 z-30 w-56 rounded-2xl border border-[var(--accent-primary)]/30 bg-[#1E1F20]/88 p-2.5 text-[10px] leading-snug text-white shadow-lg backdrop-blur-xs md:bottom-4">
      <div className="flex items-center justify-between gap-1">
        <span className="inline-flex items-center gap-1 font-semibold text-[#A7F3D0]">
          <Activity className="h-3 w-3" />
          Beta 笔迹诊断
        </span>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="rounded p-0.5 text-white/75 hover:bg-[var(--surface-hover)]/10"
          aria-label={collapsed ? '展开诊断浮标' : '折叠诊断浮标'}
        >
          {collapsed ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
      </div>

      {!collapsed && (
        <div className="mt-1.5 space-y-1 font-mono text-[10px] text-white/90">
          <div className="flex justify-between">
            <span className="text-white/65">pointerType:</span>
            <span className="font-semibold text-[#FDE68A]">{snapshot.pointerType}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-white/65">pressure:</span>
            <span>
              {snapshot.pressure.toFixed(3)}{' '}
              <em className="not-italic text-white/50">
                ({snapshot.pressureSource === 'hardware' ? 'HW' : 'SIM'})
              </em>
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-white/65">tilt X/Y:</span>
            <span>
              {snapshot.tiltX}° / {snapshot.tiltY}°
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-white/65">rate:</span>
            <span>{snapshot.samplingHz} Hz</span>
          </div>
          <div className="flex justify-between">
            <span className="text-white/65">stylusKey:</span>
            <span className="text-[#93C5FD]">{snapshot.lastStylusKeyCode}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-white/65">palmDrop:</span>
            <span>{snapshot.palmRejectedCount}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-white/65">coalesced:</span>
            <span>
              {snapshot.coalescedCount} pts (峰 {snapshot.maxCoalescedCount})
            </span>
          </div>
          <div className="truncate text-white/70" title={ua}>
            UA: {kernel}
          </div>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="mt-1 inline-flex w-full items-center justify-center gap-1 rounded-lg bg-[var(--accent-primary)] px-2 py-1 font-sans text-[10px] font-medium text-[var(--accent-on-primary)] hover:bg-[#3A8470]"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copied ? '已复制诊断信息' : '一键复制诊断信息'}
          </button>
        </div>
      )}
    </div>
  );
}
