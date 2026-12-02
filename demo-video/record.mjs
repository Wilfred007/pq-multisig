// Records the Sealwork demo from the real app: phone-shaped viewport, real testnet transactions.
//
//   node record.mjs                 real run (needs open EVM windows for Alice and Bob)
//   node record.mjs --dry           rehearsal: same flow, no transactions are sent
//   node record.mjs --audio <dir>   pace scenes to another set of narration clips (e.g. your voice)
//
// Output: out/raw.mp4 (1080x1920, 30 fps) + out/timeline.json (scene + block-wait markers).
// Frames come from Chrome's screencast and are written at a constant 30 fps to ffmpeg.

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const AUDIO_DIR = args.includes('--audio') ? args[args.indexOf('--audio') + 1] : new URL('./out/audio/tts/', import.meta.url).pathname;
const URL_BASE = process.env.APP_URL || 'http://127.0.0.1:5173/';
const OUT = new URL('./out/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const script = JSON.parse(readFileSync(new URL('./script.json', import.meta.url)));
const durations = JSON.parse(readFileSync(`${AUDIO_DIR.replace(/\/?$/, '/')}durations.json`));
const CAROL = '0xeA6AEe4c401116bb3e358d0482FBe4807695990D';

const FPS = 30;
const PAD = 0.45; // breathing room after each line
const WAIT_MAX_OUT = 1.4; // a block wait never takes more than this on screen
const WAIT_MIN_FACTOR = 3;

const now = () => Date.now() / 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const human = (a = 220, b = 480) => sleep(a + Math.random() * (b - a));

// ------------------------------------------------------------------ browser

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  // --force-device-scale-factor makes the screencast deliver real 1080x1920 frames
  // (with emulated DPR alone it sends 432x768 CSS-pixel frames).
  args: ['--hide-scrollbars', '--force-color-profile=srgb', '--disable-features=TranslateUI', '--force-device-scale-factor=2.5'],
});
const context = await browser.newContext({
  viewport: { width: 432, height: 768 }, // 9:16, phone width
  deviceScaleFactor: 2.5, // -> 1080x1920 frames
  isMobile: true,
  hasTouch: true,
  colorScheme: 'dark',
});

// Touch indicator + smooth scrolling helpers, injected into the app page.
await context.addInitScript(() => {
  const css = `
    .__tap{position:fixed;z-index:2147483646;width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;
      background:radial-gradient(circle,rgba(255,255,255,.55),rgba(255,255,255,.18));border:2px solid rgba(255,255,255,.9);
      box-shadow:0 0 22px rgba(18,200,255,.65);pointer-events:none;transform:scale(.55);opacity:0;
      transition:transform .16s ease-out,opacity .16s ease-out}
    .__tap.on{transform:scale(1);opacity:1}
    .__tap.up{transform:scale(1.7);opacity:0;transition:transform .5s ease-out,opacity .5s ease-out}
    html{scroll-behavior:auto!important}`;
  const add = () => { const s = document.createElement('style'); s.textContent = css; document.head.append(s); };
  if (document.head) add(); else document.addEventListener('DOMContentLoaded', add);
  window.__tapDown = (x, y) => {
    const d = document.createElement('div');
    d.className = '__tap'; d.style.left = `${x}px`; d.style.top = `${y}px`;
    document.body.append(d);
    requestAnimationFrame(() => d.classList.add('on'));
    window.__lastTap = d;
  };
  window.__tapUp = () => {
    const d = window.__lastTap; if (!d) return;
    d.classList.add('up'); setTimeout(() => d.remove(), 600);
  };
  window.__scrollTo = (y, ms = 900) => new Promise((res) => {
    const start = window.scrollY, max = document.documentElement.scrollHeight - innerHeight;
    const to = Math.max(0, Math.min(max, y)), t0 = performance.now();
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      window.scrollTo(0, start + (to - start) * ease(k));
      k < 1 ? requestAnimationFrame(step) : res();
    };
    requestAnimationFrame(step);
  });
});

const page = await context.newPage();
page.on('pageerror', (e) => console.error('page error:', e.message));
await page.goto(`${URL_BASE}#home`);
await page.waitForSelector('#stats .stat', { state: 'attached', timeout: 30000 });
await page.waitForFunction(() => document.fonts.status === 'loaded');
await sleep(1500);

// ------------------------------------------------------------ screencast -> ffmpeg (CFR)

const raw = `${OUT}${DRY ? 'raw-dry' : 'raw'}.mp4`;
const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '15', '-pix_fmt', 'yuv420p', '-r', String(FPS), raw], { stdio: ['pipe', 'inherit', 'inherit'] });

let T0 = null, last = null, written = 0, frames = 0;
const writeUntil = (t) => {
  if (!last) return;
  const target = Math.floor((t - T0) * FPS);
  while (written < target) { ff.stdin.write(last); written++; }
};
const cdp = await context.newCDPSession(page);
cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
  cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  const ts = metadata.timestamp || now();
  if (T0 === null) { T0 = ts; console.log(`clock skew page-vs-node: ${(now() - ts).toFixed(3)}s`); }
  writeUntil(ts);
  last = Buffer.from(data, 'base64');
  frames++;
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1080, maxHeight: 1920, everyNthFrame: 1 });
while (T0 === null) await sleep(20);

// ---------------------------------------------------------------- helpers

const $ = (sel) => page.locator(sel).first();

async function scrollToEl(locator, block = 'center', ms = 900) {
  const box = await locator.boundingBox();
  if (!box) return;
  const y = await page.evaluate(() => window.scrollY);
  const vh = 768;
  const target = block === 'top' ? y + box.y - 110 : y + box.y + box.height / 2 - vh * 0.42;
  await page.evaluate(([t, d]) => window.__scrollTo(t, d), [target, ms]);
  await sleep(120);
}
const scrollTop = (ms = 800) => page.evaluate((d) => window.__scrollTo(0, d), ms);

async function tap(locator, { click = true, scroll = true } = {}) {
  if (scroll) await scrollToEl(locator);
  await human(180, 360);
  const box = await locator.boundingBox();
  if (!box) throw new Error('tap target not visible');
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.evaluate(([a, b]) => window.__tapDown(a, b), [x, y]);
  await sleep(150);
  if (click) await page.mouse.click(x, y);
  await page.evaluate(() => window.__tapUp());
  await human(160, 320);
}

// Paste, like a person entering a wallet address
async function paste(locator, text) {
  await tap(locator);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await page.keyboard.press('Backspace');
  await sleep(260);
  await page.keyboard.insertText(text);
  await locator.dispatchEvent('input');
  await human(450, 650);
}

async function type(locator, text, delay) {
  await tap(locator);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await page.keyboard.press('Backspace');
  for (const ch of text) {
    await page.keyboard.type(ch);
    await sleep(delay * (0.6 + Math.random() * 0.8));
  }
  await human(250, 450);
}

// Current scene bookkeeping
let cur = null;
const timeline = { fps: FPS, dry: DRY, audioDir: AUDIO_DIR, scenes: [] };

// A transaction button: tap it, then wait (fast-forwarded in the edit) until the app
// unlocks again, which only happens once the chain confirmed and the contract was re-read.
async function txTap(locator) {
  if (DRY) {
    if ((await locator.count()) === 0) return;
    await tap(locator, { click: false });
    const w0 = now(); await sleep(3000); cur.waits.push([w0, now()]);
    return;
  }
  await tap(locator);
  const w0 = now();
  await page.waitForFunction(() => document.body.classList.contains('busy'), null, { timeout: 15000 });
  await page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 90000 });
  cur.waits.push([w0, now()]);
  const last = await page.evaluate(() => {
    const li = document.querySelector('#log li');
    return li ? { cls: li.className, text: li.innerText } : null;
  });
  if (!last || last.cls !== 'ok') throw new Error(`transaction failed: ${last?.text}`);
  await sleep(650); // let the result settle on screen
}

const compressedElapsed = () => {
  const t = now();
  let e = t - cur.S;
  for (const [a, b] of cur.waits) {
    const d = b - a;
    e -= d;
    e += Math.min(d / WAIT_MIN_FACTOR, WAIT_MAX_OUT);
  }
  return e;
};

async function scene(id, fn) {
  const d = durations[id];
  if (d == null) throw new Error(`no narration duration for ${id}`);
  cur = { id, S: now(), waits: [] };
  process.stdout.write(`${id.padEnd(20)} speech ${d.toFixed(1)}s … `);
  await fn(d);
  const need = d + PAD;
  while (compressedElapsed() < need) await sleep(30);
  cur.E = now();
  timeline.scenes.push(cur);
  console.log(`recorded ${(cur.E - cur.S).toFixed(1)}s (on screen ${compressedElapsed().toFixed(1)}s, ${cur.waits.length} wait)`);
}

// At a given moment inside the current scene's narration
const at = async (sec) => { const t = cur.S + sec; const ms = (t - now()) * 1000; if (ms > 0) await sleep(ms); };

const nav = (screen) => $(`#nav a[data-screen="${screen}"]`);
const signer = (name) => page.locator('#signers button', { hasText: name }).first();
const topCard = () => page.locator('#proposals .prop').first();
const cardBtn = (a) => topCard().locator(`button[data-a="${a}"]`);

async function actAs(name) {
  await scrollTop(700);
  await sleep(150);
  await tap(signer(name), { scroll: false });
  await sleep(500);
}

// ------------------------------------------------------------------ the film

try {
  await scene('01-intro', async () => {
    await at(0.6);
  });

  await scene('02-problem', async () => {
    await at(1.2);
    await scrollToEl($('.lede'), 'center', 1400);
  });

  await scene('03-solution', async () => {
    await at(0.4);
    await scrollToEl($('.tier-card:nth-child(1)'), 'center', 1200);
    await at(5.0);
    await scrollToEl($('.tier-card:nth-child(2)'), 'center', 1100);
    await at(8.6);
    await scrollToEl($('.tier-card:nth-child(3)'), 'center', 1100);
  });

  await scene('04-treasury', async () => {
    await scrollTop(900);
    await tap(nav('treasury'), { scroll: false });
    await at(5.2);
    await scrollToEl($('#stats .stat:nth-child(3)'), 'center', 1200);
    await at(8.4);
    await scrollToEl($('#stats .stat:nth-child(4)'), 'center', 900);
  });

  await scene('05-owners', async () => {
    await at(0.3);
    await scrollToEl($('#owners'), 'center', 1300);
  });

  await scene('06-small-propose', async () => {
    await scrollTop(700);
    await tap(nav('proposals'), { scroll: false });
    await sleep(400);
    await paste($('#propose-form [name=to]'), CAROL);
    await type($('#propose-form [name=amount]'), '0.01', 140);
    await scrollToEl($('#tier-preview'), 'center', 700);
    await human(700, 900);
    await txTap($('#propose-form button[type=submit]'));
  });

  await scene('07-small-confirm', async () => {
    await actAs('Bob');
    await scrollToEl(topCard(), 'center', 900);
    await txTap(cardBtn('confirm'));
  });

  await scene('08-small-execute', async () => {
    await scrollToEl(topCard(), 'center', 400);
    await txTap(cardBtn('execute'));
  });

  await scene('09-large-propose', async () => {
    await actAs('Alice');
    await type($('#propose-form [name=amount]'), '0.3', 160);
    await scrollToEl($('#tier-preview'), 'center', 700);
    await human(900, 1100);
    await txTap($('#propose-form button[type=submit]'));
  });

  await scene('10-large-confirm', async () => {
    await actAs('Bob');
    await scrollToEl(topCard(), 'center', 900);
    await txTap(cardBtn('confirm'));
  });

  await scene('11-try-without-pq', async () => {
    await scrollToEl(topCard(), 'center', 400);
    await at(1.6);
    const btn = cardBtn('nopq');
    if ((await btn.count()) > 0) await tap(btn);
  });

  await scene('12-drill-intro', async () => {
    await scrollTop(800);
    await tap(nav('drill'), { scroll: false });
    await at(4.8);
    await scrollToEl($('#attack'), 'center', 1200);
  });

  await scene('13-drill-run', async () => {
    await tap($('#attack'), { scroll: false });
    // follow the attack steps as they appear, until the score panel shows
    const deadline = now() + 25;
    let seen = 0;
    while (now() < deadline) {
      const n = await page.locator('#attack-log li').count();
      if (n > seen) {
        seen = n;
        await scrollToEl(page.locator('#attack-log li').nth(n - 1), 'center', 550);
      }
      if (await page.locator('#drill-score').isVisible()) break;
      await sleep(120);
    }
    await sleep(500);
    await scrollToEl($('#drill-score'), 'center', 1000);
  });

  await scene('14-execute-pq', async () => {
    await scrollTop(700);
    await tap(nav('proposals'), { scroll: false });
    await sleep(500);
    await scrollToEl(topCard(), 'center', 1000);
    await at(3.4);
    await txTap(cardBtn('execute'));
  });

  await scene('15-activity', async () => {
    await scrollTop(700);
    await tap(nav('activity'), { scroll: false });
    await sleep(600);
    // the ML-DSA-87 signing line ("🔐 Bob signed digest …")
    const sig = page.locator('#log li', { hasText: 'ML-DSA-87' }).first();
    if ((await sig.count()) > 0) await scrollToEl(sig, 'center', 1100);
  });

  await scene('16-history', async () => {
    await scrollTop(700);
    await tap(nav('proposals'), { scroll: false });
    await sleep(500);
    await scrollToEl(topCard(), 'center', 900);
    await at(6.2);
    await scrollToEl(page.locator('#proposals .prop').nth(1), 'center', 1100);
  });

  await scene('17-critical-propose', async () => {
    await actAs('Alice');
    await tap($('#kind-seg button[data-kind="admin"]'));
    await page.selectOption('#propose-form [name=adminFn]', 'setTimelock');
    await sleep(300);
    await type($('#propose-form [name=arg1]'), '240', 170);
    await scrollToEl($('#tier-preview'), 'center', 700);
    await human(800, 1000);
    await txTap($('#propose-form button[type=submit]'));
  });

  await scene('18-critical-confirm', async () => {
    await actAs('Bob');
    await scrollToEl(topCard(), 'center', 900);
    await txTap(cardBtn('confirm'));
  });

  await scene('19-critical-early', async () => {
    await scrollToEl(topCard(), 'center', 400);
    await at(0.9);
    const btn = cardBtn('execute');
    if ((await btn.count()) > 0) {
      await tap(btn, { click: !DRY });
      // the contract refuses (TimelockActive) at the simulation step: nothing is sent
      if (!DRY) await page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 30000 });
    }
  });

  await scene('20-closing', async () => {
    await page.evaluate(() => {
      const el = document.createElement('div');
      el.id = '__closing';
      el.innerHTML = `
        <style>
          #__closing{position:fixed;inset:0;z-index:2147483640;display:flex;flex-direction:column;justify-content:center;
            padding:34px 30px;background:radial-gradient(520px 420px at 100% 0%,rgba(18,200,255,.22),transparent 60%),
            radial-gradient(520px 420px at 0% 100%,rgba(164,107,255,.2),transparent 60%),#06111b;
            opacity:0;transition:opacity .7s ease}
          #__closing.show{opacity:1}
          #__closing .r{opacity:0;transform:translateY(16px);transition:opacity .8s ease,transform .8s ease}
          #__closing .r.show{opacity:1;transform:none}
          #__closing .c-problem{font-size:21px;line-height:1.45;color:#b9c6d6;margin:26px 0 30px;max-width:360px}
          #__closing .c-tag{font-weight:200;font-size:50px;line-height:1;letter-spacing:-.045em;margin:0 0 38px}
          #__closing .c-tag b{font-weight:700}
          #__closing .c-thanks{font-size:24px;font-weight:600;margin:0 0 26px;background:linear-gradient(100deg,#12c8ff,#3a8dff 45%,#a46bff);
            -webkit-background-clip:text;background-clip:text;color:transparent}
        </style>
        <div class="r"><div class="product"><span class="product-dot"></span>Sealwork <span class="product-by">by LayiLabs</span></div></div>
        <p class="r c-problem">Keeps team treasuries safe when quantum computers break today's wallet keys.</p>
        <h1 class="r c-tag"><b>Quantum-safe</b> treasury.<br><b>Multisig</b> that holds.</h1>
        <p class="r c-thanks">Thank you for watching.</p>
        <div class="r"><span class="pill handle">@layilabs</span></div>`;
      document.body.append(el);
      requestAnimationFrame(() => el.classList.add('show'));
      const rows = el.querySelectorAll('.r');
      const when = [250, 700, 3300, 6100, 6600];
      rows.forEach((r, i) => setTimeout(() => r.classList.add('show'), when[i]));
    });
    await at(1.0);
  });

  // tail: the closing card keeps breathing (the edit can hold it longer to land on the target length)
  await sleep(12000);
} catch (e) {
  console.error(`\nRECORDING STOPPED: ${e.message}`);
  timeline.error = e.message;
}

await cdp.send('Page.stopScreencast').catch(() => {});
writeUntil(now());
ff.stdin.end();
await new Promise((r) => ff.on('close', r));
await browser.close();

// store times relative to the first video frame
timeline.scenes = timeline.scenes.map((s) => ({
  id: s.id,
  S: +(s.S - T0).toFixed(3),
  E: +(s.E - T0).toFixed(3),
  waits: s.waits.map(([a, b]) => [+(a - T0).toFixed(3), +(b - T0).toFixed(3)]),
}));
timeline.raw = raw;
writeFileSync(`${OUT}${DRY ? 'timeline-dry' : 'timeline'}.json`, JSON.stringify(timeline, null, 2));
console.log(`\n${frames} screencast frames -> ${written} video frames (${(written / FPS).toFixed(1)}s) -> ${raw}`);
if (timeline.error) process.exit(1);
