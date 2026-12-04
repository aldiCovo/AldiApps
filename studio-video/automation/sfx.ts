import fs from "node:fs";
import path from "node:path";

// Efek suara dibuat secara sintetis (tanpa unduhan, tanpa lisensi) -> public/sfx/*.wav. Daftar & keterangannya: SFX di config.ts.
const SR = 44100;

function toWav(samples: Float32Array): Buffer {
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  const gain = peak > 0 ? 0.8 / peak : 1;
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s * gain)) * 32767), 44 + i * 2));
  return buf;
}

// Pseudo-random deterministik.
function lcg(seed: number) {
  let x = seed >>> 0;
  return () => ((x = (1664525 * x + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}

/** Noise yang disaring band-pass dengan frekuensi tengah menyapu naik lalu turun. */
function whoosh(): Float32Array {
  const dur = 0.5;
  const n = Math.floor(SR * dur);
  const out = new Float32Array(n);
  const rnd = lcg(7);
  let low = 0;
  let band = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const fc = 250 + 3200 * Math.sin(Math.PI * Math.pow(t, 0.8));
    const f = 2 * Math.sin((Math.PI * fc) / SR);
    const x = rnd();
    low += f * band;
    const high = x - low - 0.9 * band;
    band += f * high;
    const env = t < 0.4 ? Math.pow(t / 0.4, 2) : Math.pow(1 - (t - 0.4) / 0.6, 2.2);
    out[i] = band * env;
  }
  return out;
}

/** Sinus pendek yang nadanya turun cepat (pop/bubble). */
function pop(): Float32Array {
  const dur = 0.12;
  const n = Math.floor(SR * dur);
  const out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const freq = 260 + 900 * Math.exp(-t * 40);
    ph += (2 * Math.PI * freq) / SR;
    out[i] = Math.sin(ph) * Math.exp(-t * 32) * Math.min(1, i / 60);
  }
  return out;
}

/** Klik pendek bernada tinggi. */
function tick(): Float32Array {
  const dur = 0.05;
  const n = Math.floor(SR * dur);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] = (Math.sin(2 * Math.PI * 2400 * t) * 0.7 + Math.sin(2 * Math.PI * 3800 * t) * 0.3) * Math.exp(-t * 120);
  }
  return out;
}

const buf = (sec: number) => new Float32Array(Math.floor(SR * sec));
const env = (t: number, a: number, d: number, len: number) => (t < a ? t / a : t > len - d ? Math.max(0, (len - t) / d) : 1);

/** Bunyi bip pendek bernada (layar komputer, hitung mundur). */
function tone(out: Float32Array, at: number, freq: number, dur: number, amp = 1) {
  const i0 = Math.floor(at * SR);
  for (let i = 0; i < dur * SR && i0 + i < out.length; i++) {
    const t = i / SR;
    out[i0 + i] += amp * Math.sin(2 * Math.PI * freq * t) * Math.min(1, t / 0.005) * Math.min(1, (dur - t) / 0.02);
  }
}

function beep(): Float32Array {
  const o = buf(0.2);
  tone(o, 0, 1000, 0.18);
  return o;
}

/** Hitung mundur: tiga bip lalu satu bip panjang bernada tinggi. */
function hitungmundur(): Float32Array {
  const o = buf(3.7);
  [0, 1, 2].forEach((t) => tone(o, t, 880, 0.16));
  tone(o, 3, 1320, 0.6);
  return o;
}

/** Gemuruh roket / mesin besar: derau coklat + getaran frekuensi rendah. */
function gemuruh(): Float32Array {
  const len = 3.5, o = buf(len), rnd = lcg(11);
  let brown = 0, lp = 0, wob = 0;
  for (let i = 0; i < o.length; i++) {
    const t = i / SR;
    brown = brown * 0.995 + rnd() * 0.08;
    lp += 0.05 * (rnd() - lp);
    wob += 0.0005 * (rnd() - wob);
    const sub = Math.sin(2 * Math.PI * 42 * t + Math.sin(2 * Math.PI * 3 * t)) * (0.5 + wob * 8);
    o[i] = (brown * 1.6 + lp * 0.5 + sub * 0.35) * env(t, 0.6, 1.0, len);
  }
  return o;
}

/** Dentuman sinematik (benturan, pendaratan, pertanyaan muncul). */
function dentum(): Float32Array {
  const len = 1.8, o = buf(len), rnd = lcg(5);
  let ph = 0, lp = 0;
  for (let i = 0; i < o.length; i++) {
    const t = i / SR;
    const f = 35 + 95 * Math.exp(-t * 6);
    ph += (2 * Math.PI * f) / SR;
    lp += 0.08 * (rnd() - lp);
    o[i] = Math.sin(ph) * Math.exp(-t * 2.2) + lp * 1.6 * Math.exp(-t * 14);
  }
  return o;
}

/** Alarm dua nada bergantian. */
function alarm(): Float32Array {
  const len = 1.6, o = buf(len);
  for (let i = 0; i < o.length; i++) {
    const t = i / SR;
    const f = Math.floor(t / 0.2) % 2 ? 660 : 880;
    const x = Math.sin(2 * Math.PI * f * t);
    o[i] = (x + 0.3 * Math.sin(6 * Math.PI * f * t)) * 0.6 * env(t, 0.01, 0.1, len);
  }
  return o;
}

/** Denyut peringatan rendah (bahan bakar kritis, bahaya). */
function peringatan(): Float32Array {
  const o = buf(1.9);
  [0, 0.6, 1.2].forEach((at) => {
    tone(o, at, 440, 0.35, 0.8);
    tone(o, at, 220, 0.35, 0.5);
  });
  return o;
}

/** Desis statis radio dengan kresek acak. */
function statis(): Float32Array {
  const len = 1.3, o = buf(len), rnd = lcg(9);
  let low = 0, band = 0;
  const f = 2 * Math.sin((Math.PI * 2200) / SR);
  for (let i = 0; i < o.length; i++) {
    const t = i / SR;
    const x = rnd();
    low += f * band;
    band += f * (x - low - 0.5 * band);
    const crackle = rnd() > 0.997 ? rnd() * 3 : 0;
    o[i] = (band * 0.8 + crackle) * env(t, 0.03, 0.15, len) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 7 * t));
  }
  return o;
}

/** Bunyi mekanis logam (pemisahan tahap roket, pintu, pengunci). */
function mekanik(): Float32Array {
  const len = 0.8, o = buf(len), rnd = lcg(3);
  for (let i = 0; i < o.length; i++) {
    const t = i / SR;
    const ring = [520, 1370, 2210].reduce((a, f, k) => a + Math.sin(2 * Math.PI * f * t) * Math.exp(-t * (9 + k * 6)) / (k + 1), 0);
    const thunk = Math.sin(2 * Math.PI * 90 * t) * Math.exp(-t * 18);
    o[i] = ring * 0.5 + thunk + rnd() * Math.exp(-t * 120) * 0.8;
  }
  return o;
}

/** Dua langkah kaki lembut. */
function langkah(): Float32Array {
  const o = buf(0.9), rnd = lcg(4);
  for (const at of [0, 0.45]) {
    let lp = 0;
    const i0 = Math.floor(at * SR);
    for (let i = 0; i < 0.25 * SR; i++) {
      const t = i / SR;
      lp += 0.06 * (rnd() - lp);
      o[i0 + i] += (lp * 2 + Math.sin(2 * Math.PI * 85 * t) * 0.6) * Math.exp(-t * 22);
    }
  }
  return o;
}

/** Desir debu/pasir yang mengembang pelan. */
function debu(): Float32Array {
  const len = 2, o = buf(len), rnd = lcg(8);
  let lp = 0;
  for (let i = 0; i < o.length; i++) {
    const t = i / SR;
    lp += 0.12 * (rnd() - lp);
    o[i] = lp * Math.sin(Math.PI * Math.min(1, t / len)) ** 1.5;
  }
  return o;
}

/** Suasana angin / ruang hampa yang bergerak pelan. */
function angin(): Float32Array {
  const len = 4, o = buf(len), rnd = lcg(12);
  let low = 0, band = 0;
  for (let i = 0; i < o.length; i++) {
    const t = i / SR;
    const fc = 450 + 300 * Math.sin(2 * Math.PI * 0.35 * t);
    const f = 2 * Math.sin((Math.PI * fc) / SR);
    low += f * band;
    band += f * (rnd() - low - 0.3 * band);
    o[i] = band * env(t, 1.0, 1.2, len);
  }
  return o;
}

/** Denting lonceng dua nada (sukses, momen kagum). */
function ding(): Float32Array {
  const len = 1.4, o = buf(len);
  for (let i = 0; i < o.length; i++) {
    const t = i / SR;
    const a = Math.sin(2 * Math.PI * 1046.5 * t) * Math.exp(-t * 4);
    const t2 = t - 0.14;
    const b = t2 > 0 ? Math.sin(2 * Math.PI * 1568 * t2) * Math.exp(-t2 * 3.5) + 0.3 * Math.sin(2 * Math.PI * 3136 * t2) * Math.exp(-t2 * 8) : 0;
    o[i] = (a + b) * Math.min(1, t / 0.003);
  }
  return o;
}

export function ensureSfx(publicDir: string): void {
  const dir = path.join(publicDir, "sfx");
  fs.mkdirSync(dir, { recursive: true });
  const files: Record<string, () => Float32Array> = { whoosh, pop, tick, beep, hitungmundur, gemuruh, dentum, alarm, peringatan, statis, mekanik, langkah, debu, angin, ding };
  for (const [name, gen] of Object.entries(files)) {
    const file = path.join(dir, `${name}.wav`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, toWav(gen()));
  }
}
