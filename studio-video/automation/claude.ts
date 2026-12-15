import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { SceneWord } from "../src/auto/types";
import { mergePython, missingScenes, withScenesList } from "./pymerge";
import { BAHASA_LABEL, DEFAULT_CONFIG, EFEK, engineOf, FONTS, MUSIK, MUSIK_IDS, FORMAT, formatOf, GAYA_LABEL, maskotOf, maxWords, SFX, SFX_IDS, sceneRange, size, SUARA, type VideoConfig } from "./config";
import { env, ROOT } from "./env";
import { PIXELFX_KATALOG } from "./pixelfx-katalog";
import { priceUsd, type Langkah, type OnUsage, type UsageEntry } from "./usage";

// Dua cara memanggil Claude, dipilih per panggilan:
// - "langganan": Claude Code CLI (`claude -p`) dengan langganan Claude pemilik Studio. Hanya untuk video pemilik.
// - "api": Claude API dengan ANTHROPIC_API_KEY (bayar per pemakaian). Untuk kreator undangan.
export type AiMode = "langganan" | "api";
export const apiKeyReady = () => Boolean(env("ANTHROPIC_API_KEY"));
/** Untuk CLI dan laptop: API jika key diisi, selain itu langganan (perilaku lama). */
export const DEFAULT_MODE: AiMode = apiKeyReady() ? "api" : "langganan";
export const MODE_LABEL: Record<AiMode, string> = {
  langganan: "Langganan Claude (Claude Code)",
  api: "Claude API (bayar per pemakaian)",
};
const MODEL = env("CLAUDE_MODEL", "claude-opus-5-5");
let _client: Anthropic | null = null;
const api = () => (_client ??= new Anthropic());

type CliUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
type CliResult = {
  is_error?: boolean;
  subtype?: string;
  result?: string;
  structured_output?: unknown;
  session_id?: string;
  usage?: CliUsage; // hanya panggilan ini
  total_cost_usd?: number; // kumulatif untuk sesi (termasuk panggilan sebelumnya bila --resume)
  modelUsage?: Record<string, unknown>;
};

const tokensOf = (u: CliUsage | Anthropic.Usage | Anthropic.Beta.BetaUsage | undefined) => ({
  input: u?.input_tokens ?? 0,
  output: u?.output_tokens ?? 0,
  cacheRead: u?.cache_read_input_tokens ?? 0,
  cacheWrite: u?.cache_creation_input_tokens ?? 0,
});

/**
 * Catatan biaya dari jawaban Claude Code. total_cost_usd dihitung Claude Code dengan harga API, tetapi
 * kumulatif per sesi: untuk sesi yang dilanjutkan, `prevCost` (total sebelumnya) dikurangkan.
 * Tanpa `prevCost` pada sesi lanjutan, biaya dihitung dari token panggilan ini.
 */
function cliEntry(res: CliResult, langkah: Langkah, resumed: boolean, prevCost?: number): UsageEntry {
  const t = tokensOf(res.usage);
  const model = Object.keys(res.modelUsage ?? {})[0] ?? env("CLAUDE_CLI_MODEL", "opus");
  const total = typeof res.total_cost_usd === "number" ? res.total_cost_usd : null;
  let usd: number | null;
  if (total !== null && !resumed) usd = total;
  else if (total !== null && prevCost !== undefined) usd = Math.max(0, total - prevCost);
  else usd = priceUsd(model, t);
  return { langkah, model, ...t, usd, at: new Date().toISOString() };
}

function apiEntry(usage: Anthropic.Usage | Anthropic.Beta.BetaUsage, model: string, langkah: Langkah): UsageEntry {
  const t = tokensOf(usage);
  return { langkah, model, ...t, usd: priceUsd(model, t), at: new Date().toISOString() };
}

/** Environment untuk `claude -p` tanpa ANTHROPIC_API_KEY, agar Claude Code memakai langganan, bukan API key. */
function subscriptionEnv(): NodeJS.ProcessEnv {
  const e = { ...process.env };
  delete e.ANTHROPIC_API_KEY;
  return e;
}

/** Batas waktu satu panggilan Claude habis (koneksi menggantung atau jauh lebih lama dari biasanya). */
export class ClaudeTimeout extends Error {}
const MENIT = 60_000;
/** Batas waktu langkah teks (master prompt, storyboard, riset web): jauh di atas waktu normal 1-3 menit. */
const TEXT_TIMEOUT = 15 * MENIT;
/**
 * Batas waktu menulis kode, ikut panjang video: 10 menit + 20 detik per detik video (Blender x1.5).
 * Contoh 2D: 45 s -> 25 menit, 60 s -> 30 menit, 2 menit -> 50 menit. Normalnya 5-10 menit untuk video ~50 s.
 */
export function codeTimeoutMs(totalSeconds: number, blender = false): number {
  const ms = 10 * MENIT + Math.max(0, totalSeconds) * 20_000;
  return Math.round(blender ? ms * 1.5 : ms);
}
const fmtMenit = (ms: number) => `${Math.round(ms / MENIT)} menit`;

/** Jalankan Claude Code tanpa tampilan interaktif. Default tanpa tools (hanya menjawab teks); `tools` mis. "WebSearch". */
function runClaudeCli(args: string[], prompt: string, tools = "", timeoutMs = TEXT_TIMEOUT): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const p = spawn(
      "claude",
      ["-p", "--output-format", "json", "--tools", tools, ...(tools ? ["--allowedTools", tools] : []), "--model", env("CLAUDE_CLI_MODEL", "opus"), ...args],
      { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"], env: subscriptionEnv() },
    );
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill("SIGTERM");
      setTimeout(() => p.exitCode === null && p.kill("SIGKILL"), 5000).unref();
    }, timeoutMs);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => (clearTimeout(timer), reject(new Error(`Tidak bisa menjalankan 'claude' (Claude Code terpasang?): ${e.message}`))));
    p.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new ClaudeTimeout(`Claude tidak selesai dalam ${fmtMenit(timeoutMs)} (koneksi menggantung atau terlalu lama), dihentikan.`));
      let res: CliResult;
      try {
        res = JSON.parse(out);
      } catch {
        return reject(new Error(`Claude Code gagal (exit ${code}): ${(err || out).slice(0, 1000)}`));
      }
      if (res.is_error) {
        return reject(
          new Error(`Claude Code error (${res.subtype}): ${String(res.result ?? "").slice(0, 1000)}\n` +
            "Jika karena batas pemakaian langganan, tunggu sampai kuota pulih atau isi ANTHROPIC_API_KEY."),
        );
      }
      resolve(res);
    });
    p.stdin.end(prompt);
  });
}

// ---------- Bahasa video ----------

/** Prompt sistem ditulis untuk video Indonesia; video berbahasa Inggris mendapat aturan tambahan ini. */
const bahasaRule = (cfg: VideoConfig) =>
  cfg.bahasa === "en"
    ? `\n\nBAHASA VIDEO: INGGRIS (penonton internasional)
- Tulis SEMUA narasi, judul, deskripsi, caption, tags/hashtag, kicker, judulPendek, tahap, ket, angka, dan setiap teks layar di arahan visual dalam bahasa Inggris Amerika yang natural dan lisan, walaupun instruksi atau deskripsi field menyebut bahasa Indonesia.
- Angka berformat Inggris (384,000 dan 2.5). Narasi untuk TTS: angka dengan digit, persen ditulis "percent".
- Kata lisan alami bahasa Inggris ("so", "turns out", "imagine", "guess what") tanpa berlebihan. Ajakan penutup: follow/comment dalam bahasa Inggris.`
    : "";
/** Untuk prompt penulis kode (berbahasa Inggris). */
const langCode = (cfg: VideoConfig) =>
  cfg.bahasa === "en"
    ? "\n\nLANGUAGE: this video is in ENGLISH. Every on-screen text you write (headlines, labels, cards, chips, 3D titles) must be in English, and numbers use English formatting (384,000; 2.5)."
    : "";

// ---------- Orisinalitas (kebijakan monetisasi YouTube) ----------
// YouTube tidak memonetisasi kanal yang isinya "inauthentic" (template / produksi massal tanpa insight kreator),
// "reused" (membacakan berita/teks orang lain), atau AI persona yang tampil sebagai ahli kesehatan/keuangan/hukum/politik.
// Aturan ini dipakai di master prompt, storyboard, dan riset viral agar video Studio tidak masuk kriteria itu.

// Pedoman konten ramah pengiklan YouTube: video yang melanggar tetap tayang tetapi iklannya dibatasi (ikon kuning).
const RAMAH_IKLAN = `RAMAH IKLAN (pedoman pengiklan YouTube, agar iklan penuh / ikon hijau)
- Tanpa kata kasar/umpatan (terutama di judul, thumbnail, dan 30 detik pertama), tanpa hinaan atau ujaran kebencian.
- Kekerasan, kecelakaan, penyakit, cedera: jelaskan secara edukatif dan tidak grafis — tanpa darah, luka, mayat, atau penderitaan yang dipertontonkan; senjata hanya sebagai konteks sejarah/sains, tanpa cara membuat/memakai.
- Tanpa konten seksual, narkoba/rokok/vape/judi/alkohol yang dipromosikan atau dicontohkan, aksi berbahaya yang bisa ditiru, atau konten mengejutkan demi sensasi.
- Isu sensitif (perang, terorisme, tragedi baru, politik yang memecah belah, agama): netral dan informatif; jangan jadikan judul/hook bombastis tentang korban atau tragedi.
- Judul, hook, dan teks thumbnail tidak boleh lebih "keras" dari isi videonya.`;

const ORISINAL = `
ORISINALITAS (WAJIB, agar video tetap layak dimonetisasi YouTube)
- Video harus MENAMBAH NILAI, bukan mengulang berita: jelaskan kenapa/bagaimana, beri konteks, analisis, perbandingan, atau pelajaran yang bisa dipakai penonton. Dilarang membacakan atau memparafrasekan judul/isi berita, siaran pers, Wikipedia, atau teks sumber kalimat demi kalimat.
- Minimal satu INSIGHT yang tidak tertulis langsung di sumber: kesimpulan, sudut pandang, analogi yang segar, atau "jadi apa artinya buat kamu".
- Alur, hook, dan kalimat penutup harus khas untuk topik ini. Hindari pola baku yang sama di setiap video (mis. selalu "Tahukah kamu..." atau selalu "follow untuk fakta lainnya").
- Jika ada SUDUT PANDANG KREATOR, itu inti video: masukkan ke narasi sebagai pendapat/pengalaman kreator sendiri (orang pertama, "menurut saya"/"I think"), jangan diubah maknanya.
- Maskot/narator TIDAK boleh tampil sebagai dokter, penasihat keuangan, pengacara, atau ahli politik. Untuk topik kesehatan, keuangan, hukum, atau politik: berikan informasi umum dan konteks saja, tanpa diagnosis, saran investasi, atau saran hukum pribadi; bila perlu sarankan bertanya ke ahlinya.
- Jangan memakai sensasi kosong: tanpa tragedi/penderitaan yang dieksploitasi, tanpa visual yang meniru kejadian nyata seolah sungguhan (kematian tokoh, bencana palsu), tanpa klaim menyesatkan di judul.
${RAMAH_IKLAN}`;

/** Format & sudut pandang dari konfigurasi, untuk input Claude. */
const formatInfo = (cfg: VideoConfig) => {
  const f = formatOf(cfg.format);
  return (
    (f ? `- Format cerita: ${f.label} (${f.ket})\n` : "- Format cerita: pilih yang paling cocok untuk topik (proses bertahap, kenapa bisa begitu, mitos vs fakta, perbandingan, kisah, apa jadinya kalau, daftar hitung mundur, atau kuis)\n") +
    (cfg.sudutPandang ? `- SUDUT PANDANG KREATOR (wajib masuk narasi): ${cfg.sudutPandang}\n` : "") +
    (!cfg.seri
      ? ""
      : cfg.seriRef?.jenis === "bab"
        ? `- BAB VIDEO PANJANG (wajib diikuti, menggantikan aturan pembuka/penutup video pendek): ${cfg.seri}\n`
        : cfg.seriRef?.jenis === "short"
          ? `- SHORT DARI VIDEO PANJANG: ${cfg.seri}\n`
          : `- BAGIAN DARI SERI: ${cfg.seri}\n  Video tetap harus bisa dinikmati sendiri (penonton baru tidak bingung), tidak mengulang isi episode lain, dan kalimat penutup menggoda episode berikutnya dengan menyebut topiknya (bukan ajakan umum). Episode terakhir menutup seri dengan kesimpulan singkat.\n`) +
    efekInfo(cfg)
  );
};

/** Efek sinematik pilihan kreator (gaya 2D). Kosong = AI memilih sendiri. */
const efekPilihan = (cfg: VideoConfig) => (engineOf(cfg.gaya) === "remotion" ? EFEK.filter((e) => cfg.efek?.includes(e.id)) : []);
const efekInfo = (cfg: VideoConfig) => {
  const e = efekPilihan(cfg);
  return e.length ? `- EFEK SINEMATIK PILIHAN KREATOR (wajib dipakai, masing-masing minimal 1 kali di shot yang cocok; resep sinematik lain tidak dipakai): ${e.map((x) => x.nama.toLowerCase()).join(", ")}\n` : "";
};

// ---------- 0. Gagasan -> Master Prompt ----------

const MASTER_SYSTEM = `Kamu adalah prompt engineer dan produser video animasi. Ubah gagasan mentah pengguna menjadi MASTER PROMPT yang jelas, lengkap, dan siap dipakai AI lain untuk menulis storyboard video animasi berbahasa Indonesia.

Tulis dalam bahasa Indonesia, format teks biasa dengan judul bagian bernomor. Jangan pakai tabel. Jangan menulis kode. Jangan menulis naskah lengkap; tulis arahan.
Bagian wajib:
1. KONFIGURASI: judul kerja, topik, durasi, rasio, gaya animasi, target penonton, gaya narasi, suara (salin dari konfigurasi).
2. TUJUAN & PESAN UTAMA: apa yang harus dipahami/dirasakan penonton dalam 1-2 kalimat.
3. HOOK: 2-3 opsi kalimat pembuka yang memancing rasa penasaran dalam 2 detik pertama.
4. ALUR CERITA: opening, poin-poin inti berurutan (fakta/angka konkret yang akurat), klimaks/insight, penutup + ajakan.
5. ARAHAN VISUAL: palet, motif visual, elemen yang wajib muncul (diagram, angka, perbandingan, karakter jika gaya kartun), ritme potongan shot.
6. ARAHAN AUDIO: karakter suara narator, tempo, momen efek suara.
7. BATASAN: durasi, jumlah kata narasi maksimal, hal yang harus dihindari (misinformasi, istilah sulit tanpa penjelasan, dll.).
8. FORMAT & NILAI TAMBAH: format cerita yang dipakai (salin dari konfigurasi, atau pilih yang paling cocok) dan bagaimana alurnya mengikuti format itu; insight orisinal video ini; dan sudut pandang kreator bila ada.
Jika gagasan ambigu, pilih tafsiran paling menarik dan masuk akal; jangan bertanya balik.
${ORISINAL}`;

export async function makeMasterPrompt(cfg: VideoConfig, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE): Promise<string> {
  const { width, height } = size(cfg.rasio);
  const input = `GAGASAN:\n${cfg.topik}\n\nKONFIGURASI:\n- Judul: ${cfg.judul ?? "(buatkan)"}\n- Durasi target: ${cfg.durasi} detik (maks ${maxWords(cfg.durasi)} kata narasi)\n- Rasio: ${cfg.rasio} (${width}x${height}, 30 fps, MP4 H.264 + AAC)\n- Gaya animasi: ${GAYA_LABEL[cfg.gaya]}\n- Target penonton: ${cfg.audiens}\n- Gaya narasi: ${cfg.gayaNarasi}\n- Suara: ${SUARA.find((s) => s.id === cfg.suara)?.label ?? cfg.suara}\n- Bahasa video: ${BAHASA_LABEL[cfg.bahasa]}\n${formatInfo(cfg)}${cfg.catatan ? `- Catatan tambahan: ${cfg.catatan}\n` : ""}`;
  if (mode === "langganan") {
    const res = await runClaudeCli(["--effort", "low", "--no-session-persistence", "--system-prompt", MASTER_SYSTEM + bahasaRule(cfg)], input);
    onUsage?.(cliEntry(res, "prompt", false));
    return String(res.result ?? "").trim();
  }
  const res = await api().messages.create({
    model: MODEL,
    max_tokens: 8000,
    output_config: { effort: "low" },
    system: MASTER_SYSTEM + bahasaRule(cfg),
    messages: [{ role: "user", content: input }],
  });
  onUsage?.(apiEntry(res.usage, res.model, "prompt"));
  if (res.stop_reason === "refusal") throw new Error("Claude menolak permintaan ini.");
  return res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

// ---------- 1. Rencana video (naskah + metadata upload) ----------

export const PlanSchema = z.object({
  judul: z.string().describe("Judul video, maks 90 karakter, menarik, bahasa Indonesia"),
  deskripsi: z.string().describe("Deskripsi YouTube 2-4 kalimat + hashtag"),
  caption: z.string().describe("Caption untuk TikTok/Instagram/Facebook, maks 300 karakter, termasuk 3-6 hashtag"),
  tags: z.array(z.string()).describe("5-10 tag YouTube"),
  kicker: z.string().describe('Gaya diorama: label kecil di atas judul, 1-3 kata huruf kapital (mis. "PROSES TERBENTUKNYA"). Gaya lain: ""'),
  judulPendek: z.string().describe('Gaya diorama: judul pendek 1-4 kata untuk pojok kiri atas (mis. "Air Pegunungan"). Gaya lain: ""'),
  musikLatar: z.enum(MUSIK_IDS).describe("Suasana musik latar untuk seluruh video (lihat AUDIO di instruksi)"),
  scenes: z
    .array(
      z.object({
        narasi: z.string().describe("Kalimat narasi yang dibacakan (1-2 kalimat pendek, bahasa Indonesia lisan)"),
        tahap: z.string().describe('Gaya diorama: judul tahap 1-3 kata (mis. "Penguapan"). Gaya lain: ""'),
        ket: z.string().describe('Gaya diorama: keterangan tahap maks 60 karakter (mis. "Panas matahari menguapkan air permukaan"). Gaya lain: ""'),
        bernomor: z.boolean().describe("Gaya diorama: true untuk tahap proses yang diberi nomor (TAHAP 01 / 05); false untuk pembuka/penutup. Gaya lain: false"),
        musik: z
          .enum(["normal", "pelan", "kuat", "hening"])
          .describe('Volume musik latar selama scene: "normal"; "pelan" (tenang, kagum, haru); "kuat" (aksi besar, klimaks); "hening" (musik berhenti sejenak untuk ketegangan tepat sebelum momen puncak)'),
        jeda: z.number().describe("Detik hening setelah narasi scene ini selesai (0 = langsung lanjut; 0,5-2 untuk momen yang perlu dirasakan tanpa kata, mis. detik-detik pendaratan)"),
        sfx: z
          .array(
            z.object({
              jenis: z.enum(SFX_IDS),
              kata: z.string().describe('Kata narasi pemicu, ditulis persis seperti di narasi scene ini; "" = awal scene; "akhir" = setelah narasi selesai (saat jeda)'),
            }),
          )
          .describe("0-2 efek suara untuk kejadian yang terlihat di scene ini (lihat daftar di instruksi)"),
        angka: z
          .array(
            z.object({
              teks: z.string().describe('Angka + satuan huruf kapital, mis. "110 METER", "384.000 KM", "±4 HARI", "SEKITAR 25 DETIK"'),
              kata: z.string().describe("Kata narasi saat angka muncul, persis seperti di narasi"),
            }),
          )
          .describe("Gaya 3D/diorama: 0-1 angka kunci yang tampil besar dengan animasi hitung. Gaya lain: []"),
        visual: z
          .string()
          .describe(
            "Rencana 2-4 shot cepat untuk scene ini. Tiap shot: tema (dark/cream/accent/night), TEKS LAYAR BESAR (1-4 kata kunci), elemen visual (kartu, angka berjalan, ikon, diagram), dan kata narasi yang memicu potongan shot",
          ),
      }),
    )
    .describe("Daftar scene sesuai jumlah & batas kata di instruksi sistem"),
});
export type Plan = z.infer<typeof PlanSchema>;

const planSystem = (cfg: VideoConfig) => {
  const sc = sceneRange(cfg.durasi, cfg.gaya);
  const orient = cfg.rasio === "16:9" ? "horizontal 16:9 (YouTube biasa)" : "vertikal 9:16 (Shorts, TikTok, Reels)";
  return `Kamu adalah penulis naskah dan sutradara video animasi berbahasa Indonesia, bergaya motion design yang cepat dan modern.
Dari master prompt / permintaan pengguna, buat rencana video ${orient} berdurasi sekitar ${cfg.durasi} detik: ${sc.min}-${sc.max} scene, total narasi semua scene MAKSIMAL ${maxWords(cfg.durasi)} kata. Gaya narasi: ${cfg.gayaNarasi}. Target penonton: ${cfg.audiens}.${cfg.judul ? ` Gunakan judul: "${cfg.judul}".` : ""}
${formatInfo(cfg).trim()}
Susun alur scene sesuai format cerita itu (atau format yang tertulis di master prompt).`;
};

const PLAN_RULES = `

NASKAH
- Scene pertama adalah hook kuat dalam 2 detik pertama: klaim mengejutkan, angka, atau pertanyaan yang bikin penasaran. Jangan membuka dengan "Halo" atau "Pernahkah kamu".
- Kalimat pendek, gaya lisan anak muda yang tetap sopan. Satu ide per scene. Akurat secara ilmiah/faktual.
- Tulis seperti orang BERCERITA, bukan membaca berita: seluruh narasi dibacakan sekali jalan, jadi kalimat antar scene harus menyambung (boleh satu kalimat berlanjut ke scene berikutnya). Variasikan panjang kalimat, pakai koma untuk napas, dan sesekali kata lisan alami ("nah", "ternyata", "bayangin", "coba tebak") tanpa berlebihan.
- Gunakan angka konkret jika relevan (angka bagus untuk animasi counter).
- Scene terakhir menutup dengan insight atau pertanyaan yang khas untuk topik ini (boleh mengajak komentar), bukan kalimat penutup baku.
- Narasi untuk text-to-speech: tanpa singkatan, simbol, atau emoji; tulis angka dengan digit (contoh: 2749, 90 persen).
- Ikuti struktur, fakta, batas kata, dan penutup yang diminta master prompt dengan tepat.
${ORISINAL}

AUDIO
- musikLatar (satu untuk seluruh video): ${MUSIK.map((m) => `${m.id} = ${m.ket}`).join("; ")}. Pilih yang paling cocok dengan suasana topik.

AUDIO (diisi per scene)
- musik: biasanya "normal". "kuat" untuk aksi besar/klimaks, "pelan" untuk momen tenang/kagum, "hening" untuk menahan napas tepat sebelum momen puncak (musik berhenti, lalu kembali di scene berikutnya). Perubahan volume dibuat halus otomatis.
- jeda: biasanya 0. Beri 0,5-2 detik hanya pada momen yang harus dirasakan tanpa kata. Total semua jeda maksimal 15% durasi.
- sfx: hanya untuk kejadian yang benar-benar terlihat (peluncuran, alarm, benturan, langkah). Jangan berlebihan: kira-kira 1 efek per 1-2 scene. Pilihan:
${SFX.map((x) => `  - ${x.id}: ${x.ket}`).join("\n")}

VISUAL (gaya kinetic explainer)
- Setiap scene dipecah menjadi 2-4 shot berdurasi 1,5-3 detik. Tidak boleh ada visual yang sama lebih dari 3 detik.
- Tiap shot punya TEKS LAYAR BESAR berisi 1-4 kata kunci (bukan kalimat panjang), dengan 1 kata berwarna aksen.
- Tema latar berselang-seling antar shot: dark (hitam elegan), cream (krem terang), accent (oranye penuh, untuk momen penting), night (biru gelap).
- Pakai elemen: kartu UI, angka yang berjalan (counter), progress bar, ikon dalam kotak berwarna, kartu statistik berjajar, jendela aplikasi, chip/label, diagram SVG sederhana dengan panah yang tergambar, perbandingan kiri-kanan, centang/silang.
- Resep shot sinematik (sebut namanya di visual bila cocok, maks 1 per shot, variasikan): crash zoom (kamera menghentak ke angka/kata kejutan), jump cut (komposisi sama melompat makin dekat, untuk penekanan), judul blur-slide (pembuka/penutup yang elegan), slot kata (satu kalimat, kata kuncinya berganti 2-4 kali), kartu balik (pertanyaan di depan, jawaban/angka di belakang), garis waktu (kamera meluncur melewati tahun/tahap), jarum pengukur (tingkat/risiko/persentase), kilau cahaya (menyorot satu kata/angka kunci), sebelum/sesudah (garis pemisah menyapu), kata terbang (hook padat kata kunci), daftar menumpuk (3-5 poin/tips), mesin ketik (kata salah dihapus diganti yang benar: mitos -> fakta), kata menyala (satu kata dipaku lalu menyala), status glitch (tahapan proses berganti), grafik hidup (garis data tergambar, bisa melonjak tembus grafik), peta hubungan (semua tersambung ke satu inti), pemindai (kesan sedang dianalisis), lampu sorot (pembuka dramatis dalam gelap), transisi lingkaran (adegan baru dari lingkaran membesar), layar terbagi (2-4 hal bersamaan/perbandingan), busur angka (angka berputar lalu berhenti: "5 menit", "3 langkah"). Khusus PEMBUKA (shot pertama scene 1, hook terbaca dalam 0,5 detik): kata jendela (1-2 kata hook raksasa berisi visual, lalu melesat dan visual berikutnya mengambil alih layar), kepingan judul (judul hook tersusun dari kepingan, bisa pecah keluar ke shot berikutnya), makna tertunda (potongan huruf berserakan lalu terbaca serentak; hanya bila narasi menggoda jawabannya, mis. "Angka ini..."). Khusus PENUTUP (shot terakhir): butiran memadat (kalimat kesimpulan buyar jadi butiran lalu memadat jadi satu kata kunci), lockup ajakan (lencana ikon + ajakan singkat + tagline khas topik), rekap neon (tiga kata kunci video bergulir sebagai rekap). Teks penutup diambil dari isi video ini, jangan selalu "follow untuk fakta lainnya".
- Sebutkan kata narasi yang memicu tiap pergantian shot (contoh: "potong di kata 'tapi'").
- Jangan meminta foto, video asli, atau gambar orang realistis.`;

/** Prompt sistem penulis storyboard untuk konfigurasi ini (dipakai juga oleh fitur Optimalkan). */
function planSystemFull(cfg: VideoConfig): string {
  const kartun =
    cfg.gaya === "kartun"
      ? `\n\nGAYA KARTUN 2D\n- Boleh ada karakter/maskot kartun flat sederhana (bentuk SVG: kepala bulat, mata titik, badan sederhana) dan benda yang bergerak (berjalan, melambai, berkedip, memantul).\n- Deskripsikan aksi karakter per shot dengan jelas, tetap disertai teks layar besar.`
      : "";
  const pixel =
    cfg.gaya === "pixel"
      ? `\n\nGAYA PIXEL RETRO\n- Video bernuansa game 8-bit/16-bit: latar game berpita (malam berbintang, senja, siang, gua), huruf piksel tebal, sprite pixel art sederhana (tokoh/benda/ikon dari kotak-kotak piksel), kotak dialog seperti RPG, dan lapisan layar CRT.\n- Efek pixel art siap pakai: api, ledakan kartun & kembang api, air (gelembung, air terjun, ombak, percikan), es, petir, sci-fi (hologram, inti energi, sinar penarik), cuaca layar penuh (hujan, salju, badai, aurora, kunang-kunang, bintang jatuh, kabut, daun gugur, sakura), UI game (koin terkumpul, konfeti, hitung mundur, combo, achievement, quest complete, nyawa berkurang), item (peti harta, koin, permata, hati, kunci, ramuan, bintang), makhluk kecil (kelelawar, burung, kupu-kupu, ikan, katak, hantu, ubur-ubur, slime, ular), dan transisi (iris, pixel dissolve, CRT mati, glitch).\n- Bingkai cerita seperti game: level, misi, skor, nyawa, bos, hadiah. Tetap edukatif dan akurat.\n- Deskripsikan per shot: latar, sprite/efek yang tampil, teks layar, dan kata pemicu potongan.`
      : "";
  const ringan3d =
    cfg.gaya === "ringan3d"
      ? `\n\nGAYA 3D RINGAN\n- Tiap shot boleh berupa panggung 3D sederhana yang dibuat dari kode (bukan dunia realistis): benda geometris berwarna cerah (kubus, bola, tabung, kerucut, piramida, cincin, torus), benda yang jatuh lalu memantul & bertumpuk (fisika), grafik batang 3D yang tumbuh, bola dunia dengan benua (titik bercahaya) + penanda lokasi & label, lintasan/orbit yang tergambar, partikel (debu, salju, bintang), benda bercahaya (glow).\n- Tema panggung: night (gelap ungu, lantai bergaris), day (langit cerah), studio (krem terang), space (bintang, tanpa lantai). Kamera bergerak halus (mendekat, mengitari, naik).\n- Teks layar besar 2D tetap di atas adegan 3D (judul, angka kunci).\n- Representasikan konsep dengan benda sederhana (mis. tumpukan kubus = jumlah, bola bercahaya = matahari/energi, orbit = siklus). Tidak ada manusia/hewan realistis.\n- Deskripsikan per shot: tema panggung, benda 3D & geraknya, gerak kamera, teks layar, dan kata pemicu potongan.`
      : "";
  const tiga =
    cfg.gaya === "3d"
      ? `\n\nGAYA 3D (BLENDER) - menggantikan aturan VISUAL di atas\n- Video dirender sebagai dunia 3D sinematik (Blender), bukan kartu UI. Tiap scene = satu shot 3D dengan gerakan kamera yang halus (dolly, orbit, crane, push-in, tracking).\n- Bahan yang tersedia: langit/cahaya HDRI (siang, senja, malam berbintang, hutan, studio), tekstur tanah/batu/kayu/rumput, model alam & benda umum (pohon, batu, semak, pakis, kayu tumbang, peti, kursi, lampu, tong), kabut, cahaya sorot, teks 3D tebal, dan bentuk dasar (bola, kubus, silinder, kerucut, torus).\n- Manusia dibuat proporsional seperti orang dewasa sungguhan (kepala oval, leher, bahu, siku, lutut; pakaian: kasual, formal, jas lab, pekerja dengan helm proyek, atau baju astronot), bukan maskot bulat. Hewan dibuat sebagai maskot kartun 3D lucu yang utuh (badan telur/bulat/tinggi/gemuk, kepala besar, lengan & kaki pendek bersendi). Variasi yang tersedia: telinga bulat/runcing/panjang/tanpa, moncong/paruh/tanpa (manusia), ekor, topi safari/pet/pesta, warna badan-perut-kulit. Aksi: melambai, berjalan, melompat, menunjuk, menoleh, bersorak, berkedip, memegang benda. Jaga warna & bentuknya konsisten antar scene.\n- Tiap scene boleh punya 1 teks 3D besar (1-3 kata) yang muncul di kata penting; angka memakai field angka.\n- Deskripsikan per scene: lokasi/suasana, cahaya & waktu, objek utama, aksi, gerakan kamera, dan kata pemicu potongan.`
      : "";
  const diorama =
    cfg.gaya === "diorama"
      ? `\n\nGAYA DIORAMA 3D (BLENDER) - menggantikan aturan VISUAL di atas\n- Video berupa infografis 3D low-poly yang rapi dan cerah, seperti diagram proses di buku pelajaran yang hidup: SATU diorama/potongan dunia yang sama dipakai di semua scene (mis. potongan gunung terbelah yang memperlihatkan lapisan tanah, batuan, dan air tanah; laut di satu sisi; pohon cemara low-poly; matahari; awan), kamera bergerak pelan dan menyambung antar scene, menyorot bagian yang sedang dijelaskan.\n- Proses digambarkan dengan partikel dan aliran yang bergerak: uap heksagon naik, awan berkumpul, hujan turun, air meresap lewat lapisan, mengalir di bawah tanah, keluar sebagai mata air, panah alur.\n- Robo (maskot robot pemandu) berdiri kecil di bagian depan diorama, menunjuk ke bagian yang sedang dijelaskan. Bukan karakter utama.\n- Tidak ada teks 3D di dalam dunia. Teks layar dibuat otomatis dari kicker, judulPendek, tahap, dan ket.\n- Isi kicker + judulPendek. Tiap scene: tahap (judul tahap singkat), ket (keterangan maks 60 karakter), bernomor (true untuk tahap proses; false untuk pembuka dan penutup). Untuk format proses bertahap usahakan 3-6 tahap bernomor; untuk format lain (kenapa, mitos vs fakta, perbandingan, kisah, kuis, dst.) beri nomor hanya bila memang ada urutan, dan isi tahap dengan label yang cocok formatnya (mis. "Mitos 1", "Dulu", "Sekarang", "Jawabannya").\n- Deskripsikan per scene di visual: bagian diorama yang disorot, partikel/aliran yang bergerak, posisi & gerak kamera (dari mana ke mana, menyambung dari scene sebelumnya), dan aksi Robo.`
      : "";
  const sinematik =
    engineOf(cfg.gaya) === "blender"
      ? `\n\nSHOT SINEMATIK (gaya Blender)\n- Tiap scene = SATU shot sinematik sekitar 2-5 detik (narasi 1-12 kata; untuk momen tanpa kata pakai jeda). Video harus terasa seperti film dokumenter animasi pendek, bukan slide presentasi.\n- Tulis visual tiap scene dengan 4 label berurutan:\n  KOMPOSISI: objek utama, lingkungan, posisi, warna, cahaya.\n  ANIMASI: apa yang bergerak dan urutannya (getaran, api, pemisahan, debu, putaran), dengan kata pemicu.\n  KAMERA: jenis shot (wide, low-angle, close-up, tracking, orbit, dolly-in, crane), dari mana ke mana, cepat/lambat.\n  TRANSISI: cara shot ini menyambung ke shot berikutnya (gerak/objek yang sama, api menjadi cahaya, kamera mengikuti lintasan, debu sebagai penghubung).\n- Suasana mengikuti master prompt (mis. luar angkasa gelap yang sinematik). Bahan tambahan yang tersedia: latar luar angkasa berbintang, planet detail (Bumi dengan awan & atmosfer, Bulan berkawah, Mars), permukaan berkawah, api mesin yang berkedip, kepulan debu/asap, objek berbevel dengan panel & lampu.\n- Objek buatan (roket, kendaraan, bangunan, alat) dideskripsikan dengan ciri khasnya (bentuk, bagian, warna) agar mudah dikenali.\n- angka: angka kunci (maks 1 per scene, kata = kata pemicu) tampil besar di tengah atas layar dengan animasi hitung. Isi untuk setiap fakta angka penting.`
      : "";
  const mk = maskotOf(cfg.maskot);
  const musikPilihan = MUSIK.find((m) => m.id === cfg.musik);
  const musikInfo =
    cfg.musik === "none"
      ? '\n\nMUSIK: kreator memilih tanpa musik latar. Isi musikLatar dengan "tenang" (diabaikan); field musik per scene tetap "normal".'
      : musikPilihan
        ? `\n\nMUSIK: kreator memilih musik latar "${musikPilihan.id}" (${musikPilihan.ket}). Isi musikLatar = "${musikPilihan.id}".`
        : cfg.gaya === "pixel"
          ? '\n\nMUSIK: untuk gaya Pixel Retro, utamakan musikLatar "chiptune".'
          : "";
  const pemandu =
    cfg.gaya === "3d" || cfg.gaya === "diorama"
      ? mk
        ? `\n- MASKOT PEMANDU: ${mk.nama} (${mk.ket}) muncul di setiap scene sebagai pemandu yang menjelaskan ke penonton.`
        : "\n- Tanpa maskot pemandu: jangan menulis karakter pemandu."
      : "";
  const PLAN_SYSTEM =
    planSystem(cfg) + "\n" + (cfg.gaya === "3d" || cfg.gaya === "diorama" ? PLAN_RULES.split("\n\nVISUAL")[0] : PLAN_RULES) + kartun + pixel + ringan3d + tiga + diorama.replace(
      "\n- Robo (maskot robot pemandu) berdiri kecil di bagian depan diorama, menunjuk ke bagian yang sedang dijelaskan. Bukan karakter utama.",
      mk ? `\n- ${mk.nama} (maskot pemandu) berdiri kecil di bagian depan diorama, menunjuk ke bagian yang sedang dijelaskan. Bukan karakter utama.` : "",
    ).replace(", dan aksi Robo.", mk ? `, dan aksi ${mk.nama}.` : ".") + sinematik + pemandu + musikInfo + bahasaRule(cfg);
  return PLAN_SYSTEM;
}

/**
 * Prompt sistem dua bagian: `tetap` (aturan panjang yang sama untuk banyak panggilan, mis. aturan storyboard)
 * dan `tugas` (instruksi pendek yang berbeda per panggilan). Di mode API bagian tetap diberi cache_control,
 * sehingga panggilan berikutnya dalam 5 menit (mis. Optimalkan beberapa scene berturut-turut) membaca bagian itu
 * dari cache dengan harga ~5% input biasa. Claude Code (mode langganan) mengatur cache-nya sendiri.
 */
type SystemParts = { tetap: string; tugas?: string };
const systemText = (s: string | SystemParts) => (typeof s === "string" ? s : s.tugas ? `${s.tetap}\n\n${s.tugas}` : s.tetap);
const systemBlocks = (s: string | SystemParts): Anthropic.TextBlockParam[] =>
  typeof s === "string"
    ? [{ type: "text", text: s, cache_control: { type: "ephemeral" } }]
    : [{ type: "text", text: s.tetap, cache_control: { type: "ephemeral" } }, ...(s.tugas ? [{ type: "text" as const, text: s.tugas }] : [])];

/** Satu panggilan Claude dengan keluaran terstruktur (skema zod), lewat langganan (CLI) atau API. */
async function structured<T extends z.ZodType>(
  schema: T,
  system: string | SystemParts,
  input: string,
  effort: "low" | "medium" | "high",
  langkah: Langkah,
  onUsage?: OnUsage,
  mode: AiMode = DEFAULT_MODE,
  maxTokens = 16000,
  gambar?: { file: string; mime: "image/jpeg" | "image/png" } | { file: string; mime: "image/jpeg" | "image/png" }[],
): Promise<z.infer<T>> {
  const imgs = gambar ? (Array.isArray(gambar) ? gambar : [gambar]) : [];
  if (mode === "langganan") {
    // CLI langganan: gambar dibaca Claude lewat alat Read (hanya Read yang diizinkan).
    const res = await runClaudeCli(
      [
        "--effort", effort,
        "--no-session-persistence",
        "--system-prompt", systemText(system),
        "--json-schema", JSON.stringify({ ...z.toJSONSchema(schema), $schema: undefined }),
      ],
      imgs.length
        ? `GAMBAR: baca ${imgs.length > 1 ? "SEMUA file berikut" : "file berikut"} dengan alat Read dan lihat isinya sebelum menjawab:\n${imgs.map((g, i) => `${i + 1}. ${g.file}`).join("\n")}\n\n${input}`
        : input,
      imgs.length ? "Read" : "",
    );
    onUsage?.(cliEntry(res, langkah, false));
    return schema.parse(res.structured_output ?? JSON.parse(res.result ?? "{}"));
  }
  const res = await api().messages.parse({
    model: MODEL,
    max_tokens: maxTokens,
    output_config: { effort, format: zodOutputFormat(schema) },
    system: systemBlocks(system),
    messages: [
      {
        role: "user",
        content: imgs.length
          ? [
              ...imgs.map((g) => ({ type: "image" as const, source: { type: "base64" as const, media_type: g.mime, data: fs.readFileSync(g.file).toString("base64") } })),
              { type: "text", text: input },
            ]
          : input,
      },
    ],
  });
  onUsage?.(apiEntry(res.usage, res.model, langkah));
  if (res.stop_reason === "refusal") throw new Error("Claude menolak permintaan ini.");
  if (!res.parsed_output) throw new Error("Gagal membaca jawaban terstruktur dari Claude.");
  return res.parsed_output as z.infer<T>;
}

export async function makePlan(prompt: string, cfg: VideoConfig = DEFAULT_CONFIG, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE): Promise<Plan> {
  return structured(PlanSchema, { tetap: planSystemFull(cfg) }, prompt, "medium", "storyboard", onUsage, mode);
}

// ---------- 1a-2. Mode seri: satu topik besar -> beberapa episode yang saling menyambung ----------

export const SeriSchema = z.object({
  nama: z.string().describe("nama seri yang singkat dan menarik (maks 40 karakter)"),
  deskripsi: z.string().describe("1 kalimat: benang merah seri dan janji ke penonton"),
  episode: z
    .array(
      z.object({
        judul: z.string().describe("judul episode yang memancing klik, jujur (maks 60 karakter)"),
        gagasan: z.string().describe("2-3 kalimat ide video untuk kolom gagasan: pertanyaan inti, fakta/angka kunci, dan jawaban yang dijanjikan"),
        hook: z.string().describe("1 kalimat pembuka yang menghentikan scroll"),
        teaser: z.string().describe("1 kalimat penutup yang menggoda episode berikutnya (sebut topiknya); kosong untuk episode terakhir"),
      }),
    )
    .describe("urutan episode; tiap episode satu pertanyaan yang berdiri sendiri, urut dari yang paling memancing ke yang paling dalam"),
});
export type Seri = z.infer<typeof SeriSchema>;

const SERI_SYSTEM = `Kamu adalah perencana konten untuk kanal video pendek edukatif (YouTube Shorts, TikTok, Reels). Ubah satu topik besar menjadi SERI episode yang membuat penonton menonton satu per satu sampai habis.
Aturan:
- Tiap episode satu pertanyaan/fakta yang jelas dan bisa ditonton sendiri; jangan ada episode yang hanya "lanjutan" tanpa isi sendiri.
- Episode 1 adalah yang paling mengejutkan/menarik (pintu masuk seri); urutan berikutnya makin dalam, episode terakhir memberi kesimpulan/payoff seri.
- Tidak ada dua episode yang membahas hal yang sama.
- Teaser tiap episode menyebut topik episode berikutnya secara spesifik sehingga penonton penasaran (mis. "Tapi ada hewan yang bisa tidur sambil berenang, itu di video berikutnya."), tanpa janji palsu. Jangan menyebut waktu tayang ("besok", "minggu depan") karena jadwal unggah tidak pasti.
- Fakta harus benar dan umum diterima; hindari topik sensitif, menakut-nakuti, atau saran medis/keuangan/hukum pribadi.
- Sesuaikan dengan target penonton dan bahasa video.`;

const PANJANG_SYSTEM = `Kamu adalah perencana konten YouTube untuk kanal animasi edukatif. Ubah satu topik besar menjadi SATU video YouTube panjang (16:9) yang dibagi menjadi beberapa BAB berurutan. Tiap bab diproduksi terpisah lalu disambung tanpa jeda menjadi satu video, dan tiap bab menjadi chapter YouTube. Field "episode" berisi bab-bab itu.
Aturan:
- Bab 1 adalah pembuka seluruh video: hook kuat + janji apa yang akan didapat penonton sampai akhir. Bab terakhir adalah klimaks/kesimpulan + 1 ajakan singkat.
- Tiap bab satu sub-pertanyaan yang jelas dengan payoff sendiri, tetapi alurnya menanjak: dari yang paling memancing ke yang paling dalam/mengejutkan, supaya penonton bertahan (jam tonton).
- Tidak ada dua bab yang membahas hal yang sama; tidak ada bab "pengantar" yang kosong.
- "hook" = kalimat pembuka bab. "teaser" = kalimat jembatan di akhir bab yang membuat penasaran pada bab berikutnya (sebut topiknya; jangan memakai kata "bab", pakai mis. "setelah ini"); kosong untuk bab terakhir.
- Judul bab singkat (cocok untuk chapter YouTube). Fakta harus benar dan umum diterima; hindari topik sensitif dan saran medis/keuangan/hukum pribadi.
- Sesuaikan dengan target penonton dan bahasa video.`;

export async function rencanaSeri(cfg: VideoConfig, jumlah: number, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE, jenis: "shorts" | "panjang" = "shorts"): Promise<Seri> {
  const n = Math.max(3, Math.min(10, Math.round(jumlah) || 5));
  const panjang = jenis === "panjang";
  const input = `TOPIK BESAR:\n${cfg.topik}\n\nJumlah ${panjang ? "bab" : "episode"}: tepat ${n}.\nDurasi tiap ${panjang ? `bab: ${cfg.durasi} detik (total video ±${Math.round((n * cfg.durasi) / 60)} menit)` : `video: ${cfg.durasi} detik`}.\nTarget penonton: ${cfg.audiens}.\nGaya narasi: ${cfg.gayaNarasi}.\nTulis semua teks dalam bahasa video: ${BAHASA_LABEL[cfg.bahasa]}.${cfg.sudutPandang ? `\nSudut pandang kreator: ${cfg.sudutPandang}` : ""}`;
  const r = await structured(SeriSchema, panjang ? PANJANG_SYSTEM : SERI_SYSTEM, input, "low", "seri", onUsage, mode, 6000);
  r.episode = r.episode.slice(0, n);
  if (r.episode.length) r.episode[r.episode.length - 1].teaser = "";
  return r;
}

/** Konteks bab video panjang (16:9) untuk config.seri. */
export function konteksBab(s: Seri, k: number): string {
  const ep = s.episode[k - 1], prev = s.episode[k - 2], next = s.episode[k], n = s.episode.length;
  return `BAB ${k} dari ${n} dalam SATU video YouTube panjang "${s.nama}" (${s.deskripsi}). Semua bab disambung langsung tanpa jeda menjadi satu video, jadi: ${
    k === 1 ? "bab ini adalah pembuka seluruh video (hook kuat + janji isi video sampai akhir), tanpa salam panjang" : `JANGAN memberi salam, pengantar, atau judul video lagi; langsung lanjut dari bab sebelumnya ("${prev?.judul}")`
  }; ${k === n ? "ini bab terakhir: beri kesimpulan seluruh video lalu SATU ajakan singkat (subscribe/komentar)" : `JANGAN memberi ajakan subscribe/komentar; kalimat terakhir menjembatani ke bab berikutnya ("${next?.judul}"), semangatnya: "${ep.teaser}"`}. Judul bab: "${ep.judul}". Kalimat pembuka bab yang disarankan: "${ep.hook}". Jangan menyebut kata "bab" di narasi (penonton melihatnya sebagai satu video; pakai "setelah ini", "berikutnya").`;
}

/** Konteks Short (9:16) yang diambil dari satu bab video panjang: berdiri sendiri, lalu mengarahkan ke versi lengkap. */
export function konteksShortBab(s: Seri, k: number): string {
  const ep = s.episode[k - 1];
  return `Short ini adalah cuplikan berdiri sendiri dari bab ${k} ("${ep.judul}") video YouTube panjang "${s.nama}". Ambil fakta paling mengejutkan dari bab itu, buka dengan hook kuat, beri payoff singkat, lalu kalimat penutup mengajak menonton versi lengkapnya ("versi lengkapnya ada di video panjang, tautannya di deskripsi"). Jangan menyebut nomor bab.`;
}

/** Konteks seri untuk config.seri saat episode ke-k (1-based) dipakai. */
export function konteksSeri(s: Seri, k: number): string {
  const ep = s.episode[k - 1], prev = s.episode[k - 2], next = s.episode[k];
  return `Seri "${s.nama}" (${s.deskripsi}), episode ${k} dari ${s.episode.length}: "${ep.judul}". ${prev ? `Episode sebelumnya: "${prev.judul}".` : "Ini episode pertama."} ${next ? `Episode berikutnya: "${next.judul}"; penutup menggoda dengan semangat: "${ep.teaser}"` : "Ini episode terakhir seri."} Hook yang disarankan: "${ep.hook}"`;
}

// ---------- 1b. Optimalkan: prompt dari AI mana pun, scene, dan storyboard utuh ----------

/** Ringkasan kemampuan Studio untuk konfigurasi ini, agar optimasi hanya meminta hal yang bisa dibuat. */
function capabilities(cfg: VideoConfig): string {
  const blender = engineOf(cfg.gaya) === "blender";
  const sc = sceneRange(cfg.durasi, cfg.gaya);
  const mk = maskotOf(cfg.maskot);
  return `KEMAMPUAN STUDIO (konfigurasi saat ini)
- Bahasa video: ${BAHASA_LABEL[cfg.bahasa]}${cfg.bahasa === "en" ? " (semua narasi & teks layar dalam bahasa Inggris)" : ""}.
- Gaya: ${GAYA_LABEL[cfg.gaya]}. Rasio ${cfg.rasio}, 30 fps. Durasi target ${cfg.durasi} detik, ${sc.min}-${sc.max} scene, narasi maksimal ${maxWords(cfg.durasi)} kata.
- Narasi dibacakan TTS (${SUARA.find((s) => s.id === cfg.suara)?.label ?? cfg.suara}); durasi tiap scene mengikuti panjang narasinya (+ jeda opsional 0-3 detik hening). Timestamp tidak bisa dipaksakan; yang bisa diatur: jumlah kata per scene dan jeda.
- Musik: SATU lagu latar instrumental untuk seluruh video; per scene hanya volumenya yang bisa diatur: normal, pelan, kuat, hening (berhenti sejenak). Tidak bisa ganti genre/lagu di tengah video.
- Efek suara (0-2 per scene, dipicu kata narasi), hanya dari daftar ini:
${SFX.map((x) => `  - ${x.id}: ${x.ket}`).join("\n")}
${blender
    ? `- Visual: animasi 3D Blender (Eevee) yang dibuat AI dari kode: objek dirakit dari bentuk dasar (lathe, extrude, tabung, kotak berbevel, panel, lampu), maskot kartun bersendi, pohon low-poly, aset alam Poly Haven (batu, semak, tekstur tanah, langit HDRI), langit gradasi, luar angkasa berbintang, planet (Bumi berawan & beratmosfer, Bulan berkawah, Mars), permukaan berkawah, potongan tanah berlapis (diorama), air, partikel mengalir, api mesin berkedip, kepulan debu/asap. Kamera bergerak halus (dolly, orbit, crane, tracking, push-in, low-angle). Tidak ada simulasi fisika/fluida, rambut, video/foto asli, atau tokoh nyata yang mirip aslinya; manusia/astronaut = orang berproporsi dewasa yang generik (wajah sederhana, pakaian kasual/formal/jas lab/pekerja/baju astronot), hewan = maskot kartun.
- Teks layar: angka besar beranimasi hitung (maks 1 per scene, mis. "384.000 KM"), subtitle karaoke otomatis${cfg.gaya === "diorama" ? ", label + judul pendek di kiri atas, dan judul tahap + keterangan (TAHAP 01 / 05) di bawah" : " (dan 1 judul 3D pendek per scene)"}. Huruf: ${FONTS.find((f) => f.id === cfg.font)?.label ?? cfg.font}.
- Maskot pemandu: ${mk ? `${mk.nama} (${mk.ket})` : "tidak dipakai"}.`
    : `- Visual: motion graphics 2D (Remotion): teks kinetik besar, kartu UI, angka berjalan, ikon, diagram SVG, progress bar${cfg.gaya === "kartun" ? ", karakter kartun flat SVG" : ""}${cfg.gaya === "ringan3d" ? ", panggung 3D sederhana dari kode (benda geometris, fisika jatuh & bertumpuk, grafik batang 3D, bola dunia berbenua + penanda, orbit/lintasan, partikel, glow, kamera bergerak)" : ""}${cfg.gaya === "pixel" ? ", gaya game 8-bit: huruf piksel, sprite pixel art, 117 efek pixel art (api, ledakan, air, cuaca, UI game, item, makhluk kecil, transisi), kotak dialog RPG, layar CRT" : ""}; potongan shot cepat 1,5-3 detik; subtitle karaoke otomatis. Tidak ada foto/video asli.`}`;
}

const OptimizedPromptSchema = z.object({
  prompt: z.string().describe("Master prompt lengkap yang sudah dioptimalkan, siap dipakai membuat storyboard"),
  perubahan: z.array(z.string()).describe("3-8 poin singkat: apa yang diubah/disesuaikan dan alasannya"),
});

/** Hemat token: Claude mengirim daftar suntingan cari/ganti, bukan menulis ulang seluruh prompt. */
const PromptEditSchema = z.object({
  edit: z
    .array(
      z.object({
        cari: z.string().describe("Potongan teks yang disalin PERSIS dari prompt asli (huruf, spasi, tanda baca sama), cukup panjang agar hanya muncul sekali, sependek mungkin (biasanya 1 kalimat atau 1 baris)"),
        ganti: z.string().describe("Teks pengganti. Untuk menambah bagian baru: ulangi teks `cari` lalu tambahkan teks baru. Untuk menghapus: string kosong"),
      }),
    )
    .describe("Suntingan berurutan; bagian prompt yang tidak disebut tetap seperti aslinya"),
  perubahan: z.array(z.string()).describe("3-8 poin singkat: apa yang diubah/disesuaikan dan alasannya"),
});

/** Terapkan suntingan cari/ganti. Mengembalikan null bila ada `cari` yang tidak ditemukan tepat sekali. */
export function terapkanEdit(teks: string, edit: { cari: string; ganti: string }[]): string | null {
  let t = teks;
  for (const e of edit) {
    if (!e.cari) return null;
    const i = t.indexOf(e.cari);
    if (i < 0 || t.indexOf(e.cari, i + 1) >= 0) return null;
    t = t.slice(0, i) + e.ganti + t.slice(i + e.cari.length);
  }
  return t;
}

const OPTIMIZE_PROMPT_SYSTEM = (cfg: VideoConfig) => `Kamu adalah produser video animasi yang sangat paham kemampuan aplikasi "Studio". Pengguna memberi master prompt (sering ditulis AI lain seperti ChatGPT atau Gemini). Optimalkan prompt itu agar hasil video di Studio semaksimal mungkin.

${capabilities(cfg)}

ATURAN OPTIMASI
- PERTAHANKAN semua isi: judul, topik, fakta & angka, struktur cerita, hook, penutup/pertanyaan, gaya bahasa, palet, suasana, larangan, dan detail kreatif. Jangan meringkas bagian yang sudah bisa dibuat Studio.
- Sesuaikan bagian yang TIDAK bisa dibuat Studio menjadi alternatif terdekat yang bisa (mis. "musik berganti genre" -> "musik pelan lalu kuat, hening sebelum klimaks"; SFX yang tidak ada -> efek terdekat dari daftar atau hapus; "tipografi 3D ekstrusi" -> angka besar beranimasi; "12-15 shot" -> jumlah scene dalam rentang Studio; timestamp per shot -> panjang narasi per scene).
- Pertajam yang lemah: hook 2 detik, jumlah kata sesuai batas, satu ide per scene, arahan kamera & transisi yang konkret, angka kunci yang ditandai, momen SFX yang jelas.
- Periksa fakta; jika ada yang keliru atau meragukan, perbaiki dan sebutkan di daftar perubahan.
- Tulis dalam bahasa Indonesia, teks biasa dengan judul bagian bernomor, tanpa tabel.`;

export async function optimizePrompt(prompt: string, cfg: VideoConfig, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE) {
  const tugas = `CARA MENJAWAB (hemat): jangan menulis ulang prompt. Kembalikan daftar suntingan cari/ganti untuk bagian yang perlu diubah saja; bagian lain otomatis tetap. Teks \`cari\` harus disalin persis dari prompt dan hanya muncul sekali. Hasil akhirnya tetap harus memenuhi semua aturan optimasi di atas.`;
  const r = await structured(PromptEditSchema, { tetap: OPTIMIZE_PROMPT_SYSTEM(cfg), tugas }, `MASTER PROMPT PENGGUNA:\n\n${prompt}`, "medium", "prompt", onUsage, mode);
  const hasil = terapkanEdit(prompt, r.edit);
  if (hasil !== null) return { prompt: hasil, perubahan: r.perubahan };
  // Ada suntingan yang tidak cocok dengan teks asli: ulangi dengan cara lama (tulis ulang lengkap) agar hasil tetap benar.
  return structured(OptimizedPromptSchema, { tetap: OPTIMIZE_PROMPT_SYSTEM(cfg), tugas: "Kembalikan prompt LENGKAP (bukan potongan)." }, `MASTER PROMPT PENGGUNA:\n\n${prompt}`, "medium", "prompt", onUsage, mode);
}

const SceneSchema = PlanSchema.shape.scenes.element;

/** Versi skema di mana setiap field boleh null = "tidak berubah". Claude hanya menulis field yang benar-benar diubah. */
function sebagian<S extends z.ZodRawShape>(schema: z.ZodObject<S>) {
  return z.object(Object.fromEntries(Object.entries(schema.shape).map(([k, v]) => [k, (v as z.ZodType).nullable()])) as { [K in keyof S]: z.ZodNullable<S[K]> });
}
/** Ambil field yang tidak null saja. */
const isiSaja = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as Partial<{ [K in keyof T]: Exclude<T[K], null> }>;
const NULL_TETAP = "Untuk setiap field: tulis nilai BARU hanya jika field itu diubah; tulis null jika field itu tetap sama (jangan menyalin ulang nilai yang tidak berubah).";
export type PlanScene = z.infer<typeof SceneSchema>;
export type AspekScene = "adegan" | "suara" | "narasi" | "semua";

const ASPEK: Record<AspekScene, string> = {
  adegan:
    "Perkaya field visual saja (KOMPOSISI / ANIMASI / KAMERA / TRANSISI): lebih sinematik, objek lebih detail dan khas, gerakan kamera konkret, transisi menyambung dari scene sebelumnya ke scene berikutnya.",
  suara:
    "Atur musik, jeda, dan sfx saja agar mendukung emosi dan kejadian di scene ini (kata pemicu harus kata yang ada di narasi). Jangan berlebihan.",
  narasi:
    "Perkuat narasi saja: lebih hidup, jelas, enak didengar, tetap akurat dan tidak lebih panjang dari aslinya (boleh lebih pendek). Jika kata pemicu sfx/angka berubah, sesuaikan kata pemicunya (sfx dan angka dikembalikan lengkap).",
  semua: "Optimalkan semua field scene ini secara seimbang (narasi tidak boleh lebih panjang dari aslinya).",
};

/**
 * Hemat token: tiap pilihan hanya mengembalikan field yang boleh diubah (field lain disalin dari scene asli),
 * jadi Claude tidak menulis ulang field panjang (mis. visual) yang tidak berubah.
 */
const ASPEK_SCHEMA = {
  adegan: SceneSchema.pick({ visual: true }),
  suara: SceneSchema.pick({ musik: true, jeda: true, sfx: true }),
  narasi: SceneSchema.pick({ narasi: true, sfx: true, angka: true }),
  semua: SceneSchema,
} as const;

export async function optimizeScene(
  plan: Plan,
  index: number,
  aspek: AspekScene,
  prompt: string,
  cfg: VideoConfig,
  onUsage?: OnUsage,
  mode: AiMode = DEFAULT_MODE,
): Promise<PlanScene> {
  const tugas = `TUGAS SEKARANG: kamu tidak membuat storyboard baru. Kamu mengoptimalkan SATU scene dari storyboard yang sudah ada dan mengembalikan HANYA field yang diminta skema jawaban.
${ASPEK[aspek]}
${NULL_TETAP}`;
  // Konteks: narasi semua scene (alur cerita) + visual scene tetangga saja (untuk transisi). Visual scene lain tidak perlu.
  const tetangga = aspek === "adegan" || aspek === "semua";
  const ctx = plan.scenes
    .map((s, i) => `${i === index ? ">> " : ""}Scene ${i + 1}: ${s.narasi}${tetangga && Math.abs(i - index) === 1 ? `\n   Visual: ${s.visual}` : ""}`)
    .join("\n");
  const input = `MASTER PROMPT:\n${prompt || "(tidak ada)"}\n\nSTORYBOARD SAAT INI (scene yang dioptimalkan ditandai >>):\n${ctx}\n\nSCENE ${index + 1} (JSON):\n${JSON.stringify(plan.scenes[index])}`;
  const r = await structured(sebagian(ASPEK_SCHEMA[aspek] as z.ZodObject<z.ZodRawShape>), { tetap: planSystemFull(cfg), tugas }, input, aspek === "semua" ? "medium" : "low", "storyboard", onUsage, mode);
  return SceneSchema.parse({ ...plan.scenes[index], ...isiSaja(r as Record<string, unknown>) });
}

/**
 * Hemat token: Claude hanya menulis yang berubah. Scene yang tetap ditulis {dari, ubah: false, isi: null}; scene yang
 * diubah hanya berisi field yang diubah (field lain null = disalin dari scene asli). Judul/deskripsi/dst. null = tetap.
 * Claude tetap bisa mengubah, menghapus, menambah, atau mengurutkan ulang scene mana pun.
 */
const MetaPlanSchema = PlanSchema.pick({ judul: true, deskripsi: true, caption: true, tags: true, kicker: true, judulPendek: true, musikLatar: true });
const OptimizedPlanSchema = z.object({
  ...sebagian(MetaPlanSchema).shape,
  scenes: z
    .array(
      z.object({
        dari: z.number().describe("Nomor scene asli (1..N) yang menjadi dasar scene ini; 0 untuk scene yang benar-benar baru"),
        ubah: z.boolean().describe("false = scene asli nomor `dari` dipakai PERSIS tanpa perubahan; true = ada field yang diubah"),
        isi: sebagian(SceneSchema)
          .nullable()
          .describe("null bila ubah = false. Bila ubah = true: hanya field yang diubah diisi, field lain null. Scene baru (dari = 0) harus mengisi semua field"),
      }),
    )
    .describe("Urutan scene final, termasuk scene yang tidak berubah"),
  perubahan: z.array(z.string()).describe("3-10 poin singkat: masalah yang ditemukan dan apa yang diperbaiki"),
});

/** Gabungkan jawaban optimasi (hanya bagian yang berubah) dengan storyboard asli. */
export function gabungPlan(asli: Plan, r: z.infer<typeof OptimizedPlanSchema>): Plan {
  const scenes = r.scenes.map((x, i) => {
    const lama = Number.isInteger(x.dari) && x.dari >= 1 && x.dari <= asli.scenes.length ? asli.scenes[x.dari - 1] : null;
    const baru = x.ubah && x.isi ? isiSaja(x.isi) : {};
    if (!lama && !Object.keys(baru).length) throw new Error(`Hasil optimasi tidak lengkap: scene ${i + 1} tidak punya isi.`);
    const s = SceneSchema.safeParse({ ...lama, ...baru });
    if (!s.success) throw new Error(`Hasil optimasi tidak lengkap: scene ${i + 1} (scene baru) kurang field.`);
    return s.data;
  });
  if (!scenes.length) throw new Error("Hasil optimasi tidak berisi scene.");
  const { perubahan: _p, scenes: _s, ...meta } = r;
  return { ...asli, ...isiSaja(meta), scenes };
}

export async function optimizePlan(plan: Plan, prompt: string, cfg: VideoConfig, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE) {
  const tugas = `TUGAS SEKARANG: kamu tidak membuat storyboard dari nol. Periksa storyboard yang sudah ada (mungkin sudah diedit pengguna) terhadap master prompt dan semua aturan di atas, lalu kembalikan versi yang sudah diperbaiki.
Periksa: hook 2 detik pertama; kesesuaian dengan master prompt (fakta, struktur, penutup); total kata narasi <= batas; jumlah scene dalam rentang; kesinambungan KAMERA/TRANSISI antar scene; angka kunci terpasang di scene yang tepat; sfx tidak berlebihan dan kata pemicunya ada di narasi; musik/jeda membangun emosi (hening sebelum klimaks bila cocok); judul, deskripsi, caption, tags.
Pertahankan keputusan pengguna yang sudah baik; ubah hanya yang perlu. Jangan menambah fakta baru yang tidak diminta.
Tulis HANYA yang berubah: scene yang tidak perlu diubah tulis {dari: nomornya, ubah: false, isi: null}; scene yang diubah isi hanya field yang diubah (field lain null). Judul, deskripsi, caption, tags, kicker, judulPendek, musikLatar: null bila tidak diubah.`;
  const input = `MASTER PROMPT:\n${prompt || "(tidak ada)"}\n\nSTORYBOARD SAAT INI (JSON, scene bernomor mulai 1):\n${JSON.stringify({ ...plan, scenes: plan.scenes.map((s, i) => ({ no: i + 1, ...s })) })}`;
  const r = await structured(OptimizedPlanSchema, { tetap: planSystemFull(cfg), tugas }, input, "medium", "storyboard", onUsage, mode, 24000);
  return { plan: gabungPlan(plan, r), perubahan: r.perubahan };
}

// ---------- 1e. Thumbnail otomatis: Claude sebagai art director (melihat frame, memilih tata letak) ----------

const Kotak = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).describe("Kotak dalam pecahan 0..1 dari lebar/tinggi gambar (x,y = pojok kiri atas)");
export const TEMPLATE_THUMB = ["kuning", "merah", "tiga", "angka", "glow", "pita", "gelap", "duo"] as const;
export const EMOJI_THUMB = ["", "😱", "🤯", "🔥", "❓", "✅", "❌", "💰", "⚠️"] as const;
export const ArahanThumbSchema = z.object({
  subjek: Kotak.describe("Kotak subjek/objek utama yang paling menarik di frame (tokoh, maskot, objek kunci), cukup ketat"),
  teksDiFrame: z.array(Kotak).describe("0-4 kotak berisi teks/subtitle/label/progress bar yang sudah ada di frame (akan diburamkan). Kosong bila tidak ada"),
  teks: z.string().describe("Teks thumbnail 2-4 kata HURUF BESAR dalam BAHASA VIDEO; pilih dari PILIHAN TEKS bila cocok, atau tulis yang lebih kuat. Tidak boleh lebih sensasional dari isi video"),
  template: z.enum(TEMPLATE_THUMB).describe("kuning=kuning tebal outline hitam, merah=kotak merah miring, tiga=teks 3D, angka=angka raksasa (hanya bila teks punya angka), glow=neon (latar gelap), pita=putih di pita ungu, gelap=putih + kata terakhir kuning, duo=dua warna"),
  posisi: z.enum(["atas", "bawah"]).describe("Letak teks: area yang tidak menutupi subjek"),
  aksen: z.enum(["", "panah", "lingkaran", "keduanya"]).describe("Penanda ke subjek; pakai hanya bila membantu (mis. detail kecil yang penting)"),
  emoji: z.enum(EMOJI_THUMB).describe("Satu emoji reaksi yang cocok dengan emosi judul, atau kosong"),
  grading: z.enum(["kontras", "hangat", "dingin", "cerah"]).describe("Gaya warna: kontras (default), hangat (oranye), dingin (biru/sinematik), cerah (pop)"),
  latarBlur: z.boolean().describe("true bila latar ramai sehingga subjek perlu dipisahkan"),
  alasan: z.string().describe("1 kalimat bahasa Indonesia: kenapa tata letak ini akan menarik klik"),
});
export type ArahanThumb = z.infer<typeof ArahanThumbSchema>;

const ARAHAN_SYSTEM = `Kamu adalah art director thumbnail YouTube (CTR tinggi). Kamu melihat satu frame dari video animasi kreator dan menentukan tata letak thumbnail: subjek yang di-zoom, teks besar 2-4 kata, template teks, penanda, emoji, dan gaya warna. Gambar akhirnya dibuat oleh editor dari frame ini (zoom, blur latar, color grading, teks), jadi kotak subjek harus akurat.
Prinsip: satu fokus visual yang jelas; teks besar dan singkat yang menambah rasa penasaran (bukan mengulang judul); kontras tinggi; jujur terhadap isi video (tanpa klaim menyesatkan).`;

export async function arahanThumbnail(
  file: string,
  o: { judul: string; bahasa: string; pilihan: string[] },
  onUsage?: OnUsage,
  mode: AiMode = DEFAULT_MODE,
): Promise<ArahanThumb> {
  const input = `JUDUL VIDEO: ${o.judul}\nBAHASA VIDEO: ${o.bahasa === "en" ? "Inggris" : "Indonesia"}\nPILIHAN TEKS: ${o.pilihan.length ? o.pilihan.join(" | ") : "(belum ada)"}`;
  const r = await structured(ArahanThumbSchema, ARAHAN_SYSTEM, input, "low", "thumbnail", onUsage, mode, 4000, { file, mime: "image/jpeg" });
  const k = (b: { x: number; y: number; w: number; h: number }) => {
    const x = Math.min(0.98, Math.max(0, b.x)), y = Math.min(0.98, Math.max(0, b.y));
    return { x, y, w: Math.min(1 - x, Math.max(0.02, b.w)), h: Math.min(1 - y, Math.max(0.02, b.h)) };
  };
  return { ...r, subjek: k(r.subjek), teksDiFrame: r.teksDiFrame.slice(0, 4).map(k), teks: r.teks.toUpperCase().slice(0, 40) };
}

const kotakAman = (b: { x: number; y: number; w: number; h: number }) => {
  const x = Math.min(0.98, Math.max(0, b.x)), y = Math.min(0.98, Math.max(0, b.y));
  return { x, y, w: Math.min(1 - x, Math.max(0.02, b.w)), h: Math.min(1 - y, Math.max(0.02, b.h)) };
};

export const KandidatThumbSchema = z.object({
  pilihan: z
    .array(
      ArahanThumbSchema.extend({
        gambar: z.number().int().describe("nomor gambar sumber (1 = gambar pertama)"),
        skor: z.number().int().describe("perkiraan daya klik (CTR) thumbnail jadi ini 1-10, dibandingkan pilihan lain; jujur"),
      }),
    )
    .describe("TEPAT 3 thumbnail dari 3 gambar BERBEDA, urut dari skor tertinggi; variasikan teks/template agar benar-benar berbeda"),
  ringkasan: z.string().describe("1 kalimat bahasa Indonesia: kenapa pilihan pertama paling kuat"),
});
export type KandidatThumb = z.infer<typeof KandidatThumbSchema>;

const KANDIDAT_SYSTEM = `${ARAHAN_SYSTEM}
Sekarang kamu melihat BEBERAPA frame dari video yang sama. Pilih 3 frame terbaik sebagai bahan thumbnail (subjek jelas & menarik, bisa di-zoom, tidak kosong/gelap/penuh teks) dan tentukan tata letak lengkap untuk masing-masing. Untuk video panjang 16:9, utamakan frame dengan satu subjek besar yang langsung terbaca di layar kecil (kotak 168x94 px di beranda YouTube), wajah/maskot/objek dengan emosi, dan kontras. Beri skor perkiraan klik 1-10 secara jujur.`;

/** 3 calon thumbnail dari beberapa frame video (frame + arahan tata letak + skor prediksi klik). */
export async function kandidatThumbnail(
  frames: { file: string; detik: number }[],
  o: { judul: string; bahasa: string; pilihan: string[]; rasio: string },
  onUsage?: OnUsage,
  mode: AiMode = DEFAULT_MODE,
): Promise<KandidatThumb> {
  const input = `JUDUL VIDEO: ${o.judul}\nFORMAT: ${o.rasio === "16:9" ? "video YouTube 16:9" : "Shorts 9:16"}\nBAHASA VIDEO: ${o.bahasa === "en" ? "Inggris" : "Indonesia"}\nPILIHAN TEKS: ${o.pilihan.length ? o.pilihan.join(" | ") : "(belum ada)"}\n${frames.map((f, i) => `Gambar ${i + 1}: detik ${f.detik.toFixed(1)}`).join("\n")}`;
  const r = await structured(KandidatThumbSchema, KANDIDAT_SYSTEM, input, "medium", "thumbnail", onUsage, mode, 8000, frames.map((f) => ({ file: f.file, mime: "image/jpeg" as const })));
  const dipakai = new Set<number>();
  r.pilihan = r.pilihan
    .filter((p) => p.gambar >= 1 && p.gambar <= frames.length && !dipakai.has(p.gambar) && dipakai.add(p.gambar))
    .slice(0, 3)
    .map((p) => ({ ...p, skor: Math.max(1, Math.min(10, Math.round(p.skor))), subjek: kotakAman(p.subjek), teksDiFrame: p.teksDiFrame.slice(0, 4).map(kotakAman), teks: p.teks.toUpperCase().slice(0, 40) }))
    .sort((a, b) => b.skor - a.skor);
  if (!r.pilihan.length) throw new Error("Claude tidak memilih frame.");
  return r;
}

// ---------- 1c. Cek ramah iklan (pedoman pengiklan YouTube) ----------

export const IklanSchema = z.object({
  status: z.enum(["hijau", "kuning", "merah"]).describe("hijau = aman untuk iklan penuh; kuning = berisiko iklan terbatas; merah = kemungkinan besar iklan terbatas/tanpa iklan"),
  ringkasan: z.string().describe("1-2 kalimat bahasa Indonesia untuk pemilik kanal"),
  temuan: z
    .array(
      z.object({
        bagian: z.string().describe('"judul", "deskripsi", "caption", "tags", atau "scene N"'),
        kategori: z.string().describe("Kategori pedoman (mis. kata kasar, kekerasan, topik sensitif, judul menyesatkan, narkoba)"),
        kutipan: z.string().describe("Potongan teks yang bermasalah, persis dari storyboard, maks 120 karakter"),
        saran: z.string().describe("Perbaikan konkret dalam 1 kalimat bahasa Indonesia"),
      }),
    )
    .describe("Kosong bila status hijau. Hanya masalah nyata, bukan kekhawatiran umum"),
});
export type HasilIklan = z.infer<typeof IklanSchema>;

const IKLAN_SYSTEM = `Kamu adalah peninjau monetisasi YouTube. Periksa storyboard video animasi edukatif terhadap pedoman konten ramah pengiklan YouTube (advertiser-friendly content guidelines): kata kasar, kekerasan/grafis, konten dewasa, konten mengejutkan, aksi berbahaya, ujaran kebencian, narkoba/rokok/alkohol/judi, senjata, isu kontroversial & peristiwa sensitif, serta judul/thumbnail yang lebih sensasional dari isinya.
Nilai SECARA KONTEKS: penjelasan edukatif yang tidak grafis tentang sejarah, sains, kesehatan, atau berita biasanya tetap hijau. Jangan mencari-cari masalah; laporkan hanya yang benar-benar berisiko membatasi iklan.
Periksa judul, deskripsi, caption, tags, narasi, dan arahan visual tiap scene.`;

const planRingkas = (plan: Plan) =>
  JSON.stringify({ judul: plan.judul, deskripsi: plan.deskripsi, caption: plan.caption, tags: plan.tags, scenes: plan.scenes.map((x, i) => ({ no: i + 1, narasi: x.narasi, visual: x.visual })) });

export async function cekIklan(plan: Plan, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE): Promise<HasilIklan> {
  const r = await structured(IklanSchema, IKLAN_SYSTEM, `STORYBOARD:\n${planRingkas(plan)}`, "low", "iklan", onUsage, mode, 6000);
  if (r.status === "hijau") r.temuan = [];
  return r;
}

/** Perbaiki hanya bagian yang ditandai cek ramah iklan (patch, seperti Optimalkan: scene yang tidak berubah tidak ditulis ulang). */
export async function perbaikiIklan(plan: Plan, prompt: string, cfg: VideoConfig, hasil: HasilIklan, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE) {
  const tugas = `TUGAS SEKARANG: kamu tidak membuat storyboard dari nol. Perbaiki storyboard yang sudah ada HANYA pada bagian yang ditandai TEMUAN RAMAH IKLAN di input, agar video aman untuk iklan penuh YouTube, tanpa mengubah fakta, alur, atau gaya. Ganti kata/visual yang bermasalah dengan versi edukatif yang setara.
Tulis HANYA yang berubah: scene yang tidak perlu diubah tulis {dari: nomornya, ubah: false, isi: null}; scene yang diubah isi hanya field yang diubah (field lain null). Judul, deskripsi, caption, tags, kicker, judulPendek: null bila tidak diubah.`;
  const input = `TEMUAN RAMAH IKLAN:\n${hasil.temuan.map((t) => `- ${t.bagian} (${t.kategori}): "${t.kutipan}" -> ${t.saran}`).join("\n")}\n\nMASTER PROMPT:\n${prompt || "(tidak ada)"}\n\nSTORYBOARD SAAT INI (JSON, scene bernomor mulai 1):\n${JSON.stringify({ ...plan, scenes: plan.scenes.map((x, i) => ({ no: i + 1, ...x })) })}`;
  const r = await structured(OptimizedPlanSchema, { tetap: planSystemFull(cfg), tugas }, input, "low", "iklan", onUsage, mode, 16000);
  return { plan: gabungPlan(plan, r), perubahan: r.perubahan };
}

// ---------- 1c-2. Analisis retensi storyboard (sebelum render) ----------

export const RetensiSchema = z.object({
  skor: z.number().int().describe("perkiraan kekuatan video menahan penonton sampai akhir, 0-100 (jujur; video biasa 50-65, sangat kuat 80+)"),
  ringkasan: z.string().describe("1-2 kalimat bahasa Indonesia: kekuatan utama dan titik paling rawan"),
  scene: z
    .array(
      z.object({
        no: z.number().int().describe("nomor scene, mulai 1"),
        skor: z.number().int().describe("1-10: seberapa kuat scene ini membuat penonton terus menonton"),
        risiko: z.string().describe("kenapa penonton bisa menggeser di sini (kosong bila tidak ada masalah berarti)"),
        saran: z.string().describe("perbaikan konkret 1 kalimat (kosong bila skor >= 8)"),
      }),
    )
    .describe("satu entri untuk SETIAP scene, urut"),
  prioritas: z.array(z.string()).describe("maks 3 perbaikan paling berdampak, urut dari yang terpenting, bahasa Indonesia"),
});
export type HasilRetensi = z.infer<typeof RetensiSchema>;

const RETENSI_SYSTEM = `Kamu adalah analis retensi video pendek (YouTube Shorts, TikTok, Reels) untuk kanal animasi edukatif. Nilai storyboard SEBELUM dirender: di detik mana penonton kemungkinan menggeser, dan kenapa.
Yang menahan penonton:
- Hook 0-2 detik: klaim mengejutkan, angka spesifik, atau pertanyaan yang membuka rasa penasaran; langsung ke inti (tanpa "Halo", "Pernahkah kamu", pengantar).
- Lingkaran penasaran (open loop) yang baru dijawab nanti; janji di awal ditepati di akhir.
- Informasi atau visual baru tiap 2-3 detik; tiap scene satu ide konkret dengan visual yang jelas.
- Kalimat pendek dan lisan; angka dan contoh konkret, bukan pernyataan abstrak.
- Payoff yang memuaskan, lalu penutup singkat (ajakan maks 1 kalimat), idealnya menyambung kembali ke hook (loop).
Titik rawan: kalimat panjang/berbelit (> 18 kata per scene), bagian tengah yang mengulang atau melambat, jawaban yang ditahan terlalu lama tanpa ketegangan baru, istilah sulit tanpa penjelasan, scene tanpa visual yang berubah, penutup bertele-tele setelah payoff, kecepatan bicara jauh di atas/bawah normal.
Bila KONTEKS menyebut storyboard ini BAB dari video panjang: aturan hook 0-2 detik dan larangan pengantar hanya berlaku untuk bab 1; bab lain dinilai dari kelanjutan, informasi baru, dan kalimat jembatan ke bab berikutnya; ajakan hanya boleh di bab terakhir.
Nilai secara jujur dan spesifik untuk storyboard ini; jangan memuji kosong. Saran harus bisa langsung diterapkan pada narasi/visual scene itu dan tidak boleh mengubah fakta.`;

/** Kecepatan bicara TTS kira-kira (kata per detik), hanya untuk perkiraan waktu di statistik retensi. */
const KATA_PER_DETIK_BICARA = 2.2;

/** Statistik per scene untuk analisis retensi (tanpa AI): jumlah kata pasti, waktu perkiraan. */
export function statistikRetensi(plan: Plan): string {
  let t = 0;
  return plan.scenes
    .map((s, i) => {
      const kata = s.narasi.trim().split(/\s+/).filter(Boolean).length;
      const detik = kata / KATA_PER_DETIK_BICARA + (s.jeda || 0);
      const mulai = t;
      t += detik;
      return `Scene ${i + 1}: ${kata} kata, ±${detik.toFixed(1)} detik (detik ${mulai.toFixed(1)}-${t.toFixed(1)})${s.jeda ? `, jeda ${s.jeda} s` : ""}`;
    })
    .join("\n");
}

export async function cekRetensi(plan: Plan, cfg: VideoConfig, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE): Promise<HasilRetensi> {
  const input = `Target penonton: ${cfg.audiens}. Bahasa video: ${BAHASA_LABEL[cfg.bahasa]}. Durasi target: ${cfg.durasi} detik.${cfg.seri ? `\nKONTEKS: ${cfg.seri}` : ""}\n\nSTATISTIK (dihitung, akurat):\n${statistikRetensi(plan)}\n\nSTORYBOARD:\n${planRingkas(plan)}`;
  const r = await structured(RetensiSchema, RETENSI_SYSTEM, input, "medium", "retensi", onUsage, mode, 8000);
  r.skor = Math.max(0, Math.min(100, Math.round(r.skor)));
  r.scene = r.scene.filter((s) => s.no >= 1 && s.no <= plan.scenes.length).map((s) => ({ ...s, skor: Math.max(1, Math.min(10, Math.round(s.skor))) }));
  return r;
}

/** Terapkan saran retensi: hanya scene lemah (skor <= 7) + prioritas, sebagai patch (scene lain tidak ditulis ulang). */
export async function perbaikiRetensi(plan: Plan, prompt: string, cfg: VideoConfig, hasil: HasilRetensi, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE) {
  const lemah = hasil.scene.filter((s) => s.skor <= 7 && s.saran);
  const tugas = `TUGAS SEKARANG: kamu tidak membuat storyboard dari nol. Perbaiki storyboard yang sudah ada agar penonton bertahan sampai akhir, HANYA pada scene yang ditandai TEMUAN RETENSI dan PRIORITAS di input. Pertahankan fakta, alur besar, gaya, dan batas total kata narasi; jangan menambah scene kecuali prioritas memintanya.
Tulis HANYA yang berubah: scene yang tidak perlu diubah tulis {dari: nomornya, ubah: false, isi: null}; scene yang diubah isi hanya field yang diubah (field lain null). Judul, deskripsi, caption, tags, kicker, judulPendek: null bila tidak diubah.`;
  const input = `PRIORITAS:\n${hasil.prioritas.map((p) => `- ${p}`).join("\n") || "-"}\n\nTEMUAN RETENSI PER SCENE:\n${lemah.map((s) => `- scene ${s.no} (skor ${s.skor}/10): ${s.risiko} -> ${s.saran}`).join("\n") || "-"}\n\nSTATISTIK:\n${statistikRetensi(plan)}\n\nMASTER PROMPT:\n${prompt || "(tidak ada)"}\n\nSTORYBOARD SAAT INI (JSON, scene bernomor mulai 1):\n${JSON.stringify({ ...plan, scenes: plan.scenes.map((x, i) => ({ no: i + 1, ...x })) })}`;
  const r = await structured(OptimizedPlanSchema, { tetap: planSystemFull(cfg), tugas }, input, "medium", "retensi", onUsage, mode, 16000);
  return { plan: gabungPlan(plan, r), perubahan: r.perubahan };
}

/** Skor retensi minimum; di bawah ini storyboard diperbaiki otomatis. */
export const AMBANG_RETENSI = 65;

/** Cek retensi lalu, bila skor < AMBANG_RETENSI, terapkan perbaikan (sekali). */
export async function retensiOtomatis(plan: Plan, prompt: string, cfg: VideoConfig, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE) {
  const hasil = await cekRetensi(plan, cfg, onUsage, mode);
  if (hasil.skor >= AMBANG_RETENSI) return { plan, hasil, perubahan: null as string[] | null };
  const fix = await perbaikiRetensi(plan, prompt, cfg, hasil, onUsage, mode);
  return { plan: fix.plan, hasil, perubahan: fix.perubahan };
}

// ---------- 1d. Paket YouTube: judul, deskripsi, tags, komentar, teks thumbnail ----------

export const PaketYoutubeSchema = z.object({
  judul: z
    .array(z.string())
    .describe("Tepat 3 pilihan judul YouTube dalam BAHASA VIDEO, maks 60 karakter: kata kunci utama di depan, rasa penasaran di belakang, gaya berbeda-beda"),
  deskripsi: z
    .string()
    .describe("Deskripsi YouTube dalam BAHASA VIDEO, 2 paragraf pendek. Kalimat pertama memuat kata kunci utama dan menjelaskan isi video. Tanpa hashtag, tanpa timestamp/chapter"),
  hashtag: z.array(z.string()).describe("Tepat 3 hashtag tanpa spasi, diawali #, yang paling relevan"),
  tags: z.array(z.string()).describe("10-15 tag YouTube: kata kunci yang dicari orang, dari yang spesifik ke umum, dalam BAHASA VIDEO"),
  komentar: z.string().describe("1 pertanyaan pendek untuk komentar yang disematkan (pinned), memancing penonton menjawab, dalam BAHASA VIDEO"),
  thumbnail: z.array(z.string()).describe("Tepat 3 pilihan teks thumbnail, masing-masing 2-4 kata HURUF KAPITAL dalam BAHASA VIDEO, tidak mengulang judul"),
  chapter: z.array(z.string()).describe("Judul chapter 2-5 kata untuk setiap segmen yang diberikan, urutan dan jumlah sama persis; [] bila tidak ada segmen"),
});
export type PaketYoutube = z.infer<typeof PaketYoutubeSchema>;

const PAKET_SYSTEM = `Kamu adalah ahli YouTube SEO dan packaging (judul + thumbnail) untuk kanal video animasi edukatif.
Dari naskah video, tulis paket upload YouTube yang membuat orang mengklik DAN tetap jujur pada isi video.
- Judul: kata kunci yang dicari orang di depan; bangun rasa penasaran tanpa clickbait menyesatkan (janji di judul harus dijawab video).
- Teks thumbnail melengkapi judul (bukan mengulang), maksimal 4 kata, mudah dibaca di layar kecil.
- Deskripsi: kalimat pertama paling penting untuk pencarian. Jangan menulis hashtag atau timestamp di deskripsi (ditambahkan otomatis).
- Chapter: judul singkat yang menjelaskan isi tiap segmen.
- Ikuti BAHASA VIDEO.`;

/** Buat paket YouTube dari naskah. `segmen` = awal tiap chapter (detik) + narasinya; kosong bila video tidak butuh chapter. */
export async function makePaketYoutube(
  plan: Plan,
  cfg: VideoConfig,
  segmen: { mulai: number; narasi: string }[],
  onUsage?: OnUsage,
  mode: AiMode = DEFAULT_MODE,
): Promise<PaketYoutube> {
  const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  const input =
    `BAHASA VIDEO: ${cfg.bahasa === "en" ? "Inggris (Amerika)" : "Indonesia"}\nFORMAT: ${cfg.rasio === "16:9" ? "video YouTube biasa 16:9" : "YouTube Shorts 9:16"}, ${cfg.durasi} detik\n` +
    `JUDUL KERJA: ${plan.judul}\n\nNASKAH:\n${plan.scenes.map((s) => s.narasi).join(" ")}\n\n` +
    (segmen.length ? `SEGMEN CHAPTER (${segmen.length}):\n${segmen.map((x, i) => `${i + 1}. [${mmss(x.mulai)}] ${x.narasi}`).join("\n")}` : "SEGMEN CHAPTER: tidak ada (chapter = [])");
  const r = await structured(PaketYoutubeSchema, PAKET_SYSTEM, input, "medium", "paket", onUsage, mode, 8000);
  return { ...r, chapter: segmen.length ? r.chapter.slice(0, segmen.length) : [] };
}

// ---------- 1c. Riset viral: tren hari ini -> ide video ----------

export const IdeViralSchema = z.object({
  ringkasan: z.string().describe("2-4 kalimat bahasa Indonesia: apa yang sedang ramai dibicarakan di pasar ini hari ini"),
  ide: z
    .array(
      z.object({
        topik: z.string().describe("Tren asal yang dipakai, singkat (mis. nama tren di Google Trends)"),
        judul: z.string().describe("Judul video yang memancing klik, maks 70 karakter, dalam BAHASA VIDEO"),
        gagasan: z
          .string()
          .describe("Gagasan lengkap untuk Studio dalam BAHASA VIDEO, 3-6 kalimat: sudut pandang, alur isi, fakta yang dipakai, dan penutup/ajakan komentar"),
        alasanViral: z.string().describe("1-2 kalimat bahasa Indonesia: kenapa tren ini sedang ramai dan kenapa video ini bisa ikut naik"),
        hook: z.string().describe("Kalimat pembuka untuk 2 detik pertama, dalam BAHASA VIDEO"),
        gaya: z.enum(["kartun", "diorama"]).describe('"diorama" untuk proses/cara kerja/sains/struktur; "kartun" untuk cerita, kejadian, tokoh, humor'),
        alasanGaya: z.string().describe("Setengah kalimat bahasa Indonesia: kenapa gaya itu cocok"),
        format: z.enum(FORMAT.map((f) => f.id) as [string, ...string[]]).describe("Format cerita video ini (lihat daftar FORMAT di instruksi)"),
        nilaiTambah: z
          .string()
          .describe("1-2 kalimat bahasa Indonesia: insight/penjelasan orisinal yang diberikan video ini DI LUAR isi berita (bukan ringkasan berita)"),
        skor: z.number().describe("Potensi viral 1-100 (besar tren, rasa penasaran, cocok dijadikan animasi, umur tren)"),
        rpm: z.enum(["tinggi", "sedang", "rendah"]).describe("Perkiraan nilai iklan (RPM/CPM) niche video ini (lihat aturan RPM)"),
        nicheIklan: z.string().describe("Niche iklan video ini dalam 2-4 kata bahasa Indonesia (mis. teknologi & AI, keuangan pribadi, sains populer, hiburan)"),
        fakta: z.array(z.string()).describe("3-6 fakta kunci dengan angka dalam BAHASA VIDEO, HANYA dari bahan riset"),
        sumber: z.array(z.string()).describe("URL dari bahan riset yang mendukung fakta (boleh kosong bila tidak ada)"),
        hashtag: z.array(z.string()).describe("3-6 hashtag tanpa spasi, diawali #"),
      }),
    )
    .describe("Tepat 5 ide dari tren yang berbeda, urut dari skor tertinggi"),
});
export type IdeViral = z.infer<typeof IdeViralSchema>;

export type Pasar = "id" | "global";
const PASAR_INFO: Record<Pasar, string> = {
  id: "PASAR: INDONESIA. Kanal berbahasa Indonesia untuk penonton Indonesia. BAHASA VIDEO = bahasa Indonesia.",
  global:
    "PASAR: INTERNASIONAL. Kanal berbahasa Inggris untuk penonton global (terutama Amerika, Inggris, dan penonton internasional). Pilih tren yang dipahami penonton global, bukan berita lokal Indonesia. BAHASA VIDEO = bahasa Inggris Amerika (judul, hook, gagasan, fakta, hashtag dalam bahasa Inggris); ringkasan, alasanViral, dan alasanGaya tetap bahasa Indonesia untuk pemilik kanal.",
};

const VIRAL_SYSTEM = `Kamu adalah ahli strategi konten TikTok/YouTube Shorts (seperti analis vidIQ) untuk kanal video animasi edukatif-hiburan.
Kanal ini hanya membuat dua gaya:
- "kartun": ${GAYA_LABEL.kartun}. Cocok untuk cerita, kejadian, tokoh, kebiasaan, humor, perbandingan.
- "diorama": ${GAYA_LABEL.diorama}. Cocok untuk proses bertahap, cara kerja mesin/alam/tubuh, struktur, sains, sejarah teknik.
Video tidak memakai foto/rekaman asli; tokoh nyata hanya bisa digambarkan sebagai karakter generik.

Dari bahan riset tren hari ini, pilih 5 tren berbeda yang paling berpotensi menjadi video animasi viral, lalu tulis idenya.
ATURAN
- Cari sudut yang membuat orang penasaran ("kenapa", "bagaimana", "fakta di balik", "apa yang terjadi kalau"), bukan sekadar mengulang berita.
- Fakta dan angka HANYA dari bahan riset. Jangan mengarang kejadian, kutipan, atau angka. Bila bahan tipis, buat sudut penjelasan umum yang tetap benar.
- Topik tentang orang nyata: netral, tanpa tuduhan atau fitnah, tanpa menyebut hal yang belum pasti sebagai fakta. Topik musibah: hormati korban, fokus pada penjelasan dan cara aman.
- Tren yang cepat basi diberi skor lebih rendah kecuali sangat besar hari ini.
- Ikuti BAHASA VIDEO pasar ini. Kembalikan tepat 5 ide, urut dari skor tertinggi.

ORISINALITAS (kebijakan monetisasi YouTube: kanal yang terlihat seperti template/produksi massal atau hanya membacakan berita tidak dimonetisasi)
- Buang tren yang satu-satunya isi videonya adalah mengabarkan berita (skor pertandingan, pengumuman, gosip). Ambil hanya bila ada sudut penjelasan yang bernilai: kenapa, bagaimana cara kerjanya, sejarah di baliknya, sains/angka di baliknya, atau pelajaran untuk penonton. Tulis sudut itu di nilaiTambah.
- Pilih format cerita yang paling cocok per ide, dan buat 5 ide memakai format yang BERBEDA-BEDA sebisa mungkin. Format:
${FORMAT.map((f) => `  - ${f.id}: ${f.label} (${f.ket})`).join("\n")}
- Jangan memilih topik atau format yang sama dengan VIDEO TERAKHIR KANAL (bila diberikan); topik yang mirip boleh hanya dengan sudut dan format yang jelas berbeda.
- Hindari ide yang membuat maskot/narator tampil sebagai ahli kesehatan, keuangan, hukum, atau politik yang memberi saran; untuk topik itu pilih sudut penjelasan umum.
- Hindari tragedi/penderitaan sebagai tontonan dan judul yang menyesatkan.

RPM (nilai iklan; YouTube membayar per 1.000 tayangan dan nilainya sangat bergantung pada niche)
- "tinggi": keuangan pribadi & ekonomi (informasi umum, bukan saran investasi), teknologi/software/AI/gadget, bisnis & karier, pendidikan & keterampilan, otomotif, properti, kesehatan umum (bukan saran medis), asuransi/hukum dijelaskan umum.
- "sedang": sains populer, sejarah, geografi, alam, psikologi, makanan, perjalanan, olahraga dijelaskan (bukan skor).
- "rendah": gosip/selebritas, meme, prank, hiburan murni, game kasual, skor/hasil pertandingan, topik anak-anak (konten anak tidak mendapat iklan personal), topik sensitif/tragedi (iklan dibatasi).
- Bila dua tren sama-sama kuat, utamakan yang RPM-nya lebih tinggi; tren RPM rendah boleh diambil bila bisa dibelokkan ke sudut penjelasan ber-RPM lebih tinggi (mis. dari skor pertandingan ke ekonomi/sains di baliknya). Semua ide tetap harus ramah iklan.`;

/**
 * Riset web lewat Claude Code (alat WebSearch, langganan pemilik). Dipakai untuk riset viral bila Gemini + Google Search
 * tidak tersedia. Mengembalikan teks jawaban (berisi URL sumber).
 */
export async function webResearch(prompt: string, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE): Promise<string> {
  if (mode !== "langganan") throw new Error("Riset web Claude hanya tersedia dengan langganan Claude.");
  const res = await runClaudeCli(["--effort", "low", "--no-session-persistence"], prompt, "WebSearch");
  onUsage?.(cliEntry(res, "riset", false));
  const teks = String(res.result ?? "").trim();
  if (!teks) throw new Error("Claude tidak mengembalikan hasil riset.");
  return teks;
}

/** `terakhir`: daftar video terakhir kanal ini (judul + format), agar ide baru tidak mengulang topik/format yang sama. */
export async function analyzeViral(bahan: string, pasar: Pasar, onUsage?: OnUsage, mode: AiMode = DEFAULT_MODE, terakhir: string[] = []): Promise<IdeViral> {
  const today = new Date().toLocaleDateString("id-ID", { dateStyle: "full", timeZone: "Asia/Jakarta" });
  const riwayat = terakhir.length ? `\n\nVIDEO TERAKHIR KANAL (jangan diulang topik maupun formatnya):\n${terakhir.map((t) => `- ${t}`).join("\n")}` : "";
  const r = await structured(IdeViralSchema, `${VIRAL_SYSTEM}\n\n${PASAR_INFO[pasar]}`, `Hari ini: ${today}.${riwayat}\n\n${bahan}`, "medium", "riset", onUsage, mode);
  r.ide.sort((a, b) => b.skor - a.skor);
  return r;
}

// ---------- 2. Penulis kode animasi Remotion ----------

const FENCE = "```";

const PIXEL_STYLE = `\n\nPIXEL RETRO STYLE (requested): an 8-bit / 16-bit video game look. ALSO import from "../auto/pixel" (allowed in this style):
- <PixelBackdrop sky="night|dusk|day|cave" ground? stars? /> full-shot banded game sky + checkered ground. Put it FIRST in a shot's content. Use <Shots> shots with grid: false.
- <Crt strength? /> scanlines + vignette. Put it LAST in EVERY shot's content.
- <PixelText text={"LEVEL 1:\\n*API PERTAMA*"} size={110} arcade? delay stagger /> chunky pixel font, words pop in 12 fps steps; *accent* is yellow. arcade = wide Press Start 2P font, only for 1-3 short words. Use PixelText instead of Kinetic in this style.
- <PixelArt rows={["..kk..", ".kyyk.", "kyyyyk"]} colors={{ k: "#1b1b2f", y: "#ffd23f" }} px={14} bob? delay? flip? /> pixel-art sprite from text rows, one character = one pixel, "." = empty. Draw simple recognisable sprites (8-16 px wide: characters, animals, objects, icons) with 3-5 colors and a dark outline; keep each sprite identical across scenes (define the rows once as a const).
- <PixelBox title="NPC" text="..." delay w={900} size={48} /> RPG dialog box, text types on letter by letter (use for one key sentence, max ~60 characters).
- <PixelFx id="fire/campfire" x={540} y={1400} scale={6} start={frame} fill? seed? flip? speed? /> a pixel-art effect. Its origin (the ground point or centre) goes at canvas (x, y); scale = screen px per effect pixel (4-9); ids marked "fill" are full-screen layers (weather/*, transitions/*): pass fill and no x/y. "once" effects play from \`start\` (shot-relative frame) and hold their last frame; "loop" effects repeat. Place effects so they don't cover the headline. Use 1-2 effects per shot; time "once" effects to narration words.
- Kit components (Shots, Safe, At, Counter, Bar, Card, Sfx, wordAt, cinematic recipes) still work; give them a game feel (e.g. a Bar as an HP/XP bar, a Counter as a SCORE).
- Frame stories like a game where it fits: LEVEL, QUEST, SCORE, HP, BOSS, REWARD.
PIXELFX EFFECTS (id (size or fill, loop/once): what it is):
${PIXELFX_KATALOG}`;

const RINGAN3D_STYLE = `\n\n3D RINGAN STYLE (requested): simple 3D stages built in code (three.js via @remotion/three). ALSO import from "../auto/kit3d" (allowed in this style):
- <Stage3D theme="night|day|studio|space" camera={{ from: [x,y,z], to?: [x,y,z], look?: [x,y,z], lookTo?, orbit?: radians, fov? }} floor? glow?> ...3D children... </Stage3D> one full-frame 3D stage. Put it FIRST in a shot's content; kit 2D text (Kinetic, Counter, Card) goes AFTER it, on top. Use <Shots> shots with grid: false. ONLY kit3d components (and plain three JSX like <group>, <mesh>) may be children of Stage3D; never put HTML/kit 2D components inside it. Units: the floor is y = 0; objects ~0.5-2 units; a good camera is from [0, 3.5, 11] looking at [0, 1, 0]. In a vertical canvas the view is narrow: keep the subject within x = -2.5..2.5.
- <Obj shape="box|sphere|cylinder|cone|pyramid|torus|ring|ico|capsule" color pos={[x,y,z]} rot size={1 or [x,y,z]} at? spin? bob? glow? metal? opacity? /> one object; at = frame it pops in (springy), spin = rad/s around Y, glow 1-4 = emissive (blooms). Objects rest ON the floor when pos y = half their height. Can wrap other kit3d children (they move with it).
- <Drop items={[{ shape: "box"|"sphere", color, size, x, z, y?, at? }]} bounce? /> real physics: items fall from height y (default 6), bounce and pile up on the floor. Use for "jumlah / tumpukan / menumpuk" moments (5-20 items); time each item's at to narration words.
- <Bars3D values={[{ label, value, color? }]} height? gap? delay? stagger? unit? decimals? labelColor? /> 3D bar chart growing one by one with counting value labels. Max ~6 bars. Use labelColor="#1b1b2f" on day/studio themes.
- <Globe pos? radius? color? line? spin? focus={[lat, lon]} markers={[{ lat, lon, label?, color?, at? }]} land? landColor? /> globe with glowing dotted continents (real Natural Earth land map) and faint lat/long lines (land={false} = plain hologram grid); focus rotates the globe so that point faces the camera. Use real coordinates (e.g. Jakarta -6.2, 106.8).
- <Path3D points={[[x,y,z], ...]} color? width? at? dur? closed? glow? /> a glowing tube that draws itself from at to at+dur. orbitPoints(r, center?, tilt?) makes a circle; useOrbit(r, periodSeconds, center?, tilt?, phase?) returns the moving [x,y,z] on that orbit (for a planet/electron).
- <Label3D text pos size? color? pill? at? /> text floating in 3D, always facing the camera (short labels only, 1-3 words).
- <Particles count? area? center? color? size? speed? fall? /> drifting dust/stars or falling snow/rain.
- Kit components (Shots, Safe, At, Kinetic, Counter, Card, Sfx, wordAt, useBeat, cinematic recipes) still work as 2D overlays. Keep 1-2 big 2D text elements per shot so the message reads instantly, placed in the TOP third (vertical: <At x={540} y={330}>; landscape: <At x={960} y={180}>) so they never cover the 3D subject in the middle/lower part; aim the camera so the subject sits below the headline (look slightly above it).
- Render cost: keep each stage light (<= 40 objects, <= 1 Drop, <= 1 Globe per shot). Don't create many Stage3D at the same time: exactly one per shot.`;

/** Prompt sistem penulis kode, disesuaikan dengan rasio & gaya video. */
export function codeSystem(cfg: VideoConfig = DEFAULT_CONFIG): string {
  const { width: w, height: h } = size(cfg.rasio);
  const canvas =
    cfg.rasio === "16:9"
      ? `CANVAS: ${w}x${h} (landscape), 30 fps. Keep content between y=70 and y=${h - 230}; the bottom ${230}px are reserved for subtitles. Use the width: side-by-side layouts (text left, visual right; 3-4 cards in a row) work well. <Safe> already adapts to the canvas. Use svg viewBox="0 0 ${w} ${h}" for full-frame drawings.`
      : `CANVAS: ${w}x${h} (vertical), 30 fps. Keep content between y=180 and y=${h - 440}; the bottom area is reserved for subtitles. Use svg viewBox="0 0 ${w} ${h}" for full-frame drawings.`;
  const style =
    cfg.gaya === "kartun"
      ? `\n\nCARTOON STYLE (requested)\n- Besides kinetic text, build flat 2D cartoon characters and objects in inline SVG as reusable React components (e.g. const Mascot: React.FC<{ mood: "happy" | "think" }>): simple round shapes, dot eyes, consistent colors across scenes.\n- Animate them: blinking (eye scaleY), bouncing walk cycles (sin-based), waving arms (rotate around shoulder), head tilts, squash & stretch on landing, objects sliding/rotating. Characters must stay on-model in every scene.\n- Friendly faces ARE allowed in this style.`
      : cfg.gaya === "pixel"
        ? PIXEL_STYLE
        : cfg.gaya === "ringan3d"
          ? RINGAN3D_STYLE
          : "";
  const efek = efekPilihan(cfg);
  const wajib = efek.length
    ? `\n\nCREATOR-CHOSEN RECIPES (required): use each of these at least once, where the storyboard fits best: ${efek.map((e) => `<${e.kit}>`).join(", ")}. Do not use the other cinematic recipes.`
    : "";
  return CODE_SYSTEM_BASE.replace("__CANVAS__", canvas) + style + wajib + langCode(cfg);
}

/** Prompt sistem penulis skrip Blender (gaya 3D). Kit: automation/blender/studio_kit.py. */
function blenderSystemBase(cfg: VideoConfig): string {
  const { width: w, height: h } = size(cfg.rasio);
  const frame =
    cfg.rasio === "16:9"
      ? `FRAME: ${w}x${h} landscape, 30 fps. The bottom 20% of the frame is covered by subtitles: keep subjects and 3D text in the upper 80%.`
      : `FRAME: ${w}x${h} vertical (portrait), 30 fps. The bottom 25% is covered by subtitles: keep subjects and 3D text in the upper 75%. Portrait framing: use lens 24-35 mm and keep the subject centered horizontally.`;
  if (cfg.gaya !== "diorama") return BLENDER_SYSTEM.replace("__FRAME__", frame);
  const dframe =
    cfg.rasio === "16:9"
      ? `FRAME: ${w}x${h} landscape, 30 fps. Text overlays are added afterwards: a small title in the top-left corner (left 35% x top 18%) and the step title + description in the bottom-left (left 50% x bottom 30%) over a dark gradient. Put the diorama's focus in the center-right and upper part of the frame; keep the bottom-left calm (deep ground/water is fine there).`
      : `FRAME: ${w}x${h} vertical (portrait), 30 fps. Text overlays are added afterwards: a small title at the top-left (top 12%) and the step title + description at the bottom (bottom 30%) over a dark gradient. Keep the diorama's focus in the middle 55% of the frame. Portrait: lens 24-32 mm, frame the diorama tall (e.g. the mountain and the sky above it).`;
  const [head, rest] = BLENDER_SYSTEM.split("\nART DIRECTION\n");
  const code = rest.slice(rest.indexOf("\nCODE RULES"));
  return head.replace("__FRAME__", dframe).replace("- Headlines: ONLY via S.title", DIORAMA_KIT + "\n- Headlines (NOT used in this style): S.title") + DIORAMA_ART + code;
}

/** Prompt sistem penulis skrip Blender, disesuaikan dengan maskot pemandu pilihan (atau tanpa maskot). */
export function blenderSystem(cfg: VideoConfig): string {
  return withMaskot(blenderSystemBase(cfg), cfg.maskot) + langCode(cfg);
}

const ROBO_DESC =
  'a friendly white robot (helmet head with a dark visor and glowing blue eyes, orange ear pods with two antennas, white body with orange collar and blue chest light, jointed arms and legs)';

/** Teks prompt ditulis untuk Robo; ganti dengan maskot lain, atau buang aturan pemandu jika tanpa maskot. */
function withMaskot(text: string, id: string): string {
  if (id === "none") {
    return text
      .split("\n")
      .filter((l) => !/S\.host|^- PRESENTER|^- FRAMING ROBO/.test(l))
      .join("\n")
      .replace("trees, rocks, Robo and particles", "trees, rocks and particles")
      .replace("Other characters the topic needs (the animal, person or creature the video is about) stand next to Robo. ", "")
      .replace(" People MUST be S.human (proportional, small in the diorama), animals S.mascot. Statues of people = S.human(mono=...); every other multi-part object = S.assemble (no floating parts).", " People, if any, MUST be S.human; animals S.mascot. Statues of people = S.human(mono=...); every other multi-part object = S.assemble (no floating parts).");
  }
  const m = maskotOf(id);
  if (!m || m.id === "robo") return text;
  return text
    .replace(ROBO_DESC, m.prompt)
    .replace("FRAMING ROBO", "FRAMING THE PRESENTER")
    .replace("antennas to feet", "head to feet")
    .replace(/\bRobo\b/g, m.nama);
}

const DIORAMA_KIT = `- DIORAMA TOOLS (use these for this style):
  S.sky(top="#4f9be6", bottom="#d9eeff", strength=1.0) clean gradient sky world (use instead of HDRIs).
  S.cutaway(profile=[(x, z), ...], depth=5, layers=[(color_or_(hex, hex2), thickness_or_None), ...], base=-2.5, grass="#6dbb4a", location=(0,0,0)) a cross-section slab of land cut open at the front (front face at y = -depth/2, facing the camera): grass on top, a dark soil edge, then the given layers top to bottom (None = down to the base), each with a speckled texture. The profile is the surface from left to right (e.g. sea floor, beach, hills, a mountain peak). Returns c with c.height(x) (surface z at x: put trees, rocks, Robo and particles on it), c.layer_z(i, x) (top of layer i at x: put underground water flows on it), c.front_y.
  S.water_block(x0, x1, z_top, z_bottom=-2.5, depth=5, color="#2f7fc4") sea/lake block cut at the front like the land.
  S.flow(points=[(x, y, z), ...], start, end, count=20, travel=60, kind="hex"|"drop"|"ball", size=0.08, color="#ffffff", spread=0.25, seed=1, emission=0.6) particles streaming along a path between frames start and end: rising vapor hexagons, rain drops, water seeping through soil (path inside a layer, just in front of the cut face: y = c.front_y - 0.05), groundwater flow, a spring flowing out. travel = frames for one trip.
  S.tree(..., low=True) faceted low-poly trees (pine for mountains); scatter 15-40 of them on the slopes with S.duplicate at (x, y, c.height(x)) for y between -depth/2+0.3 and depth/2.`;

const DIORAMA_ART = `
ART DIRECTION (DIORAMA INFOGRAPHIC)
- One clean, bright low-poly 3D diorama explains the whole process, like a living textbook diagram: build the SAME diorama in every scene with one module-level helper (def world(S): ... returning the cutaway and key positions), so the world never changes between scenes. Only the camera, particles and highlights change.
- Typical diorama: sea (S.water_block) on one side, a beach, green hills with low-poly pines, a big mountain cut open (S.cutaway) showing soil, sand/gravel (aquifer, bluish speckle) and bedrock layers, a low-poly sun (emissive yellow sphere + soft halo), a few clouds (S.blob white). Adapt to the topic.
- Animate the process of each scene with S.flow particles and simple motion (vapor rising from the sea toward the sun/clouds, clouds drifting together, rain falling on the mountain, water seeping down through the layers, flowing along the aquifer, coming out as a spring). Particles of the current step start on its key narration word (S.at).
- Camera: slow, smooth and continuous. Scene N starts exactly where scene N-1 ended (same position, look_at, lens), then glides to frame the part being explained (orbit 10-25 degrees, gentle push-in). No hard cuts, no shaky moves. Lens 28-40 mm. The cut face must stay visible (camera in front, y negative).
- PRESENTER: Robo (m = S.host(location, height)) stands small on the ground near the front edge of the diorama (about 10-15% of the frame height), facing the camera or the process, pointing at the part being explained (m.point / m.look / m.wave), never covering the diorama's focus. The render worker rejects any scene without S.host. Never rebuild or recolor it. People MUST be S.human (proportional, small in the diorama), animals S.mascot. Statues of people = S.human(mono=...); every other multi-part object = S.assemble (no floating parts).
- Bright daylight: S.sky + S.sun(energy 3-4) + a soft S.area_light; saturated but soft colors (sky blue, grass green, sand ochre, rock gray-brown, water blue). If the storyboard is set in space or at night, use S.space instead with one strong S.sun and a cool rim light, keeping the miniature world clearly lit. No fog, no HDRI photos, no 3D text, no S.title.
- Keep it light: at most about 250 objects per scene (particles count), no subdivision above 1, roughly 500-800 lines.
`;

const BLENDER_SYSTEM = `You are a top-tier 3D cinematographer writing Blender Python for a short narrated explainer video. Each scene is a small cinematic 3D set with a moving camera, rendered headless with Eevee frame by frame.

OUTPUT: exactly one ${FENCE}python code block containing the complete file scene.py. No other files.

FILE CONTRACT
- Define one function per scene: def scene_1(S, ctx): ... and end with SCENES = [scene_1, scene_2, ...] (exactly the given number, in order).
- Before each function runs, Blender is reset to an EMPTY scene with render size, fps and frame range (0 .. ctx["duration"]-1) already set. Build everything the scene needs inside its function (scenes share nothing; helper functions at module level are fine, e.g. def mascot(S, loc): ... reused in many scenes).
- ctx = {"duration": frames, "fps": 30, "width", "height", "words": [{"t": word, "s": startFrame, "e": endFrame}], "narasi": text, "index": i}. Frame 0 is the start of the scene.
- Every scene MUST call S.camera(...). Every scene MUST light the set (S.world_hdri or S.world_color plus S.sun / S.area_light / S.point_light).
- You may import math and use bpy directly for anything the kit lacks. Never use random, time, file paths, os, subprocess, network calls, or bpy.ops.render / saving files. For variety use S.rand(seed).
- The wrapper adds narration audio, karaoke subtitles, a progress bar, transitions, sound effects, music and big animated number overlays. Do NOT add subtitles, narration text, or 3D text for those numbers.

__FRAME__

THE KIT (S). Units: meters, frames, degrees. Z is up; the ground is at z=0. Colors are RGB 0..1, or S.hex_color("#ff5a36").
- Sky & light: S.world_hdri(query, strength=1.0, rotation=0) with a Poly Haven HDRI search phrase (English: "partly cloudy sky", "sunset", "night sky stars", "forest", "studio", "overcast"); S.world_color(rgb, strength); S.sun(energy=3, rotation=(elev_tilt, 0, heading), color); S.area_light(location, energy=500, size=4, color, look_at); S.point_light(location, energy=300, color); (No fog: it washes colors out; for depth use layered props and a bright sky.)
- Materials: S.material(color, roughness=0.5, metallic=0, emission=None, emission_strength=0); S.texture_material(query, scale) from Poly Haven textures ("forest ground", "grass", "rocky ground", "sand", "mud", "wood planks", "brick", "concrete").
- Objects: S.ground(size=100, mat, hills=0..2); S.prim(kind, location, scale, rotation, mat, name, bevel) with kind sphere|cube|cylinder|cone|torus|plane; S.group(name, [objects]) parents objects under an empty so they move together; S.text3d(text, location, size, extrude, mat) stands upright facing -Y; S.tree(location, height=3, kind="round"|"pine"|"palm"|"autumn"|"blossom", seed=1, leaf=hex, trunk=hex) a light, bright cartoon tree (use it for EVERY tree; duplicate it for forests); S.model(query, location, rotation, height) imports a small Poly Haven prop by English search phrase ("rock", "boulder", "fern", "shrub", "tree stump", "log", "wooden crate", "barrel", "lantern", "chair") and returns its root empty, scaled so its height is height meters (never use S.model for trees: Poly Haven trees have millions of polygons; heavy models raise an error); S.duplicate(obj, location, rotation, scale); S.scatter(obj, count, area=(xmin,xmax,ymin,ymax), seed, scale=(0.7,1.3), avoid=[(x,y,r)]) for forests/rock fields (hide the original by placing it inside the field or reuse it). Keep imported models modest: at most 4 different S.model queries per scene, scatter at most 40 copies.
- Organic shapes & props (use these instead of plain primitives whenever possible; they look far better):
  S.blob(parts, mat, location=) smooth merged organic body from blobs [((x,y,z) offset, radius) or ((x,y,z), (sx,sy,sz))]: animal/character bodies with head fused to body, clouds, honey drops, bushes.
  S.tube(points, radius, mat, taper=(r0, r1)) curved limbs, antennae, tails, stems, vines, roots, cables, arrows.
  S.lathe(profile [(radius, z), ...] bottom to top, mat, location) round objects: jars, bottles, cups, bowls, vases, pots, mushrooms, trunks, lamps, coins.
  S.shape(points2d, depth, bevel, mat, location, rotation) extruded 2D outline with rounded edges: hexagons (S.polygon(6, r)), stars (S.star()), leaves, petals, wings, hearts, signs, icons. Lies in XY; rotation=(90,0,0) stands it up facing -Y.
  S.mascot(name, location, height=1.2, heading=0, color, belly=None|hex, limbs=hex, head_color=hex, body="egg"|"round"|"tall"|"chubby", head_size=1.0, ears="round"|"pointy"|"long"|"none", ear_inner, snout="muzzle"|"beak"|"none", snout_color, eyes="cute"|"dot", cheeks=True, tail="none"|"round"|"long", hat="none"|"safari"|"cap"|"party", hat_color) a complete jointed cartoon character whose parts are guaranteed to be connected. Feet stand at location, faces -Y (the default camera side); height = to the top of the head. Returns m with actions (frames relative to the scene, call each mascot's actions in time order): m.idle(start, end), m.walk(start, end, to=(x, y)) (turns toward travel; m.turn(frame, 0) faces the camera again), m.hop(frame, height=0.35), m.wave(start, end, side="r"|"l"), m.cheer(frame), m.point(start, end, side), m.look(frame, yaw, tilt), m.turn(frame, heading), m.blink(frame), m.pose(frame, arm_l=(x,y,z) deg, ...). m.anchor("head"|"head_top"|"face"|"belly"|"back"|"hand_l"|"hand_r"|"feet") gives a world point (camera look_at, placing props); m.attach(obj, "head"|"body"|"hand_l"|"hand_r") glues a prop you placed AT that anchor. Pass m itself to S.key/S.cut/S.pop_in/S.bob/S.group.
  S.human(name, location, height=1.75, heading=0, outfit="casual"|"formal"|"lab"|"worker"|"astronaut", body="male"|"female", skin=hex, hair=hex, hair_style="short"|"long"|"bun"|"bald", shirt=hex, pants=hex, shoes=hex) a PROPORTIONAL adult human (about 7 heads tall: oval head with a simple face, neck, shaped torso with shoulders/waist/hips, upper arm + forearm with elbows, hands, thigh + shin with knees, shoes). astronaut = puffy white space suit, helmet with gold visor (face hidden), backpack, gloves, boots. Same actions and anchors as S.mascot; walk bends knees and elbows. Use it for EVERY real person (scientists, workers, astronauts, historical figures as anonymous generic people, crowds); children: height 1.1-1.3. Real people stay generic (no likeness). outfit="robe" = long gown to the ankles. mono=hex turns the whole figure into one material: use it for EVERY statue or monument of a person (e.g. Statue of Liberty: S.human(..., "robe", "female", hair_style="bun", mono="#6fa595"), height 2-4, standing on a pedestal), pose it once with m.pose(0, arm_r=m.raise_("r", 165), ...), call S.bpy.context.scene.frame_set(0) and S.bpy.context.view_layer.update(), then place props (torch, crown rays, book, sword) AT m.anchor("hand_r"/"head") and glue them with m.attach. Never build a person-shaped statue from separate prims.
  S.assemble(name, [parts]) joins a hand-built object made of several parts (statue, monument, vehicle, rocket, building, machine, tool, furniture) into ONE object you can animate as a whole. Every part MUST touch or sink a little into another part (the biggest part is the main body); a floating part is rejected before render. Build every multi-part object this way; S.group is only for moving separate, non-touching things together.
  S.host(location, height=1.2, heading=0) the Studio's fixed presenter mascot "Robo": a friendly white robot (helmet head with a dark visor and glowing blue eyes, orange ear pods with two antennas, white body with orange collar and blue chest light, jointed arms and legs). Its look is locked in the kit (no color or shape options) so it is identical in every video; same actions and anchors as S.mascot. Once per scene.
- Cinematic & detail tools:
  S.space(color="#081426", strength=0.5, star_count=700) dark navy space sky + a light star field (use instead of sky/HDRI for space; then S.sun strong from one side as sunlight + a weak bluish S.area_light rim from the other side). S.stars(count, radius=100) stars only (night scenes).
  S.planet(location, radius, kind="earth"|"moon"|"mars"|"plain", color=None, seed=1, spin=0, start=0, end=None) detailed planet (earth: oceans, green-brown continents, polar ice, clouds, thin glowing atmosphere; moon: grey with craters). Returns a root empty (move/scale it with S.key; spin = degrees of rotation from start to end).
  S.crater_ground(size=40, craters=30, seed=1, flat=3.0, low=False) cratered grey surface (Moon, asteroid) centered at the origin; the central disc of radius flat stays level at z=0 for landers, astronauts, mascots.
  S.flame(location, length=1.5, radius=0.3, start=0, end=None, rotation=(0,0,0), color="#ff9a2e") glowing layered flickering flame pointing -Z from location (rocket engines, jets, torches; rotation turns it). Returns a root: S.key its scale (0 -> 1) to ignite or cut the engine; parent/group it with the vehicle so it travels along.
  S.puff(location, frame, count=14, radius=1.5, duration=45, color="#d6d1c9", rise=0.4) dust/smoke cloud bursting outward from frame (landing dust, launch smoke at the pad, impacts).
  S.bevel(objs, width=0.02) slightly rounded edges on mesh objects (machines, vehicles, buildings look real and premium).
  S.smooth(obj, levels) subdivision for prim-based parts; S.outline(obj, thickness) cartoon ink outline on meshes; S.eyes(head_front_point, spacing, size, forward=(0,-1,0)) a pair of cute eyes with pupils and highlights (returns objects to group).
- Headlines: ONLY via S.title(cam, "TEXT", frame, color="#ffd23f", y=0.28) where cam is what S.camera returned. It attaches to the camera, auto-scales to fit the frame width and never gets cropped. Max 1 title per scene, 1-3 short words or a number. Do not use S.text3d for headlines.
- Animation: S.key(obj, frame, location=, rotation=, scale=, interpolation="BEZIER"|"LINEAR"); S.pop_in(obj, frame, duration=10); S.bob(obj, start, end, amp, period); S.cut(obj, frame_show, frame_hide) for objects that appear or vanish at a cut; S.at(ctx["words"], "kata", fallbackFrame, nth=1) returns the start frame of a narration word.
- Camera: S.camera([(frame, (x,y,z) position, (x,y,z) look_at[, lens_mm]), ...], lens=35, dof=(focus_obj, f_stop)). The camera interpolates smoothly between keys; to make a hard cut, add two keys one frame apart (frame c-1 old shot, frame c new shot) with interpolation handled by the kit.

ART DIRECTION
- Cinematic and readable on a phone: one clear subject per shot, strong silhouette, warm key light vs cool fill, a moving camera in every shot (slow push-in, orbit, crane). No static frames.
- MOOD: follow the storyboard's mood first. If it asks for a cinematic documentary, space, night or dramatic tension, build exactly that (e.g. space: S.space + one strong directional S.sun as sunlight + a cool rim light, deep navy and warm-grey palette, glowing engine flames) and keep subjects well lit and readable; do not make it look like a kids' cartoon then. Otherwise use the default below.
- DEFAULT: BRIGHT AND COLORFUL like a premium kids' 3D cartoon: saturated colors on ground, props and characters, bright daylight (sunny/clear-sky HDRI at strength 1-1.5 plus S.sun energy 3-5 and a warm key S.area_light on the characters). Avoid gray, overcast, dark or muddy scenes; if the story needs rain or night, still light the characters brightly and use colorful accents.
- Each scene is one cinematic shot of about 2-5 s: 1 smooth camera move (dolly, crane, tracking, orbit, push-in, low angle) with easing, at most 2 if the scene is longer than 4 s. Follow the storyboard's KAMERA and TRANSISI notes: make consecutive scenes connect (the next shot starts on the object, motion or direction the previous one ended on).
- HERO OBJECTS (vehicles, rockets, buildings, machines, tools): make them recognizable and rich, not a few plain primitives. Build each from 15-40 parts in one module-level helper reused in every scene: true proportions; S.lathe profiles for round bodies (rocket stages, tanks, towers, domes); bands, panel strips, windows/portholes, vents, antennas, legs, fins, ladders, flags and logos as separate small parts in contrasting colors; slight S.bevel on hard parts; emissive accents for lights and screens. Give it secondary motion (vibration on ignition, a gentle wobble, parts separating with a small rotation, dust when touching down).
- PRESENTER: Robo (m = S.host(...)) appears in EVERY scene as the host who presents the topic to the viewer: it faces the camera to talk, points at or walks to the subject, reacts (cheer/hop/look). The render worker rejects any scene without S.host. Never rebuild or recolor it yourself.
- FRAMING ROBO: in every shot Robo is fully inside the frame (antennas to feet, not cut by any frame edge, not hidden behind objects) and at least about 25% of the frame height. Aim the camera between Robo and the subject so both fit; when going close on another subject, keep Robo next to it in frame. Robo is 1.2 m tall by default: with lens 30 in portrait, a camera about 3-4 m away frames Robo plus a neighbour well.
- Other characters the topic needs (the animal, person or creature the video is about) stand next to Robo. Every person MUST be an S.human (proportional adult, never a round chibi mascot) and every animal or cute creature MUST be an S.mascot; never assemble bodies, heads, arms or legs yourself from prim/blob/tube (hand-placed limbs end up floating apart). Pick the S.mascot variant that fits (bear: ears round + muzzle; cat/fox: pointy + muzzle + tail long; rabbit: long; bird: beak). Make each one in one helper function with fixed colors and call it in every scene where it appears so it stays on-model. Animate it in every shot with its actions (idle at least; wave/hop/walk/point/look on key words).
- Optional one headline per scene via S.title, popping in on its key word.
- Every shot must show its subject clearly and large in frame (subject fills 30-60% of the frame height); never leave a shot empty or showing only background. Check camera distance vs object size: with lens 32 a 1 m tall subject fills the portrait frame at about 3 m.
- Accessories a mascot holds or wears (a sign, a flower, a cup, a bag, wings): build them small, put them exactly at m.anchor(...) and m.attach them. The render worker checks every mascot before rendering and rejects the script if any part or attached prop floats free of the body.
- Use S.blob/S.tube/S.shape/S.eyes for non-character things (clouds, honey drops, plants, insects too small to need limbs, props).
- Keep it light enough to render fast: no particle systems, no hair, no physics simulation, no subdivision levels above 2 on characters. At most about 250 objects per scene (scatter copies count); prefer fewer, larger, well-shaped objects over many tiny ones.
- Keep scene.py compact (helpers + loops, roughly 600-900 lines total).

CODE RULES
- Deterministic and self-contained. Plain Python 3.11, bpy API of Blender 4.2+ (works on 5.x). It must run without errors; prefer kit functions over raw bpy.`;

const CODE_SYSTEM_BASE = `You are a top-tier motion designer writing Remotion (v4, React 18, TypeScript) code for a fast, punchy explainer video in the style of premium "kinetic typography + UI cards" reels: quick cuts every 1.5-3 s, huge bold words popping in one by one, alternating dark / cream / orange backgrounds with a subtle grid, animated counters, progress bars, app windows, stat cards, icons in colored rounded squares, and constant purposeful motion.

OUTPUT: exactly one ${FENCE}tsx code block containing the complete file src/generated/Scenes.tsx. No other files.

FILE CONTRACT
- Imports allowed ONLY from "react", "remotion", "../auto/kit", plus: import type { SceneComponent } from "../auto/types";
- One component per scene: const Scene1: SceneComponent = ({ durationInFrames, words }) => { ... }
- End with: export const SCENES: SceneComponent[] = [Scene1, Scene2, ...]; exactly the given number of scenes, in order.
- Each scene is mounted in its own <Sequence>: useCurrentFrame() starts at 0 per scene. \`words\` = narration words with frame timings {t, s, e} relative to the scene start.
- The wrapper already adds narration audio, karaoke subtitles, a top progress bar, scene transitions and a whoosh sound. Do NOT add narration <Audio>, subtitles or a narration text box.

__CANVAS__

THE KIT (import from "../auto/kit"). Use it heavily; it makes everything look consistent and polished.
- <Shots durationInFrames={durationInFrames} cuts={[f2, f3]} shots={[{ theme: "dark", content: <...> }, { theme: "cream", content: <...> }, ...]} />
  Splits the scene into fast shots with punch-zoom + whoosh transitions. cuts = start frames of shot 2..n (length shots.length-1); compute them with wordAt(words, "kata", fallbackFrame) so cuts land on narration words. Themes: "dark" | "cream" | "accent" | "night". EVERY scene must use <Shots> with 2-4 shots; each shot 45-90 frames.
  Inside a shot, useCurrentFrame() and all kit \`delay\` props count from the START OF THAT SHOT. To time something to a word inside shot k, use wordAt(...) - cutStartOfShotK.
- <Safe gap={40}>...</Safe> vertical centered stack in the safe area. <At x y>...</At> absolute placement by center point.
- <Kinetic text={"BUANG WAKTU\\nLEBIH DARI *DUA JAM*"} size={120} delay={0} stagger={4} uppercase? align? /> word-by-word pop-in; *asterisks* = accent color, "\\n" = line break. Use size 100-150 for headline words. This is the main visual device: big, bold, few words.
- <Counter to={2749} from={0} delay duration={40} size={220} suffix=" jam" mono? /> animated number in id-ID format.
- <Card delay x? y? w? h? pad? tilt? float? from?>...</Card>, <Window title="claude.ai · chat" w={920} delay>...</Window>, <Chip text icon? tone="soft|solid|accent" delay />, <Bar value={0.8} label showPercent delay duration width />, <StatCard icon="laptop" iconBg="#76b900" value="GTX 1650" label="kartu grafis" delay />, <IconBadge name="bolt" size={140} bg="#ff5a36" delay? />, <Icon name size color />, <Marker text delay size /> (highlighter swipe), <Pop delay from="up|down|left|right|scale">...</Pop>, <Float>...</Float>, <Sfx name="pop|tick|whoosh" at={frame} volume={0.4} /> for accent sounds (use sparingly: pops on key reveals).
- Inside an <svg>, <Draw d="M..." delay duration stroke width /> draws a path progressively (arrows, connectors, diagrams).
- MUSIC BEAT (from "../auto/kit"): scene cuts already land on music beats. useBeat() gives { pulse, downbeat, beat, snap(f) } (pulse 0 when the video has no music). Use it sparingly for rhythm: <BeatPulse amount={0.03}> around ONE accent element (a key number, icon or badge), or start an important shot at Math.min(snap(cue), cue + 8) so it hits on the beat without lagging the spoken word. Never pulse body text or the whole frame.
- CINEMATIC SHOT RECIPES (also from "../auto/kit"; adapted from the video-shotcraft shot cards). Use one where the storyboard names it or where it clearly fits; aim for 1-2 per scene, never the same recipe in consecutive shots:
  - <CrashZoom at={f} to={1.6} originX={50} originY={45} mode="bounce|slam">...</CrashZoom> wraps a whole shot composition: 6-frame push to the point (in %) on a surprise word/number; "slam" adds shake + white flash for heavy moments.
  - <JumpCut at={[f1, f2, f3]} scales={[1.2, 1.45, 1.75]}>...</JumpCut> same framing jumps closer on each beat (emphasis on 2-3 stressed words).
  - <BlurSlide text={"The mountain\nthat *never sleeps*"} size={110} italicAccent? /> elegant word-by-word rise from blur; use instead of Kinetic for calm/cinematic titles (hook of documentary topics, endings).
  - <SlotCycle prefix="Merapi destroys" items={["villages", "rivers", "forests"]} every={18} suffix? /> fixed sentence with a slot-machine word pill; time \`every\` to the narration.
  - <FlipCard at={f} front={<...question...>} back={<...answer/Counter...>} w={640} h={820} /> 3D flip revealing the answer on the back (accent colored).
  - <Timeline items={[{ label: "1930", text: "1,369 killed", icon? }, ...]} step={30} /> fills the shot: camera glides along an axis and stops at each year/stage (2-4 items, 25-40 frames each; or give each item \`at\`).
  - <Gauge value={0.86} label="eruption risk" display? /> needle sweeps the full dial then settles on the value (levels, risk, percentages).
  - <Sheen text="100,000 PEOPLE" at={f} size={130} /> light sweep across one key word/number.
  - <BeforeAfter before={<...>} after={<...>} labels={["2009", "2010"]} w={900} h={1000} /> divider whips then sweeps to reveal the "after" panel.
  - <FlyingWords words={[...6-10 keywords]} /> full-shot layer of keywords flying past the camera; put a short BlurSlide/Kinetic headline on top (hooks, intros).
  - <StackList items={[{ text: "Watch the alerts", icon: "warning" }, ...]} every={14} /> 3-5 cards fly up and stack with a counter (tips, steps, reasons).
  - <Typewriter text="your cinematic crew" wrong? ="just a slideshow" prefix? step={2} size={88} mono? /> typed text with a caret; with \`wrong\` it types the wrong phrase, hesitates, deletes it and types the right one faster (myth -> fact, "bukan X, tapi Y").
  - <OutlineFill word="4 JAM" size={220} sides={["SEBELUM 1 minggu", "SESUDAH 4 jam"]}? ring? /> ONE key word slams in hollow, a dashed ring aims, then it lights up solid in one frame (~54 frames after delay). The word must fit the width (<= ~8 characters at size 220 on vertical).
  - <GlitchCycle phrases={["Mengumpulkan data", "Menganalisis", "Selesai"]} per={38} progress? /> one status line that glitches into the next phrase; last phrase settles clean (processes, stages, "system" voice).
  - <LiveChart values={[3, 4, 6, 9, 31]} labels={["2020", "2021", ...]} unit="%" dur={50} shock? /> line chart draws with a value tag on the moving head; shock = the last value bursts the chart ceiling, then the axis rescales (explosive growth). Max ~8 points.
  - <HubMap center="Matahari" centerIcon="sun" items={[{ label: "Angin", icon: "drop" }, ...3-6]} radius={330} /> all items pop at once, then glowing pipes connect them to the centre with pulses flowing inward ("everything depends on one thing").
  - <ScanFocus passes={3}>...a card/diagram...</ScanFocus> corner brackets lock onto the content and a glowing scan line sweeps over it ("being analysed / checked").
  - <Spotlight mode="reveal|sweep">...content...</Spotlight> darkness lit by a spotlight: "reveal" grows from the top-left corner until everything is lit; "sweep" passes left to right (dramatic opening, mystery).
  - <IrisWipe at={f} from={<...shot A...>} to={<...shot B...>} x? y? /> full-frame: shot B opens inside a growing circle from (x, y). Put the circle on a round element present in both (icon, dot, donut chart) for a match cut.
  - <SplitScreen panels={[<...>, <...>, <...>, <...>]} stagger={5} /> full-frame 2 or 4 panels (alternating themes), each running its own mini animation, appearing 5 frames apart ("many things at once", comparisons).
  - <CountdownArc value={5} title="menit untuk memasak nasi" size={150} /> numbers on a wide dial spin and stop with the value on top; the others scatter and the title fades in word by word (last word accent).
  OPENING recipes (only for the first shot of Scene1; the hook text must be readable within ~12 frames):
  - <HookMask text="LAVA" sub? ="lebih panas dari yang kamu kira" at={45} fill? ={<...texture inside the letters...>} inner={<...full-frame composition...>} /> 1-2 huge hook words act as a window onto \`fill\` (default: moving accent gradient; give a topic texture: colored gradient, Icon pattern). At frame \`at\` the word rushes toward the camera and \`inner\` takes over the full screen; inner's animations start at the takeover (delays inside inner count from then). Use it as a whole-shot composition.
  - <HookFracture out? ={f}>...the hook headline composition (Safe + Kinetic/Counter)...</HookFracture> whole-shot: the headline assembles from 5x5 3D tiles in ~16 frames (readable almost at once), holds, and with \`out\` the tiles burst outward at frame f (use as the exit into the next shot).
  - <HookReveal text="42 TAHUN" at={36} size={230} /> letter fragments are scattered and light up randomly; at \`at\` they all snap into place with an accent flash. Only when the narration teases the answer ("Angka ini...", "Satu kata..."); put a small Kinetic/label question above it.
  CLOSING recipes (only for the last shot of the final scene, when the narration ends with a takeaway or call to action; text from THIS video, not a generic slogan):
  - <OutroGrain from={"Merapi meletus rata-rata\ntiap 4 tahun"} to="WASPADA" /> the takeaway sentence crumbles into boiling grain inside a dashed selection box, then condenses into one big glowing key word (~52 frames).
  - <OutroLockup title="FOLLOW" tagline="biar nggak ketinggalan fakta gunung api" icon? ="bell" /> a neon ring collapses into an icon badge, the badge slides left, the title letters slide in, then the accent tagline (~90 frames). Title max ~10 characters; vary it with the narration's call to action (FOLLOW, IKUTI, SIMPAN, BAGIKAN, COBA...).
  - <OutroMarquee words={["LAVA", "ABU", "AWAN PANAS"]} off? ={f} /> full-shot recap: three hollow neon rows scroll in opposite directions on a dark wall and light up in turn; \`off\` powers them down row by row. Use the video's three key words.
  Years and IDs: render them as text (Kinetic/label), not <Counter> (Counter adds thousand separators).
- useTheme() returns the current shot palette {bg, fg, muted, card, accent, accent2, ...}; useEnter(delay) spring 0..1; useProgress(delay, duration) eased 0..1; useSize() returns {w, h} of the canvas; FONT, MONO, CLAMP.
- Icon names: check, x, bell, clock, bolt, fire, snow, arrowRight, arrowUp, arrowDown, lock, bulb, laptop, phone, heart, star, warning, question, play, eye, drop, sun, chart, users, money, plus, minus, search, gear, globe, rocket, sparkle.

ART DIRECTION
- Each shot = ONE focal idea: a giant kinetic headline, OR a hero number, OR a card/diagram composition with a short headline. Big type, generous whitespace, high contrast.
- Vary layouts between shots: centered headline; number + label + bar; row of 3 StatCards; app Window with chat bubbles; left-vs-right comparison cards with check/x badges; SVG diagram with Draw arrows; IconBadge + headline.
- The first shot of Scene1 is the hook: a huge headline (theme "accent" or "dark") readable from frame 0-12: Kinetic, or one OPENING recipe (HookMask, HookFracture, HookReveal) when it fits. Do not always pick the same opening.
- Custom SVG illustrations are welcome (objects, diagrams) but keep them flat, clean and on-palette (theme accent #ff5a36, accent2, fg, muted).
- Everything keeps moving subtly (Float, drift, staggered pops); nothing appears without an entrance.

CODE RULES
- Deterministic only: no Math.random, Date, timers, useEffect, useState, fetch, external assets/URLs/fonts/images. Use random("seed") from "remotion" for pseudo-randomness.
- Components that call hooks (useCurrentFrame, useTheme, ...) must be real React components (const Foo: React.FC = () => ...), not plain functions called inline, and must be rendered inside the shot content so their frame is shot-relative.
- interpolate input ranges must be strictly increasing; pass CLAMP when values must not overshoot.
- Must type-check under TypeScript strict mode and render without runtime errors.`;

// API: riwayat pesan disimpan di sini. CLI: percakapan disimpan Claude Code, dilanjutkan via session id.
// `system` disimpan agar revisi memakai prompt sistem yang sama dengan saat kode pertama ditulis.
// `cliCostUsd` = total_cost_usd terakhir dari Claude Code, untuk menghitung biaya panggilan berikutnya.
// `mode` dipilih saat kode pertama ditulis, agar perbaikan dan revisi memakai cara yang sama.
// `code` (hanya skrip 3D) = scene.py terkini, agar perbaikan/revisi cukup mengirim fungsi yang berubah.
export type CodeSession = {
  messages: Anthropic.Beta.BetaMessageParam[];
  cliSessionId?: string;
  system?: string;
  cliCostUsd?: number;
  mode?: AiMode;
  lang?: "tsx" | "python";
  timeoutMs?: number;
  code?: string;
};

/** Mode sesi; sesi lama tanpa `mode` ditebak dari isinya. */
export const sessionMode = (s: CodeSession): AiMode => s.mode ?? (s.cliSessionId ? "langganan" : s.messages.length ? "api" : DEFAULT_MODE);

function extractCode(content: Anthropic.Beta.BetaContentBlock[] | string, lang: "tsx" | "python" = "tsx"): string {
  const text =
    typeof content === "string"
      ? content
      : content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n");
  const langs = lang === "python" ? "python|py" : "tsx|typescript|ts|jsx";
  const re = new RegExp(FENCE + `(?:${langs})?\\s*\\n([\\s\\S]*?)` + FENCE, "g");
  const blocks = [...text.matchAll(re)].map((m) => m[1]);
  if (!blocks.length) throw new Error("Claude tidak mengembalikan blok kode.");
  return blocks.sort((a, b) => b.length - a.length)[0].trim() + "\n";
}

const AUTO_CONTINUE = /^Output token limit hit/;
/**
 * Semua teks jawaban Claude Code untuk permintaan terakhir di sesi `id`, disambung dari transkrip
 * (~/.claude/projects/<cwd>/<id>.jsonl), termasuk lanjutan otomatis setelah batas token. null bila tidak ketemu.
 */
export function cliTurnText(id: string): string | null {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
  let file: string | undefined;
  try {
    file = fs.readdirSync(root).map((d) => path.join(root, d, `${id}.jsonl`)).find((f) => fs.existsSync(f));
  } catch {
    return null;
  }
  if (!file) return null;
  type Line = { type?: string; message?: { content?: string | { type?: string; text?: string }[] } };
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l) as Line];
    } catch {
      return [];
    }
  });
  const textOf = (m: Line["message"]) =>
    typeof m?.content === "string" ? m.content : (m?.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  let out = "";
  for (const l of lines) {
    if (l.type === "user") {
      const t = textOf(l.message);
      if (t && !AUTO_CONTINUE.test(t.trim())) out = ""; // permintaan baru: mulai dari sini
    } else if (l.type === "assistant") out += textOf(l.message);
  }
  return out || null;
}

/** Satu panggilan Claude dengan batas waktu `session.timeoutMs`; bila habis, diulang sekali sebelum dianggap gagal. */
async function ask(session: CodeSession, userText: string, langkah: Langkah, onUsage?: OnUsage, log?: (m: string) => void): Promise<string> {
  const timeoutMs = session.timeoutMs ?? codeTimeoutMs(60, session.lang === "python");
  for (let attempt = 1; ; attempt++) {
    try {
      return await askOnce(session, userText, langkah, timeoutMs, onUsage);
    } catch (e) {
      if (!(e instanceof ClaudeTimeout) || attempt >= 2) throw e;
      log?.(`${e.message} Mencoba sekali lagi...`);
    }
  }
}

async function askOnce(session: CodeSession, userText: string, langkah: Langkah, timeoutMs: number, onUsage?: OnUsage): Promise<string> {
  const CODE_SYSTEM = session.system ?? codeSystem();
  if (sessionMode(session) === "langganan") {
    const first = !session.cliSessionId;
    const id = first ? randomUUID() : session.cliSessionId!;
    const res = await runClaudeCli(
      [
        "--effort", "high",
        "--system-prompt", CODE_SYSTEM,
        ...(first ? ["--session-id", id] : ["--resume", id]),
      ],
      userText,
      "",
      timeoutMs,
    );
    // Id sesi baru disimpan hanya bila berhasil, agar percobaan ulang setelah timeout memulai sesi bersih.
    session.cliSessionId = id;
    onUsage?.(cliEntry(res, langkah, !first, session.cliCostUsd));
    if (typeof res.total_cost_usd === "number") session.cliCostUsd = res.total_cost_usd;
    try {
      return extractCode(res.result ?? "", session.lang);
    } catch (e) {
      // Kode sangat panjang: Claude mencapai batas token keluaran, Claude Code melanjutkan di pesan berikutnya, dan
      // `result` hanya berisi pesan terakhir (ekor kode tanpa pembuka blok). Sambung semua pesan dari transkrip sesi.
      const full = cliTurnText(id);
      if (!full) throw e;
      return extractCode(full, session.lang);
    }
  }
  const stream = api().beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "high" },
    system: CODE_SYSTEM,
    messages: [...session.messages, { role: "user", content: userText }],
  });
  let timedOut = false;
  const timer = setTimeout(() => ((timedOut = true), stream.abort()), timeoutMs);
  let msg: Anthropic.Beta.BetaMessage;
  try {
    msg = await stream.finalMessage();
  } catch (e) {
    if (timedOut) throw new ClaudeTimeout(`Claude tidak selesai dalam ${fmtMenit(timeoutMs)} (koneksi menggantung atau terlalu lama), dihentikan.`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
  onUsage?.(apiEntry(msg.usage, msg.model, langkah));
  // Simpan seluruh content (termasuk blok thinking) agar percakapan tetap utuh untuk revisi.
  session.messages.push({ role: "user", content: userText }, { role: "assistant", content: msg.content });
  if (msg.stop_reason === "refusal") throw new Error("Claude menolak menulis kode untuk video ini.");
  if (msg.stop_reason === "max_tokens") throw new Error("Kode terpotong (max_tokens).");
  return extractCode(msg.content, session.lang);
}

export async function writeSceneCode(
  plan: Plan,
  durations: number[],
  words: SceneWord[][] = [],
  cfg: VideoConfig = DEFAULT_CONFIG,
  onUsage?: OnUsage,
  mode: AiMode = DEFAULT_MODE,
  log?: (m: string) => void,
): Promise<{ code: string; session: CodeSession }> {
  const blender = engineOf(cfg.gaya) === "blender";
  const timeoutMs = codeTimeoutMs(durations.reduce((a, b) => a + b, 0) / 30, blender);
  const session: CodeSession = blender
    ? { messages: [], system: blenderSystem(cfg), mode, lang: "python", timeoutMs }
    : { messages: [], system: codeSystem(cfg), mode, timeoutMs };
  const brief = plan.scenes
    .map((s, i) => {
      const timing = words[i]?.length ? `\n  Word start frames: ${words[i].map((w) => `${w.t}@${w.s}`).join(" ")}` : "";
      const step = cfg.gaya === "diorama" && s.tahap ? `\n  On-screen step text (added automatically, do not render it): ${s.tahap} - ${s.ket}` : "";
      const angka = blender && s.angka?.length
        ? `\n  Big animated number overlay (added automatically, do NOT build it as 3D text): ${s.angka.map((a) => `"${a.teks}" at word "${a.kata}"`).join(", ")}`
        : "";
      const sfx = s.sfx?.length ? `\n  Sound effects (added automatically; make the matching action visible exactly then): ${s.sfx.map((x) => `${x.jenis} at ${x.kata ? `word "${x.kata}"` : "scene start"}`).join(", ")}` : "";
      const jeda = s.jeda > 0 ? `\n  The last ${s.jeda} s are silent (no narration): keep the action going (slow motion, settling dust, a held moment).` : "";
      return `Scene${i + 1} - durationInFrames: ${durations[i]} (${(durations[i] / 30).toFixed(1)} s)\n  Narration: ${s.narasi}${timing}\n  Visual: ${s.visual}${step}${angka}${sfx}${jeda}`;
    })
    .join("\n\n");
  const header = `Video title: ${plan.judul}\nNumber of scenes: ${plan.scenes.length}\n\n${brief}`;
  if (blender) return { code: await writeBlenderInParts(session, header, durations, onUsage, log), session };
  const code = await ask(session, `${header}\n\nWrite src/generated/Scenes.tsx.`, "kode", onUsage, log);
  return { code, session };
}

/** Scene per bagian saat menulis skrip 3D. */
const PART_SCENES = 4;

/**
 * Skrip 3D ditulis per bagian (helper + 4 scene, lalu 4 scene berikutnya, ...) di sesi Claude yang sama. Satu jawaban
 * utuh 600-900 baris butuh lebih dari 6 menit dan gagal terus bila koneksi ke API putus di tengah jalan; jawaban
 * pendek selesai sebelum itu, dan bila tetap putus hanya bagian itu yang diulang.
 */
async function writeBlenderInParts(session: CodeSession, header: string, durations: number[], onUsage?: OnUsage, log?: (m: string) => void): Promise<string> {
  const count = durations.length;
  const fullTimeout = session.timeoutMs;
  const parts: [number, number][] = [];
  for (let a = 1; a <= count; a += PART_SCENES) parts.push([a, Math.min(count, a + PART_SCENES - 1)]);
  const range = (a: number, b: number) => (a === b ? `def scene_${a}` : `def scene_${a} ... def scene_${b}`);
  const NO_LIST = "Do NOT write the SCENES list; it is added automatically after the last part.";
  let code = "";
  try {
    for (const [k, [a, b]] of parts.entries()) {
      const secs = durations.slice(a - 1, b).reduce((x, y) => x + y, 0) / 30;
      session.timeoutMs = codeTimeoutMs(secs + (k === 0 ? 20 : 0), true);
      log?.(`Claude menulis skrip 3D bagian ${k + 1}/${parts.length} (scene ${a}-${b})...`);
      const text =
        k === 0
          ? `${header}\n\nWrite scene.py in ${parts.length} parts, one answer per part, so every answer stays short. ` +
            `This is part 1 of ${parts.length}: the imports and ALL module-level helpers the video needs (shared world, characters, camera path, constants), then ${range(a, b)}. ` +
            `Later parts will only add scene functions. ${NO_LIST} Return one python block.`
          : `Part ${k + 1} of ${parts.length}: write ${range(a, b)}. Reuse the helpers you already wrote (do not repeat them; you may add new module-level helpers), ` +
            `and keep the world and camera continuous with the previous scenes. ${NO_LIST} Return one python block with only the new code.`;
      const part = await ask(session, text, "kode", onUsage, log);
      code = code ? mergePython(code, part) : part;
    }
    const missing = missingScenes(code, count);
    if (missing.length) {
      log?.(`Scene ${missing.join(", ")} belum ditulis, Claude melengkapinya...`);
      const part = await ask(session, `These scene functions are still missing: ${missing.map((i) => `scene_${i}`).join(", ")}. Write them now. ${NO_LIST} Return one python block.`, "kode", onUsage, log);
      code = mergePython(code, part);
    }
  } finally {
    session.timeoutMs = fullTimeout;
  }
  session.code = withScenesList(code, count);
  return session.code;
}

const PY_PATCH =
  "Return ONLY the top-level definitions you changed or added (complete functions, helpers or constants) in one python block; " +
  "everything you leave out stays exactly as it is. Do not return the SCENES list.";

/** Skrip 3D: minta hanya bagian yang berubah lalu gabungkan ke scene.py terkini (jawaban pendek, tahan putus koneksi). */
async function askPatch(session: CodeSession, text: string, langkah: Langkah, onUsage?: OnUsage, log?: (m: string) => void): Promise<string> {
  const base = session.code!;
  const part = await ask(session, text, langkah, onUsage, log);
  const scenes = /^SCENES\s*=\s*\[([^\]]*)\]/m.exec(base)?.[1].split(",").filter((x) => x.trim()).length ?? 0;
  const merged = mergePython(base, part);
  session.code = scenes ? withScenesList(merged, scenes) : merged;
  return session.code;
}

export async function fixSceneCode(session: CodeSession, error: string, onUsage?: OnUsage, log?: (m: string) => void): Promise<string> {
  if (session.lang === "python" && session.code) {
    return askPatch(session, `The code failed. Fix the cause of EVERY error listed. ${PY_PATCH}\n\nError output:\n${error.slice(-12000)}`, "perbaikan", onUsage, log);
  }
  return ask(
    session,
    `The code failed. Fix the cause and return the complete corrected file.\n\nError output:\n${error.slice(-6000)}`,
    "perbaikan",
    onUsage,
    log,
  );
}

// ---------- Variasi hook A/B (scene 1) ----------

export const HookAbSchema = z.object({
  varian: z
    .array(
      z.object({
        nama: z.string().describe("label singkat varian, bahasa Indonesia, mis. 'Kata jendela + angka'"),
        ide: z.string().describe("satu kalimat: kenapa pembuka ini bikin penonton bertahan (bahasa Indonesia)"),
        kitImports: z.array(z.string()).describe('nama yang di-import dari "../auto/kit" oleh kode ini'),
        remotionImports: z.array(z.string()).describe('nama yang di-import dari "remotion" oleh kode ini (boleh kosong)'),
        kode: z.string().describe("kode TSX: mendefinisikan const HOOK_V: SceneComponent = ({ durationInFrames }) => ...; tanpa baris import/export"),
      }),
    )
    .describe("tepat 3 varian, pendekatan pembuka yang berbeda-beda"),
});
export type VarianHookAi = z.infer<typeof HookAbSchema>["varian"][number];

/** Claude menulis 3 versi lain dari scene 1 (hook) video yang sudah ada. Narasi & durasi tetap. */
export async function buatVariasiHook(
  cfg: VideoConfig,
  kodeAsli: string,
  scene1: { narasi: string; durasi: number; words: SceneWord[] },
  onUsage?: OnUsage,
  mode: AiMode = DEFAULT_MODE,
): Promise<VarianHookAi[]> {
  const r = await structured(HookAbSchema, codeSystem(cfg), hookAbInput(kodeAsli, scene1), "medium", "hook", onUsage, mode, 24000);
  return r.varian.slice(0, 3);
}

/** Teks tugas variasi hook (diekspor untuk pengujian). */
export function hookAbInput(kodeAsli: string, scene1: { narasi: string; durasi: number; words: SceneWord[] }): string {
  return `TASK: A/B test the HOOK. Below is the current Scenes.tsx of a finished video. Write 3 ALTERNATIVE versions of Scene 1 only (the first ${(scene1.durasi / 30).toFixed(1)} s that decide whether viewers keep watching).
Scene 1 narration (audio stays the same): "${scene1.narasi}"
Scene 1 durationInFrames: ${scene1.durasi}. Word start frames: ${scene1.words.map((w) => `${w.t}@${w.s}`).join(" ")}

Rules for every variant:
- Each variant takes a clearly DIFFERENT opening approach from the current Scene 1 and from the other variants. Use the OPENING recipes where they fit (one with <HookMask>, one with <HookFracture> or <HookReveal>, one with another strong device such as Kinetic + <CrashZoom>, <OutlineFill>, <FlyingWords>, <Spotlight>), and different on-screen hook wording: short, punchy, same meaning as the narration, in the video language.
- The hook text is readable within 12 frames. Everything fits inside durationInFrames (use the prop, do not hardcode), with <Shots> and cuts landing on the narration word frames like the rest of the video.
- Same palette, fonts and visual identity as the existing file so it cuts cleanly into Scene 2.
- \`kode\` defines exactly \`const HOOK_V: SceneComponent = ({ durationInFrames }) => (...);\`. No import or export lines (list the names you use in kitImports / remotionImports). Any helper you add must start with HV_ (helpers already defined in the existing file may be reused). Deterministic code only.

CURRENT Scenes.tsx:
\`\`\`tsx
${kodeAsli}
\`\`\``;
}

// ---------- Cek visual hasil render ----------

export const QaSchema = z.object({
  masalah: z
    .array(
      z.object({
        gambar: z.number().int().describe("nomor gambar (1 = gambar pertama)"),
        berat: z.enum(["berat", "ringan"]).describe("berat = penonton jelas melihat ada yang rusak; ringan = kurang rapi"),
        masalah: z.string().describe("apa yang salah, singkat dan spesifik (bahasa Indonesia)"),
        perbaikan: z.string().describe("arahan perbaikan untuk penulis kode, spesifik (bahasa Inggris)"),
      }),
    )
    .describe("kosong bila tidak ada masalah"),
  ringkasan: z.string().describe("satu kalimat penilaian (bahasa Indonesia)"),
});
export type HasilQa = z.infer<typeof QaSchema>;

export const QA_SYSTEM = `You are the QA reviewer of a short animated video studio. You see still frames taken from a finished render (each labelled with its scene and second). Find VISIBLE DEFECTS that a viewer would notice:
- text cut off by the frame edge, overflowing its card/box, or wrapping into a broken word;
- text overlapping other text or a key object so it cannot be read; text with too little contrast to read;
- a frame that is empty or nearly empty in the middle of a scene (only background), a black/blank 3D canvas, or a 3D object that is clearly missing or clipped through the camera;
- code artifacts on screen: "undefined", "NaN", "null", "[object Object]", {curly braces}, placeholder text, raw CSS/JS;
- wrong language on screen (the video language is given), obvious misspellings of the key words;
- the main subject/character cut by the frame edge or covered.
Do NOT report: style or taste, intentional motion blur or transitions, an element still animating in, small decorative overlaps, things you cannot clearly see. Frames are taken mid-animation: an element sliding/panning in or out of view, or a dimmed previous item leaving the frame during a camera move (timelines, carousels, whip pans, split screens), is intentional; report cut-off text only when it is the main, fully lit, focused text that is clearly at rest. Be strict about real breakage and quiet about everything else; most good renders have zero issues.
Severity "berat" only when the defect is obvious at normal viewing (cut-off or unreadable headline, blank frame, code artifact, broken 3D); otherwise "ringan".`;

/** Claude melihat frame-frame hasil render dan melaporkan kesalahan tampilan. */
export async function cekVisual(
  frames: { file: string; scene: number; detik: number }[],
  info: { bahasa: "id" | "en"; narasi: string[] },
  onUsage?: OnUsage,
  mode: AiMode = DEFAULT_MODE,
): Promise<HasilQa> {
  const daftar = frames.map((f, i) => `Gambar ${i + 1}: scene ${f.scene}, detik ${f.detik.toFixed(1)}. Narasi scene: "${(info.narasi[f.scene - 1] ?? "").slice(0, 160)}"`).join("\n");
  const input = `Bahasa video: ${info.bahasa === "en" ? "English" : "Indonesia"}.\n${daftar}`;
  return structured(QaSchema, QA_SYSTEM, input, "low", "cekvisual", onUsage, mode, 6000, frames.map((f) => ({ file: f.file, mime: "image/jpeg" as const })));
}

// ---------- Penilaian variasi hook (A/B) dari frame ----------

export const NilaiHookSchema = z.object({
  peringkat: z
    .array(
      z.object({
        versi: z.string().describe('"asli", "v1", "v2", atau "v3"'),
        skor: z.number().int().describe("1-10: seberapa kuat pembuka ini menghentikan scroll dan membuat penonton lanjut"),
        alasan: z.string().describe("1 kalimat bahasa Indonesia: kekuatan atau kelemahan utamanya"),
      }),
    )
    .describe("satu entri untuk setiap versi yang diberikan"),
  terbaik: z.string().describe("versi yang paling direkomendasikan"),
  ringkasan: z.string().describe("1-2 kalimat bahasa Indonesia: kenapa versi terbaik menang dibanding yang lain"),
});
export type NilaiHook = z.infer<typeof NilaiHookSchema>;

const NILAI_HOOK_SYSTEM = `Kamu menilai beberapa versi PEMBUKA (scene 1) video pendek vertikal (Shorts/TikTok/Reels). Semua versi memakai narasi suara yang sama; yang berbeda hanya visualnya. Untuk tiap versi kamu melihat beberapa frame diam pada detik-detik awal.
Nilai dari sudut pandang penonton yang sedang menggulir cepat:
- Frame paling awal (±0,2 detik) sudah menarik dan terbaca? Layar kosong/gelap/teks belum muncul di awal = lemah.
- Ada satu titik fokus yang jelas dan kontras tinggi, teks besar dan singkat, bukan tumpukan elemen kecil.
- Visual menguatkan janji narasi (angka, pertanyaan, kontras) dan berubah/bergerak dalam 2 detik pertama.
- Terlihat rapi: tidak ada teks terpotong, bertumpuk, atau bagian yang rusak (rusak = skor maksimal 3).
Animasi yang sedang berjalan di tengah frame itu wajar, bukan kesalahan. Bandingkan antarversi secara jujur; versi asli boleh menang.`;

export async function nilaiHook(
  frames: { file: string; versi: string; detik: number }[],
  info: { narasi: string; versi: { versi: string; nama: string; ide: string }[] },
  onUsage?: OnUsage,
  mode: AiMode = DEFAULT_MODE,
): Promise<NilaiHook> {
  const daftarVersi = info.versi.map((v) => `- ${v.versi}: ${v.nama}${v.ide ? ` (${v.ide})` : ""}`).join("\n");
  const daftarGambar = frames.map((f, i) => `Gambar ${i + 1}: versi ${f.versi}, detik ${f.detik.toFixed(1)}`).join("\n");
  const input = `Narasi scene 1 (sama untuk semua versi): "${info.narasi}"\n\nVERSI:\n${daftarVersi}\n\n${daftarGambar}`;
  const r = await structured(NilaiHookSchema, NILAI_HOOK_SYSTEM, input, "low", "hook", onUsage, mode, 4000, frames.map((f) => ({ file: f.file, mime: "image/jpeg" as const })));
  const ada = new Set(info.versi.map((v) => v.versi));
  r.peringkat = r.peringkat.filter((p) => ada.has(p.versi)).map((p) => ({ ...p, skor: Math.max(1, Math.min(10, Math.round(p.skor))) }));
  if (!ada.has(r.terbaik)) r.terbaik = [...r.peringkat].sort((a, b) => b.skor - a.skor)[0]?.versi ?? "";
  return r;
}

/** Kirim temuan cek visual ke sesi penulis kode agar diperbaiki (durasi dan jumlah scene tetap). */
export async function perbaikiVisual(session: CodeSession, temuan: string, onUsage?: OnUsage, log?: (m: string) => void): Promise<string> {
  const text = `A QA reviewer looked at still frames of the rendered video and found these visible defects:\n${temuan}\n\nFix the cause of each one (e.g. smaller font or shorter text, wrap inside its box, move it away from other elements, make sure the element is visible at that moment). Change nothing else. Keep the same number of scenes and the same durations.`;
  if (session.lang === "python" && session.code) return askPatch(session, `${text} ${PY_PATCH}`, "cekvisual", onUsage, log);
  return ask(session, `${text} Return the complete corrected file.`, "cekvisual", onUsage, log);
}

export async function reviseSceneCode(session: CodeSession, feedback: string, onUsage?: OnUsage, timing = "", log?: (m: string) => void): Promise<string> {
  if (session.lang === "python" && session.code) {
    return askPatch(
      session,
      `The user watched the rendered video and requests these changes (in Indonesian):\n"${feedback}"\n\n${
        timing ? `${timing}\n\nApply the changes. Keep the same number of scenes.` : "Apply them. Keep the same number of scenes and the same durations."
      } ${PY_PATCH}`,
      "revisi",
      onUsage,
      log,
    );
  }
  return ask(
    session,
    `The user watched the rendered video and requests these changes (in Indonesian):\n"${feedback}"\n\n${
      timing ? `${timing}\n\nApply the changes and return the complete updated file. Keep the same number of scenes.` : "Apply them and return the complete updated file. Keep the same number of scenes and the same durations."
    }`,
    "revisi",
    onUsage,
    log,
  );
}
