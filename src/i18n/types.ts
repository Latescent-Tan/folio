export type AppLocale = 'zh-CN' | 'zh-TW' | 'en' | 'fr' | 'ru';

export interface LocaleOption {
  code: AppLocale;
  nativeLabel: string;
  aiLanguageName: string;
}

export const SUPPORTED_LOCALES: LocaleOption[] = [
  { code: 'zh-CN', nativeLabel: '简体中文', aiLanguageName: 'Simplified Chinese (简体中文)' },
  { code: 'zh-TW', nativeLabel: '繁體中文', aiLanguageName: 'Traditional Chinese (繁體中文)' },
  { code: 'en', nativeLabel: 'English', aiLanguageName: 'English' },
  { code: 'fr', nativeLabel: 'Français', aiLanguageName: 'French (Français)' },
  { code: 'ru', nativeLabel: 'Русский', aiLanguageName: 'Russian (Русский)' },
];

export const DEFAULT_LOCALE: AppLocale = 'zh-CN';
