// Video panjang dari seri: tiap BAB diproduksi seperti video biasa (16:9), lalu video bab digabung (ffmpeg concat,
// tanpa render ulang) menjadi satu job baru dengan chapter per bab. Short (9:16) yang dibuat dari bab yang sama
// otomatis mendapat tautan ke versi panjangnya saat diunggah ke YouTube.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { JobData } from "../src/auto/types";
import type { Plan } from "./claude";
import { normalizeConfig, type SeriRef, type VideoConfig } from "./config";
import { ROOT } from "./env";
import { JOBS_DIR, jobDirOf, writeSrt, type Reporter } from "./pipeline";

const readJson = <T>(f: string, d: T): T => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  } catch {
    return d;
  }
};

export type Bab = { k: number; jobId: string; judul: string; mulai: number };
/** jobs/<id>/bab.json: penanda job gabungan + awal tiap bab (detik) untuk chapter YouTube. */
export const babFile = (dir: string) => path.join(dir, "bab.json");
export const bacaBab = (dir: string) => readJson<{ seriId: string; bab: Bab[] } | null>(babFile(dir), null);

const detikJob = (j: JobData) => j.scenes.reduce((a, s) => a + s.durationInFrames, 0) / j.fps;

type JobSeri = { jobId: string; judul: string; durasi: number; ref: SeriRef; hasVideo: boolean; youtube: string | null };

/** Semua job milik pengguna yang terkait satu seri, terbaru dulu. */
function jobSeri(seriId: string, canSee: (id: string) => boolean): { anggota: JobSeri[]; gabungan: JobSeri | null } {
  if (!fs.existsSync(JOBS_DIR)) return { anggota: [], gabungan: null };
  const anggota: JobSeri[] = [];
  let gabungan: JobSeri | null = null;
  for (const d of fs.readdirSync(JOBS_DIR).filter((x) => !x.startsWith("_")).sort().reverse()) {
    const dir = path.join(JOBS_DIR, d);
    const cfg = readJson<Partial<VideoConfig>>(path.join(dir, "config.json"), {});
    const bab = bacaBab(dir);
    const id = cfg.seriRef?.id ?? bab?.seriId;
    if (id !== seriId || !canSee(d)) continue;
    const job = readJson<JobData | null>(path.join(dir, "job.json"), null);
    const up = readJson<Record<string, string>>(path.join(dir, "uploads.json"), {}).YouTube ?? "";
    const x: JobSeri = {
      jobId: d,
      judul: readJson<Partial<Plan>>(path.join(dir, "plan.json"), {}).judul ?? d,
      durasi: job ? detikJob(job) : 0,
      ref: cfg.seriRef ?? { id: seriId, k: 0, jenis: "bab" },
      hasVideo: fs.existsSync(path.join(dir, "video.mp4")),
      youtube: /^https?:\/\//.test(up) ? up : null,
    };
    if (bab) gabungan ??= x;
    else if (cfg.seriRef) anggota.push(x);
  }
  return { anggota, gabungan };
}

/** Status seri untuk UI: job terbaru yang sudah punya video per nomor bab/episode, dan video gabungan (bila ada). */
export function statusSeri(seriId: string, canSee: (id: string) => boolean) {
  const { anggota, gabungan } = jobSeri(seriId, canSee);
  const pilih = (jenis: SeriRef["jenis"]) => {
    const out: Record<number, { jobId: string; judul: string; durasi: number; youtube: string | null }> = {};
    for (const a of anggota) if (a.ref.jenis === jenis && a.hasVideo && !out[a.ref.k]) out[a.ref.k] = { jobId: a.jobId, judul: a.judul, durasi: Math.round(a.durasi), youtube: a.youtube };
    return out;
  };
  return { bab: pilih("bab"), short: pilih("short"), episode: pilih("episode"), gabungan: gabungan ? { jobId: gabungan.jobId, judul: gabungan.judul, durasi: Math.round(gabungan.durasi), youtube: gabungan.youtube } : null };
}

/** Tautan YouTube versi panjang untuk Short dari seri yang sama (null bila belum diunggah). */
export function tautanVersiPanjang(jobDir: string): string | null {
  const ref = readJson<Partial<VideoConfig>>(path.join(jobDir, "config.json"), {}).seriRef;
  if (ref?.jenis !== "short") return null;
  return jobSeri(ref.id, () => true).gabungan?.youtube ?? null;
}

/** Deskripsi YouTube untuk Short: tautan versi panjang di baris pertama (bila ada). */
export function denganTautanPanjang(jobDir: string, deskripsi: string): string {
  const url = tautanVersiPanjang(jobDir);
  if (!url || deskripsi.includes(url)) return deskripsi;
  const en = readJson<Partial<VideoConfig>>(path.join(jobDir, "config.json"), {}).bahasa === "en";
  return `▶ ${en ? "Watch the full video" : "Tonton versi lengkapnya"}: ${url}\n\n${deskripsi}`;
}

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let err = "";
    const p = spawn("npx", ["remotion", "ffmpeg", "-y", "-loglevel", "error", ...args], { cwd: ROOT, stdio: ["ignore", "ignore", "pipe"] });
    p.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    const timer = setTimeout(() => p.kill("SIGKILL"), 15 * 60_000);
    p.on("error", (e) => (clearTimeout(timer), reject(e)));
    p.on("close", (code) => (clearTimeout(timer), code === 0 ? resolve() : reject(new Error(`ffmpeg gagal (${code}): ${err.trim().slice(-300)}`))));
  });
}

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "video";

/**
 * Gabungkan bab 1..n seri menjadi satu job baru (video.mp4, job.json, plan.json, subtitles.srt, bab.json).
 * Semua bab harus sudah punya video 16:9 dengan resolusi & fps yang sama.
 */
export async function gabungBab(
  seriId: string,
  info: { judul: string; deskripsi: string; jumlah: number },
  canSee: (id: string) => boolean,
  ownerId: string | null,
  r: Reporter,
  onCreated?: (id: string) => void,
): Promise<string> {
  const st = statusSeri(seriId, canSee);
  const kosong = Array.from({ length: info.jumlah }, (_, i) => i + 1).filter((k) => !st.bab[k]);
  if (kosong.length) throw new Error(`Bab ${kosong.join(", ")} belum punya video. Produksi dulu semua bab.`);
  const bagian = Array.from({ length: info.jumlah }, (_, i) => {
    const b = st.bab[i + 1];
    const dir = jobDirOf(b.jobId);
    return { k: i + 1, jobId: b.jobId, dir, job: readJson<JobData>(path.join(dir, "job.json"), null as never), plan: readJson<Plan>(path.join(dir, "plan.json"), null as never), cfg: readJson<Partial<VideoConfig>>(path.join(dir, "config.json"), {}) };
  });
  const a = bagian[0].job;
  for (const b of bagian) {
    if (!b.job || !b.plan) throw new Error(`Bab ${b.k}: data job tidak lengkap.`);
    if (b.job.width !== a.width || b.job.height !== a.height || b.job.fps !== a.fps) throw new Error(`Bab ${b.k} beda ukuran/fps (${b.job.width}x${b.job.height}@${b.job.fps}); semua bab harus sama.`);
    if (b.job.width < b.job.height) throw new Error(`Bab ${b.k} berformat vertikal; video panjang butuh bab 16:9.`);
  }

  const id = `${stamp()}-${slugify(info.judul)}`;
  const jobDir = jobDirOf(id);
  fs.mkdirSync(jobDir, { recursive: true });
  if (ownerId) fs.writeFileSync(path.join(jobDir, "owner.json"), JSON.stringify({ openId: ownerId }));
  onCreated?.(id);

  r.log(`Menggabungkan ${bagian.length} bab menjadi satu video (tanpa render ulang)...`);
  const list = path.join(jobDir, "concat.txt");
  fs.writeFileSync(list, bagian.map((b) => `file '${path.join(b.dir, "video.mp4").replace(/'/g, "'\\''")}'`).join("\n") + "\n");
  const tmp = path.join(jobDir, "video.gabung.mp4");
  try {
    await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", tmp]);
  } finally {
    fs.rmSync(list, { force: true });
  }

  let t = 0;
  const bab: Bab[] = bagian.map((b) => {
    const x = { k: b.k, jobId: b.jobId, judul: b.plan.judul, mulai: Math.round(t * 100) / 100 };
    t += detikJob(b.job);
    return x;
  });
  const job: JobData = { ...a, id, scenes: bagian.flatMap((b) => b.job.scenes) };
  const plan: Plan = {
    ...bagian[0].plan,
    judul: info.judul,
    deskripsi: info.deskripsi || bagian[0].plan.deskripsi,
    tags: [...new Set(bagian.flatMap((b) => b.plan.tags))].slice(0, 20),
    scenes: bagian.flatMap((b) => b.plan.scenes),
  };
  const cfg = normalizeConfig({ ...bagian[0].cfg, durasi: Math.round(t), judul: info.judul, seri: undefined, seriRef: undefined });
  fs.renameSync(tmp, path.join(jobDir, "video.mp4"));
  fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(job, null, 2));
  fs.writeFileSync(path.join(jobDir, "config.json"), JSON.stringify({ ...cfg, seriRef: undefined }, null, 2));
  fs.writeFileSync(path.join(jobDir, "prompt.txt"), `Video panjang gabungan ${bagian.length} bab:\n${bab.map((b) => `${b.k}. ${b.judul} (${b.jobId})`).join("\n")}`);
  fs.writeFileSync(babFile(jobDir), JSON.stringify({ seriId, bab }, null, 2));
  writeSrt(job, path.join(jobDir, "subtitles.srt"));
  fs.writeFileSync(path.join(jobDir, "plan.json"), JSON.stringify(plan, null, 2)); // terakhir: penanda job lengkap di riwayat
  r.stage?.("selesai");
  r.log(`Video panjang siap: ${Math.floor(t / 60)} menit ${Math.round(t % 60)} detik, ${bab.length} chapter. Buat paket YouTube (chapter otomatis per bab) lalu unggah.`);
  return id;
}
