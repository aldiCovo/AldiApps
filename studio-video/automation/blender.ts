// Render gaya 3D di laptop render: jalankan Blender tanpa tampilan untuk scene.py tulisan Claude,
// hasilnya urutan JPEG per scene di public/bl/<renderId>/s<n>/0000.jpg, lalu Remotion menggabungkannya
// dengan narasi, subtitle karaoke, dan progress bar (lihat framesSceneCode).
//
// Pengaturan opsional di .env worker:
//   BLENDER_PATH=C:\Program Files\Blender Foundation\Blender 5.0\blender.exe   (kosong = dicari otomatis)
//   STUDIO_RES_PERCENT=100   (turunkan ke 67 / 50 untuk render lebih cepat; Remotion memperbesar kembali)
//   STUDIO_SAMPLES=32        (sampel Eevee; lebih kecil = lebih cepat, sedikit lebih kasar)
//   STUDIO_STALL_MIN=15      (Blender dihentikan bila selama sekian menit tidak ada kemajuan sama sekali)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { JobData } from "../src/auto/types";
import { env, ROOT } from "./env";

const RUNNER = path.join(ROOT, "automation", "blender", "runner.py");

/** Cari blender.exe: BLENDER_PATH, lalu versi terbaru di Program Files, lalu "blender" di PATH. */
export function findBlender(): string {
  const set = env("BLENDER_PATH");
  if (set) {
    if (!fs.existsSync(set)) throw new Error(`BLENDER_PATH tidak ditemukan: ${set}`);
    return set;
  }
  const roots =
    process.platform === "win32"
      ? [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Blender Foundation")]
      : process.platform === "darwin"
        ? []
        : ["/opt"];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const found = fs
      .readdirSync(root)
      .map((d) => path.join(root, d, process.platform === "win32" ? "blender.exe" : "blender"))
      .filter((p) => fs.existsSync(p))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    if (found.length) return found[0];
  }
  if (process.platform === "darwin" && fs.existsSync("/Applications/Blender.app/Contents/MacOS/Blender")) {
    return "/Applications/Blender.app/Contents/MacOS/Blender";
  }
  return "blender";
}

export type BlenderProgress = (done: number, total: number) => void;

/**
 * Render semua scene. Mengembalikan pesan error (untuk diperbaiki Claude) atau null jika sukses.
 * Frame ditulis ke `outDir/s<n>/`.
 */
export function renderBlender(job: JobData, code: string, outDir: string, onProgress?: BlenderProgress, log?: (m: string) => void): Promise<string | null> {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const jobFile = path.join(outDir, "job.json");
  const codeFile = path.join(outDir, "scene.py");
  fs.writeFileSync(jobFile, JSON.stringify(job));
  fs.writeFileSync(codeFile, code);
  const before = job.scenes.map((_, i) => job.scenes.slice(0, i).reduce((a, s) => a + s.durationInFrames, 0));
  const total = job.scenes.reduce((a, s) => a + s.durationInFrames, 0);

  let exe: string;
  try {
    exe = findBlender();
  } catch (e) {
    return Promise.resolve((e as Error).message);
  }
  return new Promise((resolve) => {
    const p = spawn(exe, ["-b", "--factory-startup", "--python-exit-code", "1", "-P", RUNNER, "--", jobFile, codeFile, outDir], {
      cwd: outDir,
      env: { ...process.env, STUDIO_ASSET_CACHE: process.env.STUDIO_ASSET_CACHE ?? path.join(os.homedir(), ".studio-assets") },
    });
    let output = "";
    let buf = "";
    // Pengaman macet: setiap scene yang dibangun / frame yang dirender memperbarui lastActive. Tanpa kemajuan selama
    // STUDIO_STALL_MIN menit (mis. bentuk yang terlalu berat dihitung), Blender dihentikan dan error dikirim ke Claude.
    const stallMs = Math.max(1, Number(env("STUDIO_STALL_MIN") || 15)) * 60_000;
    let lastActive = Date.now();
    let stage = "";
    let stalled: string | null = null;
    const watchdog = setInterval(() => {
      if (stalled || Date.now() - lastActive < stallMs) return;
      const min = Math.round(stallMs / 60_000);
      stalled =
        `STUDIO_ERROR ${stage || "Blender"}: tidak ada kemajuan selama ${min} menit, Blender dihentikan. ` +
        "Kode scene ini terlalu berat untuk dihitung (mis. S.blob/S.lathe/S.scatter raksasa, loop sangat besar, " +
        "subdivisi tinggi, atau ribuan objek). Sederhanakan scene ini: kurangi ukuran/jumlah bentuk organik dan objek.";
      log?.(`Blender macet ${min} menit di ${stage || "awal"}, dihentikan.`);
      p.kill();
    }, 30_000);
    const onData = (d: Buffer) => {
      const s = d.toString();
      output += s;
      if (output.length > 400_000) output = output.slice(-200_000);
      buf += s;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("STUDIO_")) lastActive = Date.now();
        const st = line.match(/^STUDIO_(?:STAGE|BUILT|PROGRESS) (\d+)/);
        if (st) stage = `scene ${st[1]}${line.startsWith("STUDIO_PROGRESS") ? " (render)" : ""}`;
        const m = line.match(/^STUDIO_PROGRESS (\d+) (\d+) (\d+)/);
        if (m) onProgress?.(before[Number(m[1]) - 1] + Number(m[2]), total);
        else if (/^STUDIO_(BUILT|RENDERED|DONE|GPU)/.test(line)) log?.(line.replace(/^STUDIO_/, "Blender: "));
      }
    };
    p.stdout.on("data", onData);
    p.stderr.on("data", onData);
    p.on("error", (e) => {
      clearInterval(watchdog);
      resolve(`Blender tidak bisa dijalankan (${exe}): ${e.message}. Pasang Blender atau isi BLENDER_PATH di .env.`);
    });
    p.on("close", (code) => {
      clearInterval(watchdog);
      if (stalled) return resolve(stalled);
      if (code === 0) return resolve(null);
      // Kirim bagian yang berguna untuk Claude: traceback scene, atau ekor output.
      // STUDIO_ERRORS = ringkasan semua scene bermasalah (runner baru); STUDIO_ERROR = satu scene (runner lama).
      const all = output.lastIndexOf("STUDIO_ERRORS");
      const i = all >= 0 ? all : output.lastIndexOf("STUDIO_ERROR");
      const tb = output.lastIndexOf("Traceback (most recent call last)");
      const from = i >= 0 ? i : tb >= 0 ? tb : Math.max(0, output.length - 4000);
      resolve(`Blender gagal (kode ${code}):\n${output.slice(from, from + 12000)}`);
    });
  });
}

/** Scenes.tsx yang menampilkan urutan frame hasil Blender (dipakai Remotion untuk merakit video akhir). */
export function framesSceneCode(job: JobData, publicRel: string, framesPerScene: number[]): string {
  const list = JSON.stringify(framesPerScene);
  return `import React from "react";
import { AbsoluteFill, Img, staticFile, useCurrentFrame } from "remotion";
import type { SceneComponent } from "../auto/types";

const FRAMES: number[] = ${list};

const make = (i: number): SceneComponent => () => {
  const f = Math.min(useCurrentFrame(), Math.max(0, FRAMES[i] - 1));
  const src = staticFile(\`${publicRel}/s\${i + 1}/\${String(f).padStart(4, "0")}.jpg\`);
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <Img src={src} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
    </AbsoluteFill>
  );
};

export const SCENES: SceneComponent[] = [${job.scenes.map((_, i) => `make(${i})`).join(", ")}];
`;
}

/** Jumlah frame yang benar-benar dirender per scene (bisa lebih kecil jika STUDIO_MAX_FRAMES dipakai untuk tes). */
export function countFrames(outDir: string, scenes: number): number[] {
  return Array.from({ length: scenes }, (_, i) => {
    const dir = path.join(outDir, `s${i + 1}`);
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".jpg")).length : 0;
  });
}
