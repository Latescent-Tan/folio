export interface FolioNetRequestOptions {
  url: string;
  method?: 'GET' | 'HEAD' | 'PUT' | 'POST' | 'PROPFIND' | 'MKCOL';
  headers?: Record<string, string>;
  body?: ArrayBuffer | Uint8Array | string;
  timeoutMs?: number;
}

export interface FolioNetResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: ArrayBuffer;
}

export interface FolioDesktopAPI {
  isElectron: true;
  platform: string;
  openExternal: (url: string) => Promise<void>;
  netRequest: (options: FolioNetRequestOptions) => Promise<FolioNetResponse>;
}

declare global {
  interface Window {
    folioDesktop?: FolioDesktopAPI;
  }
}