// Mesin produksi video yang dipakai bersama oleh CLI (cli.ts) dan Studio web (server.ts).
import fs from "node:fs";
import path from "node:path";
import type { JobData, SceneWord } from "../src/auto/types";
import { needsGl, render, typecheck, writeGenerated, type RenderProgress } from "./build";
import { blenderSystem, buatVariasiHook, cekVisual, nilaiHook, codeSystem, codeTimeoutMs, fixSceneCode, perbaikiVisual, reviseSceneCode, sessionMode, writeSceneCode, type CodeSession, type Plan } from "./claude";
import { DEFAULT_CONFIG, engineOf, musikUntuk, normalizeConfig, SFX_IDS, size, SUARA, type VideoConfig } from "./config";
import { env, ROOT } from "./env";
import { bacaBab, denganTautanPanjang, tautanVersiPanjang } from "./panjang";
import { ambilFrame, titikCek } from "./qa";
import { bacaVarian, fileVarian, hookDir, hookTerpilihFile, jobScene1, nilaiFile, varianFile, type VarianHook } from "./hook";
import { remoteRenderEnabled, renderRemote } from "./queue";
import { ensureSfx } from "./sfx";
import { bpmOf, ensureMusik } from "./musik";
import { narrate, type SceneTimedWord } from "./tts";
import { facebookReady, instagramReady, uploadFacebook, uploadInstagram } from "./upload/meta";
import { tiktokReady, uploadTikTok } from "./upload/tiktok";
import type { UploadInput } from "./upload/types";
import { uploadYouTube, youtubeReady } from "./upload/youtube";
import type { AiMode, NilaiHook } from "./claude";
import { DATA_DIR } from "./users";
import { monthOf, PRE_LANGKAH, readLedger, readUsage, recorder, renderEntry, summarize, type OnUsage, type UsageEntry, type UsageTotal } from "./usage";

export const FPS = 30;
const MAX_FIX = 4;

/** Nama file kode tersimpan di folder job: skrip Blender untuk gaya 3D, komponen Remotion untuk lainnya. */
const codeFileOf = (job: Pick<JobData, "engine">) => (job.engine === "blender" ? "scene.py" : "Scenes.tsx");
export const JOBS_DIR = path.join(ROOT, "jobs");

/** Penerima laporan kemajuan (terminal atau browser). */
export type Reporter = {
  log: (msg: string) => void;
  stage?: (stage: Stage) => void;
  progress?: RenderProgress;
};
export type Stage = "suara" | "kode" | "cek" | "render" | "qa" | "perbaikan" | "selesai";

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "video";

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

export const jobDirOf = (id: string) => (path.isAbsolute(id) ? id : path.join(JOBS_DIR, path.basename(id)));

/* ---------------- Subtitle SRT ---------------- */

const srtTime = (sec: number) => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const p = (n: number, l = 2) => String(n).padStart(l, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

/** Tulis subtitles.srt dari timing kata (maks 7 kata per baris, pecah di jeda bicara). */
/**
 * Potong narasi utuh per scene. Batas scene = tengah jeda antara kata terakhir scene sebelumnya dan kata pertama scene
 * ini, sehingga napas alami tetap utuh. Jeda (detik hening) ditambahkan setelah potongan audionya.
 */
export function splitNarration(words: SceneTimedWord[], seconds: number, jeda: number[]) {
  const n = jeda.length;
  const first = (i: number) => words.find((w) => w.scene === i);
  const last = (i: number) => [...words].reverse().find((w) => w.scene === i);
  const bound: number[] = [0];
  for (let i = 1; i < n; i++) {
    const a = last(i - 1);
    const b = first(i);
    const prev = bound[i - 1];
    bound.push(a && b ? Math.max(prev, (a.end + b.start) / 2) : b ? Math.max(prev, b.start - 0.1) : a ? Math.max(prev, a.end + 0.1) : prev);
  }
  bound.push(Math.max(bound[n - 1], seconds));
  const fr = bound.map((t) => Math.round(t * FPS));
  const from: number[] = [];
  const len: number[] = [];
  const durations: number[] = [];
  const sceneWords: SceneWord[][] = [];
  for (let i = 0; i < n; i++) {
    from.push(fr[i]);
    len.push(Math.max(1, fr[i + 1] - fr[i]));
    const tail = i === n - 1 ? 0.35 : 0;
    durations.push(Math.max(Math.round(1.2 * FPS), len[i] + Math.round((jeda[i] + tail) * FPS)));
    sceneWords.push(
      words
        .filter((w) => w.scene === i)
        .map((w) => ({ t: w.text, s: Math.max(0, Math.round(w.start * FPS) - fr[i]), e: Math.max(1, Math.round(w.end * FPS) - fr[i]) })),
    );
  }
  return { from, len, durations, sceneWords };
}

export function writeSrt(job: JobData, file: string): void {
  const cues: string[] = [];
  let offset = 0;
  let n = 1;
  for (const sc of job.scenes) {
    const words = sc.words ?? [];
    let cur: SceneWord[] = [];
    const flush = () => {
      if (!cur.length) return;
      const start = (offset + cur[0].s) / job.fps;
      const end = (offset + Math.max(cur[cur.length - 1].e, cur[0].s + 10)) / job.fps;
      cues.push(`${n++}\n${srtTime(start)} --> ${srtTime(end)}\n${cur.map((w) => w.t).join(" ")}\n`);
      cur = [];
    };
    for (const w of words) {
      const prev = cur[cur.length - 1];
      if (prev && (cur.length >= 7 || (w.s - prev.e) / job.fps > 0.3)) flush();
      cur.push(w);
    }
    flush();
    offset += sc.durationInFrames;
  }
  fs.writeFileSync(file, cues.join("\n"));
}

/* ---------------- Produksi ---------------- */

/**
 * Tulis kode -> cek tipe -> render (lokal, atau lewat laptop render jika RENDER_MODE=remote).
 * Kalau gagal dan ada sesi Claude, error dikirim ke Claude untuk diperbaiki.
 */
async function buildVideo(
  job: JobData,
  code: string,
  session: CodeSession | null,
  outFile: string,
  r: Reporter,
  onUsage?: OnUsage,
): Promise<string> {
  const remote = remoteRenderEnabled();
  const blender = job.engine === "blender";
  if (blender && !remote) throw new Error("Gaya 3D (Blender) hanya bisa dirender di laptop render (RENDER_MODE=remote).");
  const max = session ? MAX_FIX : 1;
  for (let attempt = 1; attempt <= max; attempt++) {
    let error: string | null = null;
    if (!blender) {
      // Skrip Blender dicek oleh laptop render (mode --check) sebelum dirender.
      writeGenerated(job, code);
      r.stage?.("cek");
      r.log(`[${attempt}/${max}] Cek kode...`);
      error = await typecheck();
    }
    if (!error) {
      r.stage?.("render");
      r.log(`[${attempt}/${max}] Render ${blender ? "3D dengan Blender " : "video "}${remote ? "di laptop render" : "di komputer ini"}...`);
      const started = Date.now();
      if (remote) {
        const out = await renderRemote(job, code, outFile, r);
        error = out.error;
        onUsage?.(renderEntry(out.seconds));
      } else {
        error = await render(outFile, r.progress, undefined, needsGl(code));
        onUsage?.(renderEntry((Date.now() - started) / 1000));
      }
    }
    if (!error) return code;
    if (!session || attempt === max) throw new Error(`Gagal setelah ${attempt} percobaan. Error terakhir:\n${error.slice(-2000)}`);
    r.stage?.("perbaikan");
    r.log("Ada error, Claude memperbaiki kode...");
    code = await fixSceneCode(session, error, onUsage, r.log);
  }
  throw new Error("unreachable");
}

/** Pengaturan cek visual & narasi untuk job yang sudah ada (revisi / render ulang). */
function qaInfo(jobDir: string): { aktif: boolean; narasi: string[] } {
  const cfgFile = path.join(jobDir, "config.json");
  const planFile = path.join(jobDir, "plan.json");
  const cfg = fs.existsSync(cfgFile) ? normalizeConfig(JSON.parse(fs.readFileSync(cfgFile, "utf8"))) : null;
  const plan: Plan | null = fs.existsSync(planFile) ? JSON.parse(fs.readFileSync(planFile, "utf8")) : null;
  return { aktif: cfg?.cekVisual !== false, narasi: plan?.scenes.map((s) => s.narasi) ?? [] };
}

/**
 * Cek visual setelah render: Claude melihat beberapa frame video jadi. Bila ada kesalahan berat (teks terpotong,
 * layar kosong, sisa kode, 3D tidak tergambar), kode diperbaiki dan dirender ulang SEKALI ke file sementara;
 * video pertama dipertahankan bila perbaikan gagal. Gangguan di langkah ini tidak pernah menggagalkan video.
 * STUDIO_QA=0 mematikan langkah ini.
 */
async function cekVisualDanPerbaiki(
  job: JobData,
  code: string,
  session: CodeSession | null,
  jobDir: string,
  r: Reporter,
  onUsage: OnUsage,
  mode: AiMode | undefined,
  narasi: string[],
  aktif = true,
): Promise<string> {
  if (env("STUDIO_QA", "1") === "0") return code;
  if (!aktif) {
    r.log("Cek visual otomatis dimatikan untuk video ini.");
    return code;
  }
  const video = path.join(jobDir, "video.mp4");
  r.stage?.("qa");
  r.log("AI memeriksa hasil render (cek visual)...");
  const titik = titikCek(job, path.join(jobDir, "cek"));
  if (!(await ambilFrame(video, titik))) {
    r.log("Cek visual dilewati: frame video tidak bisa diambil.");
    return code;
  }
  let hasil;
  try {
    hasil = await cekVisual(titik, { bahasa: job.lang === "en" ? "en" : "id", narasi }, onUsage, mode);
  } catch (e) {
    r.log(`Cek visual dilewati: ${(e as Error).message.slice(0, 200)}`);
    return code;
  }
  fs.writeFileSync(path.join(jobDir, "cek-visual.json"), JSON.stringify({ at: new Date().toISOString(), titik: titik.map(({ scene, detik }) => ({ scene, detik })), ...hasil }, null, 2));
  const valid = hasil.masalah.filter((m) => titik[m.gambar - 1]);
  const di = (m: (typeof valid)[number]) => `scene ${titik[m.gambar - 1].scene} (detik ${titik[m.gambar - 1].detik.toFixed(1)})`;
  for (const m of valid) r.log(`  ${m.berat === "berat" ? "Masalah" : "Catatan kecil"} di ${di(m)}: ${m.masalah}`);
  const berat = valid.filter((m) => m.berat === "berat");
  if (!berat.length) {
    r.log(`Cek visual lolos. ${hasil.ringkasan}`);
    return code;
  }
  if (!session) {
    r.log(`Cek visual menemukan ${berat.length} masalah. Sesi Claude video ini tidak tersimpan, jadi tidak diperbaiki otomatis; minta perbaikan lewat Revisi.`);
    return code;
  }
  r.stage?.("perbaikan");
  r.log(`Cek visual menemukan ${berat.length} masalah, Claude memperbaiki dan merender ulang sekali...`);
  const tmp = path.join(jobDir, "video.cekvisual.mp4");
  try {
    const temuan = berat.map((m) => `- Scene ${titik[m.gambar - 1].scene}, around second ${titik[m.gambar - 1].detik.toFixed(1)} of the video: ${m.masalah}. Fix: ${m.perbaikan}`).join("\n");
    const fixed = await perbaikiVisual(session, temuan, onUsage, r.log);
    const final = await buildVideo(job, fixed, session, tmp, r, onUsage);
    fs.renameSync(tmp, video);
    r.log("Masalah tampilan sudah diperbaiki.");
    return final;
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    if (session.lang === "python") session.code = code;
    // Render berikutnya (revisi) memakai kode video pertama: tulis ulang file generated untuk Remotion.
    if (job.engine !== "blender") writeGenerated(job, code);
    r.log(`Perbaikan tampilan gagal (${(e as Error).message.slice(0, 160)}). Memakai video pertama.`);
    return code;
  }
}

const saveSession = (jobDir: string, s: CodeSession) => fs.writeFileSync(path.join(jobDir, "session.json"), JSON.stringify(s));

/**
 * Produksi lengkap: suara -> kode -> cek -> render. Mengembalikan id job.
 * `preUsage` = biaya langkah prompt & storyboard, yang dijalankan sebelum job ada.
 */
export async function produce(
  plan: Plan,
  prompt: string,
  cfgIn: Partial<VideoConfig>,
  r: Reporter,
  preUsage: UsageEntry[] = [],
  ownerId: string | null = null, // openId pemilik; null = pemilik Studio (CLI, video lama)
  onCreated?: (id: string) => void,
  mode?: AiMode, // kosong = DEFAULT_MODE (CLI/laptop)
): Promise<string> {
  const cfg = normalizeConfig({ ...DEFAULT_CONFIG, ...cfgIn });
  const engine = engineOf(cfg.gaya);
  if (engine === "blender" && !remoteRenderEnabled()) throw new Error("Gaya 3D (Blender) butuh laptop render. Aktifkan RENDER_MODE=remote di server.");
  const id = `${stamp()}-${slugify(plan.judul)}`;
  const jobDir = jobDirOf(id);
  const audioDir = path.join(ROOT, "public", "jobs", id);
  fs.mkdirSync(jobDir, { recursive: true });
  fs.mkdirSync(audioDir, { recursive: true });
  if (ownerId) fs.writeFileSync(path.join(jobDir, "owner.json"), JSON.stringify({ openId: ownerId }));
  onCreated?.(id);
  fs.writeFileSync(path.join(jobDir, "prompt.txt"), prompt);
  fs.writeFileSync(path.join(jobDir, "config.json"), JSON.stringify(cfg, null, 2));
  fs.writeFileSync(path.join(jobDir, "plan.json"), JSON.stringify(plan, null, 2));
  fs.writeFileSync(path.join(jobDir, "storyboard.json"), JSON.stringify({ config: cfg, ...plan }, null, 2));
  const track = recorder(jobDir);
  preUsage.forEach(track);

  const lagu = musikUntuk(cfg, plan.musikLatar);
  if (lagu) {
    ensureMusik(path.join(ROOT, "public"));
    r.log(`Musik latar: ${lagu}`);
  }
  const music = lagu ? `music/${lagu}.wav` : null;
  r.stage?.("suara");
  r.log("Membuat suara narasi + timing per kata...");
  const { scenes: timed, durations, sceneWords } = await voiceOver(plan, cfg, id, "narasi", r, bpmOf(music));

  const { width, height } = size(cfg.rasio);
  const job: JobData = {
    id,
    fps: FPS,
    width,
    height,
    music,
    ...(bpmOf(music) ? { bpm: bpmOf(music) } : {}),
    sfx: true,
    ...(engine === "blender" ? { engine, maskot: cfg.maskot, font: cfg.font } : {}),
    ...(cfg.bahasa === "en" ? { lang: "en" as const } : {}),
    ...(cfg.gaya === "diorama" ? { style: "diorama" as const, kicker: plan.kicker || undefined, title: plan.judulPendek || plan.judul } : {}),
    scenes: timed,
  };
  fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(job, null, 2));
  writeSrt(job, path.join(jobDir, "subtitles.srt"));

  r.stage?.("kode");
  r.log(engine === "blender" ? "Claude menulis skrip 3D Blender (biasanya 5-10 menit)..." : "Claude menulis kode animasi (biasanya 5-10 menit)...");
  const { code: first, session } = await writeSceneCode(plan, durations, sceneWords, cfg, track, mode, r.log);
  saveSession(jobDir, session);
  const onUsage: OnUsage = (u) => {
    track(u);
    saveSession(jobDir, session); // simpan cliCostUsd agar perbaikan berikutnya tidak terhitung dua kali
  };
  const built = await buildVideo(job, first, session, path.join(jobDir, "video.mp4"), r, onUsage);
  saveSession(jobDir, session);
  fs.writeFileSync(path.join(jobDir, codeFileOf(job)), built);
  const code = await cekVisualDanPerbaiki(job, built, session, jobDir, r, onUsage, mode, plan.scenes.map((s) => s.narasi), cfg.cekVisual !== false);
  saveSession(jobDir, session);
  fs.writeFileSync(path.join(jobDir, codeFileOf(job)), code);
  r.stage?.("selesai");
  r.log("Video selesai.");
  return id;
}

/** Frame pemicu di dalam scene: kata narasi (dicocokkan tanpa tanda baca & huruf besar), "" = awal, "akhir" = setelah narasi. */
export function cueFrame(kata: string, words: SceneWord[], duration: number): number {
  const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const k = norm(kata || "");
  if (!k) return 0;
  if (k === "akhir") return words.length ? Math.min(duration - 1, words[words.length - 1].e + 3) : 0;
  const first = norm(kata.trim().split(/\s+/)[0]);
  const w = words.find((x) => norm(x.t) === first) ?? words.find((x) => norm(x.t).startsWith(first) || (first.startsWith(norm(x.t)) && norm(x.t).length > 3)) ??
    (first.length >= 4 ? words.find((x) => norm(x.t).includes(first)) : undefined);
  return w ? Math.max(0, w.s - 2) : 0;
}

/**
 * Beat sync: perpanjang tiap scene (paling banyak setengah ketukan, hening di ujung scene) supaya setiap potongan scene
 * jatuh tepat di ketukan musik. Lagu Studio mulai di ketukan 1 pada frame 0 dan panjangnya birama utuh, jadi kisi
 * ketukannya berlanjut mulus saat lagu diulang. Scene terakhir dibulatkan ke ketukan penuh agar video selesai rapi.
 */
export function snapToBeat(durations: number[], bpm: number, fps = FPS): number[] {
  const beat = (fps * 60) / bpm;
  const out: number[] = [];
  let start = 0;
  durations.forEach((d, i) => {
    const grid = i === durations.length - 1 ? beat : beat / 2;
    const end = Math.round(Math.ceil((start + d - 0.5) / grid) * grid);
    out.push(Math.max(d, end - start));
    start += out[i];
  });
  return out;
}

/** Revisi animasi job yang sudah ada berdasarkan masukan pengguna, lalu render ulang. */
/**
 * Bacakan seluruh narasi sekali jalan (intonasi menyambung), potong per scene, lalu susun data scene (durasi, potongan
 * audio, timing kata, sfx/angka pada kata pemicunya, teks tahap diorama).
 */
async function voiceOver(plan: Plan, cfg: VideoConfig, id: string, base: string, r: Reporter, bpm?: number) {
  const engine = engineOf(cfg.gaya);
  const audioDir = path.join(ROOT, "public", "jobs", id);
  fs.mkdirSync(audioDir, { recursive: true });
  const voice = await narrate(plan.scenes.map((s) => s.narasi), path.join(audioDir, base), cfg.suara, cfg.gayaNarasi, r.log, cfg.bahasa);
  const cut = splitNarration(voice.words, voice.seconds, plan.scenes.map((s) => Math.min(3, Math.max(0, Number(s.jeda) || 0))));
  const { sceneWords } = cut;
  const durations = bpm ? snapToBeat(cut.durations, bpm) : cut.durations;
  if (bpm) r.log(`Potongan scene diselaraskan dengan ketukan musik (${bpm} BPM).`);
  const audioFile = `jobs/${id}/${path.basename(voice.file)}`;
  durations.forEach((d, i) => r.log(`  Scene ${i + 1}: ${(d / FPS).toFixed(1)} detik`));
  ensureSfx(path.join(ROOT, "public"));
  r.log(`Durasi total: ${(durations.reduce((a, b) => a + b, 0) / FPS).toFixed(1)} detik`);
  const scenes: JobData["scenes"] = plan.scenes.map((s, i) => ({
    narasi: s.narasi,
    durationInFrames: durations[i],
    audio: audioFile,
    audioFrom: cut.from[i],
    audioLen: cut.len[i],
    words: sceneWords[i],
    ...(s.musik && s.musik !== "normal" ? { musik: s.musik } : {}),
    ...(s.sfx?.length
      ? { sfx: s.sfx.filter((x) => SFX_IDS.includes(x.jenis)).map((x) => ({ name: x.jenis, at: cueFrame(x.kata, sceneWords[i], durations[i]) })) }
      : {}),
    ...(engine === "blender" && s.angka?.length
      ? { angka: s.angka.slice(0, 2).map((a) => ({ teks: a.teks, at: cueFrame(a.kata, sceneWords[i], durations[i]) })) }
      : {}),
    ...(cfg.gaya === "diorama"
      ? { tahap: s.tahap || undefined, ket: s.ket || undefined, nomor: s.bernomor ? plan.scenes.slice(0, i + 1).filter((x) => x.bernomor).length : undefined }
      : {}),
  }));
  return { scenes, durations, sceneWords };
}

/** Revisi video dengan kata-kata; suara (opsional) = ganti suara narator, durasi & timing ikut berubah. */
export async function revise(id: string, feedback: string, r: Reporter, suara?: string): Promise<void> {
  const jobDir = jobDirOf(id);
  const job: JobData = JSON.parse(fs.readFileSync(path.join(jobDir, "job.json"), "utf8"));
  let timing = "";
  if (suara) {
    const cfgFile = path.join(jobDir, "config.json");
    const plan: Plan = JSON.parse(fs.readFileSync(path.join(jobDir, "plan.json"), "utf8"));
    if (plan.scenes.length !== job.scenes.length) throw new Error("Storyboard video ini tidak cocok dengan jumlah scene-nya, suara tidak bisa diganti.");
    const cfg = normalizeConfig({ ...(fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, "utf8")) : {}), suara });
    r.stage?.("suara");
    r.log(`Membuat ulang suara narasi (${SUARA.find((s) => s.id === cfg.suara)?.label ?? cfg.suara})...`);
    const v = await voiceOver(plan, cfg, id, `narasi-${Date.now().toString(36)}`, r, job.bpm);
    // Pertahankan isian scene lain dari job lama (mis. hasil penyesuaian sebelumnya), ganti data suara & timing saja.
    job.scenes = job.scenes.map((old, i) => {
      const { audioFrom: _a, audioLen: _b, ...rest } = old;
      return { ...rest, ...v.scenes[i] };
    });
    fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(job, null, 2));
    writeSrt(job, path.join(jobDir, "subtitles.srt"));
    fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
    timing =
      "The narrator voice was replaced, so every scene now has a NEW duration and new word timings (ctx['duration'] / durationInFrames and the words are updated automatically). " +
      "Re-time every animation, camera move and cut so it fits inside the new duration and still lands on its cue word:\n" +
      v.durations.map((d, i) => `Scene${i + 1} - ${d} frames (${(d / FPS).toFixed(1)} s). Word start frames: ${v.sceneWords[i].map((w) => `${w.t}@${w.s}`).join(" ")}`).join("\n");
  }
  const sessFile = path.join(jobDir, "session.json");
  if (!fs.existsSync(sessFile)) throw new Error("Sesi Claude untuk video ini tidak tersimpan, jadi tidak bisa direvisi. Buat ulang videonya.");
  const session: CodeSession = JSON.parse(fs.readFileSync(sessFile, "utf8"));
  // Sesi skrip 3D lama belum menyimpan kode: ambil dari file, agar revisi cukup mengirim fungsi yang berubah.
  const codeFile = path.join(jobDir, codeFileOf(job));
  if (session.lang === "python" && !session.code && fs.existsSync(codeFile)) session.code = fs.readFileSync(codeFile, "utf8");
  // Pakai instruksi & kit terbaru (mis. S.human, perbaikan gaya), bukan yang tersimpan saat video pertama dibuat.
  const cfgFile = path.join(jobDir, "config.json");
  if (fs.existsSync(cfgFile)) {
    const cfg = normalizeConfig(JSON.parse(fs.readFileSync(cfgFile, "utf8")));
    session.system = session.lang === "python" ? blenderSystem(cfg) : codeSystem(cfg);
  }
  r.stage?.("kode");
  r.log(job.engine === "blender" ? "Claude merevisi skrip 3D..." : "Claude merevisi kode animasi...");
  const track = recorder(jobDir);
  // Batas waktu Claude ikut durasi video saat ini (bisa berubah bila suara diganti).
  session.timeoutMs = codeTimeoutMs(job.scenes.reduce((a, s) => a + s.durationInFrames, 0) / FPS, job.engine === "blender");
  // Scene 1 pernah diganti lewat variasi hook (di luar percakapan Claude): beri tahu agar tidak hilang saat revisi.
  const hookFile = hookTerpilihFile(jobDir);
  const catatanHook = fs.existsSync(hookFile)
    ? `NOTE: since your last version, Scene 1 was replaced outside this conversation. The file now ends with this component and exports SCENES = [HOOK_V, ...the original scenes 2..n]. Keep HOOK_V as Scene 1 (and its imports) unless the feedback asks to change Scene 1:\n\`\`\`tsx\n${fs.readFileSync(hookFile, "utf8")}\n\`\`\`\n\nUser feedback:\n`
    : "";
  const draft = await reviseSceneCode(session, catatanHook + feedback, track, timing, r.log);
  saveSession(jobDir, session);
  const code = await buildVideo(job, draft, session, path.join(jobDir, "video.mp4"), r, (u) => {
    track(u);
    saveSession(jobDir, session);
  });
  saveSession(jobDir, session);
  fs.writeFileSync(path.join(jobDir, codeFileOf(job)), code);
  const qa = qaInfo(jobDir);
  const onUsage: OnUsage = (u) => {
    track(u);
    saveSession(jobDir, session);
  };
  const checked = await cekVisualDanPerbaiki(job, code, session, jobDir, r, onUsage, sessionMode(session), qa.narasi, qa.aktif);
  saveSession(jobDir, session);
  fs.writeFileSync(path.join(jobDir, codeFileOf(job)), checked);
  if (catatanHook) fs.rmSync(hookFile, { force: true }); // sudah masuk percakapan Claude
  fs.appendFileSync(path.join(jobDir, "revisi.txt"), `${new Date().toISOString()}  ${suara ? `[suara: ${suara}] ` : ""}${feedback}\n`);
  r.stage?.("selesai");
  r.log("Revisi selesai.");
}

/* ---------------- Variasi hook A/B ---------------- */

/** Claude menulis 3 versi scene 1; tiap versi (dan scene 1 asli) dirender sebagai klip pendek di folder hook/. */
export async function buatHookAB(id: string, r: Reporter): Promise<void> {
  const jobDir = jobDirOf(id);
  const job: JobData = JSON.parse(fs.readFileSync(path.join(jobDir, "job.json"), "utf8"));
  if (job.engine === "blender") throw new Error("Variasi hook hanya untuk gaya 2D.");
  const codeFile = path.join(jobDir, "Scenes.tsx");
  const sessFile = path.join(jobDir, "session.json");
  if (!fs.existsSync(codeFile) || !fs.existsSync(sessFile)) throw new Error("Video ini tidak punya kode/sesi AI tersimpan.");
  const asli = fs.readFileSync(codeFile, "utf8");
  const session: CodeSession = JSON.parse(fs.readFileSync(sessFile, "utf8"));
  const cfg = normalizeConfig(readJson<Partial<VideoConfig>>(path.join(jobDir, "config.json"), {}));
  const sc = job.scenes[0];
  const track = recorder(jobDir);
  ensureSfx(path.join(ROOT, "public"));
  if (job.music) ensureMusik(path.join(ROOT, "public"));
  const dir = hookDir(jobDir);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  r.stage?.("kode");
  r.log("Claude menulis 3 variasi pembuka (scene 1)...");
  const varian: VarianHook[] = await buatVariasiHook(cfg, asli, { narasi: sc.narasi, durasi: sc.durationInFrames, words: sc.words ?? [] }, track, sessionMode(session));
  const mini = jobScene1(job);
  r.log("Merender scene 1 asli sebagai pembanding...");
  const asliScene1 = asli.replace(/export\s+const\s+SCENES\b/, "const SCENES_SEMUA") + "\nexport const SCENES = SCENES_SEMUA.slice(0, 1);\n";
  await buildVideo(mini, asliScene1, null, path.join(dir, "asli.mp4"), r, track).catch((e) => r.log(`Pembanding gagal dirender: ${(e as Error).message.slice(0, 160)}`));
  for (const [i, v] of varian.entries()) {
    r.log(`Merender variasi ${i + 1}: ${v.nama}...`);
    try {
      await buildVideo(mini, fileVarian(asli, v, true), null, path.join(dir, `v${i + 1}.mp4`), r, track);
      v.ok = true;
    } catch (e) {
      v.ok = false;
      v.error = (e as Error).message.slice(0, 400);
      r.log(`Variasi ${i + 1} gagal dirender, dilewati.`);
    }
    fs.writeFileSync(varianFile(jobDir), JSON.stringify(varian, null, 2));
  }
  writeGenerated(job, asli); // kembalikan kode video penuh untuk render berikutnya
  const jadi = varian.filter((v) => v.ok).length;
  if (!jadi) throw new Error("Semua variasi gagal dirender. Coba buat ulang.");
  await nilaiVarian(dir, sc, job.fps, varian, r, track, sessionMode(session));
  r.stage?.("selesai");
  r.log(`${jadi} variasi hook siap. Bandingkan di bawah video, lalu pilih "Pakai ini".`);
}

/** AI menilai pembuka tiap versi dari frame awal (0,2 / 1 / 2 detik). Gagal = dilewati, variasi tetap bisa dipilih. */
async function nilaiVarian(dir: string, sc: JobData["scenes"][number], fps: number, varian: VarianHook[], r: Reporter, onUsage: OnUsage, mode: AiMode) {
  if (process.env.STUDIO_QA === "0") return;
  const maks = Math.max(0.2, sc.durationInFrames / fps - 0.1);
  const detik = [...new Set([0.2, 1, 2].map((d) => Math.min(d, maks)))];
  const versi = [
    ...(fs.existsSync(path.join(dir, "asli.mp4")) ? [{ versi: "asli", nama: "Pembuka asli", ide: "", file: "asli.mp4" }] : []),
    ...varian.flatMap((v, i) => (v.ok ? [{ versi: `v${i + 1}`, nama: v.nama, ide: v.ide, file: `v${i + 1}.mp4` }] : [])),
  ];
  if (versi.length < 2) return;
  r.log("AI menilai pembuka tiap versi...");
  try {
    const frames: { file: string; versi: string; detik: number }[] = [];
    for (const v of versi) {
      const titik = detik.map((d, k) => ({ scene: 1, detik: d, file: path.join(dir, "nilai", `${v.versi}-${k + 1}.jpg`) }));
      if (!(await ambilFrame(path.join(dir, v.file), titik))) throw new Error(`frame ${v.versi} gagal diambil`);
      frames.push(...titik.map((t) => ({ file: t.file, versi: v.versi, detik: t.detik })));
    }
    const hasil = await nilaiHook(frames, { narasi: sc.narasi, versi }, onUsage, mode);
    fs.writeFileSync(path.join(dir, "nilai.json"), JSON.stringify(hasil, null, 2));
    r.log(`Pilihan AI: ${hasil.terbaik}. ${hasil.ringkasan}`);
  } catch (e) {
    r.log(`Penilaian AI dilewati: ${(e as Error).message.slice(0, 200)}`);
  } finally {
    fs.rmSync(path.join(dir, "nilai"), { recursive: true, force: true });
  }
}

/** Pakai variasi ke-n (1-3) sebagai scene 1 lalu render ulang video penuh. Video lama dipertahankan bila gagal. */
export async function pakaiHook(id: string, n: number, r: Reporter): Promise<void> {
  const jobDir = jobDirOf(id);
  const job: JobData = JSON.parse(fs.readFileSync(path.join(jobDir, "job.json"), "utf8"));
  const v = bacaVarian(jobDir)[n - 1];
  if (!v?.ok) throw new Error("Variasi ini tidak tersedia.");
  const codeFile = path.join(jobDir, "Scenes.tsx");
  const asli = fs.readFileSync(codeFile, "utf8");
  const code = fileVarian(asli, v, false);
  ensureSfx(path.join(ROOT, "public"));
  if (job.music) ensureMusik(path.join(ROOT, "public"));
  r.log(`Memakai variasi "${v.nama}" sebagai pembuka, render ulang video penuh...`);
  const tmp = path.join(jobDir, "video.hook.mp4");
  try {
    await buildVideo(job, code, null, tmp, r, recorder(jobDir));
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    writeGenerated(job, asli);
    throw e;
  }
  fs.renameSync(tmp, path.join(jobDir, "video.mp4"));
  fs.writeFileSync(codeFile, code);
  fs.writeFileSync(hookTerpilihFile(jobDir), v.kode.trim());
  fs.writeFileSync(varianFile(jobDir), JSON.stringify(bacaVarian(jobDir).map((x, i) => ({ ...x, dipakai: i === n - 1 })), null, 2));
  r.stage?.("selesai");
  r.log("Pembuka baru terpasang.");
}

/** Render ulang job yang sudah ada dari kode tersimpan (tanpa memanggil Claude). */
export async function rerender(id: string, r: Reporter): Promise<void> {
  const jobDir = jobDirOf(id);
  const jobFile = path.join(jobDir, "job.json");
  if (!fs.existsSync(jobFile)) throw new Error("Job ini tidak punya job.json tersimpan.");
  const job: JobData = JSON.parse(fs.readFileSync(jobFile, "utf8"));
  const codeFile = path.join(jobDir, codeFileOf(job));
  if (!fs.existsSync(codeFile)) throw new Error(`Job ini tidak punya ${codeFileOf(job)} tersimpan.`);
  ensureSfx(path.join(ROOT, "public"));
  if (job.music) ensureMusik(path.join(ROOT, "public"));
  r.log("Render ulang dari kode tersimpan...");
  const track = recorder(jobDir);
  const code = await buildVideo(job, fs.readFileSync(codeFile, "utf8"), null, path.join(jobDir, "video.mp4"), r, track);
  // Cek visual: perbaikan otomatis hanya bila sesi Claude video ini tersimpan (mode AI mengikuti sesi itu).
  const sessFile = path.join(jobDir, "session.json");
  // Hook pilihan yang belum diketahui sesi Claude: jangan perbaiki lewat sesi (hook bisa hilang), cukup laporkan.
  const session: CodeSession | null = fs.existsSync(sessFile) && !fs.existsSync(hookTerpilihFile(jobDir)) ? JSON.parse(fs.readFileSync(sessFile, "utf8")) : null;
  if (session) {
    const cfgFile = path.join(jobDir, "config.json");
    if (session.lang === "python" && !session.code) session.code = code;
    if (fs.existsSync(cfgFile)) {
      const cfg = normalizeConfig(JSON.parse(fs.readFileSync(cfgFile, "utf8")));
      session.system = session.lang === "python" ? blenderSystem(cfg) : codeSystem(cfg);
    }
    session.timeoutMs = codeTimeoutMs(job.scenes.reduce((a, s) => a + s.durationInFrames, 0) / FPS, job.engine === "blender");
  }
  const qa = qaInfo(jobDir);
  const onUsage: OnUsage = (u) => {
    track(u);
    if (session) saveSession(jobDir, session);
  };
  const checked = await cekVisualDanPerbaiki(job, code, session, jobDir, r, onUsage, session ? sessionMode(session) : undefined, qa.narasi, qa.aktif);
  if (session) saveSession(jobDir, session);
  if (checked !== code) fs.writeFileSync(codeFile, checked);
  r.stage?.("selesai");
  r.log("Render ulang selesai.");
}

/* ---------------- Upload ---------------- */

export type Platform = { name: string; ready: () => boolean; upload: (i: UploadInput) => Promise<string> };
export const PLATFORMS: Platform[] = [
  { name: "YouTube", ready: youtubeReady, upload: uploadYouTube },
  { name: "TikTok", ready: tiktokReady, upload: uploadTikTok },
  { name: "Instagram", ready: instagramReady, upload: uploadInstagram },
  { name: "Facebook", ready: facebookReady, upload: uploadFacebook },
];

export async function uploadJob(id: string, names: string[], r: Reporter): Promise<Record<string, string>> {
  const jobDir = jobDirOf(id);
  const plan: Plan = JSON.parse(fs.readFileSync(path.join(jobDir, "plan.json"), "utf8"));
  const input: UploadInput = {
    file: path.join(jobDir, "video.mp4"),
    title: plan.judul,
    description: plan.deskripsi,
    caption: plan.caption,
    tags: plan.tags,
  };
  // Paket YouTube (bila sudah dibuat): judul pilihan pertama, deskripsi lengkap dengan chapter, tags, dan thumbnail.
  const yt = readJson<{ judul?: string[]; judulDipilih?: string; deskripsiLengkap?: string; tags?: string[] } | null>(path.join(jobDir, "youtube.json"), null);
  const thumb = path.join(jobDir, "thumbnail.jpg");
  const inputYoutube: UploadInput = {
    ...input,
    ...(yt ? { title: yt.judulDipilih || yt.judul?.[0] || input.title, description: denganTautanPanjang(jobDir, yt.deskripsiLengkap || input.description), tags: yt.tags?.length ? yt.tags : input.tags } : {}),
    ...(fs.existsSync(thumb) ? { thumbnail: thumb } : {}),
  };
  const resultsPath = path.join(jobDir, "uploads.json");
  const results: Record<string, string> = fs.existsSync(resultsPath) ? JSON.parse(fs.readFileSync(resultsPath, "utf8")) : {};
  for (const p of PLATFORMS.filter((x) => names.includes(x.name))) {
    if (!p.ready()) {
      results[p.name] = "GAGAL: belum dikonfigurasi (lihat README)";
      r.log(`${p.name}: belum dikonfigurasi`);
    } else {
      r.log(`Upload ke ${p.name}...`);
      try {
        results[p.name] = await p.upload(p.name === "YouTube" ? inputYoutube : input);
        r.log(`${p.name}: OK -> ${results[p.name]}`);
      } catch (e) {
        results[p.name] = `GAGAL: ${(e as Error).message}`;
        r.log(`${p.name}: GAGAL - ${(e as Error).message}`);
      }
    }
    logUpload(jobDir, { platform: p.name, result: results[p.name] });
  }
  fs.writeFileSync(resultsPath, JSON.stringify(results, null, 2));
  return results;
}

/** Satu percobaan upload. uploads.json hanya menyimpan hasil terakhir per platform; ini riwayat lengkap dengan waktu. */
export type UploadEvent = { at: string; platform: string; result: string; ok: boolean; account?: string; privacy?: string };

export function logUpload(jobDir: string, e: Omit<UploadEvent, "at" | "ok">): void {
  const file = path.join(jobDir, "uploads-log.json");
  const all = readJson<UploadEvent[]>(file, []);
  all.push({ at: new Date().toISOString(), ok: !/^GAGAL/i.test(e.result), ...e });
  fs.writeFileSync(file, JSON.stringify(all, null, 2));
}

/** Panjang video (detik) dari job.json, 0 kalau belum ada. */
export function jobSeconds(id: string): number {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(jobDirOf(id), "job.json"), "utf8"));
    return j.scenes.reduce((a: number, s: { durationInFrames: number }) => a + s.durationInFrames, 0) / j.fps;
  } catch {
    return 0;
  }
}

/* ---------------- Riwayat ---------------- */

export type JobSummary = {
  id: string;
  judul: string;
  hasVideo: boolean;
  rasio: string;
  created: string;
  uploads: Record<string, string>;
  biaya: { usd: number; tokens: number; partial: boolean } | null; // null = video lama tanpa catatan biaya
  autopilot: boolean; // dibuat otomatis oleh autopilot harian
  bahasa: "id" | "en";
};

/** Untuk dasbor Video & upload: ringkasan job ditambah durasi dan riwayat upload. */
export type JobDetail = JobSummary & { durasi: number; uploadLog: UploadEvent[] };

export function jobDetail(j: JobSummary): JobDetail {
  return { ...j, durasi: jobSeconds(j.id), uploadLog: readJson<UploadEvent[]>(path.join(jobDirOf(j.id), "uploads-log.json"), []) };
}

const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
};

/** openId pemilik job, atau null untuk job tanpa owner.json (milik pemilik Studio). */
export function jobOwner(id: string): string | null {
  return ownerOfDir(jobDirOf(id));
}
const ownerOfDir = (dir: string) => readJson<{ openId?: string }>(path.join(dir, "owner.json"), {}).openId ?? null;

/* ---------------- Hapus video (tempat sampah) ---------------- */

/** Job yang dihapus dipindah ke sini, bukan langsung dihapus permanen. */
export const TRASH_DIR = path.join(JOBS_DIR, "_terhapus");
const TRASH_DAYS = 30;
/** File yang disimpan selamanya: catatan biaya tetap dihitung (dasbor & batas bulanan) walau video dihapus. */
const KEEP_FOREVER = new Set(["owner.json", "usage.json", "deleted.json"]);

/** Folder job aktif + job di tempat sampah, untuk menghitung biaya. */
function usageJobDirs(): { id: string; dir: string }[] {
  const list = (root: string) =>
    fs.existsSync(root) ? fs.readdirSync(root).filter((d) => !d.startsWith("_")).map((d) => ({ id: d, dir: path.join(root, d) })) : [];
  return [...list(JOBS_DIR), ...list(TRASH_DIR)];
}

/**
 * Pindahkan job (folder job + audio di public/jobs) ke tempat sampah. Setelah 30 hari file besarnya dihapus permanen,
 * kecuali owner.json + usage.json (catatan biaya).
 */
export function trashJob(id: string, by: string) {
  const dir = jobDirOf(id);
  if (!fs.existsSync(dir)) throw new Error("Video tidak ditemukan.");
  fs.mkdirSync(TRASH_DIR, { recursive: true });
  const dest = path.join(TRASH_DIR, path.basename(dir));
  if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(dir, dest);
  fs.writeFileSync(path.join(dest, "deleted.json"), JSON.stringify({ at: new Date().toISOString(), by }, null, 2));
  const audio = path.join(ROOT, "public", "jobs", path.basename(dir));
  if (fs.existsSync(audio)) moveDir(audio, path.join(dest, "_audio"));
  purgeTrash();
}

/** rename, atau salin lalu hapus bila sumber dan tujuan beda mount (EXDEV: public/jobs dan jobs dipasang terpisah di pod). */
function moveDir(src: string, dest: string) {
  try {
    fs.renameSync(src, dest);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

function purgeTrash() {
  const cutoff = Date.now() - TRASH_DAYS * 86400_000;
  for (const { dir } of usageJobDirs().filter((x) => x.dir.startsWith(TRASH_DIR))) {
    const at = Date.parse(readJson<{ at?: string }>(path.join(dir, "deleted.json"), {}).at ?? "");
    if (!(at < cutoff)) continue;
    for (const f of fs.readdirSync(dir)) if (!KEEP_FOREVER.has(f)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  }
}

/** `canSee(ownerId)` menyaring job per pengguna; tanpa filter = semua job. */
export function listJobs(canSee: (ownerId: string | null) => boolean = () => true): JobSummary[] {
  if (!fs.existsSync(JOBS_DIR)) return [];
  return fs
    .readdirSync(JOBS_DIR)
    .filter((d) => !d.startsWith("_") && fs.existsSync(path.join(JOBS_DIR, d, "plan.json")) && canSee(jobOwner(d)))
    .sort()
    .reverse()
    .map((d) => {
      const dir = path.join(JOBS_DIR, d);
      const plan = readJson<Partial<Plan>>(path.join(dir, "plan.json"), {});
      const cfg = readJson<Partial<VideoConfig>>(path.join(dir, "config.json"), {});
      return {
        id: d,
        judul: plan.judul ?? d,
        hasVideo: fs.existsSync(path.join(dir, "video.mp4")),
        rasio: cfg.rasio ?? "9:16",
        created: fs.statSync(dir).mtime.toISOString(),
        uploads: readJson<Record<string, string>>(path.join(dir, "uploads.json"), {}),
        biaya: biayaOf(dir),
        autopilot: fs.existsSync(path.join(dir, "autopilot.json")),
        bahasa: cfg.bahasa === "en" ? "en" : "id",
      };
    });
}

function biayaOf(dir: string): JobSummary["biaya"] {
  if (!fs.existsSync(path.join(dir, "usage.json"))) return null;
  const t = summarize(readUsage(dir));
  return { usd: t.usd, tokens: t.tokens, partial: t.usdPartial };
}

export function loadJob(id: string) {
  const dir = jobDirOf(id);
  if (!fs.existsSync(path.join(dir, "plan.json"))) return null;
  return {
    id: path.basename(dir),
    plan: readJson<Plan | null>(path.join(dir, "plan.json"), null),
    prompt: fs.existsSync(path.join(dir, "prompt.txt")) ? fs.readFileSync(path.join(dir, "prompt.txt"), "utf8") : "",
    config: readJson<Partial<VideoConfig>>(path.join(dir, "config.json"), {}),
    hasVideo: fs.existsSync(path.join(dir, "video.mp4")),
    hasSrt: fs.existsSync(path.join(dir, "subtitles.srt")),
    canRevise: fs.existsSync(path.join(dir, "session.json")),
    canRerender: fs.existsSync(path.join(dir, "job.json")) && ["Scenes.tsx", "scene.py"].some((f) => fs.existsSync(path.join(dir, f))),
    uploads: readJson<Record<string, string>>(path.join(dir, "uploads.json"), {}),
    biaya: fs.existsSync(path.join(dir, "usage.json")) ? summarize(readUsage(dir)) : null,
    autopilot: readJson<{ laporan: string; ide: unknown } | null>(path.join(dir, "autopilot.json"), null),
    youtube: readJson<unknown>(path.join(dir, "youtube.json"), null),
    hasThumbnail: fs.existsSync(path.join(dir, "thumbnail.jpg")),
    versiPanjang: tautanVersiPanjang(dir),
    babGabungan: bacaBab(dir)?.bab ?? null,
    canHook: fs.existsSync(path.join(dir, "session.json")) && fs.existsSync(path.join(dir, "Scenes.tsx")) && fs.existsSync(path.join(dir, "video.mp4")),
    hook: {
      asli: fs.existsSync(path.join(hookDir(dir), "asli.mp4")),
      varian: bacaVarian(dir).map(({ nama, ide, ok, dipakai }, i) => ({ n: i + 1, nama, ide, ok: !!ok, dipakai: !!dipakai })),
      nilai: readJson<NilaiHook | null>(nilaiFile(dir), null),
    },
  };
}

/* ---------------- Rekap pemakaian per pengguna per bulan ---------------- */

export type TaggedEntry = UsageEntry & { jobId: string | null };

/**
 * Semua catatan pemakaian satu pengguna (semua bulan), dengan sumber yang sama seperti monthlyUsage:
 * ledger prompt/storyboard (jobId null) ditambah langkah job miliknya. Untuk dasbor biaya.
 */
export function usageEntries(openId: string | null, ledgerKey: string): TaggedEntry[] {
  const out: TaggedEntry[] = readLedger(DATA_DIR, ledgerKey).map((e) => ({ ...e, jobId: null }));
  for (const { id: d, dir } of usageJobDirs()) {
    if (ownerOfDir(dir) !== openId) continue;
    for (const e of readUsage(dir)) if (!PRE_LANGKAH.includes(e.langkah)) out.push({ ...e, jobId: d });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export type MonthlyUsage = UsageTotal & { videos: number };

/**
 * Pemakaian satu pengguna di bulan (YYYY-MM, WIB): ledger prompt/storyboard dari server, ditambah langkah
 * kode, perbaikan, revisi, dan render dari job miliknya. Langkah prompt/storyboard di usage.json job
 * dilewati, karena berasal dari browser dan sudah tercatat di ledger.
 * `openId` null = pemilik Studio (job tanpa owner.json).
 */
export function monthlyUsage(openId: string | null, ledgerKey: string, month: string): MonthlyUsage {
  const entries: UsageEntry[] = readLedger(DATA_DIR, ledgerKey).filter((e) => monthOf(e.at) === month);
  let videos = 0;
  for (const { dir } of usageJobDirs()) {
    if (ownerOfDir(dir) !== openId) continue;
    const own = readUsage(dir).filter((e) => !PRE_LANGKAH.includes(e.langkah) && monthOf(e.at) === month);
    if (own.some((e) => e.langkah === "kode")) videos++;
    entries.push(...own);
  }
  return { ...summarize(entries), videos };
}
