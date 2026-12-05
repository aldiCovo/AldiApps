// Autopilot harian: riset viral -> pilih ide terbaik -> master prompt -> storyboard -> produksi.
// Video TIDAK diposting otomatis: pemilik memeriksa lalu menekan Posting sendiri (sesuai aturan TikTok Direct Post).
import fs from "node:fs";
import path from "node:path";
import { makeMasterPrompt, makePlan, type AiMode } from "./claude";
import { DEFAULT_CONFIG, maskotOf, normalizeConfig, SUARA, type Rasio } from "./config";
import { jobDirOf, produce, type Reporter } from "./pipeline";
import { geminiReady } from "./tts";
import type { OnUsage, UsageEntry } from "./usage";
import { DATA_DIR } from "./users";
import { gagasanDari, risetViral, type LaporanViral } from "./viral";

export type AutopilotSetelan = {
  aktif: boolean;
  jam: string; // "HH:MM" WIB
  jumlah: number; // video per hari (1-4)
  durasi: number;
  rasio: Rasio;
  suara: string;
  maskot: string;
  audiens: string;
};
export type AutopilotRun = {
  tanggal: string; // YYYY-MM-DD WIB
  mulai: string;
  selesai: string | null;
  laporan: string | null; // id laporan viral
  video: { judul: string; gaya: string; jobId: string | null; error: string | null }[];
  error: string | null;
};
type State = { setelan: AutopilotSetelan; terakhir: string; riwayat: AutopilotRun[] };

const FILE = path.join(DATA_DIR, "autopilot.json");
export const AUTOPILOT_DEFAULT: AutopilotSetelan = {
  aktif: false,
  jam: "07:00",
  jumlah: 2,
  durasi: 60,
  rasio: "9:16",
  suara: "gemini:Charon",
  maskot: "robo",
  audiens: DEFAULT_CONFIG.audiens,
};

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

export function cleanSetelan(x: Partial<AutopilotSetelan>): AutopilotSetelan {
  const d = { ...AUTOPILOT_DEFAULT, ...x };
  const jam = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(d.jam)) ? String(d.jam) : AUTOPILOT_DEFAULT.jam;
  const suaraOk = SUARA.some((s) => s.id === d.suara && (!s.gemini || geminiReady()));
  return {
    aktif: Boolean(d.aktif),
    jam,
    jumlah: Math.min(4, Math.max(1, Math.round(Number(d.jumlah) || 2))),
    durasi: Math.min(180, Math.max(30, Number(d.durasi) || 60)),
    rasio: d.rasio === "16:9" ? "16:9" : "9:16",
    suara: suaraOk ? d.suara : geminiReady() ? "gemini:Charon" : DEFAULT_CONFIG.suara,
    maskot: d.maskot === "none" || maskotOf(String(d.maskot)) ? String(d.maskot) : "robo",
    audiens: String(d.audiens ?? "").trim().slice(0, 200) || AUTOPILOT_DEFAULT.audiens,
  };
}

export const autopilotState = () => read();
export function saveSetelan(x: Partial<AutopilotSetelan>): AutopilotSetelan {
  const s = read();
  s.setelan = cleanSetelan({ ...s.setelan, ...x });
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

/**
 * Satu putaran autopilot. `ledger` mencatat langkah sebelum job (riset/prompt/storyboard) di catatan biaya server.
 * Ide-ide diproduksi berurutan; kegagalan satu video tidak menghentikan video berikutnya.
 */
export async function runAutopilot(
  r: Reporter,
  opts: { mode: AiMode; ownerId: string | null; ledger: OnUsage; onJob: (id: string) => void },
): Promise<string | void> {
  const set = read().setelan;
  const run: AutopilotRun = { tanggal: nowWib().tanggal, mulai: new Date().toISOString(), selesai: null, laporan: null, video: [], error: null };
  saveRun(run);
  let lastId: string | undefined;
  try {
    r.log(`Autopilot: riset viral untuk ${set.jumlah} video hari ini.`);
    const risetUsage: UsageEntry[] = [];
    const lap: LaporanViral = await risetViral(r.log, (u) => (risetUsage.push(u), opts.ledger(u)), opts.mode);
    run.laporan = lap.id;
    lap.catatan.forEach((c) => r.log(`Catatan: ${c}`));
    const pilih = lap.ide.slice(0, set.jumlah);
    for (const [n, ide] of pilih.entries()) {
      const v: AutopilotRun["video"][number] = { judul: ide.judul, gaya: ide.gaya, jobId: null, error: null };
      run.video.push(v);
      saveRun(run);
      try {
        r.log(`Autopilot video ${n + 1}/${pilih.length}: "${ide.judul}" (${ide.gaya}, skor ${ide.skor}).`);
        const g = gagasanDari(ide);
        const cfg = normalizeConfig({
          ...DEFAULT_CONFIG,
          topik: g.topik,
          judul: ide.judul,
          catatan: g.catatan,
          gaya: ide.gaya,
          durasi: set.durasi,
          rasio: set.rasio,
          suara: set.suara,
          maskot: set.maskot,
          audiens: set.audiens,
        });
        const pre: UsageEntry[] = n === 0 ? [...risetUsage] : []; // biaya riset dihitung di video pertama
        const track: OnUsage = (u) => (pre.push(u), opts.ledger(u));
        r.log("Menyusun master prompt...");
        const prompt = await makeMasterPrompt(cfg, track, opts.mode);
        r.log("Membuat storyboard...");
        const plan = await makePlan(prompt, cfg, track, opts.mode);
        plan.scenes = plan.scenes.filter((s) => s.narasi.trim());
        if (!plan.scenes.length) throw new Error("Storyboard kosong.");
        const id = await produce(plan, prompt, cfg, r, pre, opts.ownerId, (jobId) => {
          v.jobId = jobId;
          saveRun(run);
          fs.writeFileSync(path.join(jobDirOf(jobId), "autopilot.json"), JSON.stringify({ laporan: lap.id, ide }, null, 2));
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
