// Data yang dihasilkan pipeline otomatis untuk satu video.

/** Satu kata narasi beserta waktunya (frame, relatif terhadap awal scene). */
export type SceneWord = { t: string; s: number; e: number };

export type JobScene = {
  narasi: string;
  durationInFrames: number;
  audio: string | null; // path relatif terhadap public/
  words?: SceneWord[]; // timing per kata dari TTS (subtitle karaoke & sinkron animasi)
  tahap?: string; // gaya diorama: judul tahap besar (mis. "Penguapan")
  ket?: string; // gaya diorama: keterangan singkat di bawah judul tahap
  nomor?: number; // gaya diorama: nomor tahap (1..n); kosong = scene pembuka/penutup tanpa nomor
};

export type JobData = {
  id: string;
  fps: number;
  width: number;
  height: number;
  music: string | null; // path relatif terhadap public/
  sfx?: boolean; // true jika public/sfx/*.wav tersedia (whoosh antar-scene)
  engine?: "remotion" | "blender"; // kosong = remotion; "blender" = scene.py dirender Blender di laptop
  maskot?: string; // gaya Blender: id maskot pemandu, "none" = tanpa maskot; kosong = "robo" (job lama)
  style?: "diorama"; // tampilan infografis: label + judul kiri atas, teks tahap kiri bawah, progress bersegmen, tanpa subtitle karaoke
  kicker?: string; // gaya diorama: label kecil di atas judul (mis. "PROSES TERBENTUKNYA")
  title?: string; // gaya diorama: judul pendek kiri atas (mis. "Air Pegunungan")
  scenes: JobScene[];
};

// Kontrak untuk kode yang ditulis Claude: setiap scene menerima durasinya + timing kata narasinya.
export type SceneComponent = React.FC<{ durationInFrames: number; words: SceneWord[] }>;
