import { defineConfig } from 'vite';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');

function readEnv() {
  const file = resolve(ROOT, '.env');
  if (!existsSync(file)) return {};
  const env = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

function readPqKey(name) {
  const file = resolve(ROOT, 'keys', `${name}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

/**
 * DEV-ONLY demo accounts for the QoreChain TESTNET.
 * Serves the testnet keys from ../.env and ../keys/ to the page so the demo can act as
 * Alice, Bob and Carol. Runs only under `vite` (apply: 'serve') on 127.0.0.1 and is never
 * part of a production build. Never point this at keys that hold real funds.
 */
function devAccounts() {
  return {
    name: 'dev-accounts',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/dev-accounts', (req, res) => {
        const host = (req.headers.host || '').split(':')[0];
        if (!['127.0.0.1', 'localhost'].includes(host)) {
          res.statusCode = 403;
          return res.end('local only');
        }
        const env = readEnv();
        const people = [
          ['Alice', 'ALICE', 'alice'],
          ['Bob', 'BOB', 'bob'],
          ['Carol', 'CAROL', 'carol'],
        ];
        const accounts = people
          .filter(([, k]) => env[`${k}_KEY`])
          .map(([label, k, file]) => ({
            label,
            address: env[k],
            privateKey: env[`${k}_KEY`],
            pq: readPqKey(file),
          }));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ wallet: env.WALLET || null, walletBlock: env.WALLET_BLOCK || null, accounts }));
      });
    },
  };
}

export default defineConfig({
  plugins: [devAccounts()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
});
