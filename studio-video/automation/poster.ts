// Gambar sampul (poster) video: satu frame dari detik ke-1, dibuat sekali lalu disimpan sebagai poster.jpg
// di folder job. Dibuat ulang otomatis jika video.mp4 lebih baru (mis. setelah revisi atau render ulang).
// Memakai ffmpeg bawaan Remotion (npx remotion ffmpeg), jadi tidak perlu memasang ffmpeg di server.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./env";

const pending = new Map<string, Promise<string | null>>();

function run(args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const p = spawn("npx", ["remotion", "ffmpeg", ...args], { cwd: ROOT, stdio: "ignore" });
    const timer = setTimeout(() => p.kill("SIGKILL"), 60_000);
    p.on("error", () => resolve(false));
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

/** Path poster.jpg untuk folder job, atau null jika video belum ada / gagal dibuat. */
export function posterFor(jobDir: string): Promise<string | null> {
  const video = path.join(jobDir, "video.mp4");
  const poster = path.join(jobDir, "poster.jpg");
  if (!fs.existsSync(video)) return Promise.resolve(null);
  if (fs.existsSync(poster) && fs.statSync(poster).mtimeMs >= fs.statSync(video).mtimeMs) return Promise.resolve(poster);
  const running = pending.get(jobDir);
  if (running) return running;
  const tmp = path.join(jobDir, "poster.tmp.jpg");
  const job = (async () => {
    // Detik ke-1 melewati transisi pembuka; video sangat pendek memakai frame pertama.
    let ok = await run(["-y", "-loglevel", "error", "-ss", "1", "-i", video, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", tmp]);
    if (!ok || !fs.existsSync(tmp)) ok = await run(["-y", "-loglevel", "error", "-i", video, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", tmp]);
    if (!ok || !fs.existsSync(tmp)) return null;
    fs.renameSync(tmp, poster);
    return poster;
  })().finally(() => pending.delete(jobDir));
  pending.set(jobDir, job);
  return job;
}
