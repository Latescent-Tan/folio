import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.latescent.folio',
  appName: 'Folio',
  webDir: 'dist',
  android: {
    // 允许连接局域网 http:// 自建 NAS WebDAV（仍默认建议 HTTPS）
    allowMixedContent: true,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
