import fs from "node:fs";
import path from "node:path";

// Musik latar dibuat secara sintetis (tanpa unduhan, tanpa lisensi, tanpa risiko klaim Content ID) -> public/music/<id>.wav.
// Setiap lagu tersusun dari birama utuh dan ekor gemanya dililitkan ke awal, jadi bisa diputar berulang tanpa sambungan.
// Daftar suasana & keterangannya: MUSIK di config.ts.

const SR = 44100;

/* ============================== Dasar sintesis ============================== */

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);
const lcg = (seed: number) => {
  let x = seed >>> 0;
  return () => ((x = (1664525 * x + 1013904223) >>> 0) / 4294967296) * 2 - 1;
};

type Track = { L: Float32Array; R: Float32Array; n: number };
const track = (sec: number): Track => {
  const n = Math.ceil(sec * SR);
  return { L: new Float32Array(n), R: new Float32Array(n), n };
};

/** Tulis satu suara mono ke track pada detik `at`, dengan panning -1..1. Sampel melewati ujung dililitkan ke awal. */
function mix(t: Track, at: number, s: Float32Array, gain = 1, pan = 0) {
  const i0 = Math.round(at * SR);
  const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < s.length; i++) {
    const j = (i0 + i) % t.n;
    t.L[j] += s[i] * gl;
    t.R[j] += s[i] * gr;
  }
}

/** Envelope ADSR sederhana (detik), panjang total = hold + release. */
function adsr(n: number, a: number, d: number, sus: number, r: number, hold: number): Float32Array {
  const e = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let v: number;
    if (t < a) v = t / a;
    else if (t < a + d) v = 1 - (1 - sus) * ((t - a) / d);
    else if (t < hold) v = sus;
    else v = sus * Math.max(0, 1 - (t - hold) / r);
    e[i] = v;
  }
  return e;
}

/** Filter lowpass satu kutub (cutoff bisa berubah per sampel lewat fungsi). */
function lowpass(s: Float32Array, fc: number | ((i: number) => number)) {
  let y = 0;
  for (let i = 0; i < s.length; i++) {
    const f = typeof fc === "number" ? fc : fc(i);
    const k = 1 - Math.exp((-2 * Math.PI * f) / SR);
    y += k * (s[i] - y);
    s[i] = y;
  }
  return s;
}
function highpass(s: Float32Array, fc: number) {
  let y = 0, px = 0;
  const k = Math.exp((-2 * Math.PI * fc) / SR);
  for (let i = 0; i < s.length; i++) {
    y = k * (y + s[i] - px);
    px = s[i];
    s[i] = y;
  }
  return s;
}

type Wave = "saw" | "square" | "tri" | "sine" | "pulse25";
function osc(wave: Wave, f: number, n: number, detune = 0, phase0 = 0): Float32Array {
  const o = new Float32Array(n);
  let ph = phase0;
  const inc = (f * Math.pow(2, detune / 1200)) / SR;
  for (let i = 0; i < n; i++) {
    ph += inc;
    ph -= Math.floor(ph);
    o[i] =
      wave === "saw" ? 2 * ph - 1
      : wave === "square" ? (ph < 0.5 ? 1 : -1)
      : wave === "pulse25" ? (ph < 0.25 ? 1 : -1)
      : wave === "tri" ? 1 - 4 * Math.abs(ph - 0.5)
      : Math.sin(2 * Math.PI * ph);
  }
  return o;
}
const mul = (a: Float32Array, b: Float32Array) => {
  for (let i = 0; i < a.length; i++) a[i] *= b[i];
  return a;
};
const add = (a: Float32Array, b: Float32Array, g = 1) => {
  for (let i = 0; i < a.length; i++) a[i] += b[i] * g;
  return a;
};

/* ============================== Instrumen ============================== */

function kick(punch = 1): Float32Array {
  const n = Math.floor(SR * 0.45), o = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = 45 + 110 * Math.exp(-t * 28) * punch;
    ph += f / SR;
    o[i] = Math.sin(2 * Math.PI * ph) * Math.exp(-t * 7) + (t < 0.004 ? 0.4 * (1 - t / 0.004) : 0);
  }
  return o;
}
function snare(seed: number, tone = 190, decay = 16): Float32Array {
  const n = Math.floor(SR * 0.3), o = new Float32Array(n), rnd = lcg(seed);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    o[i] = rnd() * Math.exp(-t * decay) * 0.8 + Math.sin(2 * Math.PI * tone * t) * Math.exp(-t * 30) * 0.5;
  }
  return highpass(o, 180);
}
function clap(seed: number): Float32Array {
  const n = Math.floor(SR * 0.25), o = new Float32Array(n), rnd = lcg(seed);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const bursts = [0, 0.011, 0.022].reduce((a, b) => a + (t >= b ? Math.exp(-(t - b) * (b === 0.022 ? 18 : 120)) : 0), 0);
    o[i] = rnd() * bursts;
  }
  return lowpass(highpass(o, 900), 5000);
}
function hat(seed: number, open = false): Float32Array {
  const n = Math.floor(SR * (open ? 0.22 : 0.05)), o = new Float32Array(n), rnd = lcg(seed);
  for (let i = 0; i < n; i++) o[i] = rnd() * Math.exp((-i / SR) * (open ? 14 : 70));
  return highpass(highpass(o, 6000), 6000);
}
function tom(f0: number): Float32Array {
  const n = Math.floor(SR * 0.9), o = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (f0 * (1 + 0.6 * Math.exp(-t * 12))) / SR;
    o[i] = Math.sin(2 * Math.PI * ph) * Math.exp(-t * 4.5);
  }
  return o;
}
/** Shaker/vinyl lembut untuk lo-fi. */
function noiseBed(sec: number, seed: number, fc: number): Float32Array {
  const n = Math.floor(sec * SR), o = new Float32Array(n), rnd = lcg(seed);
  for (let i = 0; i < n; i++) o[i] = rnd() * (rnd() > 0.9995 ? 6 : 1);
  return lowpass(o, fc);
}

/** Pad: beberapa saw yang di-detune, lowpass, serangan pelan. */
function pad(notes: number[], sec: number, bright = 1600, attack = 0.6): Float32Array {
  const n = Math.floor((sec + 1.2) * SR);
  const o = new Float32Array(n);
  notes.forEach((m, k) => {
    for (const d of [-9, 0, 8]) add(o, osc("saw", hz(m), n, d, (k * 0.31 + d * 0.01) % 1), 0.22);
  });
  lowpass(o, (i) => bright * (0.6 + 0.4 * Math.sin((i / SR) * 0.9)));
  return mul(o, adsr(n, attack, 0.4, 0.85, 1.1, sec));
}
/** Pluck lembut (saw/square ber-envelope cepat + lowpass yang menutup). */
function pluck(m: number, len = 0.35, wave: Wave = "saw", bright = 4200): Float32Array {
  const n = Math.floor((len + 0.4) * SR);
  const o = add(osc(wave, hz(m), n), osc(wave, hz(m), n, 7), 0.6);
  lowpass(o, (i) => 300 + bright * Math.exp((-i / SR) * 9));
  return mul(o, adsr(n, 0.003, len, 0.0, 0.3, len));
}
/** Piano elektrik (FM sinus) untuk lo-fi. */
function epiano(m: number, len: number): Float32Array {
  const n = Math.floor((len + 0.8) * SR), o = new Float32Array(n), f = hz(m);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const idx = 1.6 * Math.exp(-t * 3.5);
    o[i] = Math.sin(2 * Math.PI * f * t + idx * Math.sin(2 * Math.PI * f * 2 * t)) * Math.exp(-t * 1.6);
  }
  return mul(o, adsr(n, 0.004, 0.1, 1, 0.5, len));
}
function bell(m: number): Float32Array {
  const n = Math.floor(2.5 * SR), o = new Float32Array(n), f = hz(m);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    o[i] = (Math.sin(2 * Math.PI * f * t + 2.2 * Math.exp(-t * 2) * Math.sin(2 * Math.PI * f * 3.5 * t)) * Math.exp(-t * 2.2));
  }
  return o;
}
function bass(m: number, len: number, wave: Wave = "saw", fc = 420): Float32Array {
  const n = Math.floor((len + 0.1) * SR);
  const o = add(osc(wave, hz(m), n), osc("sine", hz(m - 12), n), 0.7);
  lowpass(o, (i) => fc + 900 * Math.exp((-i / SR) * 14));
  return mul(o, adsr(n, 0.005, 0.15, 0.75, 0.08, len));
}
/** Suara chiptune: gelombang kotak/pulse tanpa filter, sedikit vibrato. */
function chip(m: number, len: number, wave: Wave = "square"): Float32Array {
  const n = Math.floor((len + 0.02) * SR), o = new Float32Array(n), f = hz(m);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (f * (1 + (t > 0.12 ? 0.006 * Math.sin(2 * Math.PI * 6 * t) : 0))) / SR;
    ph -= Math.floor(ph);
    o[i] = wave === "tri" ? 1 - 4 * Math.abs(ph - 0.5) : wave === "pulse25" ? (ph < 0.25 ? 1 : -1) : ph < 0.5 ? 1 : -1;
  }
  return mul(o, adsr(n, 0.002, 0.06, 0.7, 0.02, len));
}

/* ============================== Efek master ============================== */

/** Reverb Schroeder stereo (4 comb + 2 allpass per kanal), lilit di ujung agar loop mulus. */
function reverb(t: Track, wet: number, size = 1) {
  const run = (x: Float32Array, combs: number[], aps: number[]) => {
    const out = new Float32Array(x.length);
    for (const d0 of combs) {
      const d = Math.round(d0 * size), b = new Float32Array(d);
      let k = 0;
      // dua putaran: putaran pertama mengisi buffer dari ekor lagu (loop mulus)
      for (let pass = 0; pass < 2; pass++)
        for (let i = 0; i < x.length; i++) {
          const y = b[k];
          b[k] = x[i] + y * 0.8;
          k = (k + 1) % d;
          if (pass === 1) out[i] += y * 0.25;
        }
    }
    for (const d of aps) {
      const b = new Float32Array(d);
      let k = 0;
      for (let i = 0; i < out.length; i++) {
        const y = b[k], v = out[i] + y * 0.5;
        b[k] = v;
        out[i] = y - v * 0.5;
        k = (k + 1) % d;
      }
    }
    return out;
  };
  const wl = run(t.L, [1557, 1617, 1491, 1422], [225, 556]);
  const wr = run(t.R, [1580, 1640, 1516, 1443], [241, 579]);
  for (let i = 0; i < t.n; i++) {
    t.L[i] += wl[i] * wet;
    t.R[i] += wr[i] * wet;
  }
}

/** Kompres sederhana + soft clip + normalisasi ke -1 dB. */
function master(t: Track) {
  let peak = 0;
  for (let i = 0; i < t.n; i++) {
    t.L[i] = Math.tanh(t.L[i] * 1.2);
    t.R[i] = Math.tanh(t.R[i] * 1.2);
    peak = Math.max(peak, Math.abs(t.L[i]), Math.abs(t.R[i]));
  }
  const g = peak > 0 ? 0.89 / peak : 1;
  for (let i = 0; i < t.n; i++) {
    t.L[i] *= g;
    t.R[i] *= g;
  }
}

function toWav(t: Track): Buffer {
  const buf = Buffer.alloc(44 + t.n * 4);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + t.n * 4, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(t.n * 4, 40);
  for (let i = 0; i < t.n; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, t.L[i])) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, t.R[i])) * 32767), 46 + i * 4);
  }
  return buf;
}

/* ============================== Lagu ============================== */

/** Akor dari nada dasar (midi) dan kualitas. */
const chord = (root: number, q: "maj" | "min" | "maj7" | "min7" | "sus2" = "maj") =>
  ({ maj: [0, 4, 7], min: [0, 3, 7], maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10], sus2: [0, 2, 7] })[q].map((x) => root + x);

/** Ceria: pop ringan 112 BPM, C mayor I-V-vi-IV, pluck berarpeggio, tepuk di 2 & 4. */
function ceria(): Track {
  const bpm = 112, beat = 60 / bpm, bars = 24, t = track(bars * 4 * beat);
  const prog: [number, "maj" | "min"][] = [[60, "maj"], [55, "maj"], [57, "min"], [53, "maj"]];
  const K = kick(), C = clap(3), H = hat(5), HO = hat(9, true);
  for (let b = 0; b < bars; b++) {
    const [root, q] = prog[b % 4], at = b * 4 * beat, ch = chord(root, q);
    const sec = Math.floor(b / 8); // 0 intro, 1 utama, 2 utama+
    mix(t, at, pad(ch.map((m) => m - 12), 4 * beat, 1400), 0.32, 0);
    for (let k = 0; k < 8; k++) {
      const m = ch[[0, 1, 2, 1, 0, 2, 1, 2][k]] + (k % 4 === 3 ? 12 : 0);
      mix(t, at + k * 0.5 * beat, pluck(m + 12, 0.22), sec === 0 ? 0.16 : 0.22, k % 2 ? 0.35 : -0.35);
    }
    if (sec >= 1 || b >= 6) {
      for (let k = 0; k < 4; k++) mix(t, at + k * beat, K, 0.9);
      for (const k of [1, 3]) mix(t, at + k * beat, C, 0.35, 0.1);
      for (let k = 0; k < 8; k++) mix(t, at + (k + 0.5) * 0.5 * beat * 1, k % 2 ? HO : H, 0.12, 0.3);
      for (const [k, len] of [[0, 0.75], [1, 0.25], [1.5, 0.5], [2.5, 0.5], [3, 0.75]] as [number, number][])
        mix(t, at + k * beat, bass(root - 24, len * beat), 0.42);
    }
    if (sec === 2) {
      const mel = [ch[2] + 12, ch[1] + 12, ch[0] + 12, ch[1] + 12];
      mel.forEach((m, k) => mix(t, at + k * beat, pluck(m + 12, 0.5 * beat, "square", 2600), 0.09, 0.2));
    }
  }
  reverb(t, 0.28);
  master(t);
  return t;
}

/** Tenang: lo-fi 76 BPM berayun, piano elektrik maj7, drum lembut, desis piringan hitam. */
function tenang(): Track {
  const bpm = 76, beat = 60 / bpm, bars = 16, t = track(bars * 4 * beat);
  const prog: [number, "maj7" | "min7"][] = [[53, "maj7"], [57, "min7"], [50, "min7"], [55, "maj7"]];
  const K = kick(0.6), S = snare(11, 170, 22), H = hat(4);
  const swing = (k: number) => (k % 2 ? 0.08 * beat : 0);
  for (let b = 0; b < bars; b++) {
    const [root, q] = prog[b % 4], at = b * 4 * beat, ch = chord(root, q);
    ch.forEach((m, k) => mix(t, at + k * 0.03, epiano(m, 3.6 * beat), 0.17, (k - 1.5) * 0.3));
    mix(t, at + 2.5 * beat, epiano(ch[3] + 12, beat), 0.08, 0.4);
    if (b >= 2) {
      for (const k of [0, 2.5]) mix(t, at + k * beat, K, 0.7);
      for (const k of [1, 3]) mix(t, at + k * beat, S, 0.28);
      for (let k = 0; k < 8; k++) mix(t, at + k * 0.5 * beat + swing(k), H, 0.07, -0.2);
      mix(t, at, bass(root - 24, 1.5 * beat, "sine", 300), 0.5);
      mix(t, at + 2.5 * beat, bass(root - 24 + 7, beat, "sine", 300), 0.4);
    }
  }
  const nb = noiseBed(t.n / SR, 21, 3500);
  mix(t, 0, nb, 0.012, 0);
  reverb(t, 0.32, 1.2);
  // sedikit "tape": potong frekuensi tinggi
  lowpass(t.L, 7000);
  lowpass(t.R, 7000);
  master(t);
  return t;
}

/** Epik: sinematik 88 BPM, D minor i-VI-III-VII, ostinato senar, taiko, pad yang membesar. */
function epik(): Track {
  const bpm = 88, beat = 60 / bpm, bars = 16, t = track(bars * 4 * beat);
  const prog: [number, "min" | "maj"][] = [[50, "min"], [46, "maj"], [53, "maj"], [48, "maj"]];
  const T1 = tom(70), T2 = tom(95), K = kick(1.2), S = snare(7, 160, 9);
  for (let b = 0; b < bars; b++) {
    const [root, q] = prog[b % 4], at = b * 4 * beat, ch = chord(root, q);
    const big = b >= 8;
    mix(t, at, pad([...ch, ch[0] + 12], 4 * beat, big ? 2400 : 1200, 1.0), big ? 0.34 : 0.26, 0);
    for (let k = 0; k < 16; k++) {
      const m = (k % 4 === 0 ? ch[0] : k % 4 === 2 ? ch[2] : ch[1]) - 12;
      mix(t, at + k * 0.25 * beat, pluck(m, 0.2 * beat, "saw", 2000), 0.13, k % 2 ? 0.4 : -0.4);
    }
    for (const k of [0, 1.5, 2, 3.5]) mix(t, at + k * beat, k % 2 ? T2 : T1, 0.55, k % 2 ? 0.25 : -0.25);
    if (big) {
      mix(t, at, K, 0.8);
      mix(t, at + 2 * beat, S, 0.4);
      mix(t, at, bass(root - 24, 4 * beat, "saw", 260), 0.4);
      if (b % 4 === 3) for (let k = 0; k < 8; k++) mix(t, at + 2 * beat + k * 0.25 * beat, S, 0.1 + k * 0.04);
    }
  }
  reverb(t, 0.42, 1.4);
  master(t);
  return t;
}

/** Misteri: gelap 70 BPM, A minor, denyut bas rendah, lonceng jarang, detak jam. */
function misteri(): Track {
  const bpm = 70, beat = 60 / bpm, bars = 16, t = track(bars * 4 * beat);
  const prog: [number, "min" | "sus2" | "maj"][] = [[57, "min"], [53, "maj"], [57, "min"], [52, "sus2"]];
  const H = hat(31), rnd = lcg(77);
  for (let b = 0; b < bars; b++) {
    const [root, q] = prog[b % 4], at = b * 4 * beat, ch = chord(root, q);
    mix(t, at, pad(ch.map((m) => m - 12), 4 * beat, 700, 1.4), 0.36, 0);
    for (let k = 0; k < 8; k++) mix(t, at + k * 0.5 * beat, bass(root - 24, 0.35 * beat, "saw", 160), 0.3 + (k % 2 ? 0 : 0.1));
    for (let k = 0; k < 4; k++) mix(t, at + k * beat, H, k % 2 ? 0.05 : 0.08, 0.5);
    if (b % 2 === 1) {
      const m = ch[Math.floor(Math.abs(rnd()) * 3)] + 24;
      mix(t, at + (1 + Math.floor(Math.abs(rnd()) * 2)) * beat, bell(m), 0.12, rnd() * 0.6);
    }
  }
  reverb(t, 0.55, 1.6);
  master(t);
  return t;
}

/** Chiptune: game 8-bit 140 BPM, melodi kotak, bas segitiga, drum noise (cocok untuk gaya Pixel Retro). */
function chiptune(): Track {
  const bpm = 140, beat = 60 / bpm, bars = 16, t = track(bars * 4 * beat);
  const prog: [number, "maj" | "min"][] = [[60, "maj"], [57, "min"], [53, "maj"], [55, "maj"]];
  // melodi 2 birama per akor-pasang, derajat tangga nada mayor C (0=C)
  const scale = [0, 2, 4, 5, 7, 9, 11];
  const deg = (d: number) => 72 + Math.floor(d / 7) * 12 + scale[((d % 7) + 7) % 7];
  const motifA = [4, -1, 4, 5, 7, -1, 5, 4, 2, -1, 2, 4, 5, 4, 2, 0];
  const motifB = [7, -1, 9, 7, 5, -1, 4, 5, 7, 7, 9, 11, 9, -1, 7, -1];
  const nz = (len: number, seed: number, dec: number) => {
    const n = Math.floor(len * SR), o = new Float32Array(n), r = lcg(seed);
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (i % 4 === 0) v = r(); // noise "8-bit": sampel ditahan
      o[i] = v * Math.exp((-i / SR) * dec);
    }
    return o;
  };
  const KN = nz(0.12, 3, 30), SN = nz(0.18, 8, 14), HN = nz(0.04, 5, 80);
  for (let b = 0; b < bars; b++) {
    const [root, q] = prog[b % 4], at = b * 4 * beat, ch = chord(root, q);
    const motif = Math.floor(b / 4) % 2 === 0 ? motifA : motifB;
    if (b >= 2)
      motif.forEach((d, k) => {
        if (d < 0) return;
        const shift = b % 4 === 1 ? -2 : b % 4 === 2 ? -3 : b % 4 === 3 ? -1 : 0;
        mix(t, at + k * 0.25 * beat, chip(deg(d + shift), 0.22 * beat, "square"), 0.12, 0.15);
      });
    for (let k = 0; k < 8; k++) mix(t, at + k * 0.5 * beat, chip(root - 12 + (k % 2 ? 12 : 0), 0.45 * beat, "tri"), 0.3, 0);
    for (let k = 0; k < 16; k++) mix(t, at + k * 0.25 * beat, chip(ch[k % 3] + 12, 0.2 * beat, "pulse25"), 0.05, -0.3);
    for (const k of [0, 2]) mix(t, at + k * beat, KN, 0.3);
    for (const k of [1, 3]) mix(t, at + k * beat, SN, 0.25);
    for (let k = 0; k < 8; k++) mix(t, at + (k + 0.5) * 0.5 * beat, HN, 0.08);
  }
  reverb(t, 0.12, 0.8);
  master(t);
  return t;
}

export const LAGU: Record<string, { bpm: number; buat: () => Track }> = {
  ceria: { bpm: 112, buat: ceria },
  tenang: { bpm: 76, buat: tenang },
  epik: { bpm: 88, buat: epik },
  misteri: { bpm: 70, buat: misteri },
  chiptune: { bpm: 140, buat: chiptune },
};

/** Tempo lagu dari path job.music ("music/epik.wav"); undefined = bukan lagu Studio (tempo tidak diketahui). */
export const bpmOf = (music?: string | null): number | undefined => (music ? LAGU[music.replace(/^.*\//, "").replace(/\.\w+$/, "")]?.bpm : undefined);

/** Pastikan semua lagu ada di public/music (dibuat sekali, beberapa detik per lagu; image Docker sudah membuatnya saat build). */
export function ensureMusik(publicDir: string): void {
  const dir = path.join(publicDir, "music");
  fs.mkdirSync(dir, { recursive: true });
  for (const [id, l] of Object.entries(LAGU)) {
    const file = path.join(dir, `${id}.wav`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, toWav(l.buat()));
  }
}

/** Cuplikan ringan untuk tombol dengar di form: 20 detik pertama, mono 22,05 kHz (~0,9 MB, bukan 5-10 MB). */
const cuplikanCache = new Map<string, Buffer>();
export function cuplikanMusik(publicDir: string, id: string): Buffer | null {
  if (!LAGU[id]) return null;
  const hit = cuplikanCache.get(id);
  if (hit) return hit;
  ensureMusik(publicDir);
  const src = fs.readFileSync(path.join(publicDir, "music", `${id}.wav`));
  const frames = Math.min((src.length - 44) / 4, 20 * SR);
  const n = Math.floor(frames / 2);
  const t = { L: new Float32Array(n), R: new Float32Array(0), n };
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let k = 0; k < 2; k++) v += src.readInt16LE(44 + (i * 2 + k) * 4) + src.readInt16LE(46 + (i * 2 + k) * 4);
    t.L[i] = v / 4 / 32768;
  }
  // fade-out 1 detik di ujung cuplikan
  for (let i = Math.max(0, n - SR / 2); i < n; i++) t.L[i] *= (n - i) / (SR / 2);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR / 2, 24);
  buf.writeUInt32LE(SR, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, t.L[i])) * 32767), 44 + i * 2);
  cuplikanCache.set(id, buf);
  return buf;
}

// `npx tsx automation/musik.ts` (dipakai Dockerfile): buat semua lagu ke public/music.
if (process.argv[1]?.replace(/\\/g, "/").endsWith("automation/musik.ts")) ensureMusik(path.join(process.cwd(), "public"));
