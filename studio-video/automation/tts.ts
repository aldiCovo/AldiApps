import fs from "node:fs";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { env } from "./env";

const BITRATE = 96000; // MP3 CBR, jadi durasi = ukuran file * 8 / bitrate

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** Kata yang diucapkan, waktu dalam detik dari awal audio. */
export type TimedWord = { text: string; start: number; end: number };

// Metadata WordBoundary Edge TTS: Offset & Duration dalam satuan 100 nanodetik.
function parseWordBoundaries(raw: string): TimedWord[] {
  const re = /"Offset"\s*:\s*(\d+)\s*,\s*"Duration"\s*:\s*(\d+)\s*,\s*"text"\s*:\s*\{\s*"Text"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  const words: TimedWord[] = [];
  for (const m of raw.matchAll(re)) {
    let text = m[3];
    try {
      text = JSON.parse(`"${m[3]}"`);
    } catch {
      /* biarkan apa adanya */
    }
    const start = Number(m[1]) / 1e7;
    words.push({ text, start, end: start + Number(m[2]) / 1e7 });
  }
  return words.sort((a, b) => a.start - b.start);
}

/**
 * Buat file mp3 narasi (Edge TTS). Kembalikan durasi (detik) + timing per kata.
 * Koneksi ke Edge kadang putus di tengah (ETIMEDOUT, "no turn.end received"), jadi dicoba sampai 6x dengan jeda (total jeda ±50 detik).
 */
export async function synthesize(text: string, outFile: string, voice?: string, log?: (m: string) => void): Promise<{ seconds: number; words: TimedWord[] }> {
  const waits = [2000, 5000, 10000, 15000, 20000];
  for (let attempt = 1; ; attempt++) {
    try {
      return await synthesizeOnce(text, outFile, voice);
    } catch (e) {
      if (attempt > waits.length) throw new Error(`Suara Edge TTS gagal ${attempt}x: ${(e as Error).message}`);
      log?.(`Suara Edge TTS terputus (${(e as Error).message.slice(0, 120)}), coba lagi ${attempt + 1}/${waits.length + 1}...`);
      await new Promise((r) => setTimeout(r, waits[attempt - 1]));
    }
  }
}

async function synthesizeOnce(text: string, outFile: string, voice?: string): Promise<{ seconds: number; words: TimedWord[] }> {
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(voice || env("TTS_VOICE", "id-ID-GadisNeural"), OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3, {
      wordBoundaryEnabled: true,
    });
    const { audioStream, metadataStream } = tts.toStream(escapeXml(text), { rate: env("TTS_RATE", "+10%") });
    const chunks: Buffer[] = [];
    let meta = "";
    const metaDone = new Promise<void>((resolve) => {
      if (!metadataStream) return resolve();
      metadataStream.on("data", (d: Buffer) => (meta += d.toString()));
      metadataStream.on("end", () => resolve());
      metadataStream.on("close", () => resolve());
      setTimeout(resolve, 15000);
    });
    await new Promise<void>((resolve, reject) => {
      audioStream.on("data", (d: Buffer) => chunks.push(d));
      audioStream.on("close", () => resolve());
      audioStream.on("end", () => resolve());
      audioStream.on("error", reject);
    });
    await Promise.race([metaDone, new Promise((r) => setTimeout(r, 1500))]);
    const buf = Buffer.concat(chunks);
    if (buf.length < 1000) throw new Error("Audio TTS kosong, cek koneksi internet.");
    fs.writeFileSync(outFile, buf);
    return { seconds: (buf.length * 8) / BITRATE, words: parseWordBoundaries(meta) };
  } finally {
    tts.close();
  }
}

// ---------------------------------------------------------------- narasi utuh (intonasi mengalir antar scene)

/** Kata narasi + scene asalnya. */
export type SceneTimedWord = TimedWord & { scene: number };
export type Narration = { file: string; seconds: number; words: SceneTimedWord[] };

const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const isGemini = (voice: string) => voice.startsWith("gemini:");
export const geminiReady = () => Boolean(process.env.GEMINI_API_KEY);

/**
 * Bacakan SELURUH narasi dalam satu tarikan agar intonasi menyambung seperti orang bercerita, lalu tandai setiap kata
 * dengan scene asalnya. outBase tanpa ekstensi; ekstensi (.mp3 / .wav) dipilih sesuai mesin suara.
 */
export async function narrate(
  scenes: string[],
  outBase: string,
  voice: string,
  style: string,
  log?: (m: string) => void,
  bahasa: "id" | "en" = "id",
): Promise<Narration> {
  const text = scenes.map((s) => s.trim()).join(" ");
  if (isGemini(voice)) {
    const name = voice.slice("gemini:".length);
    try {
      const file = outBase + ".wav";
      const { pcm, rate } = await geminiSpeak(text, name, style, log);
      fs.writeFileSync(file, wav(pcm, rate));
      const tokens = scenes.flatMap((s, i) => s.trim().split(/\s+/).filter(Boolean).map((t) => ({ text: t, scene: i })));
      return { file, seconds: pcm.length / rate, words: alignWords(pcm, rate, tokens) };
    } catch (e) {
      // Jangan gagalkan seluruh video karena Gemini: pakai suara Edge gratis dengan gender & bahasa yang sama.
      const male = ["Puck", "Charon", "Orus", "Fenrir", "Enceladus", "Iapetus", "Algenib", "Rasalgethi", "Alnilam", "Schedar", "Achird", "Zubenelgenubi", "Sadachbia", "Sadaltager", "Umbriel", "Algieba"].includes(name);
      voice = bahasa === "en" ? (male ? "en-US-AndrewMultilingualNeural" : "en-US-AvaMultilingualNeural") : male ? "id-ID-ArdiNeural" : "id-ID-GadisNeural";
      log?.(`${(e as Error).message} -> pakai suara cadangan ${voice}.`);
    }
  }
  const file = outBase + ".mp3";
  const { seconds, words } = await synthesize(text, file, voice, log);
  return { file, seconds, words: assignScenes(words, scenes) };
}

/** Kata dari Edge TTS -> scene, dengan menghitung huruf/angka yang sudah terpakai per scene. */
function assignScenes(words: TimedWord[], scenes: string[]): SceneTimedWord[] {
  const lens = scenes.map((s) => norm(s).length);
  let i = 0;
  let used = 0;
  return words.map((w) => {
    while (i < lens.length - 1 && used >= lens[i] - 1) {
      i++;
      used = 0;
    }
    used += norm(w.text).length;
    return { ...w, scene: i };
  });
}

// ---------------------------------------------------------------- Gemini TTS (suara natural, bisa diarahkan gayanya)

async function geminiSpeak(text: string, voiceName: string, style: string, log?: (m: string) => void): Promise<{ pcm: Int16Array; rate: number }> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("Suara Gemini belum disetel (GEMINI_API_KEY kosong). Pilih suara Ardi/Gadis.");
  const model = env("GEMINI_TTS_MODEL", "gemini-2.5-flash-preview-tts");
  const prompt =
    `Read the following narration aloud exactly as written, in its own language, like a real person telling a story to a friend: ` +
    `natural and warm, lively intonation, varied pace, natural breaths and short pauses at punctuation, never like a news reader. ` +
    `Speaking style: ${style}.\n\n${text}`;
  let last = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    let res: Response;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } },
        }),
        signal: AbortSignal.timeout(180_000),
      });
    } catch (e) {
      // Koneksi putus/timeout ("fetch failed"): coba lagi seperti error 5xx.
      const c = (e as { cause?: { code?: string } }).cause?.code;
      last = `koneksi gagal (${c ?? (e as Error).message})`;
      await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
      continue;
    }
    if (res.ok) {
      const j = (await res.json()) as {
        candidates?: { finishReason?: string; content?: { parts?: { text?: string; inlineData?: { mimeType?: string; data?: string } }[] } }[];
        promptFeedback?: { blockReason?: string };
      };
      const cand = j.candidates?.[0];
      const part = cand?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
      if (!part?.data) {
        // Model TTS preview kadang membalas 200 tanpa audio (finishReason OTHER / malah teks); biasanya berhasil bila dicoba lagi.
        const why = j.promptFeedback?.blockReason ?? cand?.finishReason ?? (cand?.content?.parts?.some((p) => p.text) ? "membalas teks" : "kosong");
        last = `tidak mengembalikan audio (${why})`;
        if (attempt < 3) log?.(`Gemini TTS ${last}, coba lagi ${attempt + 2}/4...`);
        await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
        continue;
      }
      const rate = Number(/rate=(\d+)/.exec(part.mimeType ?? "")?.[1] ?? 24000);
      const buf = Buffer.from(part.data, "base64");
      return { pcm: new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)), rate };
    }
    last = `${res.status} ${(await res.text()).slice(0, 300)}`;
    if (res.status !== 429 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
  }
  throw new Error(`Gemini TTS gagal: ${last}`);
}

function wav(pcm: Int16Array, rate: number): Buffer {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + pcm.length * 2, 4);
  b.write("WAVE", 8);
  b.write("fmt ", 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(pcm.length * 2, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length * 2).copy(b, 44);
  return b;
}

/**
 * Timing per kata untuk audio tanpa metadata (Gemini): cari jeda napas di audio, cocokkan dengan akhir frasa
 * (tanda baca), lalu bagi waktu tiap frasa ke kata-katanya menurut jumlah suku kata.
 */
export function alignWords(pcm: Int16Array, rate: number, tokens: { text: string; scene: number }[]): SceneTimedWord[] {
  const hop = Math.round(rate / 100); // 10 ms
  const rms: number[] = [];
  for (let i = 0; i + hop <= pcm.length; i += hop) {
    let s = 0;
    for (let k = i; k < i + hop; k++) s += pcm[k] * pcm[k];
    rms.push(Math.sqrt(s / hop));
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const thr = Math.max(150, sorted[Math.floor(sorted.length * 0.95)] * 0.08);
  const loud = rms.map((v) => v > thr);
  const first = Math.max(0, loud.indexOf(true));
  const lastIdx = Math.max(first + 1, loud.lastIndexOf(true) + 1);
  const gaps: { a: number; b: number }[] = [];
  for (let i = first; i < lastIdx; ) {
    if (loud[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < lastIdx && !loud[j]) j++;
    if (j - i >= 14) gaps.push({ a: i / 100, b: j / 100 }); // jeda >= 140 ms
    i = j;
  }
  const t0 = first / 100;
  const t1 = lastIdx / 100;
  const syl = (t: string) => Math.max(1, (t.toLowerCase().match(/[aiueoy]+/g) ?? []).length + (t.match(/\d/g) ?? []).length * 2);
  const ends = tokens.map((t, i) => /[.,!?;:…]$/.test(t.text) || i === tokens.length - 1);
  // perkiraan awal: suku kata + bobot jeda di akhir frasa
  const w = tokens.map((t, i) => syl(t.text) + (ends[i] && i < tokens.length - 1 ? 1.6 : 0));
  const total = w.reduce((a, b) => a + b, 0) || 1;
  // jangkar: akhir frasa -> jeda audio terdekat (berurutan)
  const anchors: { idx: number; end: number; next: number }[] = [];
  let cum = 0;
  let g = 0;
  tokens.forEach((_, i) => {
    cum += w[i];
    if (!ends[i] || i === tokens.length - 1) return;
    const est = t0 + ((t1 - t0) * cum) / total;
    let best = -1;
    for (let k = g; k < gaps.length; k++) {
      const c = (gaps[k].a + gaps[k].b) / 2;
      if (Math.abs(c - est) <= 0.9 && (best < 0 || Math.abs(c - est) < Math.abs((gaps[best].a + gaps[best].b) / 2 - est))) best = k;
      if (c > est + 0.9) break;
    }
    if (best >= 0) {
      anchors.push({ idx: i, end: gaps[best].a, next: gaps[best].b });
      g = best + 1;
    }
  });
  const out: SceneTimedWord[] = [];
  let segStart = 0;
  let segT = t0;
  for (const a of [...anchors, { idx: tokens.length - 1, end: t1, next: t1 }]) {
    const seg = tokens.slice(segStart, a.idx + 1);
    const sw = seg.map((t) => syl(t.text));
    const sum = sw.reduce((x, y) => x + y, 0) || 1;
    let t = segT;
    seg.forEach((tok, k) => {
      const d = ((a.end - segT) * sw[k]) / sum;
      out.push({ text: tok.text, scene: tok.scene, start: t, end: t + d });
      t += d;
    });
    segStart = a.idx + 1;
    segT = a.next;
  }
  return out;
}
