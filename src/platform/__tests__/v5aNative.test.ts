import { describe, expect, it } from 'vitest';
import {
  buildResponseFromNativeResult,
  getActiveTransportMode,
  isNativeAndroid,
} from '../transport';
import {
  base64ToBytes,
  bytesToBase64Chunked,
  sanitizeFileName,
} from '../fileExport';
import {
  dispatchBackHandlers,
  getBackHandlerCount,
  registerBackHandler,
} from '../backHandler';
import { ANDROID_OAUTH_REDIRECT_URI } from '../../services/sync/providers/googleDriveProvider';

describe('V5a Android Native Adapters', () => {
  it('网页/测试环境下默认保持 browser_direct，不破坏 V1–V4 行为', () => {
    expect(isNativeAndroid()).toBe(false);
    expect(getActiveTransportMode()).toBe('browser_direct');
  });

  it('NativeHttp 原样透传 200 / 204 / 207 / 400 / 401 / 402 / 429 状态码与正文', async () => {
    const r207 = buildResponseFromNativeResult({
      status: 207,
      statusText: 'Multi-Status',
      headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      bodyText: '<D:multistatus/>',
    });
    expect(r207.status).toBe(207);
    expect(await r207.text()).toContain('multistatus');

    const r204 = buildResponseFromNativeResult({
      status: 204,
      statusText: 'No Content',
      headers: {},
    });
    expect(r204.status).toBe(204);
    expect(await r204.text()).toBe('');

    for (const code of [400, 401, 402, 429]) {
      const resp = buildResponseFromNativeResult({
        status: code,
        statusText: 'Err',
        headers: { 'Content-Type': 'application/json' },
        bodyText: JSON.stringify({ error: { message: `code-${code}` } }),
      });
      expect(resp.status).toBe(code);
      expect(await resp.text()).toContain(`code-${code}`);
    }
  });

  it('Google Android OAuth 自定义回调更新为 com.latescent.folio://oauth/callback', () => {
    expect(ANDROID_OAUTH_REDIRECT_URI).toBe('com.latescent.folio://oauth/callback');
  });

  it('分块 Base64 编解码对大二进制数据保持逐字节一致且无栈溢出', () => {
    const big = new Uint8Array(256 * 1024 + 37);
    for (let i = 0; i < big.length; i += 1) big[i] = (i * 31) & 0xff;
    const encoded = bytesToBase64Chunked(big);
    const decoded = base64ToBytes(encoded);
    expect(decoded.length).toBe(big.length);
    expect(decoded[0]).toBe(big[0]);
    expect(decoded[12345]).toBe(big[12345]);
    expect(decoded[big.length - 1]).toBe(big[big.length - 1]);

    expect(sanitizeFileName('高数/第一章:笔记?.pdf')).toBe('高数_第一章_笔记_.pdf');
  });

  it('安卓系统返回键 LIFO 拦截栈按后进先出正确触发与注销', () => {
    const events: string[] = [];
    const off1 = registerBackHandler(() => {
      events.push('doc_shelf');
      return true;
    });
    const off2 = registerBackHandler(() => {
      events.push('modal');
      return true;
    });
    expect(getBackHandlerCount()).toBe(2);
    expect(dispatchBackHandlers()).toBe(true);
    expect(events).toEqual(['modal']);
    off2();
    expect(dispatchBackHandlers()).toBe(true);
    expect(events).toEqual(['modal', 'doc_shelf']);
    off1();
    expect(getBackHandlerCount()).toBe(0);
    expect(dispatchBackHandlers()).toBe(false);
  });
});
