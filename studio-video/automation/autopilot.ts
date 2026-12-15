// Autopilot harian: riset viral (Indonesia + internasional) -> pilih ide terbaik -> master prompt -> storyboard -> produksi.
// Pasar Indonesia menghasilkan video bahasa Indonesia, pasar internasional video bahasa Inggris.
// Video TIDAK diposting otomatis: pemilik memeriksa lalu menekan Posting sendiri (sesuai aturan TikTok Direct Post).
import fs from "node:fs";
import path from "node:path";
import { cekIklan, makeMasterPrompt, makePlan, perbaikiIklan, retensiOtomatis, type AiMode } from "./claude";
import { DEFAULT_CONFIG, formatOf, maskotOf, normalizeConfig, SUARA, suaraCocok, type Bahasa, type Rasio } from "./config";
import { jobDirOf, produce, type Reporter } from "./pipeline";
import { geminiReady } from "./tts";
import type { OnUsage, UsageEntry } from "./usage";
import { DATA_DIR } from "./users";
import { bahasaPasar, gagasanDari, risetViral, type LaporanViral, type Pasar } from "./viral";

export type GayaAutopilot = "ai" | "kartun" | "diorama";
/** sudutPandang: ciri khas & pendapat kreator untuk kanal ini, dimasukkan ke setiap video (kebijakan orisinalitas YouTube). */
type PerPasar = { jumlah: number; suara: string; audiens: string; sudutPandang: string };
export type AutopilotSetelan = {
  aktif: boolean;
  jam: string; // "HH:MM" WIB
  durasi: number;
  rasio: Rasio;
  maskot: string;
  /** Jenis video: "ai" = ikut saran AI per ide, atau paksa "kartun" (2D) / "diorama" (3D). */
  gaya: GayaAutopilot;
  id: PerPasar; // video bahasa Indonesia dari tren Indonesia
  global: PerPasar; // video bahasa Inggris dari tren internasional
};
export type AutopilotRun = {
  tanggal: string; // YYYY-MM-DD WIB
  mulai: string;
  selesai: string | null;
  laporan: string[]; // id laporan viral
  video: { judul: string; gaya: string; bahasa: Bahasa; format?: string; jobId: string | null; error: string | null }[];
  error: string | null;
};
type State = { setelan: AutopilotSetelan; terakhir: string; riwayat: AutopilotRun[] };

const FILE = path.join(DATA_DIR, "autopilot.json");
const SUARA_DEFAULT: Record<Pasar, () => string> = {
  id: () => (geminiReady() ? "gemini:Charon" : DEFAULT_CONFIG.suara),
  global: () => (geminiReady() ? "gemini:Charon" : "en-US-AndrewMultilingualNeural"),
};
const AUDIENS_DEFAULT: Record<Pasar, string> = {
  id: DEFAULT_CONFIG.audiens,
  global: "General audience worldwide, teens and young adults (US, UK, international)",
};

function cleanPasar(x: Partial<PerPasar> | undefined, p: Pasar): PerPasar {
  const bahasa = bahasaPasar(p);
  const suara = String(x?.suara ?? "");
  const ok = SUARA.some((s) => s.id === suara && (!s.gemini || geminiReady())) && suaraCocok(suara, bahasa);
  return {
    jumlah: Math.min(4, Math.max(0, Math.round(Number(x?.jumlah ?? 2)))),
    suara: ok ? suara : SUARA_DEFAULT[p](),
    audiens: String(x?.audiens ?? "").trim().slice(0, 200) || AUDIENS_DEFAULT[p],
    sudutPandang: String(x?.sudutPandang ?? "").trim().slice(0, 1000),
  };
}

export function cleanSetelan(x: Partial<AutopilotSetelan>): AutopilotSetelan {
  const jam = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(x.jam)) ? String(x.jam) : "07:00";
  return {
    aktif: Boolean(x.aktif),
    jam,
    durasi: Math.min(180, Math.max(30, Number(x.durasi) || 60)),
    rasio: x.rasio === "16:9" ? "16:9" : "9:16",
    maskot: x.maskot === "none" || maskotOf(String(x.maskot)) ? String(x.maskot) : "robo",
    gaya: x.gaya === "kartun" || x.gaya === "diorama" ? x.gaya : "ai",
    id: cleanPasar(x.id, "id"),
    global: cleanPasar(x.global, "global"),
  };
}

function read(): State {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, "utf8")) as Partial<State>;
    return { setelan: cleanSetelan(s.setelan ?? {}), terakhir: String(s.terakhir ?? ""), riwayat: Array.isArray(s.riwayat) ? s.riwayat : [] };
  } catch {
    return { setelan: cleanSetelan({}), terakhir: "", riwayat: [] };
  }
}
function write(s: State) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, FILE);
}

export const autopilotState = () => read();
export function saveSetelan(x: Partial<AutopilotSetelan>): AutopilotSetelan {
  const s = read();
  s.setelan = cleanSetelan({ ...s.setelan, ...x, id: { ...s.setelan.id, ...x.id }, global: { ...s.setelan.global, ...x.global } });
  write(s);
  return s.setelan;
}

/** Tanggal & jam WIB sekarang. */
export function nowWib() {
  const iso = new Date(Date.now() + 7 * 3600_000).toISOString();
  return { tanggal: iso.slice(0, 10), jam: iso.slice(11, 16) };
}

/** true jika jadwal hari ini sudah tiba dan belum dijalankan. Menandai hari ini agar tidak dijalankan dua kali. */
export function claimToday(): boolean {
  const s = read();
  const { tanggal, jam } = nowWib();
  if (!s.setelan.aktif || s.terakhir === tanggal || jam < s.setelan.jam) return false;
  s.terakhir = tanggal;
  write(s);
  return true;
}

function saveRun(run: AutopilotRun) {
  const s = read();
  const i = s.riwayat.findIndex((r) => r.mulai === run.mulai);
  if (i >= 0) s.riwayat[i] = run;
  else s.riwayat.unshift(run);
  s.riwayat = s.riwayat.slice(0, 30);
  write(s);
}

/** Video autopilot 14 hari terakhir untuk satu pasar ("judul" (format)), agar riset tidak mengulang topik/format. */
export function videoTerakhir(pasar: Pasar): string[] {
  const bahasa = bahasaPasar(pasar);
  const batas = new Date(Date.now() - 14 * 86400_000).toISOString();
  return read()
    .riwayat.filter((r) => r.mulai >= batas)
    .flatMap((r) => r.video.filter((v) => v.bahasa === bahasa && !v.error).map((v) => `"${v.judul}"${v.format ? ` (format: ${formatOf(v.format)?.label ?? v.format})` : ""}`))
    .slice(0, 20);
}

/** Format video terakhir untuk satu pasar (terbaru dulu). */
function formatTerakhir(pasar: Pasar): string[] {
  const bahasa = bahasaPasar(pasar);
  return read().riwayat.flatMap((r) => r.video.filter((v) => v.bahasa === bahasa && !v.error && v.format).map((v) => v.format as string));
}

/**
 * Ambil n ide terbaik dengan format yang berbeda-beda dan tidak sama dengan format video terakhir pasar ini,
 * agar kanal tidak terlihat seperti template. Bila tidak cukup ide yang berbeda, sisanya diisi urut skor.
 */
/** Bonus skor menurut perkiraan RPM niche (topik beriklan mahal didahulukan bila potensi viralnya mirip). */
const BONUS_RPM: Record<string, number> = { tinggi: 10, sedang: 0, rendah: -10 };

export function pilihIde<T extends { format?: string; skor?: number; rpm?: string }>(semua: T[], n: number, terakhir: string[]): T[] {
  const nilai = (d: T) => (d.skor ?? 0) + (BONUS_RPM[d.rpm ?? ""] ?? 0);
  const ide = [...semua].sort((a, b) => nilai(b) - nilai(a));
  const dipakai = new Set(terakhir.slice(0, 2));
  const out: T[] = [];
  for (const d of ide) {
    if (out.length >= n) break;
    if (d.format && dipakai.has(d.format)) continue;
    out.push(d);
    if (d.format) dipakai.add(d.format);
  }
  for (const d of ide) if (out.length < n && !out.includes(d)) out.push(d);
  return out;
}

type Antre = { pasar: Pasar; lap: LaporanViral; ide: LaporanViral["ide"][number]; pre: UsageEntry[] };

/**
 * Satu putaran autopilot. `ledger` mencatat langkah sebelum job (riset/prompt/storyboard) di catatan biaya server.
 * Riset kedua pasar dulu, lalu video dibuat bergantian (Indonesia 1, English 1, Indonesia 2, ...) agar tiap bahasa
 * tetap dapat video walau laptop render lambat. Kegagalan satu video tidak menghentikan video berikutnya.
 */
export async function runAutopilot(
  r: Reporter,
  opts: { mode: AiMode; ownerId: string | null; ledger: OnUsage; onJob: (id: string) => void },
): Promise<string | void> {
  const set = read().setelan;
  const run: AutopilotRun = { tanggal: nowWib().tanggal, mulai: new Date().toISOString(), selesai: null, laporan: [], video: [], error: null };
  saveRun(run);
  let lastId: string | undefined;
  try {
    const perPasar: Antre[][] = [];
    for (const pasar of ["id", "global"] as Pasar[]) {
      const n = set[pasar].jumlah;
      if (!n) continue;
      r.log(`Autopilot: riset viral ${pasar === "id" ? "Indonesia" : "internasional"} untuk ${n} video.`);
      const pre: UsageEntry[] = [];
      try {
        const lap = await risetViral(pasar, r.log, (u) => (pre.push(u), opts.ledger(u)), opts.mode, videoTerakhir(pasar));
        run.laporan.push(lap.id);
        lap.catatan.forEach((c) => r.log(`Catatan: ${c}`));
        // Biaya riset dihitung di video pertama pasar ini.
        perPasar.push(pilihIde(lap.ide, n, formatTerakhir(pasar)).map((ide, i) => ({ pasar, lap, ide, pre: i === 0 ? pre : [] })));
      } catch (e) {
        r.log(`Riset ${pasar === "id" ? "Indonesia" : "internasional"} gagal: ${(e as Error).message}`);
      }
      saveRun(run);
    }
    const antre: Antre[] = [];
    for (let i = 0; i < Math.max(0, ...perPasar.map((x) => x.length)); i++) for (const list of perPasar) if (list[i]) antre.push(list[i]);
    if (!antre.length) throw new Error("Riset viral gagal untuk semua pasar.");

    for (const [n, a] of antre.entries()) {
      const bahasa = bahasaPasar(a.pasar);
      const gaya = set.gaya === "ai" ? a.ide.gaya : set.gaya;
      const v: AutopilotRun["video"][number] = { judul: a.ide.judul, gaya, bahasa, format: a.ide.format, jobId: null, error: null };
      run.video.push(v);
      saveRun(run);
      try {
        r.log(`Autopilot video ${n + 1}/${antre.length} (${bahasa === "en" ? "English" : "Indonesia"}): "${a.ide.judul}" (${gaya}${gaya !== a.ide.gaya ? `, saran AI ${a.ide.gaya}` : ""}, format ${formatOf(a.ide.format)?.label ?? "bebas"}, skor ${a.ide.skor}).`);
        const g = gagasanDari(a.ide, bahasa);
        const p = set[a.pasar];
        const cfg = normalizeConfig({
          ...DEFAULT_CONFIG,
          topik: g.topik,
          judul: a.ide.judul,
          catatan: g.catatan,
          format: g.format,
          sudutPandang: set[a.pasar].sudutPandang,
          gaya,
          bahasa,
          durasi: set.durasi,
          rasio: set.rasio,
          suara: p.suara,
          maskot: set.maskot,
          audiens: p.audiens,
          ...(bahasa === "en" ? { gayaNarasi: "Casual, fast, energetic, friendly storytelling" } : {}),
        });
        const pre = [...a.pre];
        const track: OnUsage = (u) => (pre.push(u), opts.ledger(u));
        r.log("Menyusun master prompt...");
        const prompt = await makeMasterPrompt(cfg, track, opts.mode);
        r.log("Membuat storyboard...");
        let plan = await makePlan(prompt, cfg, track, opts.mode);
        // Cek retensi; bila skor rendah, perbaiki scene yang lemah (sebelum cek iklan agar hasil akhir tetap ramah iklan).
        try {
          const ret = await retensiOtomatis(plan, prompt, cfg, track, opts.mode);
          r.log(`Cek retensi: ${ret.hasil.skor}/100. ${ret.hasil.ringkasan}`);
          if (ret.perubahan) {
            plan = ret.plan;
            r.log(`Diperbaiki untuk retensi: ${ret.perubahan.join("; ")}`);
          }
        } catch (e) {
          r.log(`Cek retensi dilewati: ${(e as Error).message}`);
        }
        // Cek ramah iklan; bila berisiko, perbaiki bagian yang ditandai saja (patch, hemat token).
        try {
          const iklan = await cekIklan(plan, track, opts.mode);
          r.log(`Cek ramah iklan: ${iklan.status.toUpperCase()}. ${iklan.ringkasan}`);
          if (iklan.status !== "hijau" && iklan.temuan.length) {
            const fix = await perbaikiIklan(plan, prompt, cfg, iklan, track, opts.mode);
            plan = fix.plan;
            r.log(`Diperbaiki agar ramah iklan: ${fix.perubahan.join("; ")}`);
          }
        } catch (e) {
          r.log(`Cek ramah iklan dilewati: ${(e as Error).message}`);
        }
        plan.scenes = plan.scenes.filter((s) => s.narasi.trim());
        if (!plan.scenes.length) throw new Error("Storyboard kosong.");
        const id = await produce(plan, prompt, cfg, r, pre, opts.ownerId, (jobId) => {
          v.jobId = jobId;
          saveRun(run);
          fs.writeFileSync(path.join(jobDirOf(jobId), "autopilot.json"), JSON.stringify({ laporan: a.lap.id, pasar: a.pasar, ide: a.ide }, null, 2));
          opts.onJob(jobId);
        }, opts.mode);
        lastId = id;
        r.log(`Autopilot video ${n + 1} selesai. Periksa lalu tekan Posting jika sudah cocok.`);
      } catch (e) {
        v.error = (e as Error).message;
        r.log(`Autopilot video ${n + 1} gagal: ${v.error}`);
      }
      saveRun(run);
    }
    if (run.video.every((v) => v.error)) throw new Error("Semua video autopilot gagal.");
    return lastId;
  } catch (e) {
    run.error = (e as Error).message;
    throw e;
  } finally {
    run.selesai = new Date().toISOString();
    saveRun(run);
  }
}
