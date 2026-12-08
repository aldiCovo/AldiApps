// Riset viral: apa yang sedang ramai hari ini -> ide video untuk Studio (mirip analisis vidIQ).
// Dua pasar: Indonesia (video bahasa Indonesia) dan internasional (video bahasa Inggris).
// Sumber: Google Trends harian (RSS, gratis) + Gemini dengan Google Search (GEMINI_API_KEY).
// Claude lalu memilih 5 tren dan menulis ide video (gaya kartun atau diorama) dengan fakta dari riset.
import fs from "node:fs";
import path from "node:path";
import { analyzeViral, webResearch, type AiMode, type IdeViral, type Pasar } from "./claude";
import type { Bahasa } from "./config";
import { env } from "./env";
import { geminiReady } from "./tts";
import { DATA_DIR } from "./users";
import type { OnUsage } from "./usage";

export type Berita = { judul: string; url: string; sumber: string };
export type Tren = { judul: string; trafik: string; berita: Berita[] };
export type Sumber = { judul: string; url: string };
export type { Pasar };
export const PASAR: Pasar[] = ["id", "global"];
export const bahasaPasar = (p: Pasar): Bahasa => (p === "global" ? "en" : "id");
/** Negara Google Trends per pasar (bisa diganti lewat env, mis. VIRAL_GEO_GLOBAL=US,GB). */
const geoOf = (p: Pasar) => (p === "global" ? env("VIRAL_GEO_GLOBAL", "US,GB") : env("VIRAL_GEO", "ID")).split(",").map((g) => g.trim()).filter(Boolean);

export type LaporanViral = {
  id: string;
  pasar: Pasar;
  at: string; // ISO
  tren: Tren[];
  riset: { teks: string; sumber: Sumber[]; via?: "gemini" | "claude" } | null; // null = riset media sosial gagal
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

/** Pencarian yang sedang naik di Google untuk satu negara, dari RSS Google Trends. */
export async function googleTrends(geo = "ID"): Promise<Tren[]> {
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

/** Pertanyaan riset media sosial untuk satu pasar (dipakai Gemini maupun Claude). */
function risetPrompt(tren: Tren[], pasar: Pasar): string {
  const today = new Date().toLocaleDateString("id-ID", { dateStyle: "full", timeZone: "Asia/Jakarta" });
  const hint = tren.map((t) => t.judul).join(", ") || "(none)";
  const prompt =
    pasar === "global"
      ? `Today is ${new Date().toDateString()}. Search Google for what is going VIRAL worldwide in the last 48 hours, especially on TikTok, YouTube, Instagram, X, and Reddit ` +
        `(US, UK, and global internet culture). List 10-12 topics. For each: what happened, why people are talking about it, and 2-4 key facts with numbers/dates ` +
        `that can be checked. Do not guess; write "unclear" when unsure. Answer in English.\n\nHint, rising Google searches in the US/UK now: ${hint}.`
      : `Hari ini ${today}. Cari di Google apa saja yang sedang VIRAL di Indonesia dalam 48 jam terakhir, terutama di TikTok, YouTube, Instagram, dan X, ` +
        `ditambah tren global yang ramai dibicarakan orang Indonesia. Sebutkan 10-12 topik. Untuk tiap topik tulis: apa yang terjadi, kenapa ramai, ` +
        `dan 2-4 fakta kunci dengan angka/tanggal yang bisa dicek. Jangan menebak; tulis "belum jelas" bila tidak pasti.\n\n` +
        `Sebagai petunjuk, ini pencarian yang sedang naik di Google Trends Indonesia: ${hint}.`;
  return prompt;
}

/** Gemini + Google Search: apa yang viral di media sosial 48 jam terakhir, kenapa, dan faktanya. */
export async function geminiRiset(tren: Tren[], pasar: Pasar): Promise<{ teks: string; sumber: Sumber[] }> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY kosong");
  const model = env("GEMINI_RISET_MODEL", "gemini-flash-latest");
  const prompt = risetPrompt(tren, pasar);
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
    const body = await res.text();
    let msg = body.slice(0, 200);
    try {
      msg = (JSON.parse(body) as { error?: { message?: string } }).error?.message?.slice(0, 200) ?? msg;
    } catch {
      /* bukan JSON */
    }
    last = `${res.status} ${msg}`;
    if (res.status !== 429 && res.status < 500) break;
    if (/quota/i.test(last)) break; // kuota habis/tidak ada (mis. Google Search di paket gratis): tidak perlu diulang
    await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
  }
  throw new Error(`Gemini: ${last}`);
}

/** Bahan riset untuk Claude, dalam teks biasa. */
function bahanRiset(tren: Tren[], riset: LaporanViral["riset"], pasar: Pasar): string {
  const a = tren.length
    ? tren
        .map((t, i) => `${i + 1}. ${t.judul} (${t.trafik || "?"} pencarian)\n${t.berita.map((b) => `   - ${b.judul} [${b.sumber}] ${b.url}`).join("\n")}`)
        .join("\n")
    : "(tidak tersedia)";
  const b = riset ? `${riset.teks}\n\nSumber:\n${riset.sumber.map((s) => `- ${s.judul}: ${s.url}`).join("\n")}` : "(tidak tersedia)";
  return `BAHAN 1: GOOGLE TRENDS ${pasar === "global" ? "AMERIKA & INGGRIS" : "INDONESIA"} (pencarian yang sedang naik, dengan judul berita terkait)\n${a}\n\nBAHAN 2: RISET MEDIA SOSIAL (Gemini + Google Search)\n${b}`;
}

const stamp = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 19).replace(/[-:T]/g, "").replace(/^(\d{8})/, "$1-");

const PASAR_NAMA: Record<Pasar, string> = { id: "Indonesia", global: "internasional" };

/** Jalankan riset lengkap untuk satu pasar dan simpan laporannya. */
export async function risetViral(pasar: Pasar, log: (m: string) => void, onUsage?: OnUsage, mode?: AiMode, terakhir: string[] = []): Promise<LaporanViral> {
  const catatan: string[] = [];
  log(`Mengambil tren Google (${PASAR_NAMA[pasar]})...`);
  const tren: Tren[] = [];
  for (const geo of geoOf(pasar)) {
    const list = await googleTrends(geo).catch((e: Error) => {
      catatan.push(`Google Trends ${geo} gagal: ${e.message}`);
      return [] as Tren[];
    });
    for (const t of list) if (!tren.some((x) => x.judul.toLowerCase() === t.judul.toLowerCase())) tren.push(t);
  }
  // Riset media sosial: Gemini + Google Search bila kuotanya ada, selain itu Claude + WebSearch (langganan).
  let riset: LaporanViral["riset"] = null;
  if (geminiReady() && env("VIRAL_GEMINI", "1") !== "0") {
    log(`Gemini mencari yang viral di media sosial (${PASAR_NAMA[pasar]})...`);
    riset = await geminiRiset(tren, pasar).then((r) => ({ ...r, via: "gemini" as const })).catch((e: Error) => {
      log(`Gemini tidak bisa dipakai (${e.message.split("\n")[0].slice(0, 160)}), beralih ke Claude.`);
      return null;
    });
  }
  if (!riset) {
    log(`Claude mencari di web yang viral di media sosial (${PASAR_NAMA[pasar]})...`);
    riset = await webResearch(
      `${risetPrompt(tren, pasar)}\n\nUse web search (several searches). At the end list the source URLs you used, one per line, starting with "- ".`,
      onUsage,
      mode,
    )
      .then((teks) => ({ teks, via: "claude" as const, sumber: [...new Set(teks.match(/https?:\/\/[^\s)\]>"']+/g) ?? [])].slice(0, 20).map((url) => ({ judul: new URL(url).hostname.replace(/^www\./, ""), url })) }))
      .catch((e: Error) => {
        catatan.push(`Riset media sosial gagal: ${e.message.slice(0, 200)}`);
        return null;
      });
  }
  if (!tren.length && !riset) throw new Error(`Tidak ada sumber tren yang berhasil. ${catatan.join(" ")}`);
  log(`Claude menganalisis tren ${PASAR_NAMA[pasar]} dan menyusun 5 ide video...`);
  const ide = await analyzeViral(bahanRiset(tren.slice(0, 30), riset, pasar), pasar, onUsage, mode, terakhir);
  const lap: LaporanViral = { id: `${stamp()}-${pasar}`, pasar, at: new Date().toISOString(), tren: tren.slice(0, 30), riset, catatan, ...ide };
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, `${lap.id}.json`), JSON.stringify(lap, null, 2));
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(`-${pasar}.json`)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - SIMPAN))) fs.rmSync(path.join(DIR, f), { force: true });
  return lap;
}

export function latestLaporan(pasar: Pasar): LaporanViral | null {
  if (!fs.existsSync(DIR)) return null;
  const f = fs.readdirSync(DIR).filter((x) => x.endsWith(`-${pasar}.json`)).sort().pop();
  if (!f) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")) as LaporanViral;
  } catch {
    return null;
  }
}

/** Gagasan untuk Studio dari satu ide, dengan fakta riset agar naskah tidak mengarang. */
export function gagasanDari(ide: IdeViral["ide"][number], bahasa: Bahasa = "id"): { topik: string; catatan: string; format?: string } {
  // Laporan lama (sebelum ada format/nilaiTambah) tetap bisa dipakai.
  const nilai = ide.nilaiTambah ? (bahasa === "en" ? `\n\nOriginal insight this video must deliver (not a news recap): ${ide.nilaiTambah}` : `\n\nInsight orisinal yang wajib disampaikan (bukan rangkuman berita): ${ide.nilaiTambah}`) : "";
  if (bahasa === "en")
    return {
      format: ide.format,
      topik: `${ide.gagasan}${nilai}\n\nOpening hook: ${ide.hook}`,
      catatan:
        `English video about a trend that is viral right now (${ide.topik}). Use ONLY these facts, do not invent others: ${ide.fakta.join("; ")}.` +
        (ide.hashtag.length ? ` Hashtags: ${ide.hashtag.join(" ")}.` : ""),
    };
  return {
    format: ide.format,
    topik: `${ide.gagasan}${nilai}\n\nHook pembuka: ${ide.hook}`,
    catatan:
      `Video tentang tren yang sedang viral (${ide.topik}). Pakai HANYA fakta ini, jangan mengarang fakta lain: ${ide.fakta.join("; ")}.` +
      (ide.hashtag.length ? ` Hashtag: ${ide.hashtag.join(" ")}.` : ""),
  };
}
