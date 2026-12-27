import { isIOSWeb } from './pwa';

// Safari resizes the visual viewport when the keyboard opens, but not necessarily
// the layout viewport. Leave pinch zoom and the document coordinate space alone.
export function initIOSViewport() {
  if (!isIOSWeb()) return;
  const root = document.documentElement;
  root.dataset.ios = 'true';
  const viewport = window.visualViewport;
  if (!viewport) return;
  let frame = 0;
  let lastField: Element | null = null;
  let lastHeight = 0;
  const sync = () => {
    frame = 0;
    if (Math.abs(viewport.scale - 1) > 0.01) return;
    const field = document.activeElement;
    const keyboard = field?.matches('input, textarea, [contenteditable="true"]') &&
      window.innerHeight - viewport.height > 100;
    const height = Math.round(viewport.height);
    root.dataset.keyboard = keyboard ? 'open' : 'closed';
    root.style.setProperty('--ios-height', height + 'px');
    root.style.setProperty('--ios-offset', keyboard ? Math.round(viewport.offsetTop) + 'px' : '0px');
    // Safari may have scrolled the page before the inner panel resized. Reveal
    // the input once per keyboard resize/focus, without fighting manual scroll.
    if (keyboard && field && (field !== lastField || height !== lastHeight)) {
      const rect = field.getBoundingClientRect();
      if (rect.bottom > viewport.offsetTop + height || rect.top < viewport.offsetTop) {
        field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    lastField = keyboard ? field : null;
    lastHeight = height;
  };
  const schedule = () => {
    if (!frame) frame = window.requestAnimationFrame(sync);
  };
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  document.addEventListener('focusin', schedule);
  document.addEventListener('focusout', schedule);
  window.addEventListener('pageshow', schedule);
  sync();
}
