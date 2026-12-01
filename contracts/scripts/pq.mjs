#!/usr/bin/env node
// Off-chain ML-DSA-87 tooling for PQMultisig, built on the official @qorechain/pqc kit.
//
//   node scripts/pq.mjs keygen <name>              create <repo>/keys/<name>.json (TESTNET ONLY, unencrypted)
//   node scripts/pq.mjs info <name>                print public key hash (for the constructor) and sizes
//   node scripts/pq.mjs pubkey <name>              print the 2592-byte public key as 0x hex
//   node scripts/pq.mjs sign <name> <0xdigest>     sign a 32-byte digest (wallet.pqDigest / rotateDigest)
//   node scripts/pq.mjs check-precompile <name> [rpc]
//        eth_call the live pqcVerify precompile with a fresh signature, a tampered one, and a
//        wrong-length one, to confirm on-chain behaviour matches the contract's assumptions.

import { mldsa87 } from '@qorechain/pqc';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Keys live in <repo root>/keys (shared with the frontend dev server), whatever the cwd.
const KEY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../keys');
const DEFAULT_RPC = 'https://evm-testnet.qore.host';
const PQC_VERIFY = '0x0000000000000000000000000000000000000a01';

const hex = (u8) => '0x' + Buffer.from(u8).toString('hex');
const unhex = (s) => new Uint8Array(Buffer.from(s.replace(/^0x/, ''), 'hex'));
const keyPath = (name) => join(KEY_DIR, `${name}.json`);

function load(name) {
  if (!existsSync(keyPath(name))) throw new Error(`no key ${keyPath(name)} - run: keygen ${name}`);
  const j = JSON.parse(readFileSync(keyPath(name), 'utf8'));
  return { publicKey: unhex(j.publicKey), secretKey: unhex(j.secretKey) };
}

// ABI-encode pqcVerify(bytes,bytes,bytes)
function encodeVerify(pub, sig, msg) {
  const selector = keccak_256(new TextEncoder().encode('pqcVerify(bytes,bytes,bytes)')).slice(0, 4);
  const word = (n) => BigInt(n).toString(16).padStart(64, '0');
  const pad = (u8) => Buffer.from(u8).toString('hex').padEnd(Math.ceil(u8.length / 32) * 64, '0');
  const parts = [pub, sig, msg];
  let head = '';
  let tail = '';
  let offset = 32 * parts.length;
  for (const p of parts) {
    head += word(offset);
    const enc = word(p.length) + pad(p);
    tail += enc;
    offset += enc.length / 2;
  }
  return hex(selector) + head + tail;
}

async function ethCall(rpc, data) {
  const res = await fetch(rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: PQC_VERIFY, data }, 'latest'] }),
  });
  const j = await res.json();
  return j.error ? `ERROR ${j.error.code}: ${j.error.message}` : j.result;
}

const [cmd, name, arg] = process.argv.slice(2);

switch (cmd) {
  case 'keygen': {
    if (!name) throw new Error('usage: keygen <name>');
    mkdirSync(KEY_DIR, { recursive: true });
    if (existsSync(keyPath(name))) throw new Error(`${keyPath(name)} exists, refusing to overwrite`);
    const { publicKey, secretKey } = mldsa87.keygen();
    writeFileSync(keyPath(name), JSON.stringify({ publicKey: hex(publicKey), secretKey: hex(secretKey) }), { mode: 0o600 });
    console.log(`wrote ${keyPath(name)} (testnet only - the secret key is NOT encrypted)`);
    console.log(`pqKeyHash: ${hex(keccak_256(publicKey))}`);
    break;
  }
  case 'info': {
    const k = load(name);
    console.log(`pqKeyHash: ${hex(keccak_256(k.publicKey))}`);
    console.log(`publicKey: ${k.publicKey.length} bytes`);
    break;
  }
  case 'pubkey':
    console.log(hex(load(name).publicKey));
    break;
  case 'sign': {
    const digest = unhex(arg ?? '');
    if (digest.length !== 32) throw new Error('usage: sign <name> <0x 32-byte digest>');
    const k = load(name);
    const sig = mldsa87.sign(k.secretKey, digest);
    if (!mldsa87.verify(k.publicKey, digest, sig)) throw new Error('local self-check failed');
    console.log(hex(sig));
    break;
  }
  case 'check-precompile': {
    const rpc = arg ?? DEFAULT_RPC;
    const k = load(name);
    const msg = keccak_256(new TextEncoder().encode('PQMultisig precompile check'));
    const sig = mldsa87.sign(k.secretKey, msg);
    const tampered = sig.slice();
    tampered[100] ^= 0xff;
    console.log(`rpc: ${rpc}`);
    console.log(`signature bytes: ${sig.length}, public key bytes: ${k.publicKey.length}`);
    console.log('valid signature   ->', await ethCall(rpc, encodeVerify(k.publicKey, sig, msg)));
    console.log('tampered signature->', await ethCall(rpc, encodeVerify(k.publicKey, tampered, msg)));
    console.log('wrong message     ->', await ethCall(rpc, encodeVerify(k.publicKey, sig, new Uint8Array(32))));
    console.log('short signature   ->', await ethCall(rpc, encodeVerify(k.publicKey, sig.slice(0, 64), msg)));
    console.log('(expect ...0001 for valid, ...0000 or an error otherwise; empty 0x = precompile inactive)');
    break;
  }
  default:
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 11).join('\n'));
}
