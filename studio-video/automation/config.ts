// Konfigurasi satu video (diisi dari form Studio atau default CLI).

export type Rasio = "9:16" | "16:9";
export type Gaya = "kinetic" | "kartun" | "pixel" | "ringan3d" | "3d" | "diorama";
export type Bahasa = "id" | "en";

export type VideoConfig = {
  topik: string; // gagasan/ide mentah dari pengguna
  judul?: string; // opsional; kosong = dibuat AI
  durasi: number; // target detik
  rasio: Rasio;
  gaya: Gaya;
  bahasa: Bahasa; // bahasa narasi & teks layar
  audiens: string;
  gayaNarasi: string;
  suara: string; // id suara Edge TTS
  maskot: string; // gaya 3D/diorama: id maskot pemandu (lihat MASKOT) atau "none" = tanpa maskot
  font: string; // gaya 3D/diorama: huruf teks layar & subtitle (lihat FONTS)
  catatan?: string; // permintaan tambahan bebas
  /** Format/struktur cerita (lihat FORMAT). "" = dipilih AI sesuai topik. Variasi format menjaga kanal tidak terlihat seperti template. */
  format?: string;
  /** Pendapat, pengalaman, atau sudut pandang kreator sendiri yang wajib masuk ke narasi (kebijakan YouTube: konten harus membawa insight kreator). */
  sudutPandang?: string;
  /** Konteks seri bila video ini satu episode dari seri (nama seri, episode ke berapa, episode sebelum/berikutnya). */
  seri?: string;
  /** Gaya 2D: efek sinematik pilihan kreator (id dari EFEK). Kosong = AI memilih sendiri sesuai cerita. */
  efek?: string[];
  /** Musik latar: id dari MUSIK, "none" = tanpa musik, kosong = dipilih AI sesuai suasana storyboard. */
  musik?: string;
  /** Cek visual otomatis setelah render (AI melihat frame, memperbaiki & render ulang bila rusak). false = dilewati; kosong = nyala. */
  cekVisual?: boolean;
  /** Cek retensi otomatis setelah storyboard dibuat (diperbaiki bila skor di bawah ambang). false = dilewati; kosong = nyala. */
  cekRetensi?: boolean;
  /** Penanda anggota seri (untuk status, gabung bab jadi video panjang, dan tautan Short -> versi panjang). */
  seriRef?: SeriRef;
};

/** jenis: "episode" = episode seri Shorts, "bab" = bab video panjang 16:9, "short" = Short (9:16) dari bab video panjang. */
export type SeriRef = { id: string; k: number; jenis: "episode" | "bab" | "short" };
export function normalizeSeriRef(x: unknown): SeriRef | undefined {
  const r = x as Partial<SeriRef> | null;
  if (!r || typeof r.id !== "string" || !/^[a-z0-9-]{4,40}$/.test(r.id)) return undefined;
  const k = Number(r.k);
  if (!Number.isInteger(k) || k < 1 || k > 20) return undefined;
  if (!["episode", "bab", "short"].includes(String(r.jenis))) return undefined;
  return { id: r.id, k, jenis: r.jenis as SeriRef["jenis"] };
}

export const DEFAULT_CONFIG: VideoConfig = {
  topik: "",
  durasi: 45,
  rasio: "9:16",
  gaya: "kinetic",
  bahasa: "id",
  audiens: "Umum, remaja dan dewasa muda Indonesia",
  gayaNarasi: "Santai, cepat, bertenaga, tetap sopan",
  suara: "id-ID-GadisNeural",
  maskot: "robo",
  font: "poppins",
};

/** Efek sinematik gaya 2D (komponen kit src/auto/kit.tsx). Gambar contoh: automation/web/efek/<id>.jpg. */
export const EFEK: { id: string; nama: string; ket: string; kit: string }[] = [
  { id: "crash-zoom", nama: "Crash zoom", ket: "Kamera menghentak ke angka atau kata kejutan", kit: "CrashZoom" },
  { id: "jump-cut", nama: "Jump cut", ket: "Gambar sama melompat makin dekat untuk penekanan", kit: "JumpCut" },
  { id: "blur-slide", nama: "Judul blur-slide", ket: "Judul elegan naik dari blur, cocok untuk dokumenter", kit: "BlurSlide" },
  { id: "slot-kata", nama: "Slot kata", ket: "Satu kalimat, kata kuncinya berganti seperti mesin slot", kit: "SlotCycle" },
  { id: "kartu-balik", nama: "Kartu balik", ket: "Pertanyaan di depan, kartu membalik menampilkan jawaban", kit: "FlipCard" },
  { id: "garis-waktu", nama: "Garis waktu", ket: "Kamera meluncur melewati tahun atau tahap", kit: "Timeline" },
  { id: "pengukur", nama: "Jarum pengukur", ket: "Tingkat, risiko, atau persentase", kit: "Gauge" },
  { id: "kilau", nama: "Kilau cahaya", ket: "Cahaya menyapu satu kata atau angka kunci", kit: "Sheen" },
  { id: "sebelum-sesudah", nama: "Sebelum / sesudah", ket: "Garis pemisah menyapu dari dulu ke sekarang", kit: "BeforeAfter" },
  { id: "kata-terbang", nama: "Kata terbang", ket: "Kata kunci terbang melewati kamera, untuk hook", kit: "FlyingWords" },
  { id: "daftar-tumpuk", nama: "Daftar menumpuk", ket: "3-5 poin atau tips muncul bertumpuk", kit: "StackList" },
  { id: "mesin-ketik", nama: "Mesin ketik", ket: "Kata salah diketik, dihapus, diganti kata yang benar", kit: "Typewriter" },
  { id: "kata-menyala", nama: "Kata menyala", ket: "Kata kosong dibidik lalu tiba-tiba menyala penuh", kit: "OutlineFill" },
  { id: "status-glitch", nama: "Status glitch", ket: "Tahapan proses berganti dengan efek glitch", kit: "GlitchCycle" },
  { id: "grafik-hidup", nama: "Grafik hidup", ket: "Garis data tergambar, bisa melonjak tembus grafik", kit: "LiveChart" },
  { id: "peta-hubungan", nama: "Peta hubungan", ket: "Semua hal tersambung ke satu inti", kit: "HubMap" },
  { id: "pemindai", nama: "Pemindai", ket: "Bingkai siku + garis pindai, kesan sedang dianalisis", kit: "ScanFocus" },
  { id: "lampu-sorot", nama: "Lampu sorot", ket: "Cahaya menyorot dalam gelap, pembuka dramatis", kit: "Spotlight" },
  { id: "transisi-lingkaran", nama: "Transisi lingkaran", ket: "Adegan baru muncul dari lingkaran yang membesar", kit: "IrisWipe" },
  { id: "layar-terbagi", nama: "Layar terbagi", ket: "2-4 panel berjalan bersamaan", kit: "SplitScreen" },
  { id: "busur-angka", nama: "Busur angka", ket: "Angka berputar seperti piringan lalu berhenti", kit: "CountdownArc" },
  { id: "kata-jendela", nama: "Kata jendela", ket: "Pembuka: kata raksasa berisi visual, lalu melesat menelan layar", kit: "HookMask" },
  { id: "kepingan-judul", nama: "Kepingan judul", ket: "Pembuka: judul tersusun dari kepingan 3D, bisa pecah keluar", kit: "HookFracture" },
  { id: "makna-tertunda", nama: "Makna tertunda", ket: "Pembuka: potongan huruf berserakan, lalu terbaca serentak", kit: "HookReveal" },
  { id: "butiran-memadat", nama: "Butiran memadat", ket: "Penutup: kalimat buyar jadi butiran, memadat jadi satu kata", kit: "OutroGrain" },
  { id: "lockup-ajakan", nama: "Lockup ajakan", ket: "Penutup: cincin menyusut jadi lencana + ajakan", kit: "OutroLockup" },
  { id: "rekap-neon", nama: "Rekap neon", ket: "Penutup: tiga kata kunci neon bergulir", kit: "OutroMarquee" },
];

/** Musik latar sintetis (automation/musik.ts -> public/music/<id>.wav), bebas lisensi & klaim Content ID. */
export const MUSIK = [
  { id: "ceria", nama: "Ceria", ket: "Pop ringan 112 BPM: fakta seru, tips, kabar baik" },
  { id: "tenang", nama: "Tenang", ket: "Lo-fi santai 76 BPM: penjelasan sains, proses, cara kerja" },
  { id: "epik", nama: "Epik", ket: "Sinematik 88 BPM: sejarah, bencana, penemuan besar" },
  { id: "misteri", nama: "Misteri", ket: "Gelap 70 BPM: misteri, teka-teki, kenapa bisa begitu" },
  { id: "chiptune", nama: "Chiptune", ket: "Game 8-bit 140 BPM: gaya Pixel Retro, topik game & teknologi" },
] as const;
export const MUSIK_IDS = ["ceria", "tenang", "epik", "misteri", "chiptune"] as const;
/** Lagu untuk job: pilihan kreator, lalu pilihan AI di storyboard, lalu bawaan gaya. null = tanpa musik. */
export const musikUntuk = (cfg: { musik?: string; gaya: Gaya }, ai?: string): string | null => {
  if (cfg.musik === "none") return null;
  const ok = (x?: string) => (x && MUSIK.some((m) => m.id === x) ? x : undefined);
  return ok(cfg.musik) ?? ok(ai) ?? (cfg.gaya === "pixel" ? "chiptune" : "tenang");
};

/** Huruf teks layar (public/fonts, semua lisensi OFL). */
export const FONTS: { id: string; label: string }[] = [
  { id: "poppins", label: "Poppins (bulat, ramah)" },
  { id: "inter", label: "Inter (bersih, modern)" },
  { id: "montserrat", label: "Montserrat (tegas, sinematik)" },
  { id: "manrope", label: "Manrope (ramping, premium)" },
];

/** Efek suara sintetis (automation/sfx.ts -> public/sfx/<id>.wav) yang bisa dipakai storyboard per scene. */
export const SFX: { id: string; ket: string }[] = [
  { id: "whoosh", ket: "desir cepat: perpindahan, sesuatu melesat" },
  { id: "pop", ket: "letupan kecil: sesuatu muncul" },
  { id: "tick", ket: "klik pendek: angka/teks berganti" },
  { id: "beep", ket: "bip komputer satu kali" },
  { id: "hitungmundur", ket: "tiga bip + bip panjang (3,6 detik): hitung mundur peluncuran" },
  { id: "gemuruh", ket: "gemuruh berat 3,5 detik: roket meluncur, mesin besar, gempa" },
  { id: "dentum", ket: "dentuman sinematik: benturan, pendaratan, momen penting, pertanyaan muncul" },
  { id: "alarm", ket: "alarm dua nada: komputer memberi peringatan" },
  { id: "peringatan", ket: "denyut peringatan rendah: bahaya, bahan bakar kritis" },
  { id: "statis", ket: "desis radio: komunikasi radio" },
  { id: "mekanik", ket: "bunyi logam mekanis: pemisahan tahap, pintu, pengunci" },
  { id: "langkah", ket: "dua langkah kaki" },
  { id: "debu", ket: "desir debu/pasir mengembang" },
  { id: "angin", ket: "suasana angin/ruang 4 detik" },
  { id: "ding", ket: "denting lonceng: berhasil, momen kagum" },
];
export const SFX_IDS = SFX.map((s) => s.id) as [string, ...string[]];

/** Format cerita. Video satu kanal yang selalu memakai struktur sama dinilai YouTube sebagai "template / produksi massal"
 * (tidak dimonetisasi), jadi Studio memvariasikan format antar video. */
export const FORMAT: { id: string; label: string; ket: string }[] = [
  { id: "proses", label: "Proses bertahap", ket: "cara kerja / proses langkah demi langkah, tahap diberi nomor" },
  { id: "kenapa", label: "Kenapa bisa begitu?", ket: "satu pertanyaan besar dijawab pelan-pelan dengan penyebab dan bukti, diakhiri insight" },
  { id: "mitos", label: "Mitos vs fakta", ket: "2-4 anggapan yang salah kaprah, masing-masing dibantah atau dibenarkan dengan bukti" },
  { id: "banding", label: "Perbandingan", ket: "dua hal (atau dulu vs sekarang) dibandingkan dari beberapa sisi, lalu kesimpulan" },
  { id: "cerita", label: "Kisah / cerita", ket: "alur naratif dengan tokoh, konflik, titik balik, dan pelajaran (tanpa tahap bernomor)" },
  { id: "andaikan", label: "Apa jadinya kalau…", ket: "skenario pengandaian yang ditelusuri dengan logika dan fakta ilmiah" },
  { id: "daftar", label: "Daftar / hitung mundur", ket: "3-5 hal teratas dengan urutan hitung mundur, yang paling mengejutkan di akhir" },
  { id: "tanya", label: "Tebak-tebakan / kuis", ket: "penonton diajak menebak dulu, jawaban dan penjelasannya dibuka setelahnya" },
];
export const formatOf = (id?: string) => FORMAT.find((f) => f.id === id) ?? null;

export const GAYA_LABEL: Record<Gaya, string> = {
  kinetic: "Motion graphics / explainer kinetik (teks besar, kartu UI, angka berjalan, potongan cepat)",
  kartun: "Kartun 2D flat (karakter & benda SVG sederhana yang bergerak, tetap dengan teks kinetik)",
  pixel: "Pixel Retro (gaya game 8-bit: huruf piksel, sprite & efek pixel art, layar CRT)",
  ringan3d: "3D Ringan (adegan 3D sederhana: benda geometris, fisika jatuh-bertumpuk, grafik batang 3D, bola dunia, cahaya glow; dirender cepat tanpa Blender)",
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

/** Suara narator. "gemini:<nama>" = Gemini TTS (lebih natural, butuh GEMINI_API_KEY; bisa bahasa Indonesia & Inggris). */
export const SUARA: { id: string; label: string; gemini?: boolean }[] = [
  { id: "id-ID-GadisNeural", label: "Gadis (perempuan, gratis)" },
  { id: "id-ID-ArdiNeural", label: "Ardi (laki-laki, gratis)" },
  { id: "gemini:Kore", label: "Kore – Gemini (perempuan, tegas & hangat)", gemini: true },
  { id: "gemini:Aoede", label: "Aoede – Gemini (perempuan, ringan & santai)", gemini: true },
  { id: "gemini:Leda", label: "Leda – Gemini (perempuan, muda & ceria)", gemini: true },
  { id: "gemini:Puck", label: "Puck – Gemini (laki-laki, ceria & bersemangat)", gemini: true },
  { id: "gemini:Charon", label: "Charon – Gemini (laki-laki, informatif, ala dokumenter)", gemini: true },
  { id: "gemini:Orus", label: "Orus – Gemini (laki-laki, mantap)", gemini: true },
  { id: "en-US-AndrewMultilingualNeural", label: "Andrew (English, male, free)" },
  { id: "en-US-AvaMultilingualNeural", label: "Ava (English, female, free)" },
];

export const BAHASA_LABEL: Record<Bahasa, string> = { id: "Indonesia", en: "English (internasional)" };
/** Suara Edge yang hanya cocok untuk satu bahasa (Gemini bisa keduanya). */
export const suaraCocok = (suara: string, bahasa: Bahasa) => suara.startsWith("gemini:") || (bahasa === "en" ? suara.startsWith("en-") : suara.startsWith("id-"));

export const size = (r: Rasio) => (r === "16:9" ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 });

/** Kecepatan bicara TTS terukur: ±1,5-1,85 kata/detik tergantung panjang kata; pakai angka aman. */
export const WORDS_PER_SEC = 1.6;
/** Batas kata narasi agar durasi mendekati target. */
export const maxWords = (durasi: number) => Math.round(Math.max(15, durasi) * WORDS_PER_SEC);
/** Jumlah scene. Gaya Blender: tiap scene = satu shot sinematik (±3,5 detik) agar potongan cepat seperti film pendek. */
export const sceneRange = (durasi: number, gaya: Gaya = "kinetic") => {
  if (engineOf(gaya) === "blender") {
    const n = Math.round(durasi / 3.5);
    return { min: Math.max(4, n - 2), max: Math.max(5, Math.min(24, n + 2)) };
  }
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
    gaya: d.gaya === "kartun" || d.gaya === "pixel" || d.gaya === "ringan3d" || d.gaya === "3d" || d.gaya === "diorama" ? d.gaya : "kinetic",
    bahasa: d.bahasa === "en" ? "en" : "id",
    // Suara Edge Indonesia tidak bisa membaca bahasa Inggris dengan baik (dan sebaliknya): ganti ke suara bawaan bahasanya.
    suara: SUARA.some((s) => s.id === d.suara) && suaraCocok(d.suara, d.bahasa === "en" ? "en" : "id") ? d.suara : d.bahasa === "en" ? "en-US-AndrewMultilingualNeural" : DEFAULT_CONFIG.suara,
    maskot: d.maskot === "none" || maskotOf(String(d.maskot)) ? String(d.maskot) : DEFAULT_CONFIG.maskot,
    font: FONTS.some((f) => f.id === d.font) ? String(d.font) : DEFAULT_CONFIG.font,
    catatan: d.catatan?.trim() || undefined,
    format: formatOf(d.format) ? d.format : undefined,
    sudutPandang: String(d.sudutPandang ?? "").trim().slice(0, 1000) || undefined,
    seri: String(d.seri ?? "").trim().slice(0, 1500) || undefined,
    seriRef: normalizeSeriRef(d.seriRef),
    musik: d.musik === "none" || MUSIK.some((m) => m.id === d.musik) ? String(d.musik) : undefined,
    cekVisual: d.cekVisual === false ? false : undefined,
    cekRetensi: d.cekRetensi === false ? false : undefined,
    efek: Array.isArray(d.efek) && d.efek.some((x) => EFEK.some((e) => e.id === x)) ? EFEK.filter((e) => d.efek!.includes(e.id)).map((e) => e.id) : undefined,
  };
}
