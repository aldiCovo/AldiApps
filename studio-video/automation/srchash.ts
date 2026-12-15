import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Sidik jari kode render bersama (kit, wrapper, pixelfx) + daftar paket (package.json). Worker di laptop merender dengan folder src miliknya sendiri,
// jadi bila berbeda dengan server (laptop belum `git pull`), kode yang memakai komponen baru bisa gagal dirender.
const DIRS = ["src/auto", "src/pixelfx"];

function files(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.(tsx?|js|mjs)$/.test(e.name) ? [p] : [];
  });
}

let cache: { root: string; hash: string } | null = null;
/** fresh = hitung ulang (worker setelah git pull); server cukup memakai cache karena kodenya hanya berubah saat deploy. */
export function srcHash(root: string, fresh = false): string {
  if (!fresh && cache?.root === root) return cache.hash;
  const h = crypto.createHash("sha256");
  const pkg = path.join(root, "package.json");
  if (fs.existsSync(pkg)) {
    const j = JSON.parse(fs.readFileSync(pkg, "utf8")) as { dependencies?: object; devDependencies?: object };
    h.update(JSON.stringify([j.dependencies ?? {}, j.devDependencies ?? {}]));
  }
  for (const f of DIRS.flatMap((d) => files(path.join(root, d))).sort()) {
    h.update(path.relative(root, f).replace(/\\/g, "/"));
    h.update(fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n")); // Windows checkout (CRLF) = isi sama
  }
  cache = { root, hash: h.digest("hex").slice(0, 12) };
  return cache.hash;
}
