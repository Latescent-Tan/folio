import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  LOCALE_DICTIONARIES,
  SUPPORTED_LOCALES,
  buildAiLanguageInstruction,
  translate,
  type AppLocale,
} from '../index';
import {
  APP_BUILD_INFO,
  CORE_OPEN_SOURCE_LICENSES,
  mapSdkToAndroidVersion,
} from '../../config/appInfo';
import {
  APP_AUTHOR_META,
  getAuthorAffiliation,
  getAuthorName,
  getGithubProfileUrl,
  getGithubRepoUrl,
} from '../../config/appMeta';

describe('五国语言国际化词典完整性与合规性', () => {
  const baseKeys = Object.keys(LOCALE_DICTIONARIES['zh-CN']).sort();

  it('zh-CN / zh-TW / en / fr / ru 五套词典 Key 100% 对齐且无空值', () => {
    expect(SUPPORTED_LOCALES.map((l) => l.code)).toEqual([
      'zh-CN',
      'zh-TW',
      'en',
      'fr',
      'ru',
    ]);
    for (const loc of SUPPORTED_LOCALES.map((l) => l.code) as AppLocale[]) {
      const dict = LOCALE_DICTIONARIES[loc];
      const keys = Object.keys(dict).sort();
      expect(keys).toEqual(baseKeys);
      for (const k of keys) {
        const val = dict[k as keyof typeof dict];
        expect(typeof val).toBe('string');
        expect(val.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('底部 6 格短标签保持极简单词/短词，五语均不含禁用四字词及拼音', () => {
    // 使用拆分拼接避免测试源码本身出现敏感字面量
    const forbiddenWord = ['灵', '光', '一', '闪'].join('');
    const forbiddenPinyin = ['ling', 'guang', 'yi', 'shan'].join('');

    for (const loc of SUPPORTED_LOCALES.map((l) => l.code) as AppLocale[]) {
      const dict = LOCALE_DICTIONARIES[loc];
      const serialized = JSON.stringify(dict).toLowerCase();
      expect(serialized).not.toContain(forbiddenWord);
      expect(serialized).not.toContain(forbiddenPinyin);

      const shortKeys = [
        'nav.snap.short',
        'nav.pdf.short',
        'nav.insights.short',
        'nav.voice.short',
        'nav.vault.short',
        'nav.more.short',
      ] as const;
      for (const sk of shortKeys) {
        expect(dict[sk].length).toBeLessThanOrEqual(10);
      }
    }
  });

  it('五套词典均不含 ColorOS 字样，且 6 页 Hero 标语键均非空对齐', () => {
    const heroKeys = [
      'snap.welcomePrefix',
      'snap.welcomeHighlight',
      'pdf.heroPrefix',
      'pdf.heroHighlight',
      'pdf.heroSubtitle',
      'insights.heroPrefix',
      'insights.heroHighlight',
      'insights.heroSubtitle',
      'voice.heroPrefix',
      'voice.heroHighlight',
      'voice.heroSubtitle',
      'vault.heroPrefix',
      'vault.heroHighlight',
      'vault.heroSubtitle',
      'more.heroPrefix',
      'more.heroHighlight',
      'more.heroSuffix',
    ] as const;
    for (const loc of SUPPORTED_LOCALES.map((l) => l.code) as AppLocale[]) {
      const dict = LOCALE_DICTIONARIES[loc];
      expect(JSON.stringify(dict).toLowerCase()).not.toContain('coloros');
      for (const hk of heroKeys) {
        expect(dict[hk].trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('AI 回答跟随当前界面语言开关正确生成提示词指令', () => {
    expect(buildAiLanguageInstruction('zh-CN', false)).toBe('');
    expect(buildAiLanguageInstruction('en', true)).toContain('English');
    expect(buildAiLanguageInstruction('fr', true)).toContain('French');
    expect(buildAiLanguageInstruction('ru', true)).toContain('Russian');
    expect(buildAiLanguageInstruction('zh-TW', true)).toContain('Traditional Chinese');
  });

  it('en / fr / ru 三套外语词典全量零汉字残留', () => {
    const foreignLocales: AppLocale[] = ['en', 'fr', 'ru'];
    const cjkRegex = /[\u4e00-\u9fff]/;
    for (const loc of foreignLocales) {
      const dict = LOCALE_DICTIONARIES[loc];
      for (const [k, val] of Object.entries(dict)) {
        expect(cjkRegex.test(val), `${loc}.${k} unexpectedly contains CJK: ${val}`).toBe(false);
      }
    }
  });

  it('插值占位符翻译正常', () => {
    expect(translate('more.apiConfigured', { n: 2 }, 'zh-CN')).toBe('已配置 2/4 个槽位');
    expect(translate('more.apiConfigured', { n: 3 }, 'en')).toBe('3/4 slots ready');
  });
});

describe('真实版本/系统要求注入与作者开源信息集中配置', () => {
  it('minSdkVersion 准确换算为 Android 系统版本且构建信息非空', () => {
    expect(mapSdkToAndroidVersion(21)).toBe('5.0');
    expect(mapSdkToAndroidVersion(23)).toBe('6.0');
    expect(mapSdkToAndroidVersion(24)).toBe('7.0');
    expect(mapSdkToAndroidVersion(26)).toBe('8.0');
    expect(mapSdkToAndroidVersion(29)).toBe('10');
    expect(APP_BUILD_INFO.versionName.length).toBeGreaterThan(0);
    expect(APP_BUILD_INFO.versionCode).toBeGreaterThanOrEqual(1);
    expect(APP_BUILD_INFO.androidMinSdk).toBeGreaterThanOrEqual(21);
  });

  it('五国语言品牌主名统一为 Folio 且副标题严格对齐', () => {
    expect(translate('app.name', undefined, 'zh-CN')).toBe('Folio');
    expect(translate('app.name', undefined, 'zh-TW')).toBe('Folio');
    expect(translate('app.name', undefined, 'en')).toBe('Folio');
    expect(translate('app.name', undefined, 'fr')).toBe('Folio');
    expect(translate('app.name', undefined, 'ru')).toBe('Folio');

    expect(translate('app.tagline', undefined, 'en')).toBe('Your quiet space to annotate and connect.');
    expect(translate('app.tagline', undefined, 'zh-CN')).toBe('静心批注，触类旁通。');
    expect(translate('app.tagline', undefined, 'zh-TW')).toBe('靜心批註，觸類旁通。');
    expect(translate('app.tagline', undefined, 'fr')).toBe('Votre espace calme pour annoter et relier.');
    expect(translate('app.tagline', undefined, 'ru')).toBe('Тихое пространство для заметок и идей.');
  });

  it('作者与开源信息集中配置：五语均保留 NJIT-MSE，已补全 Latescent-Tan 与 folio 链接', () => {
    expect(APP_AUTHOR_META.authorName).toBe('篆冷香迟（Latescent.Tan）');
    expect(APP_AUTHOR_META.affiliationZhCN).toContain('南京工程学院材料科学与工程学院');
    expect(APP_AUTHOR_META.githubId).toBe('Latescent-Tan');
    expect(APP_AUTHOR_META.githubRepo).toBe('folio');
    for (const loc of SUPPORTED_LOCALES.map((l) => l.code) as AppLocale[]) {
      expect(getAuthorAffiliation(loc)).toContain('NJIT-MSE');
    }

    // 边界空值时绝不生成无效外链
    expect(getGithubProfileUrl('')).toBeNull();
    expect(getGithubRepoUrl('', '')).toBeNull();
    expect(getGithubRepoUrl('Latescent-Tan', '')).toBeNull();
    expect(getGithubRepoUrl('', 'folio')).toBeNull();

    // 当前正式配置自动生成标准 GitHub 链接
    expect(getGithubProfileUrl(APP_AUTHOR_META.githubId)).toBe('https://github.com/Latescent-Tan');
    expect(getGithubRepoUrl(APP_AUTHOR_META.githubId, APP_AUTHOR_META.githubRepo)).toBe(
      'https://github.com/Latescent-Tan/folio',
    );
    expect(getGithubProfileUrl('@Latescent-Tan')).toBe('https://github.com/Latescent-Tan');

    // 外语界面作者署名零汉字，中文保留原署名
    const cjkRegex = /[\u4e00-\u9fff]/;
    for (const loc of ['en', 'fr', 'ru'] as AppLocale[]) {
      expect(cjkRegex.test(getAuthorName(loc))).toBe(false);
      expect(getAuthorName(loc)).toBe('Latescent.Tan');
    }
    expect(getAuthorName('zh-CN')).toBe(APP_AUTHOR_META.authorName);
    expect(getAuthorName('zh-TW')).toBe(APP_AUTHOR_META.authorName);

    // 核心开源许可清单包含 @p10node/office-engine
    expect(CORE_OPEN_SOURCE_LICENSES.some((item) => item.name === '@p10node/office-engine')).toBe(
      true,
    );
  });
});
