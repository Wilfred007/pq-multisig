// Edits the recording into the final video: one narration clip per scene, captions, block waits
// fast-forwarded (with a visible badge), exported at 1.1x.
//
//   node build.mjs                  uses out/audio/tts (the Mac voice)
//   node build.mjs --audio <dir>    uses your own clips: <dir>/<scene-id>.wav|.m4a|.mp3 (see VOICE_SCRIPT.md)
//   node build.mjs --dry            edits the rehearsal recording (out/raw-dry.mp4)
//
// Output: out/gildado-labs-demo.mp4 (1080x1920, 1.1x) and out/gildado-labs-demo-1x.mp4

import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const OUT = new URL('./out/', import.meta.url).pathname;
const AUDIO_DIR = (args.includes('--audio') ? args[args.indexOf('--audio') + 1] : `${OUT}audio/tts`).replace(/\/?$/, '/');
const SPEED = 1.1;
const FPS = 30;
const PAD_OUT = 0.22; // pause kept after each line in the edit
const WAIT_MAX_OUT = 0.6; // a block wait never takes more than this on screen (at 1x)
const SETTLE = 0.65; // real frames kept after a confirmed transaction
// what the recorder used when it paced the scenes
const REC_PAD = 0.45;
const REC_WAIT_MAX_OUT = 1.4;
const WAIT_MIN_FACTOR = 3;

const script = JSON.parse(readFileSync(new URL('./script.json', import.meta.url)));
const timeline = JSON.parse(readFileSync(`${OUT}${DRY ? 'timeline-dry' : 'timeline'}.json`));
// narration lengths the recording was paced to
const recDurations = JSON.parse(readFileSync(`${timeline.audioDir.replace(/\/?$/, '/')}durations.json`));
const ff = (a) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...a], { stdio: ['ignore', 'inherit', 'inherit'] });
const probe = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());

// ---------------------------------------------------------------- narration clips

function audioFor(id) {
  const hit = readdirSync(AUDIO_DIR).find((f) => f.startsWith(id + '.') && /\.(wav|m4a|mp3|aiff|aif|caf)$/i.test(f));
  if (!hit) throw new Error(`missing narration clip for ${id} in ${AUDIO_DIR}`);
  return AUDIO_DIR + hit;
}

// ---------------------------------------------------------------- captions

const HL = ['Gildado Labs', 'ECDSA', 'ML-DSA-87', 'Q-Day', 'post-quantum', 'QoreChain', 'two of three', 'two-of-three', 'refuses', 'blocked'];

function chunk(text) {
  const words = (s) => s.trim().split(/\s+/).filter(Boolean);
  const out = [];
  for (const sentence of text.split(/(?<=[.!?:])\s+/)) {
    let w = words(sentence);
    if (!w.length) continue;
    if (w.length <= 11) { out.push(w.join(' ')); continue; }
    // prefer splitting at a comma near the middle
    const commas = w.map((x, i) => (x.endsWith(',') ? i : -1)).filter((i) => i > 2 && i < w.length - 3);
    if (commas.length) {
      const mid = w.length / 2;
      const c = commas.reduce((a, b) => (Math.abs(b - mid) < Math.abs(a - mid) ? b : a));
      for (const part of [w.slice(0, c + 1), w.slice(c + 1)]) out.push(...chunk(part.join(' ')));
    } else {
      const n = Math.ceil(w.length / 10);
      const size = Math.ceil(w.length / n);
      for (let i = 0; i < w.length; i += size) out.push(w.slice(i, i + size).join(' '));
    }
  }
  // merge tiny fragments into their neighbour
  for (let i = 0; i < out.length; i++) {
    if (out[i].split(' ').length < 4 && out.length > 1) {
      const j = i > 0 ? i - 1 : i + 1;
      if ((out[j] + ' ' + out[i]).split(' ').length <= 13) {
        out[Math.min(i, j)] = i > j ? out[j] + ' ' + out[i] : out[i] + ' ' + out[j];
        out.splice(Math.max(i, j), 1);
        i--;
      }
    }
  }
  return out;
}

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
function highlight(s) {
  let h = esc(s);
  for (const k of HL) h = h.replace(new RegExp(`(${k.replace(/[-]/g, '\\-')})`, 'g'), '<b>$1</b>');
  // keep ML-DSA-87, Q-Day, two-of-three on one line (non-breaking hyphens)
  return h.replace(/(<b>[^<]*<\/b>|[A-Za-z0-9]+-[A-Za-z0-9-]+)/g, (m) => m.replace(/-/g, '‑'));
}

const PAGE = (inner) => `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700;800&display=swap" rel="stylesheet">
<style>
  html,body{margin:0;width:1080px;height:1920px;background:transparent;font-family:'Plus Jakarta Sans',system-ui,sans-serif}
  .cap{position:absolute;left:50%;bottom:250px;transform:translateX(-50%);width:max-content;max-width:930px;
    padding:26px 38px 28px;border-radius:34px;background:rgba(5,14,23,.86);border:1.5px solid rgba(255,255,255,.14);
    box-shadow:0 20px 60px rgba(0,0,0,.45);color:#fff;font-weight:600;font-size:45px;line-height:1.28;
    letter-spacing:-.01em;text-align:center;text-wrap:balance}
  .cap b{font-weight:800;background:linear-gradient(100deg,#12c8ff,#3a8dff 50%,#a46bff);-webkit-background-clip:text;
    background-clip:text;color:transparent}
  .badge{position:absolute;left:50%;top:210px;transform:translateX(-50%);display:flex;align-items:center;gap:18px;
    padding:18px 30px;border-radius:999px;background:rgba(5,14,23,.88);border:1.5px solid rgba(18,200,255,.55);
    color:#dff6ff;font-weight:600;font-size:34px;box-shadow:0 0 40px rgba(18,200,255,.25)}
  .badge i{font-style:normal;font-weight:800;color:#12c8ff;letter-spacing:-4px}
</style></head><body>${inner}</body></html>`;

async function renderPngs(jobs) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  for (const j of jobs) {
    if (existsSync(j.file) && !args.includes('--rerender')) continue;
    await page.setContent(PAGE(j.html), { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: j.file, omitBackground: true });
  }
  await browser.close();
}

// ---------------------------------------------------------------- plan every segment

const CAPS = `${OUT}captions/`;
mkdirSync(CAPS, { recursive: true });
const SEGS = `${OUT}segments/`;
mkdirSync(SEGS, { recursive: true });
const BADGE = `${CAPS}badge.png`;

const plans = [];
const pngJobs = [{ file: BADGE, html: `<div class="badge"><i>▶▶</i> Waiting for the block…</div>` }];
const raw = timeline.raw || `${OUT}${DRY ? 'raw-dry' : 'raw'}.mp4`;

for (const sc of script.scenes) {
  const rec = timeline.scenes.find((s) => s.id === sc.id);
  if (!rec) { console.warn(`! scene ${sc.id} was not recorded, skipping`); continue; }
  const audio = audioFor(sc.id);
  const d = probe(audio);

  // pieces of the recording: normal speed, except block waits
  const pieces = [];
  let t = rec.S;
  for (const [a0, b0] of rec.waits) {
    const a = Math.max(a0, rec.S), b = Math.min(b0, rec.E);
    if (b <= a) continue;
    if (a > t) pieces.push({ a: t, b: a, f: 1 });
    const dur = b - a;
    pieces.push({ a, b, f: Math.max(WAIT_MIN_FACTOR, dur / WAIT_MAX_OUT), wait: true });
    t = b;
  }
  if (rec.E > t) pieces.push({ a: t, b: rec.E, f: 1 });

  // Scenes that were only held on screen for the narration (no action ran past the line)
  // are trimmed to the CURRENT clip + PAD_OUT, so a shorter voice gives a tighter scene.
  const dRec = recDurations[sc.id];
  const recOnScreen = (rec.E - rec.S) - rec.waits.reduce((n, [a, b]) => n + (b - a) - Math.min((b - a) / WAIT_MIN_FACTOR, REC_WAIT_MAX_OUT), 0);
  const speechBound = dRec != null && recOnScreen <= dRec + REC_PAD + 0.08;

  let outT = 0;
  let waitsOut = [];
  for (const p of pieces) {
    const len = (p.b - p.a) / p.f;
    if (p.wait) waitsOut.push([outT, outT + len]);
    outT += len;
  }
  if (speechBound) {
    const lastWaitEnd = waitsOut.length ? waitsOut[waitsOut.length - 1][1] + SETTLE : 0;
    const L = Math.max(d + PAD_OUT, lastWaitEnd);
    if (outT > L) {
      // cut the pieces at output time L
      let acc = 0;
      for (let i = 0; i < pieces.length; i++) {
        const len = (pieces[i].b - pieces[i].a) / pieces[i].f;
        if (acc + len >= L) {
          pieces[i].b = pieces[i].a + (L - acc) * pieces[i].f;
          pieces.length = i + 1;
          break;
        }
        acc += len;
      }
      rec.E = pieces[pieces.length - 1].b;
      waitsOut = waitsOut.filter(([a]) => a < L).map(([a, b]) => [a, Math.min(b, L)]);
      outT = L;
    }
  }
  const freeze = Math.max(0, d + PAD_OUT - outT);
  const segLen = outT + freeze;

  // captions spread over the narration, by length
  const chunks = sc.caption ? chunk(sc.caption) : [];
  const total = chunks.reduce((n, c) => n + c.length + 8, 0);
  let c0 = 0.05;
  const caps = chunks.map((text, i) => {
    const len = ((text.length + 8) / total) * (d - 0.05);
    const file = `${CAPS}${sc.id}-${i}.png`;
    pngJobs.push({ file, html: `<div class="cap">${highlight(text)}</div>` });
    const item = { file, a: c0, b: i === chunks.length - 1 ? Math.min(segLen, d + 0.35) : c0 + len };
    c0 += len;
    return item;
  });

  plans.push({ id: sc.id, rec, audio, d, pieces, waitsOut, freeze, segLen, caps });
}

// ---------------------------------------------------------------- land on the target length
// The closing card absorbs the difference (it is recorded with a long tail of real frames).
const TARGET = args.includes('--no-target') ? null : script.targetSeconds;
if (TARGET) {
  const want = TARGET * SPEED; // seconds at 1x
  const have = plans.reduce((n, p) => n + p.segLen, 0);
  const last = plans[plans.length - 1];
  const rawLen = probe(raw);
  const minLen = last.d + 0.3;
  let newLen = last.segLen + (want - have);
  if (newLen < minLen) {
    console.warn(`! content is ${((have - want) / SPEED).toFixed(1)}s over the ${TARGET}s target; closing card cut to its minimum`);
    newLen = minLen;
  }
  const lastPiece = last.pieces[last.pieces.length - 1];
  const realEnd = Math.min(rawLen - 0.05, last.rec.S + newLen); // closing has no waits: 1:1 time
  lastPiece.b = realEnd;
  last.rec = { ...last.rec, E: realEnd };
  last.freeze = Math.max(0, newLen - (realEnd - last.rec.S));
  last.segLen = newLen;
  console.log(`target ${TARGET}s: closing card ${newLen.toFixed(2)}s (content ${(have / SPEED).toFixed(1)}s before adjustment)`);
}

await renderPngs(pngJobs);

// ---------------------------------------------------------------- render segments

const list = [];
for (const p of plans) {
  const out = `${SEGS}${p.id}.mp4`;
  const inputs = ['-ss', p.rec.S.toFixed(3), '-to', p.rec.E.toFixed(3), '-i', raw, '-i', p.audio];
  const overlays = [...p.caps];
  if (p.waitsOut.length) overlays.push({ file: BADGE, windows: p.waitsOut });
  for (const o of overlays) inputs.push('-loop', '1', '-t', p.segLen.toFixed(3), '-i', o.file);

  const k = p.pieces.length;
  let g = `[0:v]split=${k}${p.pieces.map((_, i) => `[s${i}]`).join('')};`;
  p.pieces.forEach((pc, i) => {
    const a = (pc.a - p.rec.S).toFixed(3), b = (pc.b - p.rec.S).toFixed(3);
    g += `[s${i}]trim=start=${a}:end=${b},setpts=(PTS-STARTPTS)/${pc.f.toFixed(4)}[q${i}];`;
  });
  g += `${p.pieces.map((_, i) => `[q${i}]`).join('')}concat=n=${k}:v=1:a=0,fps=${FPS},scale=1080:1920:flags=lanczos,setsar=1`;
  g += p.freeze > 0.01 ? `,tpad=stop_mode=clone:stop_duration=${p.freeze.toFixed(3)}[v0];` : '[v0];';
  let last = 'v0';
  overlays.forEach((o, i) => {
    const en = o.windows
      ? o.windows.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+')
      : `between(t,${o.a.toFixed(3)},${o.b.toFixed(3)})`;
    g += `[${last}][${i + 2}:v]overlay=0:0:eof_action=pass:enable='${en}'[o${i}];`;
    last = `o${i}`;
  });
  g += `[1:a]aresample=48000,apad=whole_dur=${p.segLen.toFixed(3)},atrim=0:${p.segLen.toFixed(3)},asetpts=PTS-STARTPTS[a]`;

  ff([...inputs, '-filter_complex', g, '-map', `[${last}]`, '-map', '[a]', '-t', p.segLen.toFixed(3),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', out]);
  list.push(`file '${out}'`);
  console.log(`${p.id.padEnd(20)} ${p.segLen.toFixed(2)}s  (voice ${p.d.toFixed(2)}s, ${p.waitsOut.length} wait${p.freeze > 0.01 ? `, hold +${p.freeze.toFixed(2)}s` : ''})`);
}

// ---------------------------------------------------------------- join + 1.1x

const listFile = `${SEGS}list.txt`;
writeFileSync(listFile, list.join('\n') + '\n');
const oneX = `${OUT}gildado-labs-demo${DRY ? '-dry' : ''}-1x.mp4`;
ff(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', oneX]);

const T = TARGET || probe(oneX) / SPEED;
const final = `${OUT}gildado-labs-demo${DRY ? '-dry' : ''}.mp4`;
ff(['-i', oneX, '-filter_complex',
  `[0:v]setpts=PTS/${SPEED},fps=${FPS},fade=t=in:st=0:d=0.5,fade=t=out:st=${(T - 0.9).toFixed(3)}:d=0.9[v];` +
  `[0:a]atempo=${SPEED},afade=t=in:st=0:d=0.2,afade=t=out:st=${(T - 0.9).toFixed(3)}:d=0.9[a]`,
  '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '192k', '-t', T.toFixed(3), '-movflags', '+faststart', final]);
console.log(`\n${final}  ${T.toFixed(1)}s at ${SPEED}x`);
