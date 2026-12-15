// The README demo's score (see record.mjs): four soft chords going round, a tick where the reviewer
// clicks and a two-note chime where a step begins. Synthesized here, so the video needs no audio file.

const RATE = 48000;

/** Mono 32-bit float samples at 48 kHz, `seconds` long, as a Buffer. `clicks` and `chimes` are in seconds. */
export function score({ seconds, clicks, chimes }) {
  const samples = new Float32Array(Math.round(RATE * seconds));

  /** A plucked tone: MIDI note `n` at `t` seconds, dying away over about `decay` seconds. */
  function note(t, n, volume, decay, attack = 0.006) {
    const frequency = 440 * 2 ** ((n - 69) / 12);
    const from = Math.round(RATE * t);
    for (let i = 0; i < RATE * decay * 7 && from + i < samples.length; i++) {
      if (from + i < 0) continue;
      const s = i / RATE;
      const x = 2 * Math.PI * frequency * s;
      samples[from + i] += volume * Math.min(1, s / attack) * Math.exp(-s / decay) * (Math.sin(x) + 0.23 * Math.sin(2.003 * x) + 0.095 * Math.sin(3 * x));
    }
  }

  // A bar is two seconds: a bass note under a chord, a few notes of it an octave up, and a pulse.
  const chords = [[38, 57, 61, 64, 66], [33, 56, 59, 61, 64], [35, 54, 57, 61, 64], [30, 54, 56, 57, 61]];
  const bars = Math.floor((seconds - 1.5) / 2);
  for (let bar = 0; bar <= bars; bar++) {
    const t = bar * 2;
    const last = bar === bars;
    const [bass, ...chord] = chords[last ? 0 : bar % 4];
    note(t, bass, 0.155, 0.61, 0.022);
    chord.forEach((n, i) => note(t + i * 0.027, n, 0.047, 0.76, 0.13));
    if (last) break;
    for (const [beat, i] of [[0, 2], [0.75, 3], [1.25, 1], [1.625, 0]]) if (bar % 2 === 0 || beat !== 1.625) note(t + beat, chord[i] + 12, 0.05, 0.195);
    note(t + 1.25, bass + 12, 0.059, 0.19);
    for (const beat of [0, 0.5, 1, 1.5]) note(t + beat, 33, 0.088, 0.05, 0.002);
  }
  for (const t of clicks) {
    note(t, 86, 0.092, 0.018, 0.001);
    note(t + 0.034, 78, 0.063, 0.023, 0.001);
  }
  for (const t of chimes) {
    note(t, 81, 0.063, 0.22);
    note(t + 0.132, 88, 0.045, 0.36);
  }
  // Fades out over the last second, and never clips.
  const peak = samples.reduce((max, s) => Math.max(max, Math.abs(s)), 0);
  const gain = peak > 0.95 ? 0.95 / peak : 1;
  for (let i = 0; i < samples.length; i++) samples[i] *= gain * Math.min(1, (samples.length - i) / RATE);
  return Buffer.from(samples.buffer);
}
