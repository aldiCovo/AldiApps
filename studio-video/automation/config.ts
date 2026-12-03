// Konfigurasi satu video (diisi dari form Studio atau default CLI).

export type Rasio = "9:16" | "16:9";
export type Gaya = "kinetic" | "kartun" | "3d" | "diorama";

export type VideoConfig = {
  topik: string; // gagasan/ide mentah dari pengguna
  judul?: string; // opsional; kosong = dibuat AI
  durasi: number; // target detik
  rasio: Rasio;
  gaya: Gaya;
  audiens: string;
  gayaNarasi: string;
  suara: string; // id suara Edge TTS
  maskot: string; // gaya 3D/diorama: id maskot pemandu (lihat MASKOT) atau "none" = tanpa maskot
  catatan?: string; // permintaan tambahan bebas
};

export const DEFAULT_CONFIG: VideoConfig = {
  topik: "",
  durasi: 45,
  rasio: "9:16",
  gaya: "kinetic",
  audiens: "Umum, remaja dan dewasa muda Indonesia",
  gayaNarasi: "Santai, cepat, bertenaga, tetap sopan",
  suara: "id-ID-GadisNeural",
  maskot: "robo",
};

export const GAYA_LABEL: Record<Gaya, string> = {
  kinetic: "Motion graphics / explainer kinetik (teks besar, kartu UI, angka berjalan, potongan cepat)",
  kartun: "Kartun 2D flat (karakter & benda SVG sederhana yang bergerak, tetap dengan teks kinetik)",
  "3d": "3D (Blender): dunia 3D dengan kamera bergerak, dirender di laptop (lebih lama)",
  diorama: "Diorama 3D (Blender): infografis 3D low-poly berlapis seperti diagram proses, teks tahap rapi, dirender di laptop",
};

/** Mesin render untuk gaya ini. Gaya 3D & diorama dibuat Blender di laptop render, sisanya Remotion. */
export type Engine = "remotion" | "blender";
export const engineOf = (gaya: Gaya): Engine => (gaya === "3d" || gaya === "diorama" ? "blender" : "remotion");

/** Maskot pemandu untuk gaya Blender (3D & diorama). Model 3D-nya ada di automation/blender/studio_kit.py (HOSTS),
 * gambar contohnya di automation/web/maskot/<id>.jpg. Menambah maskot: buat modelnya di kit, render gambarnya, tambah di sini. */
export type Maskot = { id: string; nama: string; ket: string; prompt: string };
export const MASKOT: Maskot[] = [
  {
    id: "robo",
    nama: "Robo",
    ket: "Robot putih ramah: helm dengan visor gelap, mata biru menyala, telinga oranye dan dua antena.",
    prompt:
      "a friendly white robot (helmet head with a dark visor and glowing blue eyes, orange ear pods with two antennas, white body with orange collar and blue chest light, jointed arms and legs)",
  },  {
    id: "oyen",
    nama: "Oyen",
    ket: "Kucing oranye lucu: kepala besar, mata hijau berkilau, senyum lebar, kalung merah dengan lonceng emas.",
    prompt:
      "a cute orange tabby cat (big round head with forehead stripes, huge shiny green eyes, wide open smile, pink-lined pointy ears, whiskers, red collar with a gold bell, cream belly and paws, curled tail)",
  },
];
export const maskotOf = (id: string) => MASKOT.find((m) => m.id === id) ?? null;

export const SUARA: { id: string; label: string }[] = [
  { id: "id-ID-GadisNeural", label: "Gadis (perempuan)" },
  { id: "id-ID-ArdiNeural", label: "Ardi (laki-laki)" },
];

export const size = (r: Rasio) => (r === "16:9" ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 });

/** Kecepatan bicara TTS terukur: ±1,5-1,85 kata/detik tergantung panjang kata; pakai angka aman. */
export const WORDS_PER_SEC = 1.6;
/** Batas kata narasi agar durasi mendekati target. */
export const maxWords = (durasi: number) => Math.round(Math.max(15, durasi) * WORDS_PER_SEC);
export const sceneRange = (durasi: number) => {
  const n = Math.round(durasi / 7);
  return { min: Math.max(3, n - 1), max: Math.max(4, Math.min(16, n + 1)) };
};

export function normalizeConfig(c: Partial<VideoConfig>): VideoConfig {
  const d = { ...DEFAULT_CONFIG, ...c };
  return {
    ...d,
    topik: String(d.topik ?? "").trim(),
    judul: d.judul?.trim() || undefined,
    durasi: Math.min(300, Math.max(15, Number(d.durasi) || 45)),
    rasio: d.rasio === "16:9" ? "16:9" : "9:16",
    gaya: d.gaya === "kartun" || d.gaya === "3d" || d.gaya === "diorama" ? d.gaya : "kinetic",
    suara: SUARA.some((s) => s.id === d.suara) ? d.suara : DEFAULT_CONFIG.suara,
    maskot: d.maskot === "none" || maskotOf(String(d.maskot)) ? String(d.maskot) : DEFAULT_CONFIG.maskot,
    catatan: d.catatan?.trim() || undefined,
  };
}
