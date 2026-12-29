import { execSync } from 'node:child_process';
import { build } from 'electron-builder';
import pkg from '../package.json' with { type: 'json' };

const platform = process.argv[2];
if (platform !== 'win' && platform !== 'mac') throw new Error('Expected win or mac');

// A previous Pages build may have left VITE_BASE=/folio/ in the shell.
execSync('pnpm desktop:compile && pnpm build', {
  stdio: 'inherit',
  env: { ...process.env, VITE_BASE: './' },
});

// An empty target list selects the platform's targets and architectures in
// package.json. Keep the separate CommonJS app package in sync at build time.
await build({
  [platform]: [],
  config: { extraMetadata: { version: pkg.version } },
  publish: 'never',
});
