import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { db } from '../db/database';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type AppLocale } from './types';
import { zhCN, type TranslationKey } from './locales/zhCN';
import { zhTW } from './locales/zhTW';
import { en } from './locales/en';
import { fr } from './locales/fr';
import { ru } from './locales/ru';

export type { AppLocale, TranslationKey };
export { SUPPORTED_LOCALES, DEFAULT_LOCALE };

export const LOCALE_STORAGE_KEY = 'folio_locale';
export const AI_FOLLOW_LANG_STORAGE_KEY = 'folio_ai_follow_lang';
const LEGACY_LOCALE_STORAGE_KEY = 'studyworkbench_locale';
const LEGACY_AI_FOLLOW_LANG_STORAGE_KEY = 'studyworkbench_ai_follow_lang';

export const LOCALE_DICTIONARIES: Record<AppLocale, Record<TranslationKey, string>> = {
  'zh-CN': zhCN,
  'zh-TW': zhTW,
  en,
  fr,
  ru,
};

const VALID_LOCALES = new Set<AppLocale>(SUPPORTED_LOCALES.map((l) => l.code));

let runtimeLocale: AppLocale = readInitialLocale();
let runtimeAiFollow = readInitialAiFollow();

export function isValidLocale(value: unknown): value is AppLocale {
  return typeof value === 'string' && VALID_LOCALES.has(value as AppLocale);
}

function readInitialLocale(): AppLocale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE;
  try {
    const saved =
      window.localStorage.getItem(LOCALE_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_LOCALE_STORAGE_KEY);
    if (isValidLocale(saved)) return saved;
  } catch {
    // 忽略无痕模式或受限环境异常
  }
  return DEFAULT_LOCALE;
}

function readInitialAiFollow(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const saved =
      window.localStorage.getItem(AI_FOLLOW_LANG_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_AI_FOLLOW_LANG_STORAGE_KEY);
    if (saved === 'false') return false;
    if (saved === 'true') return true;
  } catch {
    // 忽略异常
  }
  return true;
}

export function getCurrentLocale(): AppLocale {
  return runtimeLocale;
}

export function getAiFollowLanguage(): boolean {
  return runtimeAiFollow;
}

export function setRuntimeLocale(locale: AppLocale): void {
  runtimeLocale = locale;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

export function formatLocaleDate(
  timestamp: number,
  locale: AppLocale = runtimeLocale,
): string {
  try {
    return new Date(timestamp).toLocaleString(locale);
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

export function translate(
  key: TranslationKey,
  vars?: Record<string, string | number>,
  locale: AppLocale = runtimeLocale,
): string {
  const dict = LOCALE_DICTIONARIES[locale] ?? zhCN;
  let text = dict[key] ?? zhCN[key] ?? String(key);
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
  }
  return text;
}

/**
 * 供全部 AI System Prompt 调用：开启「AI 回答跟随当前界面语言」时要求模型用对应语言作答。
 */
export function buildAiLanguageInstruction(
  locale: AppLocale = runtimeLocale,
  follow: boolean = runtimeAiFollow,
): string {
  if (!follow) return '';
  const opt = SUPPORTED_LOCALES.find((l) => l.code === locale) ?? SUPPORTED_LOCALES[0];
  return `\n输出语言要求：请全程使用「${opt.aiLanguageName}」进行清晰自然的解答与整理（数学符号、代码与专用 JSON 键名保持原样）。`;
}

interface I18nContextValue {
  locale: AppLocale;
  aiFollowLanguage: boolean;
  setLocale: (next: AppLocale) => void;
  setAiFollowLanguage: (next: boolean) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  aiFollowLanguage: true,
  setLocale: () => {},
  setAiFollowLanguage: () => {},
  t: (key, vars) => translate(key, vars, DEFAULT_LOCALE),
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<AppLocale>(() => readInitialLocale());
  const [aiFollowLanguage, setAiFollowState] = useState<boolean>(() => readInitialAiFollow());

  useEffect(() => {
    runtimeLocale = locale;
    runtimeAiFollow = aiFollowLanguage;
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale, aiFollowLanguage]);

  // 异步从 IndexedDB 核对持久化值（若 localStorage 被清则自动恢复）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [locRow, followRow] = await Promise.all([
          db.appSettings.get('appLocale'),
          db.appSettings.get('aiFollowUiLanguage'),
        ]);
        if (cancelled) return;
        if (isValidLocale(locRow?.value)) {
          setLocaleState(locRow.value);
          try {
            window.localStorage.setItem(LOCALE_STORAGE_KEY, locRow.value);
          } catch {
            // 忽略
          }
        }
        if (typeof followRow?.value === 'boolean') {
          setAiFollowState(followRow.value);
          try {
            window.localStorage.setItem(AI_FOLLOW_LANG_STORAGE_KEY, String(followRow.value));
          } catch {
            // 忽略
          }
        }
      } catch {
        // 测试或无 DB 环境跳过
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const setLocale = useCallback((next: AppLocale) => {
    runtimeLocale = next;
    setLocaleState(next);
    if (typeof document !== 'undefined') {
      document.documentElement.lang = next;
    }
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // 忽略
    }
    void db.appSettings.put({ key: 'appLocale', value: next }).catch(() => {});
  }, []);

  const setAiFollowLanguage = useCallback((next: boolean) => {
    runtimeAiFollow = next;
    setAiFollowState(next);
    try {
      window.localStorage.setItem(AI_FOLLOW_LANG_STORAGE_KEY, String(next));
    } catch {
      // 忽略
    }
    void db.appSettings.put({ key: 'aiFollowUiLanguage', value: next }).catch(() => {});
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) =>
      translate(key, vars, locale),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, aiFollowLanguage, setLocale, setAiFollowLanguage, t }),
    [locale, aiFollowLanguage, setLocale, setAiFollowLanguage, t],
  );

  return createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
