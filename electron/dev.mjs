import { spawn } from 'node:child_process';
import { once } from 'node:events';
import electron from 'electron';
import { createServer } from 'vite';

// Only hand Electron the loopback server we actually started, even if 5173 is busy.
const server = await createServer({ base: './', server: { host: '127.0.0.1', open: false } });
try {
  await server.listen();
  const [url] = server.resolvedUrls.local;
  const child = spawn(electron, ['electron/app'], {
    stdio: 'inherit',
    env: { ...process.env, FOLIO_DEV_URL: url },
  });
  const stop = () => child.kill();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
} finally {
  await server.close();
}
