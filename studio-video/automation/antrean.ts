// Antrean video per pengguna: daftar video yang diproduksi otomatis satu per satu (gagasan -> master prompt ->
// storyboard -> cek retensi -> cek ramah iklan -> produksi), plus langkah "gabung" untuk menyambung bab menjadi
// video panjang. Disimpan di jobs/_data/antrean/<openId>.json agar bertahan saat pod dimulai ulang.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cekIklan, makeMasterPrompt, makePlan, perbaikiIklan, retensiOtomatis, type AiMode, type Plan } from "./claude";
import { DEFAULT_CONFIG, normalizeConfig, type VideoConfig } from "./config";
import { gabungBab } from "./panjang";
import { produce, type Reporter } from "./pipeline";
import type { OnUsage, UsageEntry } from "./usage";
import { DATA_DIR } from "./users";

export type StatusItem = "menunggu" | "jalan" | "selesai" | "gagal" | "batal";
export type InfoGabung = { seriId: string; jumlah: number; judul: string; deskripsi: string };
export type ItemAntrean = {
  id: string;
  jenis: "video" | "gabung";
  judul: string;
  config?: Partial<VideoConfig>;
  gabung?: InfoGabung;
  status: StatusItem;
  jobId: string | null;
  error: string | null;
  dibuat: string;
  mulai?: string;
  selesai?: string;
};
export type Antrean = { jeda: boolean; items: ItemAntrean[] };

const MAKS_MENUNGGU = 40;
const dirAntrean = () => path.join(DATA_DIR, "antrean");
const fileOf = (openId: string) => path.join(dirAntrean(), `${openId.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);

export function bacaAntrean(openId: string): Antrean {
  try {
    const a = JSON.parse(fs.readFileSync(fileOf(openId), "utf8")) as Antrean;
    return { jeda: !!a.jeda, items: Array.isArray(a.items) ? a.items : [] };
  } catch {
    return { jeda: false, items: [] };
  }
}
function simpan(openId: string, a: Antrean) {
  fs.mkdirSync(dirAntrean(), { recursive: true });
  // Simpan paling banyak 100 item (yang selesai/batal tertua dibuang dulu).
  while (a.items.length > 100) {
    const i = a.items.findIndex((x) => x.status === "selesai" || x.status === "batal" || x.status === "gagal");
    if (i < 0) break;
    a.items.splice(i, 1);
  }
  const tmp = `${fileOf(openId)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(a, null, 2));
  fs.renameSync(tmp, fileOf(openId));
}

/** openId pemilik semua file antrean (untuk memulai/melanjutkan saat server hidup). */
export function pemilikAntrean(): string[] {
  if (!fs.existsSync(dirAntrean())) return [];
  return fs
    .readdirSync(dirAntrean())
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        const a = JSON.parse(fs.readFileSync(path.join(dirAntrean(), f), "utf8")) as Antrean & { openId?: string };
        return a.openId ?? null;
      } catch {
        return null;
      }
    })
    .filter((x): x is string => !!x);
}

export function tambahItem(openId: string, baru: Array<Pick<ItemAntrean, "jenis" | "judul" | "config" | "gabung">>): Antrean {
  const a = bacaAntrean(openId);
  const menunggu = a.items.filter((x) => x.status === "menunggu").length;
  if (menunggu + baru.length > MAKS_MENUNGGU) throw new Error(`Antrean maksimal ${MAKS_MENUNGGU} video menunggu.`);
  const now = new Date().toISOString();
  for (const b of baru) a.items.push({ ...b, id: crypto.randomBytes(5).toString("hex"), status: "menunggu", jobId: null, error: null, dibuat: now });
  simpan(openId, { ...a, openId } as Antrean);
  return a;
}

export function aksiAntrean(openId: string, aksi: string, itemId?: string): Antrean {
  const a = bacaAntrean(openId);
  const it = itemId ? a.items.find((x) => x.id === itemId) : undefined;
  if (aksi === "jeda") a.jeda = true;
  else if (aksi === "lanjut") a.jeda = false;
  else if (aksi === "batal") {
    if (!it || it.status !== "menunggu") throw new Error("Hanya video yang masih menunggu yang bisa dibatalkan.");
    it.status = "batal";
  } else if (aksi === "ulangi") {
    if (!it || (it.status !== "gagal" && it.status !== "batal")) throw new Error("Hanya video yang gagal/batal yang bisa diulang.");
    Object.assign(it, { status: "menunggu", error: null, jobId: null, mulai: undefined, selesai: undefined });
  } else if (aksi === "naik") {
    const i = a.items.indexOf(it!);
    if (!it || it.status !== "menunggu" || i <= 0) throw new Error("Tidak bisa dipindah.");
    const j = a.items.slice(0, i).map((x) => x.status).lastIndexOf("menunggu");
    if (j < 0) throw new Error("Sudah paling depan.");
    [a.items[j], a.items[i]] = [a.items[i], a.items[j]];
  } else if (aksi === "bersihkan") a.items = a.items.filter((x) => x.status === "menunggu" || x.status === "jalan");
  else throw new Error("Aksi tidak dikenal.");
  simpan(openId, { ...a, openId } as Antrean);
  return a;
}

/** Item berikutnya yang siap jalan (null bila dijeda, kosong, atau ada yang sedang jalan). Ditandai "jalan". */
export function ambilBerikutnya(openId: string): ItemAntrean | null {
  const a = bacaAntrean(openId);
  if (a.jeda || a.items.some((x) => x.status === "jalan")) return null;
  const it = a.items.find((x) => x.status === "menunggu");
  if (!it) return null;
  it.status = "jalan";
  it.mulai = new Date().toISOString();
  simpan(openId, { ...a, openId } as Antrean);
  return it;
}

export function tandai(openId: string, itemId: string, patch: Partial<ItemAntrean>) {
  const a = bacaAntrean(openId);
  const it = a.items.find((x) => x.id === itemId);
  if (!it) return;
  Object.assign(it, patch);
  simpan(openId, { ...a, openId } as Antrean);
}

/** Saat server mulai: item yang tertinggal "jalan" (pod dimulai ulang di tengah produksi) ditandai gagal. */
export function pulihkanAntrean() {
  for (const openId of pemilikAntrean()) {
    const a = bacaAntrean(openId);
    let ubah = false;
    for (const it of a.items)
      if (it.status === "jalan") {
        Object.assign(it, { status: "gagal", error: "Terputus karena server dimulai ulang. Tekan Ulangi.", selesai: new Date().toISOString() });
        ubah = true;
      }
    if (ubah) simpan(openId, { ...a, openId } as Antrean);
  }
}

/**
 * Gagasan -> master prompt -> storyboard -> cek retensi (bila aktif) -> cek ramah iklan. Dipakai antrean & autopilot.
 * Cek retensi/iklan yang gagal dilewati (storyboard tetap dipakai).
 */
export async function rencanaOtomatis(cfg: VideoConfig, track: OnUsage, mode: AiMode, log: (m: string) => void): Promise<{ prompt: string; plan: Plan }> {
  log("Menyusun master prompt...");
  const prompt = await makeMasterPrompt(cfg, track, mode);
  log("Membuat storyboard...");
  let plan = await makePlan(prompt, cfg, track, mode);
  if (cfg.cekRetensi !== false)
    try {
      const ret = await retensiOtomatis(plan, prompt, cfg, track, mode);
      log(`Cek retensi: ${ret.hasil.skor}/100. ${ret.hasil.ringkasan}`);
      if (ret.perubahan) {
        plan = ret.plan;
        log(`Diperbaiki untuk retensi: ${ret.perubahan.join("; ")}`);
      }
    } catch (e) {
      log(`Cek retensi dilewati: ${(e as Error).message}`);
    }
  try {
    const iklan = await cekIklan(plan, track, mode);
    log(`Cek ramah iklan: ${iklan.status.toUpperCase()}. ${iklan.ringkasan}`);
    if (iklan.status !== "hijau" && iklan.temuan.length) {
      const fix = await perbaikiIklan(plan, prompt, cfg, iklan, track, mode);
      plan = fix.plan;
      log(`Diperbaiki agar ramah iklan: ${fix.perubahan.join("; ")}`);
    }
  } catch (e) {
    log(`Cek ramah iklan dilewati: ${(e as Error).message}`);
  }
  plan.scenes = plan.scenes.filter((s) => s.narasi.trim());
  if (!plan.scenes.length) throw new Error("Storyboard kosong.");
  return { prompt, plan };
}

export type OpsiJalan = {
  mode: AiMode;
  ownerId: string | null;
  ledger: OnUsage;
  canSee: (jobId: string) => boolean;
  onJob: (jobId: string) => void;
};

/** Jalankan satu item antrean; mengembalikan id job yang dibuat. */
export async function jalankanItem(it: ItemAntrean, r: Reporter, o: OpsiJalan): Promise<string> {
  if (it.jenis === "gabung") {
    if (!it.gabung) throw new Error("Data gabung kosong.");
    r.log(`Antrean: menggabungkan bab menjadi video panjang "${it.gabung.judul}".`);
    return gabungBab(it.gabung.seriId, it.gabung, o.canSee, o.ownerId, r, o.onJob);
  }
  const cfg = normalizeConfig({ ...DEFAULT_CONFIG, ...(it.config ?? {}) });
  if (!cfg.topik.trim()) throw new Error("Gagasan kosong.");
  r.log(`Antrean: "${it.judul}" (${cfg.rasio}, ${cfg.durasi} detik, gaya ${cfg.gaya}).`);
  const pre: UsageEntry[] = [];
  const track: OnUsage = (u) => (pre.push(u), o.ledger(u));
  const { prompt, plan } = await rencanaOtomatis(cfg, track, o.mode, r.log);
  return produce(plan, prompt, cfg, r, pre, o.ownerId, o.onJob, o.mode);
}
