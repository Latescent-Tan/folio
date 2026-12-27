import type { ReactNode } from 'react';
import { FolioLogo } from './FolioLogo';

interface PageHeroProps {
  logoIdPrefix: string;
  prefix: string;
  highlight: string;
  suffix?: string;
  subtitle: string;
  actions?: ReactNode;
  className?: string;
}

const CJK_OR_PUNCT_END = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\s—–]$/;
const CJK_OR_PUNCT_START = /^[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\s.,!?;:！？，。；：—–]/;

function needsSpaceBetween(left: string, right: string): boolean {
  if (!left || !right) return false;
  if (CJK_OR_PUNCT_END.test(left)) return false;
  if (CJK_OR_PUNCT_START.test(right)) return false;
  return true;
}

/**
 * 全站 6 个一级页面统一的 Gemini 风格居中 Hero 标语头：
 * - 居中 Folio 立体彩色图标（独立 idPrefix 防 SVG defs 冲突）
 * - 居中大号粗体主标语（关键词带克制的蓝紫粉微渐变）
 * - 居中 1-2 行柔和副标题与可选居中操作胶囊
 */
export function PageHero({
  logoIdPrefix,
  prefix,
  highlight,
  suffix,
  subtitle,
  actions,
  className = '',
}: PageHeroProps) {
  const spaceBeforeHighlight = needsSpaceBetween(prefix, highlight);
  const spaceBeforeSuffix = suffix ? needsSpaceBetween(highlight, suffix) : false;

  return (
    <section
      className={`folio-hero flex flex-col items-center px-2 pb-2 pt-2 text-center sm:pt-5 ${className}`}
    >
      <FolioLogo variant="full" idPrefix={logoIdPrefix} className="mb-3 h-12 w-12 shrink-0" />
      <h1 className="max-w-xl break-words text-2xl font-semibold leading-snug tracking-tight text-[var(--text-primary)] sm:text-[32px] sm:leading-tight">
        {prefix}
        {spaceBeforeHighlight ? ' ' : ''}
        <span className="ai-sparkle-text">{highlight}</span>
        {suffix ? `${spaceBeforeSuffix ? ' ' : ''}${suffix}` : null}
      </h1>
      <p className="mt-2 max-w-lg break-words text-sm leading-relaxed text-[var(--text-secondary)]">
        {subtitle}
      </p>
      {actions ? (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {actions}
        </div>
      ) : null}
    </section>
  );
}
