// Cek visual hasil render: ambil beberapa frame dari video jadi (satu proses ffmpeg bawaan Remotion), lalu Claude
// melihatnya untuk mencari kesalahan tampilan (teks terpotong/bertumpuk, layar kosong, 3D tidak tergambar, sisa kode).
// ffmpeg Remotion versi minimal (tanpa filter select/tile), jadi tiap frame dicari dengan -ss per input.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { JobData } from "../src/auto/types";
import { ROOT } from "./env";

export type TitikCek = { scene: number; detik: number; file: string };
const MAKS_FRAME = 10;

/** Detik-detik yang dicek: tiap scene di 60% durasinya (animasi sudah tampil); video dengan sedikit scene juga di 25%. */
export function titikCek(job: Pick<JobData, "fps" | "scenes">, dir: string): TitikCek[] {
  const out: TitikCek[] = [];
  let start = 0;
  const dua = job.scenes.length * 2 <= MAKS_FRAME;
  job.scenes.forEach((sc, i) => {
    const len = sc.durationInFrames;
    for (const f of dua ? [0.25, 0.6] : [0.6]) out.push({ scene: i + 1, detik: (start + Math.round(len * f)) / job.fps, file: "" });
    start += len;
  });
  // Terlalu banyak scene: ambil merata, maksimal MAKS_FRAME.
  const pilih = out.length <= MAKS_FRAME ? out : Array.from({ length: MAKS_FRAME }, (_, k) => out[Math.round((k * (out.length - 1)) / (MAKS_FRAME - 1))]);
  return pilih.map((t, k) => ({ ...t, file: path.join(dir, `cek-${k + 1}.jpg`) }));
}

/** Simpan frame-frame titik cek sebagai JPEG lebar 432 px. true bila semua berhasil. */
export function ambilFrame(video: string, titik: TitikCek[]): Promise<boolean> {
  if (!titik.length) return Promise.resolve(false);
  fs.mkdirSync(path.dirname(titik[0].file), { recursive: true });
  for (const t of titik) fs.rmSync(t.file, { force: true });
  const args = ["remotion", "ffmpeg", "-y", "-loglevel", "error"];
  for (const t of titik) args.push("-ss", t.detik.toFixed(3), "-i", video);
  titik.forEach((t, i) => args.push("-map", `${i}:v:0`, "-frames:v", "1", "-vf", "scale=432:-2", "-q:v", "4", t.file));
  return new Promise((resolve) => {
    const p = spawn("npx", args, { cwd: ROOT, stdio: "ignore" });
    const timer = setTimeout(() => p.kill("SIGKILL"), 120_000);
    p.on("error", () => (clearTimeout(timer), resolve(false)));
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0 && titik.every((t) => fs.existsSync(t.file)));
    });
  });
}
