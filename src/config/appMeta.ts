import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import type { AppLocale } from '../i18n/types';

/**
 * 【作者与开源信息集中配置】
 * 以后想公开仓库或修改 GitHub ID，只需直接编辑下方 4 个字段，无需改动任何界面组件。
 */
export const APP_AUTHOR_META = {
  /** 第 1 行：作者署名 */
  authorName: '篆冷香迟（Latescent.Tan）',
  /** 第 2 行：就读院校与学院（简体中文原值，其它语言见下方 getAuthorAffiliation） */
  affiliationZhCN: '南京工程学院材料科学与工程学院（NJIT-MSE）',
  /** 第 3 行：GitHub ID（不带 @），已对齐 Latescent-Tan，自动显示 @Latescent-Tan 与可点击主页外链 */
  githubId: 'Latescent-Tan',
  /** 第 4 行：GitHub 仓库名（已对齐为 folio），自动直达仓库主页 */
  githubRepo: 'folio',
} as const;

export function getAuthorName(locale: AppLocale): string {
  return locale === 'zh-CN' || locale === 'zh-TW'
    ? APP_AUTHOR_META.authorName
    : 'Latescent.Tan';
}

export function getAuthorAffiliation(locale: AppLocale): string {
  switch (locale) {
    case 'zh-CN':
      return APP_AUTHOR_META.affiliationZhCN;
    case 'zh-TW':
      return '南京工程學院材料科學與工程學院（NJIT-MSE）';
    case 'en':
      return 'School of Materials Science and Engineering, Nanjing Institute of Technology (NJIT-MSE)';
    case 'fr':
      return "École des sciences et de l'ingénierie des matériaux, NJIT (NJIT-MSE)";
    case 'ru':
      return 'Институт материаловедения и инженерии Нанкинского технологического института (NJIT-MSE)';
  }
}

export function getGithubProfileUrl(githubId: string): string | null {
  const cleaned = githubId.trim().replace(/^@+/, '');
  if (!cleaned) return null;
  return `https://github.com/${encodeURIComponent(cleaned)}`;
}

export function getGithubRepoUrl(githubId: string, githubRepo: string): string | null {
  const cleanedId = githubId.trim().replace(/^@+/, '');
  const cleanedRepo = githubRepo.trim().replace(/^\/+|\/+$/g, '');
  if (!cleanedId || !cleanedRepo) return null;
  return `https://github.com/${encodeURIComponent(cleanedId)}/${encodeURIComponent(cleanedRepo)}`;
}

/**
 * 统一外链打开：安卓原生端调外部浏览器 / Custom Tabs，网页端新标签页打开。
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (!url) return;
  try {
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url });
      return;
    }
  } catch {
    // 原生调用异常时回退 window.open
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
