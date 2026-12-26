import { describe, expect, it } from 'vitest';
import { computeLayoutMode } from '../useViewportLayout';
import { applyNativeInsetsToDocument } from '../../platform/windowInsets';

describe('平板横竖屏三档布局判定', () => {
  it('准确区分手机竖屏、平板竖屏与横屏宽屏', () => {
    expect(computeLayoutMode(390, 844)).toBe('phone');
    expect(computeLayoutMode(412, 915)).toBe('phone');
    expect(computeLayoutMode(640, 960)).toBe('tablet-portrait');
    expect(computeLayoutMode(768, 1024)).toBe('tablet-portrait');
    expect(computeLayoutMode(800, 1280)).toBe('tablet-portrait');
    expect(computeLayoutMode(1024, 1024)).toBe('tablet-portrait');
    expect(computeLayoutMode(1280, 800)).toBe('landscape-wide');
    expect(computeLayoutMode(960, 600)).toBe('landscape-wide');
    expect(computeLayoutMode(1440, 900)).toBe('landscape-wide');
    expect(computeLayoutMode(844, 390)).toBe('phone');
  });
});

describe('原生 WindowInsets 安全区变量注入', () => {
  function createMockDoc() {
    const vars: Record<string, string> = {};
    const dataset: Record<string, string> = {};
    const doc = {
      documentElement: {
        style: {
          setProperty(k: string, v: string) {
            vars[k] = v;
          },
        },
        dataset,
      },
    } as unknown as Document;
    return { doc, vars, dataset };
  }

  it('手势导航模式下注入 16px 底边并标记 data-nav-mode="gesture"', () => {
    const { doc, vars, dataset } = createMockDoc();
    applyNativeInsetsToDocument(
      { top: 28, bottom: 16, left: 0, right: 0, imeBottom: 0, navMode: 'gesture' },
      doc,
    );
    expect(vars['--native-safe-top']).toBe('28px');
    expect(vars['--native-safe-bottom']).toBe('16px');
    expect(vars['--native-safe-left']).toBe('0px');
    expect(vars['--native-safe-right']).toBe('0px');
    expect(vars['--native-ime-bottom']).toBe('0px');
    expect(dataset.navMode).toBe('gesture');
  });

  it('三按键模式或底/侧安全区 >= 36px 自动判定为 buttons', () => {
    const { doc, vars, dataset } = createMockDoc();
    applyNativeInsetsToDocument(
      { top: 24, bottom: 48, left: 0, right: 48, imeBottom: 260, navMode: 'buttons' },
      doc,
    );
    expect(vars['--native-safe-bottom']).toBe('48px');
    expect(vars['--native-safe-right']).toBe('48px');
    expect(vars['--native-ime-bottom']).toBe('260px');
    expect(dataset.navMode).toBe('buttons');

    const { doc: doc2, dataset: ds2 } = createMockDoc();
    applyNativeInsetsToDocument({ top: 0, bottom: 42, left: 0, right: 0 }, doc2);
    expect(ds2.navMode).toBe('buttons');
  });

  it('负数或非数字值安全归零', () => {
    const { doc, vars } = createMockDoc();
    applyNativeInsetsToDocument(
      { top: -10, bottom: Number.NaN, left: 12.6, right: 0, navMode: 'gesture' },
      doc,
    );
    expect(vars['--native-safe-top']).toBe('0px');
    expect(vars['--native-safe-bottom']).toBe('0px');
    expect(vars['--native-safe-left']).toBe('13px');
  });
});
