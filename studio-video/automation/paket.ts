// Paket YouTube untuk satu video: pilihan judul, deskripsi (+ chapter otomatis + hashtag), tags, komentar pinned,
// dan pilihan teks thumbnail. Disimpan di jobs/<id>/youtube.json. Thumbnail dibuat di browser (halaman Studio)
// lalu disimpan sebagai jobs/<id>/thumbnail.jpg.
import fs from "node:fs";
import path from "node:path";
import type { JobData } from "../src/auto/types";
import { makePaketYoutube, type AiMode, type PaketYoutube, type Plan } from "./claude";
import { normalizeConfig, type VideoConfig } from "./config";
import { bacaBab } from "./panjang";
import { jobDirOf } from "./pipeline";
import type { OnUsage } from "./usage";

export type Chapter = { mulai: number; judul: string };
export type PaketTersimpan = PaketYoutube & {
  at: string;
  chapters: Chapter[]; // kosong untuk Shorts / video pendek
  /** Deskripsi siap tempel: deskripsi + chapter + hashtag (bisa diedit pengguna). */
  deskripsiLengkap: string;
  judulDipilih?: string;
};

const readJson = <T>(f: string, d: T): T => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  } catch {
    return d;
  }
};

export const mmss = (t: number) => {
  const s = Math.floor(t);
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * Segmen chapter dari durasi scene. Aturan YouTube: chapter pertama 0:00, minimal 3 chapter, masing-masing >= 10 detik.
 * Hanya untuk video 16:9 >= 60 detik (Shorts tidak menampilkan chapter). Maksimal ±8 chapter.
 */
export function segmenChapter(job: JobData, rasio: string): { mulai: number; narasi: string }[] {
  const total = job.scenes.reduce((a, s) => a + s.durationInFrames, 0) / job.fps;
  if (rasio !== "16:9" || total < 60) return [];
  const target = Math.max(10, total / 8);
  const seg: { mulai: number; akhir: number; narasi: string[] }[] = [];
  let t = 0;
  for (const s of job.scenes) {
    const d = s.durationInFrames / job.fps;
    const cur = seg[seg.length - 1];
    if (!cur || cur.akhir - cur.mulai >= target) seg.push({ mulai: t, akhir: t + d, narasi: [s.narasi] });
    else (cur.akhir += d), cur.narasi.push(s.narasi);
    t += d;
  }
  // Segmen terakhir yang terlalu pendek digabung ke sebelumnya.
  const last = seg[seg.length - 1];
  if (seg.length > 1 && last.akhir - last.mulai < 10) {
    seg[seg.length - 2].akhir = last.akhir;
    seg[seg.length - 2].narasi.push(...last.narasi);
    seg.pop();
  }
  if (seg.length < 3) return [];
  return seg.map((x, i) => ({ mulai: i === 0 ? 0 : x.mulai, narasi: x.narasi.join(" ").slice(0, 400) }));
}

/** Video panjang gabungan: satu chapter per bab (awal bab + narasinya). null bila bukan video gabungan. */
function segmenBab(dir: string, plan: Plan): { mulai: number; narasi: string }[] | null {
  const b = bacaBab(dir);
  if (!b || b.bab.length < 3) return null;
  const narasi = new Map(b.bab.map((x) => [x.k, ""]));
  // plan.scenes berurutan per bab; pecah ulang memakai jumlah scene tiap bab dari job asal.
  let i = 0;
  for (const x of b.bab) {
    const n = readJson<{ scenes?: unknown[] }>(path.join(jobDirOf(x.jobId), "plan.json"), {}).scenes?.length ?? 0;
    narasi.set(x.k, plan.scenes.slice(i, i + n).map((s) => s.narasi).join(" "));
    i += n;
  }
  return b.bab.map((x, k) => ({ mulai: k === 0 ? 0 : x.mulai, narasi: `${x.judul}: ${narasi.get(x.k) ?? ""}`.slice(0, 400) }));
}

export function deskripsiLengkap(p: PaketYoutube, chapters: Chapter[]): string {
  const bab = chapters.length ? `\n\n${chapters.map((c) => `${mmss(c.mulai)} ${c.judul}`).join("\n")}` : "";
  const tag = p.hashtag.length ? `\n\n${p.hashtag.map((h) => (h.startsWith("#") ? h : `#${h}`).replace(/\s+/g, "")).join(" ")}` : "";
  return `${p.deskripsi.trim()}${bab}${tag}`;
}

/** Simpan pilihan/editan pengguna ke youtube.json (tanpa memanggil AI). */
export function simpanPilihan(id: string, x: Record<string, unknown>): PaketTersimpan {
  const p = paketOf(id);
  if (!p) throw new Error("Paket YouTube belum dibuat.");
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);
  const out: PaketTersimpan = {
    ...p,
    judulDipilih: str(x.judulDipilih, 100) || p.judulDipilih,
    deskripsiLengkap: str(x.deskripsiLengkap, 5000) ?? p.deskripsiLengkap,
    komentar: str(x.komentar, 500) ?? p.komentar,
    tags: Array.isArray(x.tags) ? x.tags.map(String).map((t) => t.trim()).filter(Boolean).slice(0, 30) : p.tags,
  };
  fs.writeFileSync(path.join(jobDirOf(id), "youtube.json"), JSON.stringify(out, null, 2));
  return out;
}

export const paketOf = (id: string) => readJson<PaketTersimpan | null>(path.join(jobDirOf(id), "youtube.json"), null);

export async function buatPaket(id: string, onUsage: OnUsage, mode: AiMode): Promise<PaketTersimpan> {
  const dir = jobDirOf(id);
  const plan = readJson<Plan | null>(path.join(dir, "plan.json"), null);
  if (!plan) throw new Error("Video ini tidak punya storyboard.");
  const cfg: VideoConfig = normalizeConfig(readJson<Partial<VideoConfig>>(path.join(dir, "config.json"), {}));
  const job = readJson<JobData | null>(path.join(dir, "job.json"), null);
  const segmen = segmenBab(dir, plan) ?? (job ? segmenChapter(job, cfg.rasio) : []);
  const p = await makePaketYoutube(plan, cfg, segmen, onUsage, mode);
  const chapters = segmen.map((s, i) => ({ mulai: s.mulai, judul: (p.chapter[i] || `Bagian ${i + 1}`).trim() }));
  const out: PaketTersimpan = { ...p, at: new Date().toISOString(), chapters, deskripsiLengkap: deskripsiLengkap(p, chapters) };
  fs.writeFileSync(path.join(dir, "youtube.json"), JSON.stringify(out, null, 2));
  return out;
}

/** Simpan thumbnail (JPEG dari browser, data URL). Batas 2 MB sesuai aturan YouTube. */
export function simpanThumbnail(id: string, dataUrl: string): void {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw new Error("Thumbnail harus JPEG.");
  const buf = Buffer.from(m[1], "base64");
  if (buf.length > 2_000_000) throw new Error("Thumbnail lebih dari 2 MB.");
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error("File thumbnail tidak valid.");
  fs.writeFileSync(path.join(jobDirOf(id), "thumbnail.jpg"), buf);
}
