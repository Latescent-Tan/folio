import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { relative, sep } from 'node:path';
import electron from 'electron';
import { createServer } from 'vite';

// Only hand Electron the loopback server we actually started, even if 5173 is busy.
const server = await createServer({
  base: './',
  server: {
    host: '127.0.0.1',
    open: false,
    // Packaging and main-process edits should not reload a live document.
    watch: {
      ignored: file => ['electron', 'dist-electron'].includes(relative(process.cwd(), file).split(sep, 1)[0]),
    },
  },
});
try {
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('Vite did not provide a local development URL.');
  const env = { ...process.env, FOLIO_DEV_URL: url };
  // A parent Electron-based editor may otherwise start the app as a plain Node process.
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, ['electron/app'], { stdio: 'inherit', env });
  const stop = () => child.kill();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
} finally {
  await server.close();
}
