import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

/**
 * 将部分模型输出的 \[...\] 与 \(...\) 数学定界符统一转换为 remark-math 识别的 $$...$$ 与 $...$。
 * 会跳过围栏代码块（```...```）和行内代码（`...`），避免误改代码内容。
 */
export function normalizeMathDelimiters(markdown: string): string {
  if (!markdown) return '';

  // 先拆分围栏代码块，避免改动代码里的转义字符
  const segments = markdown.split(/(```[\s\S]*?```)/g);
  return segments
    .map((segment) => {
      if (segment.startsWith('```')) return segment;
      // 再保护行内代码
      const inlineParts = segment.split(/(`[^`\n]*`)/g);
      return inlineParts
        .map((part) => {
          if (part.startsWith('`') && part.endsWith('`')) return part;
          return part
            .replace(/\\\[([\s\S]*?)\\\]/g, (_match, expr: string) => `\n$$\n${expr.trim()}\n$$\n`)
            .replace(/\\\(([\s\S]*?)\\\)/g, (_match, expr: string) => `$${expr.trim()}$`)
            .replace(/\$\$([\s\S]*?)\$\$/g, (_match, expr: string) => `\n$$\n${expr.trim()}\n$$\n`);
        })
        .join('');
    })
    .join('');
}

/**
 * 安全的链接协议过滤：仅允许 https / http / mailto，阻止 javascript: 等不安全协议。
 */
export function safeUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (/^(https?:|mailto:|#)/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

interface SafeMathMarkdownProps {
  content: string;
  className?: string;
}

/**
 * 安全数学公式 Markdown 渲染器：
 * - 支持 GFM 表格/列表/引用与 LaTeX 数学公式（remark-math + rehype-katex）
 * - 绝不挂载 rehype-raw，并启用 skipHtml={true}，完全过滤/禁用 AI 返回中的不安全原始 HTML
 */
export function SafeMathMarkdown({ content, className = '' }: SafeMathMarkdownProps) {
  const normalized = normalizeMathDelimiters(content);
  return (
    <div className={`math-prose min-w-0 max-w-full box-border ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { strict: false, throwOnError: false }]]}
        skipHtml={true}
        urlTransform={safeUrlTransform}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--accent-primary)] underline decoration-[var(--accent-primary)]/40 underline-offset-2 hover:text-[var(--accent-hover)]"
            >
              {children}
            </a>
          ),
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}
