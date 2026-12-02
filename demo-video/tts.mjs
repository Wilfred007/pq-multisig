// Generates one narration clip per scene with macOS `say`, normalised to 48 kHz stereo WAV.
//   node tts.mjs            -> out/audio/tts/<id>.wav + out/audio/tts/durations.json
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';

const script = JSON.parse(readFileSync(new URL('./script.json', import.meta.url)));
const dir = new URL('./out/audio/tts/', import.meta.url).pathname;
mkdirSync(dir, { recursive: true });

const probe = (f) =>
  Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString().trim());

const durations = {};
for (const s of script.scenes) {
  const aiff = `${dir}${s.id}.aiff`;
  const wav = `${dir}${s.id}.wav`;
  execFileSync('say', ['-v', script.voice, '-r', String(script.rate), '-o', aiff, s.speech]);
  // trim leading/trailing silence, light compression + loudness normalisation for a clean voice track
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', aiff, '-af',
    'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05,areverse,silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.08,areverse,acompressor=threshold=-20dB:ratio=3:attack=5:release=80,loudnorm=I=-16:TP=-1.5:LRA=7',
    '-ar', '48000', '-ac', '2', wav]);
  rmSync(aiff);
  durations[s.id] = Number(probe(wav).toFixed(3));
  console.log(s.id.padEnd(20), durations[s.id].toFixed(2) + 's');
}
writeFileSync(`${dir}durations.json`, JSON.stringify(durations, null, 2));
const total = Object.values(durations).reduce((a, b) => a + b, 0);
console.log(`speech total ${total.toFixed(1)}s -> ${(total / 1.1).toFixed(1)}s at 1.1x`);
