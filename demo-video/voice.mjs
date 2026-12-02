// Prepares YOUR narration for the edit: trims silence at both ends, evens out loudness,
// converts to 48 kHz WAV and measures each line.
//
//   node voice.mjs <folder-with-your-clips>
//
// Clips must be named after the scene ids in script.json, e.g. 01-intro.m4a, 02-problem.m4a …
// (any of .m4a .wav .mp3 .aiff .caf). Output: out/audio/voice/<id>.wav + durations.json
// Then:  node build.mjs --audio out/audio/voice

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const src = process.argv[2];
if (!src) { console.error('usage: node voice.mjs <folder-with-your-clips>'); process.exit(1); }
const script = JSON.parse(readFileSync(new URL('./script.json', import.meta.url)));
const out = new URL('./out/audio/voice/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const tts = JSON.parse(readFileSync(new URL('./out/audio/tts/durations.json', import.meta.url)));
const probe = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());

const files = readdirSync(src);
const durations = {};
let missing = 0;
for (const s of script.scenes) {
  const hit = files.find((f) => f.startsWith(s.id + '.') && /\.(m4a|wav|mp3|aiff|aif|caf)$/i.test(f));
  if (!hit) { console.log(`MISSING  ${s.id}`); missing++; continue; }
  const wav = `${out}${s.id}.wav`;
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', `${src.replace(/\/?$/, '/')}${hit}`, '-af',
    'highpass=f=80,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.12,areverse,acompressor=threshold=-20dB:ratio=3:attack=5:release=80,loudnorm=I=-16:TP=-1.5:LRA=7',
    '-ar', '48000', '-ac', '2', wav]);
  durations[s.id] = Number(probe(wav).toFixed(3));
  const diff = durations[s.id] - tts[s.id];
  console.log(`${s.id.padEnd(20)} ${durations[s.id].toFixed(2)}s  (Mac voice ${tts[s.id].toFixed(2)}s, ${diff >= 0 ? '+' : ''}${diff.toFixed(2)}s)`);
}
writeFileSync(`${out}durations.json`, JSON.stringify(durations, null, 2));
console.log(missing ? `\n${missing} clip(s) missing` : `\nready: node build.mjs --audio out/audio/voice`);
