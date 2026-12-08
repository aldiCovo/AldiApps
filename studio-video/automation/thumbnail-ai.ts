// Thumbnail AI: Gemini (model gambar) mempercantik satu frame dari video pengguna menjadi latar thumbnail
// yang mencolok — subjek dan adegan tetap sama (jujur terhadap isi video), tanpa teks. Teks judul
// ditambahkan di editor thumbnail (browser) supaya ejaan selalu benar.
import { env } from "./env";
import { priceUsd, type OnUsage } from "./usage";

export const NUANSA = {
  dramatis: "dramatic cinematic lighting with strong rim light, deep shadows, high contrast, punchy saturated colors",
  pop: "bright, cheerful pop look: vivid candy colors, clean bright background, soft glow, very high clarity",
  gelap: "dark moody cinematic look: deep blue/teal shadows, warm glowing highlights on the subject, light haze",
  neon: "futuristic neon look: dark background with glowing cyan and magenta neon accents and reflections",
} as const;
export type Nuansa = keyof typeof NUANSA;
export const isNuansa = (v: unknown): v is Nuansa => typeof v === "string" && v in NUANSA;

export async function percantikThumbnail(
  frame: Buffer,
  o: { rasio: string; judul: string; nuansa: Nuansa; ruangTeks: "atas" | "bawah" },
  onUsage?: OnUsage,
): Promise<{ mime: string; data: string }> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("Thumbnail AI butuh GEMINI_API_KEY di server.");
  const model = env("GEMINI_IMAGE_MODEL", "gemini-2.5-flash-image");
  const prompt =
    `This is a frame from my own animated explainer video titled "${o.judul.slice(0, 120)}". ` +
    `Turn it into an eye-catching YouTube thumbnail background image. ` +
    `Keep the SAME main subject, characters and scene, so the thumbnail honestly matches the video; ` +
    `make the main subject bigger, sharper and the clear focal point, simplify and blur the background slightly for depth. ` +
    `Look: ${NUANSA[o.nuansa]}. ` +
    `Remove every subtitle, caption, on-screen text, progress bar, logo and watermark from the frame. ` +
    `Do NOT add any text, letters, numbers or logos. ` +
    `Leave a calm, uncluttered area at the ${o.ruangTeks === "atas" ? "top" : "bottom"} of the image where a big headline will be placed later.`;
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ parts: [{ inline_data: { mime_type: "image/jpeg", data: frame.toString("base64") } }, { text: prompt }] }],
          generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: o.rasio === "16:9" ? "16:9" : "9:16" } },
        }),
        signal: AbortSignal.timeout(150_000),
      });
    } catch (e) {
      last = `koneksi gagal (${(e as Error).message})`;
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      continue;
    }
    if (res.ok) {
      const j = (await res.json()) as {
        candidates?: { finishReason?: string; content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[];
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const u = j.usageMetadata ?? {};
      const t = { input: u.promptTokenCount ?? 0, output: u.candidatesTokenCount ?? 0, cacheRead: 0, cacheWrite: 0 };
      onUsage?.({ langkah: "thumbnail", model, ...t, usd: priceUsd(model, t), at: new Date().toISOString() });
      const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
      if (!part?.data) throw new Error(`Gemini tidak mengembalikan gambar (${j.candidates?.[0]?.finishReason ?? "tanpa alasan"}). Coba frame lain.`);
      return { mime: part.mimeType ?? "image/png", data: part.data };
    }
    if (res.status === 429) {
      const t = await res.text();
      // Kuota gambar 0 di tier gratis Gemini API: jangan diulang, beri penjelasan yang jelas.
      if (/quota|billing/i.test(t))
        throw new Error("Kuota gambar Gemini API habis atau tidak tersedia (tier gratis tidak punya kuota gambar). Aktifkan billing di Google AI Studio, atau pakai \"Thumbnail otomatis (Claude)\" yang gratis.");
      last = `429 ${t.slice(0, 200)}`;
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      continue;
    }
    last = `${res.status} ${(await res.text()).slice(0, 300)}`;
    if (res.status !== 429 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
  throw new Error(`Thumbnail AI gagal: ${last}`);
}
