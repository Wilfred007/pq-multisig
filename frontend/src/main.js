import './orbs.js';
import {
  createPublicClient,
  createWalletClient,
  http,
  custom,
  parseEther,
  formatEther,
  isAddress,
  getAddress,
  encodeFunctionData,
  decodeFunctionData,
  BaseError,
  ContractFunctionRevertedError,
  hexToBytes,
  bytesToHex,
  keccak256,
  zeroAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { mldsa87 } from '@qorechain/pqc';
import abi from './abi.json';
import { qoreTestnet } from './chain.js';

// ------------------------------------------------------------------ setup

const pub = createPublicClient({ chain: qoreTestnet, transport: http() });
const REST = 'https://api-testnet.qore.host';
const TIER = ['Small', 'Large', 'Critical'];
const ERR_TEXT = {
  PQSignatureRequired: 'needs an ML-DSA-87 signature',
  PQSignatureInvalid: 'ML-DSA-87 signature did not verify',
  PQKeyMismatch: 'not the PQ key registered for that owner',
  PQSignerInvalid: 'PQ signer must be an owner who confirmed',
  PQPrecompileUnavailable: 'pqcVerify precompile is not active on this chain',
  BelowThreshold: 'not enough owner confirmations yet',
  TimelockActive: 'timelock has not expired',
  DailyLimitExceeded: 'daily ECDSA-only budget is used up',
  NotSelf: 'only the multisig itself can call this (needs a Critical proposal)',
  NotOwner: 'caller is not an owner',
  ProposalClosed: 'proposal already executed or cancelled',
  AlreadyConfirmed: 'you already confirmed this',
  NotConfirmed: 'you have not confirmed this',
  BadConfig: 'invalid parameters',
  CallFailed: 'the target call reverted',
};

const $ = (s) => document.querySelector(s);
const state = {
  wallet: null,
  accounts: [], // { label, address, account, client, pq?: {publicKey, secretKey}, kind }
  current: 0,
  info: null,
  proposals: [],
  windows: {},
  thief: null,
};
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

// --------------------------------------------------------------- helpers

const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
const qor = (wei, dp = 4) => {
  const n = Number(formatEther(wei));
  return n.toLocaleString(undefined, { maximumFractionDigits: dp });
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cur = () => state.accounts[state.current];
const read = (functionName, args = []) => pub.readContract({ address: state.wallet, abi, functionName, args });

// bech32 (for the qor1… form of an EVM address, used by the EVM-window REST query)
const B32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(v) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let c = 1;
  for (const x of v) {
    const b = c >> 25;
    c = ((c & 0x1ffffff) << 5) ^ x;
    for (let i = 0; i < 5; i++) if ((b >> i) & 1) c ^= G[i];
  }
  return c;
}
function toQor(addr, hrp = 'qor') {
  const bytes = hexToBytes(addr);
  const data = [];
  let acc = 0, bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; data.push((acc >> bits) & 31); }
  }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const ex = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  const pm = polymod(ex.concat(data, [0, 0, 0, 0, 0, 0])) ^ 1;
  const chk = [0, 1, 2, 3, 4, 5].map((i) => (pm >> (5 * (5 - i))) & 31);
  return hrp + '1' + data.concat(chk).map((d) => B32[d]).join('');
}

function explain(e) {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    const name = r?.data?.errorName;
    if (name) {
      const args = r.data.args?.length ? `(${r.data.args.map(String).join(', ')})` : '';
      return { name, text: `${name}${args}: ${ERR_TEXT[name] || 'reverted'}` };
    }
    const msg = e.details || e.shortMessage || e.message;
    if (/authori[sz]ation window/i.test(msg)) {
      return { name: 'NoWindow', text: `${msg}. Open an EVM access window in QoreX for ${cur()?.label}.` };
    }
    return { name: 'Error', text: msg };
  }
  return { name: 'Error', text: e?.message || String(e) };
}

let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast show${err ? ' err' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), 4200);
}

function log(html, kind = '') {
  document.querySelector('#log .empty-log')?.remove();
  const li = document.createElement('li');
  li.className = kind;
  li.innerHTML = `<span class="time">${new Date().toLocaleTimeString()}</span>${html}`;
  $('#log').prepend(li);
  return li;
}

// --------------------------------------------------------------- accounts

async function loadDevAccounts() {
  try {
    const res = await fetch('/api/dev-accounts');
    if (!res.ok) throw new Error();
    const j = await res.json();
    for (const a of j.accounts) {
      const account = privateKeyToAccount(a.privateKey);
      state.accounts.push({
        label: a.label,
        address: account.address,
        account,
        client: createWalletClient({ account, chain: qoreTestnet, transport: http() }),
        pq: a.pq,
        kind: 'dev',
      });
    }
    if (j.wallet && isAddress(j.wallet)) {
      state.devWallet = { address: j.wallet, block: j.walletBlock ? BigInt(j.walletBlock) : null };
    }
    return j.wallet;
  } catch {
    // Hosted build (no dev server): open the public testnet deployment by default.
    state.devWallet = { address: DEMO_WALLET, block: DEMO_WALLET_BLOCK };
    return store.get('pqms.wallet') || DEMO_WALLET;
  }
}

// The live deployment on QoreChain testnet (see README). Override with VITE_WALLET / VITE_WALLET_BLOCK.
const DEMO_WALLET = import.meta.env.VITE_WALLET || '0xAF348a8C92F3d86eAd2c359CD10f93A348e5aF02';
const DEMO_WALLET_BLOCK = BigInt(import.meta.env.VITE_WALLET_BLOCK || '11098642');

async function addBrowserWallet() {
  if (!window.ethereum) return toast('No browser wallet found', true);
  try {
    const client = createWalletClient({ chain: qoreTestnet, transport: custom(window.ethereum) });
    const [address] = await client.requestAddresses();
    try { await client.switchChain({ id: qoreTestnet.id }); } catch { await client.addChain({ chain: qoreTestnet }); }
    state.accounts.push({ label: `Wallet ${short(address)}`, address, account: address, client, pq: null, kind: 'injected' });
    state.current = state.accounts.length - 1;
    renderSigners();
    refresh();
  } catch (e) {
    toast(explain(e).text, true);
  }
}

function loadPqFile() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';
  input.onchange = async () => {
    try {
      const j = JSON.parse(await input.files[0].text());
      if (!j.publicKey || !j.secretKey) throw new Error('expected {publicKey, secretKey}');
      cur().pq = j;
      toast('PQ key loaded (kept in this tab only)');
      renderWho();
    } catch (e) {
      toast(`Bad key file: ${e.message}`, true);
    }
  };
  input.click();
}

function renderSigners() {
  const seg = $('#signers');
  seg.innerHTML = state.accounts
    .map((a, i) => `<button data-i="${i}" class="${i === state.current ? 'on' : ''}">${esc(a.label)}</button>`)
    .join('') + `<button data-act="browser">+ Browser wallet</button>`;
}

$('#signers').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.act === 'browser') return addBrowserWallet();
  state.current = Number(b.dataset.i);
  renderSigners();
  renderWho();
  renderProposals();
});

async function windowStatus(address) {
  try {
    const r = await fetch(`${REST}/qorechain/pqc/v1/evm_window/${toQor(address)}`);
    const j = await r.json();
    return j;
  } catch {
    return null;
  }
}

async function renderWho() {
  const a = cur();
  const el = $('#who-meta');
  if (!a) {
    el.innerHTML = `<span class="warn">No accounts. Run <code>npm run dev</code> with ../.env, or add a browser wallet.</span>`;
    return;
  }
  const [bal, win, onchainHash] = await Promise.all([
    pub.getBalance({ address: a.address }).catch(() => null),
    windowStatus(a.address),
    state.wallet ? read('pqKeyHash', [a.address]).catch(() => null) : null,
  ]);
  state.windows[a.address] = win;
  const pqLine = !a.pq
    ? `<span class="warn">no PQ key loaded</span> <button class="btn ghost sm" id="pq-file">Load key file</button>`
    : onchainHash && keccak256(a.pq.publicKey) === onchainHash
      ? `<span class="ok">ML-DSA-87 key ✓ matches on-chain hash</span>`
      : onchainHash && onchainHash !== "0x0000000000000000000000000000000000000000000000000000000000000000" ? `<span class="warn">PQ key does not match the on-chain hash</span>` : `<span class="ok">ML-DSA-87 key loaded</span>`;
  const winLine = !win
    ? `<span class="warn">EVM window: unknown</span>`
    : win.live
      ? `<span class="ok">EVM window open</span> · ${win.remaining_txs} txs · ${win.remaining_blocks} blocks${win.allowed_targets?.length ? ' · scoped' : ''}`
      : `<span class="warn">EVM window closed: open one in QoreX</span>`;
  el.innerHTML = `${esc(a.address)}<br>${bal == null ? '' : qor(bal) + ' QOR · '}${winLine}<br>${pqLine}`;
  $('#pq-file')?.addEventListener('click', loadPqFile);
}

// ----------------------------------------------------------------- wallet

async function setWallet(addr) {
  if (!isAddress(addr)) return toast('Not a valid address', true);
  state.wallet = getAddress(addr);
  // The event history scan starts at the deploy block; we only know it for the .env wallet.
  state.walletBlock = state.devWallet && getAddress(state.devWallet.address) === state.wallet ? state.devWallet.block : null;
  resetEvents();
  $('#wallet-input').value = state.wallet;
  store.set('pqms.wallet', state.wallet);
  await refresh();
}

$('#wallet-load').addEventListener('click', async () => {
  await setWallet($('#wallet-input').value.trim());
  if (state.wallet) location.hash = '#treasury';
});

// ----------------------------------------------------------------- router

const SCREENS = ['home', 'treasury', 'proposals', 'drill', 'activity'];
function route() {
  const name = SCREENS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  document.querySelectorAll('.screen').forEach((s) => (s.hidden = s.dataset.screen !== name));
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.screen === name));
  $('#actbar').hidden = name === 'home';
  window.scrollTo({ top: 0 });
}
window.addEventListener('hashchange', route);

function renderOwners() {
  const box = $('#owners');
  if (!state.info) return;
  Promise.all(state.info.owners.map((o) => read('pqKeyHash', [o]))).then((hashes) => {
    box.innerHTML = state.info.owners
      .map((o, i) => {
        const known = state.accounts.find((a) => a.address === o);
        return `<div class="owner"><div><div class="n">${esc(known?.label || `Owner ${i + 1}`)}</div><div class="a">${o}</div></div>
          <div class="h">ML-DSA-87 key hash<br>${short(hashes[i])}</div></div>`;
      })
      .join('');
  });
}
$('#refresh').addEventListener('click', () => refresh());

async function loadInfo() {
  const [owners, threshold, small, daily, remaining, delay, count, balance] = await Promise.all([
    read('owners'),
    read('threshold'),
    read('smallTxLimit'),
    read('dailyLimit'),
    read('remainingDailyBudget'),
    read('timelockDelay'),
    read('proposalCount'),
    pub.getBalance({ address: state.wallet }),
  ]);
  state.info = { owners, threshold, small, daily, remaining, delay, count, balance };
}

// On-chain history: the tier a proposal was created / executed under, read from the contract's
// Proposed and Executed events. tierOf() uses TODAY's limits, so it can't answer that for past
// proposals. The testnet RPC serves at most 10,000 blocks per log query, so scan in chunks and
// remember how far we got.
const LOG_CHUNK = 9_999n;
function resetEvents() {
  state.events = { scannedTo: 0n, executed: new Map(), proposed: new Map() };
}
resetEvents();

async function loadEvents() {
  if (!state.walletBlock) return;
  const head = await pub.getBlockNumber();
  let from = state.events.scannedTo ? state.events.scannedTo + 1n : state.walletBlock;
  while (from <= head) {
    const to = from + LOG_CHUNK > head ? head : from + LOG_CHUNK;
    const logs = await pub.getContractEvents({ address: state.wallet, abi, fromBlock: from, toBlock: to });
    for (const l of logs) {
      const key = String(l.args.id);
      if (l.eventName === 'Proposed') state.events.proposed.set(key, Number(l.args.tier));
      if (l.eventName === 'Executed') {
        state.events.executed.set(key, {
          tier: Number(l.args.tier),
          pqVerified: l.args.pqVerified,
          pqSigner: l.args.pqSigner,
          hash: l.transactionHash,
        });
      }
    }
    state.events.scannedTo = to;
    from = to + 1n;
  }
}

async function loadProposals() {
  const { count, owners } = state.info;
  const ids = [];
  for (let i = Number(count) - 1; i >= 0 && ids.length < 25; i--) ids.push(BigInt(i));
  try {
    await loadEvents();
  } catch {
    /* history is a nicety: fall back to current-rules tiers */
  }
  state.proposals = await Promise.all(
    ids.map(async (id) => {
      const [p, tierNow, n, ...conf] = await Promise.all([
        read('getProposal', [id]),
        read('tierOf', [id]),
        read('confirmationCount', [id]),
        ...owners.map((o) => read('confirmed', [id, o])),
      ]);
      const confirmedBy = Object.fromEntries(owners.map((o, i) => [o, conf[i]]));
      const ran = state.events.executed.get(String(id));
      // Executed: the tier it actually ran under. Cancelled: the tier it was proposed as.
      // Open: today's rules decide what it will need, so use tierOf().
      let tier = Number(tierNow);
      if (p.executed && ran) tier = ran.tier;
      else if (p.cancelled && state.events.proposed.has(String(id))) tier = state.events.proposed.get(String(id));
      return { id, ...p, tier, tierNow: Number(tierNow), n, confirmedBy, ran };
    }),
  );
}

function renderStats() {
  const i = state.info;
  if (!i) return ($('#stats').innerHTML = '');
  const used = i.daily - i.remaining;
  const pct = i.daily > 0n ? Number((used * 100n) / i.daily) : 0;
  $('#stats').innerHTML = `
    <div class="glass stat"><div class="k">Treasury</div><div class="v"><b>${qor(i.balance, 3)}</b> QOR</div><div class="s">${short(state.wallet)}</div></div>
    <div class="glass stat"><div class="k">Approvals</div><div class="v"><b>${i.threshold}</b> of ${i.owners.length}</div><div class="s">ECDSA owner confirmations</div></div>
    <div class="glass stat"><div class="k">Small tx limit</div><div class="v"><b>${qor(i.small)}</b> QOR</div><div class="s">ECDSA-only, no calldata</div></div>
    <div class="glass stat"><div class="k">Daily budget left</div><div class="v"><b>${qor(i.remaining)}</b> / ${qor(i.daily)}</div><div class="bar"><i style="width:${100 - pct}%"></i></div></div>
    <div class="glass stat"><div class="k">Timelock</div><div class="v"><b>${Number(i.delay)}</b>s</div><div class="s">for wallet changes</div></div>`;
}

function describe(p) {
  if (p.to === state.wallet) {
    try {
      const d = decodeFunctionData({ abi, data: p.data });
      const args = (d.args || []).map((a) => (typeof a === 'bigint' && a > 10n ** 15n ? `${qor(a)} QOR` : String(a)));
      return { t: `${d.functionName}(${args.map(esc).join(', ')})`, d: 'wallet setting' };
    } catch {
      return { t: 'Wallet call', d: p.data.slice(0, 42) };
    }
  }
  if (p.data === '0x') return { t: `Send ${qor(p.value)} QOR`, d: `to ${p.to}` };
  return { t: `Call ${short(p.to)}${p.value ? ` + ${qor(p.value)} QOR` : ''}`, d: `${(p.data.length - 2) / 2} bytes calldata` };
}

function statusOf(p) {
  const i = state.info;
  if (p.executed) {
    if (!p.ran) return 'Executed';
    const how = p.ran.pqVerified ? `<span class="pq-ok">✓ ML-DSA-87 verified on chain</span>` : 'ECDSA approvals only';
    return `Executed · ${how} · <a href="#" data-copy="${p.ran.hash}" title="copy tx hash">${short(p.ran.hash)}</a>`;
  }
  if (p.cancelled) return 'Cancelled';
  if (p.n < i.threshold) return `Waiting for approvals`;
  if (p.tier === 2) {
    if (!p.queuedAt) return 'Needs queue';
    const readyAt = Number(p.queuedAt) + Number(i.delay);
    const left = readyAt - Math.floor(Date.now() / 1000);
    if (left > 0) return `<span data-ready="${readyAt}">Timelock ${left}s</span>`;
  }
  return 'Ready';
}

function renderProposals() {
  const box = $('#proposals');
  if (!state.wallet) return (box.innerHTML = `<div class="empty">Load a multisig address to begin.</div>`);
  if (!state.proposals.length) return (box.innerHTML = `<div class="empty">No proposals yet.</div>`);
  const me = cur();
  const isOwner = me && state.info.owners.includes(me.address);
  box.innerHTML = state.proposals
    .map((p) => {
      const open = !p.executed && !p.cancelled;
      const { t, d } = describe(p);
      const dots = state.info.owners.map((o) => `<i class="${p.confirmedBy[o] ? 'on' : ''}" title="${o}"></i>`).join('');
      const mine = me && p.confirmedBy[me.address];
      const pendingHere = state.pending && state.pending.id === p.id;
      const lock = state.pending ? ' disabled' : '';
      const acts = !open || !isOwner ? '' : pendingHere
        ? `<span class="pending"><span class="spin"></span>${esc(state.pending.label)}…</span>`
        : [
        mine ? `<button class="btn sm ghost" data-a="revoke">Revoke</button>` : `<button class="btn sm" data-a="confirm">Confirm</button>`,
        p.tier === 2 && !p.queuedAt && p.n >= state.info.threshold ? `<button class="btn sm" data-a="queue">Queue</button>` : '',
        p.n >= state.info.threshold ? `<button class="btn sm primary" data-a="execute">Execute${p.tier ? ' + PQ' : ''}</button>` : '',
        p.tier && p.n >= state.info.threshold ? `<button class="btn sm danger" data-a="nopq">Try without PQ</button>` : '',
        `<button class="btn sm ghost" data-a="cancel">Cancel</button>`,
      ].join('').replaceAll('<button ', `<button${lock} `);
      return `<div class="prop ${open ? '' : 'closed'}" data-id="${p.id}">
        <div><div class="id">#${p.id}</div><span class="tier ${TIER[p.tier]}">${TIER[p.tier]}</span></div>
        <div class="what"><div class="t">${t}</div><div class="d">${esc(d)}</div>
          <div class="d">${statusOf(p)} <span class="dots">${dots}</span> ${p.n}/${state.info.threshold}</div></div>
        <div class="acts">${acts}</div></div>`;
    })
    .join('');
}

setInterval(() => {
  document.querySelectorAll('[data-ready]').forEach((el) => {
    const left = Number(el.dataset.ready) - Math.floor(Date.now() / 1000);
    el.textContent = left > 0 ? `Timelock ${left}s` : 'Ready';
  });
}, 1000);

async function refresh() {
  renderWho();
  if (!state.wallet) return renderProposals();
  try {
    await loadInfo();
    renderStats();
    renderOwners();
    await loadProposals();
    renderProposals();
    const open = state.proposals.filter((p) => !p.executed && !p.cancelled).length;
    $('#nav-count').textContent = open || '';
    renderWho();
  } catch (e) {
    toast(`Could not read the multisig: ${explain(e).text}`, true);
  }
}

// ------------------------------------------------------------- transactions

// One transaction at a time. Every action button is disabled from the click until the chain
// confirms AND the page has re-read the contract, so a double-click can't re-submit an action
// that already went through (which the contract would refuse, e.g. with ProposalClosed).
function setPending(pending) {
  state.pending = pending;
  document.body.classList.toggle('busy', Boolean(pending));
  document.querySelectorAll('#propose-form button[type=submit], #deposit-form button[type=submit]').forEach((b) => {
    b.disabled = Boolean(pending);
  });
  renderProposals();
}

function guardPending() {
  if (!state.pending) return false;
  toast(`Wait: "${state.pending.label}" is still confirming`, true);
  return true;
}

async function send(label, request, id = null) {
  if (guardPending()) return;
  const a = cur();
  setPending({ label, id });
  const li = log(`<span class="spin"></span>${esc(a.label)}: ${esc(label)}…`);
  try {
    const hash = await request();
    li.innerHTML = `<span class="time">${new Date().toLocaleTimeString()}</span><span class="spin"></span>${esc(a.label)}: ${esc(label)} · <a href="${qoreTestnet.blockExplorers.default.url}" target="_blank" rel="noopener" title="${hash}">${short(hash)}</a>`;
    const rc = await pub.waitForTransactionReceipt({ hash });
    if (rc.status !== 'success') throw new Error('transaction reverted');
    li.className = 'ok';
    li.innerHTML = `<span class="time">${new Date().toLocaleTimeString()}</span>✓ ${esc(a.label)}: ${esc(label)} · gas ${rc.gasUsed} · <a href="#" data-copy="${hash}" title="copy tx hash">${short(hash)}</a>`;
    toast(`${label}: confirmed`);
    return rc;
  } catch (e) {
    const { text } = explain(e);
    li.className = 'err';
    li.innerHTML = `<span class="time">${new Date().toLocaleTimeString()}</span>✗ ${esc(a.label)}: ${esc(label)}: ${esc(text)}`;
    toast(text, true);
  } finally {
    // Re-read the contract BEFORE unlocking, so the buttons come back with the new state.
    await refresh();
    setPending(null);
  }
}

function copyHash(e) {
  const c = e.target.closest('[data-copy]');
  if (!c) return false;
  e.preventDefault();
  navigator.clipboard?.writeText(c.dataset.copy);
  toast('Transaction hash copied');
  return true;
}
$('#log').addEventListener('click', copyHash);

function write(label, functionName, args = [], value = 0n, id = null) {
  const a = cur();
  if (!a) return toast('Pick an account first', true);
  return send(label, async () => {
    const { request } = await pub.simulateContract({ address: state.wallet, abi, functionName, args, value, account: a.account });
    return a.client.writeContract(request);
  }, id);
}

function pqArgsFor(p, preferred) {
  // A confirming owner whose PQ key we hold signs the proposal digest.
  const candidates = [preferred, ...state.accounts].filter(Boolean);
  return candidates.find((x) => x.pq && p.confirmedBy[x.address]);
}

async function execute(p, { withoutPQ = false } = {}) {
  const a = cur();
  const i = state.info;
  const smallInBudget = p.tier === 0 && p.value <= i.remaining;
  if (withoutPQ || smallInBudget) {
    if (withoutPQ) return simulateOnly(`Execute #${p.id} without a PQ signature`, 'execute', [p.id, zeroAddress, '0x', '0x']);
    return write(`Execute #${p.id}`, 'execute', [p.id, zeroAddress, '0x', '0x'], 0n, p.id);
  }
  const signer = pqArgsFor(p, a);
  if (!signer) return toast('No confirming owner with a loaded PQ key', true);
  const digest = await read('pqDigest', [p.id]);
  const t0 = performance.now();
  const sig = mldsa87.sign(hexToBytes(signer.pq.secretKey), hexToBytes(digest));
  log(`🔐 ${esc(signer.label)} signed digest <code>${short(digest)}</code> with ML-DSA-87 (${sig.length} bytes, ${Math.round(performance.now() - t0)} ms)`);
  return write(`Execute #${p.id} with ${signer.label}'s PQ signature`, 'execute', [p.id, signer.address, signer.pq.publicKey, bytesToHex(sig)], 0n, p.id);
}

async function simulateOnly(label, functionName, args, account = cur()?.account) {
  try {
    await pub.simulateContract({ address: state.wallet, abi, functionName, args, account });
    log(`⚠ ${esc(label)}: would SUCCEED`, 'err');
    return { ok: true };
  } catch (e) {
    const r = explain(e);
    log(`🛡 ${esc(label)}: blocked by the contract: <code>${esc(r.text)}</code>`, 'ok');
    toast(`Blocked: ${r.name}`);
    return { ok: false, ...r };
  }
}

$('#proposals').addEventListener('click', (e) => {
  if (copyHash(e)) return;
  const b = e.target.closest('button[data-a]');
  if (!b || b.disabled) return;
  const act = b.dataset.a;
  // "Try without PQ" is a read-only simulation; everything else sends a transaction.
  if (act !== 'nopq' && guardPending()) return;
  const id = BigInt(b.closest('.prop').dataset.id);
  const p = state.proposals.find((x) => x.id === id);
  if (act === 'confirm') write(`Confirm #${id}`, 'confirm', [id], 0n, id);
  if (act === 'revoke') write(`Revoke #${id}`, 'revoke', [id], 0n, id);
  if (act === 'cancel') write(`Cancel #${id}`, 'cancel', [id], 0n, id);
  if (act === 'queue') write(`Queue #${id}`, 'queue', [id], 0n, id);
  if (act === 'execute') execute(p);
  if (act === 'nopq') execute(p, { withoutPQ: true });
});

// ----------------------------------------------------------- propose form

let kind = 'send';
$('#kind-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  kind = b.dataset.kind;
  document.querySelectorAll('#kind-seg button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.kind').forEach((k) => (k.hidden = !k.classList.contains(`kind-${kind}`)));
  updateAdminLabels();
  preview();
});

const ADMIN = {
  setLimits: ['Small tx limit (QOR)', 'Daily limit (QOR)'],
  changeThreshold: ['New threshold', null],
  setTimelock: ['Delay (seconds)', null],
  addOwner: ['Owner address', 'PQ key hash (0x…32 bytes)'],
  removeOwner: ['Owner address', null],
};
function updateAdminLabels() {
  const fn = $('[name=adminFn]').value;
  const [l1, l2] = ADMIN[fn];
  $('#arg1-label').textContent = l1;
  $('#arg2-field').hidden = !l2;
  if (l2) $('#arg2-label').textContent = l2;
}
$('[name=adminFn]').addEventListener('change', () => { updateAdminLabels(); preview(); });

function buildProposal() {
  const f = $('#propose-form').elements;
  if (kind === 'send') {
    const to = f.to.value.trim();
    if (!isAddress(to)) throw new Error('Enter a valid recipient');
    return { to: getAddress(to), value: parseEther(f.amount.value.trim() || '0'), data: '0x' };
  }
  if (kind === 'call') {
    const to = f.callTo.value.trim();
    if (!isAddress(to)) throw new Error('Enter a valid contract address');
    const data = f.callData.value.trim() || '0x';
    if (!/^0x([0-9a-fA-F]{2})*$/.test(data)) throw new Error('Calldata must be hex');
    return { to: getAddress(to), value: parseEther(f.callValue.value.trim() || '0'), data };
  }
  const fn = f.adminFn.value;
  const a1 = f.arg1.value.trim(), a2 = f.arg2.value.trim();
  const args = {
    setLimits: () => [parseEther(a1), parseEther(a2)],
    changeThreshold: () => [BigInt(a1)],
    setTimelock: () => [BigInt(a1)],
    addOwner: () => [getAddress(a1), a2],
    removeOwner: () => [getAddress(a1)],
  }[fn]();
  return { to: state.wallet, value: 0n, data: encodeFunctionData({ abi, functionName: fn, args }) };
}

function preview() {
  const el = $('#tier-preview');
  if (!state.info) return (el.textContent = '');
  let p;
  try { p = buildProposal(); } catch { return (el.innerHTML = ''); }
  const i = state.info;
  let tier = 1, note = 'needs owner approvals + one ML-DSA-87 signature';
  if (p.to === state.wallet) { tier = 2; note = `needs approvals + ML-DSA-87 + ${Number(i.delay)}s timelock`; }
  else if (p.data === '0x' && p.value <= i.small) {
    tier = 0;
    note = p.value <= i.remaining ? 'ECDSA approvals only (inside the daily budget)' : 'daily budget used up: will need ML-DSA-87';
  }
  el.innerHTML = `<span class="tier ${TIER[tier]}">${TIER[tier]}</span> ${note}`;
}
$('#propose-form').addEventListener('input', preview);

$('#propose-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!state.wallet) return toast('Load the multisig first', true);
  try {
    const p = buildProposal();
    write(`Propose ${describe(p).t}`, 'propose', [p.to, p.value, p.data]);
  } catch (err) {
    toast(err.message, true);
  }
});

$('#deposit-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!state.wallet) return toast('Load the multisig first', true);
  const a = cur();
  let value;
  try { value = parseEther(e.target.elements.amount.value.trim()); } catch { return toast('Enter an amount', true); }
  send(`Deposit ${qor(value)} QOR`, () => a.client.sendTransaction({ account: a.account, to: state.wallet, value, chain: qoreTestnet }));
});

// -------------------------------------------------------------- Q-Day drill

$('#attack').addEventListener('click', async () => {
  if (!state.wallet || !state.info) return toast('Load the multisig first', true);
  const out = $('#attack-log');
  out.innerHTML = '';
  const owners = state.accounts.filter((a) => state.info.owners.includes(a.address));
  if (!owners.length) return toast('Need at least one owner account loaded', true);
  const thief = (state.thief ||= mldsa87.keygen());
  const thiefPub = bytesToHex(thief.publicKey);
  const step = async (title, fn) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="spin"></span>${esc(title)}`;
    out.append(li);
    try {
      await fn();
      li.className = 'leak';
      li.innerHTML = `${esc(title)}<span class="res">⚠ would succeed</span>`;
    } catch (e) {
      const r = explain(e);
      li.className = 'blocked';
      li.innerHTML = `${esc(title)}<span class="res">🛡 blocked: ${esc(r.text)}</span>`;
    }
  };
  const sim = (functionName, args, owner = owners[0]) =>
    pub.simulateContract({ address: state.wallet, abi, functionName, args, account: owner.account });

  const target = state.proposals.find((p) => !p.executed && !p.cancelled && p.tier > 0 && p.n >= state.info.threshold);
  if (target) {
    await step(`Execute #${target.id} (${describe(target).t}) with ECDSA keys only`, () =>
      sim('execute', [target.id, zeroAddress, '0x', '0x']));
    const confirmer = owners.find((o) => target.confirmedBy[o.address]) || owners[0];
    const digest = await read('pqDigest', [target.id]);
    const forged = bytesToHex(mldsa87.sign(thief.secretKey, hexToBytes(digest)));
    await step(`Execute #${target.id} with the attacker's own ML-DSA-87 key`, () =>
      sim('execute', [target.id, confirmer.address, thiefPub, forged], confirmer));
  } else {
    const li = document.createElement('li');
    li.innerHTML = 'Tip: propose a Large transfer and get it approved, and the drill will also try to drain it.';
    out.append(li);
  }
  const thiefHash = keccak256(thiefPub);
  const rotDigest = await read('rotateDigest', [owners[0].address, thiefHash]);
  const rotSig = bytesToHex(mldsa87.sign(thief.secretKey, hexToBytes(rotDigest)));
  await step(`Swap ${owners[0].label}'s PQ key for the attacker's`, () =>
    sim('rotatePQKey', [thiefHash, thiefPub, rotSig]));
  await step('Raise the limits to the whole treasury (direct call)', () =>
    sim('setLimits', [state.info.balance, state.info.balance]));
  await step('Add the attacker as an owner (direct call)', () =>
    sim('addOwner', ['0x000000000000000000000000000000000000dEaD', thiefHash]));
  const li = document.createElement('li');
  li.className = 'leak';
  li.innerHTML = `Small transfers inside the daily budget still go through with ECDSA alone<span class="res">≈ ${qor(state.info.remaining)} QOR today, capped by design</span>`;
  out.append(li);

  const blocked = out.querySelectorAll('li.blocked').length;
  const tried = blocked + out.querySelectorAll('li.leak').length - 1;
  const bal = state.info.balance;
  const take = state.info.remaining < bal ? state.info.remaining : bal;
  const pct = bal > 0n ? Number((take * 10000n) / bal) / 100 : 0;
  $('#drill-score').hidden = false;
  $('#score-take').innerHTML = `<b>${qor(take)}</b> QOR`;
  $('#score-of').textContent = `of ${qor(bal)} QOR in the treasury (${pct}%)`;
  $('#score-bar').style.width = `${Math.max(pct, 1)}%`;
  $('#score-blocked').innerHTML = `<b>${blocked}</b> / ${tried}`;
  log(`Q-Day drill: ${blocked}/${tried} attack paths blocked, attacker capped at ${qor(take)} QOR today`, 'ok');
});

// ------------------------------------------------------------------- boot

(async function boot() {
  route();
  try {
    const id = await pub.getChainId();
    const n = $('#net');
    n.textContent = id === qoreTestnet.id ? 'QoreChain Testnet · 9800' : `Wrong chain ${id}`;
    n.classList.add(id === qoreTestnet.id ? 'live' : 'bad');
  } catch {
    $('#net').textContent = 'RPC unreachable';
    $('#net').classList.add('bad');
  }
  const devWallet = await loadDevAccounts();
  renderSigners();
  updateAdminLabels();
  const saved = devWallet || store.get('pqms.wallet');
  if (saved && isAddress(saved)) await setWallet(saved);
  else refresh();
  setInterval(refresh, 20000);
})();
