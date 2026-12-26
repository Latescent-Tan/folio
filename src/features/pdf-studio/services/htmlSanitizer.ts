import DOMPurify from 'dompurify';

const FORBIDDEN_TAGS = [
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'form',
  'meta',
  'base',
  'link',
];

function isDangerousUrl(value: string): boolean {
  const trimmed = value.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  return (
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('vbscript:') ||
    trimmed.startsWith('data:text/html') ||
    trimmed.startsWith('data:image/svg+xml')
  );
}

/**
 * 安全过滤外部 Word / PPT / EPUB / 旧版办公文件生成的 HTML 字符串，防范 XSS 注入。
 * 允许常见排版标签与安全的 data:image/*、blob:、http(s): 图片来源。
 */
export function sanitizeDocumentHtml(dirtyHtml: string): string {
  if (!dirtyHtml) return '';
  if (typeof window === 'undefined') {
    // 兼容无 DOM 的 Node 测试环境做基础安全剥离
    return dirtyHtml
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
      .replace(/<(iframe|object|embed|applet|meta|base|link)[^>]*\/?>/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(href|src|xlink:href)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1=""');
  }

  return DOMPurify.sanitize(dirtyHtml, {
    FORBID_TAGS: FORBIDDEN_TAGS,
    FORBID_ATTR: [
      'onerror',
      'onload',
      'onclick',
      'onmouseover',
      'onfocus',
      'onblur',
      'onanimationstart',
      'ontoggle',
      'srcdoc',
    ],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|blob):|data:image\/(?:png|jpe?g|gif|webp|bmp);|#)/i,
  });
}

/**
 * 原地净化已经挂载/渲染好的 DOM 子树（如 docx-preview / pptx-preview 的输出容器），
 * 移除危险标签、事件属性与 javascript: 等危险链接，同时保留安全的版式 <style> 与图片。
 */
export function sanitizeDomElement(root: HTMLElement): void {
  const dangerousSelector = FORBIDDEN_TAGS.join(',');
  root.querySelectorAll(dangerousSelector).forEach((el) => el.remove());

  const all = root.querySelectorAll('*');
  all.forEach((el) => {
    const attrs = Array.from(el.attributes);
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc') {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'href' || name === 'src' || name === 'xlink:href') {
        if (isDangerousUrl(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
      if (name === 'style' && /expression\s*\(|javascript:|url\s*\(\s*['"]?\s*javascript:/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  });
}

/**
 * 将文本安全转义为 HTML 字符串，避免 TXT/表格单元格内容被解析为标签
 */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
