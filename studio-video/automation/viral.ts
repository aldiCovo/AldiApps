// Riset viral: apa yang sedang ramai hari ini -> ide video untuk Studio (mirip analisis vidIQ).
// Sumber: Google Trends harian Indonesia (RSS, gratis) + Gemini dengan Google Search (GEMINI_API_KEY).
// Claude lalu memilih 5 tren dan menulis ide video (gaya kartun atau diorama) dengan fakta dari riset.
import fs from "node:fs";
import path from "node:path";
import { analyzeViral, type AiMode, type IdeViral } from "./claude";
import { env } from "./env";
import { geminiReady } from "./tts";
import { DATA_DIR } from "./users";
import type { OnUsage } from "./usage";

export type Berita = { judul: string; url: string; sumber: string };
export type Tren = { judul: string; trafik: string; berita: Berita[] };
export type Sumber = { judul: string; url: string };
export type LaporanViral = {
  id: string;
  at: string; // ISO
  tren: Tren[];
  riset: { teks: string; sumber: Sumber[] } | null; // null = Gemini tidak dipakai/gagal
  catatan: string[]; // peringatan sumber yang gagal
} & IdeViral;

const DIR = path.join(DATA_DIR, "viral");
const SIMPAN = 60; // laporan terakhir yang disimpan

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
const tag = (xml: string, name: string) => decode(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)?.[1] ?? "");

/** Pencarian yang sedang naik di Google (Indonesia), dari RSS Google Trends. */
export async function googleTrends(geo = env("VIRAL_GEO", "ID")): Promise<Tren[]> {
  const res = await fetch(`https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; StudioVideo/1.0)" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Google Trends ${res.status}`);
  const xml = await res.text();
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 25).map((m) => ({
    judul: tag(m[1], "title"),
    trafik: tag(m[1], "ht:approx_traffic"),
    berita: [...m[1].matchAll(/<ht:news_item>([\s\S]*?)<\/ht:news_item>/g)].slice(0, 3).map((n) => ({
      judul: tag(n[1], "ht:news_item_title"),
      url: tag(n[1], "ht:news_item_url"),
      sumber: tag(n[1], "ht:news_item_source"),
    })),
  }));
}

type GeminiAnswer = {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] };
  }[];
};

/** Gemini + Google Search: apa yang viral di media sosial Indonesia 48 jam terakhir, kenapa, dan faktanya. */
export async function geminiRiset(tren: Tren[]): Promise<{ teks: string; sumber: Sumber[] }> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY kosong");
  const model = env("GEMINI_RISET_MODEL", "gemini-2.5-flash");
  const today = new Date().toLocaleDateString("id-ID", { dateStyle: "full", timeZone: "Asia/Jakarta" });
  const prompt =
    `Hari ini ${today}. Cari di Google apa saja yang sedang VIRAL di Indonesia dalam 48 jam terakhir, terutama di TikTok, YouTube, Instagram, dan X, ` +
    `ditambah tren global yang ramai dibicarakan orang Indonesia. Sebutkan 10-12 topik. Untuk tiap topik tulis: apa yang terjadi, kenapa ramai, ` +
    `dan 2-4 fakta kunci dengan angka/tanggal yang bisa dicek. Jangan menebak; tulis "belum jelas" bila tidak pasti.\n\n` +
    `Sebagai petunjuk, ini pencarian yang sedang naik di Google Trends Indonesia: ${tren.map((t) => t.judul).join(", ") || "(tidak ada)"}.`;
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
      signal: AbortSignal.timeout(120_000),
    });
    if (res.ok) {
      const j = (await res.json()) as GeminiAnswer;
      const c = j.candidates?.[0];
      const teks = (c?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
      if (!teks) throw new Error("Gemini tidak mengembalikan teks");
      const seen = new Set<string>();
      const sumber = (c?.groundingMetadata?.groundingChunks ?? [])
        .map((g) => ({ judul: g.web?.title ?? "", url: g.web?.uri ?? "" }))
        .filter((s) => s.url && !seen.has(s.url) && seen.add(s.url))
        .slice(0, 20);
      return { teks, sumber };
    }
    last = `${res.status} ${(await res.text()).slice(0, 200)}`;
    if (res.status !== 429 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
  }
  throw new Error(`Gemini: ${last}`);
}

/** Bahan riset untuk Claude, dalam teks biasa. */
function bahanRiset(tren: Tren[], riset: LaporanViral["riset"]): string {
  const a = tren.length
    ? tren
        .map((t, i) => `${i + 1}. ${t.judul} (${t.trafik || "?"} pencarian)\n${t.berita.map((b) => `   - ${b.judul} [${b.sumber}] ${b.url}`).join("\n")}`)
        .join("\n")
    : "(tidak tersedia)";
  const b = riset ? `${riset.teks}\n\nSumber:\n${riset.sumber.map((s) => `- ${s.judul}: ${s.url}`).join("\n")}` : "(tidak tersedia)";
  return `BAHAN 1: GOOGLE TRENDS INDONESIA (pencarian yang sedang naik, dengan judul berita terkait)\n${a}\n\nBAHAN 2: RISET MEDIA SOSIAL (Gemini + Google Search)\n${b}`;
}

const stamp = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 19).replace(/[-:T]/g, "").replace(/^(\d{8})/, "$1-");

/** Jalankan riset lengkap dan simpan laporannya. */
export async function risetViral(log: (m: string) => void, onUsage?: OnUsage, mode?: AiMode): Promise<LaporanViral> {
  const catatan: string[] = [];
  log("Mengambil tren Google Indonesia...");
  const tren = await googleTrends().catch((e: Error) => {
    catatan.push(`Google Trends gagal: ${e.message}`);
    return [] as Tren[];
  });
  let riset: LaporanViral["riset"] = null;
  if (geminiReady()) {
    log("Gemini mencari yang viral di media sosial (Google Search)...");
    riset = await geminiRiset(tren).catch((e: Error) => {
      catatan.push(`Riset Gemini gagal: ${e.message}`);
      return null;
    });
  } else catatan.push("Riset Gemini dilewati (GEMINI_API_KEY belum disetel).");
  if (!tren.length && !riset) throw new Error(`Tidak ada sumber tren yang berhasil. ${catatan.join(" ")}`);
  log("Claude menganalisis tren dan menyusun 5 ide video...");
  const ide = await analyzeViral(bahanRiset(tren, riset), onUsage, mode);
  const lap: LaporanViral = { id: stamp(), at: new Date().toISOString(), tren, riset, catatan, ...ide };
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, `${lap.id}.json`), JSON.stringify(lap, null, 2));
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
  for (const f of files.slice(0, Math.max(0, files.length - SIMPAN))) fs.rmSync(path.join(DIR, f), { force: true });
  return lap;
}

export function latestLaporan(): LaporanViral | null {
  if (!fs.existsSync(DIR)) return null;
  const f = fs.readdirSync(DIR).filter((x) => x.endsWith(".json")).sort().pop();
  if (!f) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")) as LaporanViral;
  } catch {
    return null;
  }
}

/** Gagasan untuk Studio dari satu ide, dengan fakta riset agar naskah tidak mengarang. */
export function gagasanDari(ide: IdeViral["ide"][number]): { topik: string; catatan: string } {
  return {
    topik: `${ide.gagasan}\n\nHook pembuka: ${ide.hook}`,
    catatan:
      `Video tentang tren yang sedang viral (${ide.topik}). Pakai HANYA fakta ini, jangan mengarang fakta lain: ${ide.fakta.join("; ")}.` +
      (ide.hashtag.length ? ` Hashtag: ${ide.hashtag.join(" ")}.` : ""),
  };
}
