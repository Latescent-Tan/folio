import { Capacitor } from '@capacitor/core';

export function isAppleTouchDevice(device: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>) {
  // iPadOS can request a desktop site and identify itself as a Mac.
  return /iPad|iPhone|iPod/.test(device.userAgent) ||
    (device.platform === 'MacIntel' && device.maxTouchPoints > 1);
}

export function isIOSWeb() {
  return typeof navigator !== 'undefined' && !Capacitor.isNativePlatform() &&
    isAppleTouchDevice(navigator);
}

export function isStandalone() {
  return Boolean((navigator as Navigator & { standalone?: boolean }).standalone ||
    window.matchMedia?.('(display-mode: standalone)').matches);
}

export function supportsWebWorkerRegistration(
  location: Pick<Location, 'protocol' | 'hostname'>,
  native: boolean,
  ua: string,
) {
  if (native || /Electron\//i.test(ua)) return false;
  return location.protocol === 'https:' || (location.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname));
}

let registration: Promise<ServiceWorkerRegistration | undefined> | undefined;

export function registerFolioWorker() {
  if (!import.meta.env.PROD || typeof window === 'undefined' ||
      !supportsWebWorkerRegistration(location, Capacitor.isNativePlatform(), navigator.userAgent) ||
      !window.isSecureContext || !('serviceWorker' in navigator)) return;

  const scope = new URL(import.meta.env.BASE_URL, document.baseURI);
  if (scope.origin !== location.origin) return;
  registration ??= registerAt(scope);
  return registration;
}

async function registerAt(scope: URL) {
  try {
    const workers = navigator.serviceWorker;
    const script = new URL('sw.js', scope).href;
    // An offline launch can reuse an existing registration, but a parent site
    // on the same host must never receive this app's messages or update checks.
    const reg = await workers.register(script, {
      scope: scope.href, updateViaCache: 'none',
    }).catch(() => workers.getRegistration(scope.href));
    if (reg?.scope === scope.href) return reg;
  } catch {
    // Embedded or restricted browsers can throw even when reading serviceWorker.
  }
}

export async function getFolioWorker() {
  const reg = await registration;
  if (!reg) return;
  const worker = reg.active || reg.waiting || reg.installing;
  if (!worker || worker.scriptURL !== new URL('sw.js', reg.scope).href) return;
  if (worker.state === 'activated') return worker;
  // ready never rejects after a failed install. Watch this specific worker instead.
  return new Promise<ServiceWorker | undefined>(resolve => {
    const finish = () => {
      window.clearTimeout(timeout);
      worker.removeEventListener('statechange', check);
      resolve(worker.state === 'activated' ? worker : undefined);
    };
    const check = () => {
      if (worker.state === 'activated' || worker.state === 'redundant') finish();
    };
    const timeout = window.setTimeout(finish, 60000);
    worker.addEventListener('statechange', check);
    check();
  });
}

interface Progress { done: number; total: number }

// Report progress only for the local, build-time list. URLs and documents never cross this channel.
export function requestReaders(
  worker: ServiceWorker,
  download: boolean,
  onProgress: (progress?: Progress) => void,
) {
  const { port1, port2 } = new MessageChannel();
  let timer: number;
  function close() {
    window.clearTimeout(timer);
    port1.close();
  }
  function failed() {
    close();
    onProgress();
  }
  function armTimeout() {
    window.clearTimeout(timer);
    timer = window.setTimeout(failed, 60000);
  }
  port1.onmessage = ({ data }) => {
    if (data.error) return failed();
    onProgress(data);
    if (!download || data.done === data.total) close();
    else armTimeout();
  };
  armTimeout();
  try {
    worker.postMessage(download ? 'readers:download' : 'readers:check', [port2]);
  } catch {
    failed();
  }
  return close;
}
