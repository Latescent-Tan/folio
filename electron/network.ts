import { isIPv4 } from 'node:net';

export interface NetRequest {
  url: string;
}

const maxBytes = 1024 * 1024;

// Use the URL parser's canonical hostname. Never resolve a hostname to decide
// whether to permit plain HTTP, then resolve it a second time during fetch.
function isLanAddress(host: string): boolean {
  if (isIPv4(host)) {
    const [a, b] = host.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return /^\[f[cd][0-9a-f]{2}:/.test(host); // IPv6 unique local addresses (fc00::/7)
}

export function webUrl(raw: unknown): URL | undefined {
  if (typeof raw !== 'string' || raw.length > 8192 || !/^https?:\/\//i.test(raw)) return;
  try {
    const url = new URL(raw);
    if (!url.username && !url.password) return url;
  } catch {
    return;
  }
}

// Step 1 is deliberately read-only. Do not forward renderer options, cookies,
// request headers, redirects or raw network errors containing private URLs.
export async function netRequest(request: unknown) {
  const url = webUrl((request as NetRequest | null)?.url);
  if (!url || (url.protocol === 'http:' && !isLanAddress(url.hostname))) {
    return { error: 'ERR_URL' } as const;
  }
  try {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    let text = '';
    let bytes = 0;
    const reader = response.body?.getReader();
    if (reader) {
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          await reader.cancel();
          return { error: 'ERR_SIZE' } as const;
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    }
    return { status: response.status, text };
  } catch {
    return { error: 'ERR_NETWORK' } as const;
  }
}
