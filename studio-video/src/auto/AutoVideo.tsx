import { createContext, useContext, useEffect, useState } from "react";
import {
  AbsoluteFill,
  Audio,
  Easing,
  Sequence,
  Series,
  continueRender,
  delayRender,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { BeatCtx, LocaleCtx } from "./kit";
import type { JobData, JobScene, SceneComponent, SceneWord } from "./types";

const CAPTION_ACCENT = "#ffd23f";
const BRAND = "#ff5a36";

// Job lama tanpa timing kata: bagi durasi secara proporsional terhadap panjang kata.
const estimateWords = (text: string, durationInFrames: number): SceneWord[] => {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const total = words.reduce((s, w) => s + w.length + 1, 0) || 1;
  const speech = Math.max(1, durationInFrames - 15);
  let t = 0;
  return words.map((w) => {
    const len = ((w.length + 1) / total) * speech;
    const out = { t: w, s: Math.round(t), e: Math.round(t + len) };
    t += len;
    return out;
  });
};

// Kelompokkan kata jadi "halaman" subtitle pendek (maks 4 kata, pecah di jeda bicara).
const paginate = (words: SceneWord[], fps: number, maxPerPage = 4): SceneWord[][] => {
  const pages: SceneWord[][] = [];
  let cur: SceneWord[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const prev = cur[cur.length - 1];
    const gap = prev ? (w.s - prev.e) / fps : 0;
    if (cur.length && (cur.length >= maxPerPage || gap > 0.22 || /[.,!?;:]$/.test(prev?.t ?? ""))) {
      pages.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length) pages.push(cur);
  return pages;
};

const OUTLINE = [
  "0 6px 0 rgba(0,0,0,0.9)",
  "4px 4px 0 #000", "-4px 4px 0 #000", "4px -4px 0 #000", "-4px -4px 0 #000",
  "0 5px 0 #000", "0 -5px 0 #000", "5px 0 0 #000", "-5px 0 0 #000",
  "0 10px 30px rgba(0,0,0,0.55)",
].join(", ");

const Captions: React.FC<{ words: SceneWord[] }> = ({ words }) => {
  const frame = useCurrentFrame();
  const font = useContext(FontCtx);
  const { fps, width, height } = useVideoConfig();
  const landscape = width > height;
  const pages = paginate(words, fps, landscape ? 6 : 4);
  let pi = -1;
  for (let i = 0; i < pages.length; i++) if (frame >= pages[i][0].s - 2) pi = i;
  if (pi < 0) return null;
  const page = pages[pi];
  const enter = spring({ frame: frame - (page[0].s - 2), fps, config: { damping: 12, stiffness: 220 } });
  return (
    <AbsoluteFill style={{ justifyContent: "flex-start", alignItems: "center" }}>
      <div
        style={{
          position: "absolute",
          top: landscape ? height - 205 : height - 415,
          width: landscape ? 1500 : 980,
          textAlign: "center",
          fontFamily: font ?? '"Segoe UI", Arial, sans-serif',
          fontWeight: font ? 800 : 900,
          fontSize: landscape ? 64 : 78,
          lineHeight: 1.12,
          letterSpacing: "-0.01em",
          transform: `scale(${0.85 + 0.15 * enter})`,
          opacity: Math.min(1, enter * 2),
        }}
      >
        {page.map((w, i) => {
          const active = frame >= w.s && frame < Math.max(w.e, w.s + 4);
          const spoken = frame >= w.s;
          const pop = spring({ frame: frame - w.s, fps, config: { damping: 10, stiffness: 300 } });
          return (
            <span
              key={i}
              style={{
                display: "inline-block",
                margin: "0 0.2em",
                color: active ? CAPTION_ACCENT : spoken ? "#ffffff" : "rgba(255,255,255,0.72)",
                transform: `scale(${active ? 1 + 0.08 * pop : 1})`,
                textShadow: OUTLINE,
              }}
            >
              {w.t}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

// Transisi masuk scene: punch zoom + blur singkat.
const SceneIn: React.FC<{ first: boolean; children: React.ReactNode }> = ({ first, children }) => {
  const frame = useCurrentFrame();
  if (first) return <AbsoluteFill>{children}</AbsoluteFill>;
  const p = interpolate(frame, [0, 9], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) });
  const flash = interpolate(frame, [0, 6], [0.35, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ transform: `scale(${1.15 - 0.15 * p})`, filter: p < 1 ? `blur(${(1 - p) * 16}px)` : undefined }}>
        {children}
      </AbsoluteFill>
      <AbsoluteFill style={{ background: "#ffffff", opacity: flash }} />
    </AbsoluteFill>
  );
};

const ProgressBar: React.FC<{ total: number }> = ({ total }) => {
  const frame = useCurrentFrame();
  return (
    <div style={{ position: "absolute", left: 0, top: 0, height: 10, width: `${(frame / Math.max(1, total)) * 100}%`, background: BRAND }} />
  );
};

// ---------- Gaya diorama: teks infografis (judul kiri atas, tahap kiri bawah, progress bersegmen) ----------

const UI_ACCENT = "#8fd3ff";

/** Huruf teks layar (public/fonts, lisensi OFL). Variable font: satu file untuk semua ketebalan. */
const FONT_FILES: Record<string, { family: string; faces: [string, string][] }> = {
  poppins: {
    family: "Poppins",
    faces: [["400", "Poppins-Regular.ttf"], ["500", "Poppins-Medium.ttf"], ["600", "Poppins-SemiBold.ttf"], ["700", "Poppins-Bold.ttf"]],
  },
  inter: { family: "Inter", faces: [["100 900", "Inter-Variable.ttf"]] },
  montserrat: { family: "Montserrat", faces: [["100 900", "Montserrat-Variable.ttf"]] },
  manrope: { family: "Manrope", faces: [["200 800", "Manrope-Variable.ttf"]] },
};
const fontStack = (id?: string) => (id && FONT_FILES[id] ? `"${FONT_FILES[id].family}", "Segoe UI", Arial, sans-serif` : null);
/** Huruf aktif untuk overlay (null = bawaan: Segoe UI untuk subtitle). */
const FontCtx = createContext<string | null>(null);

/** Muat huruf pilihan sebelum frame pertama dirender. */
const useFont = (id?: string) => {
  const [handle] = useState(() => (id && FONT_FILES[id] ? delayRender(`Memuat font ${id}`) : null));
  useEffect(() => {
    if (handle === null || !id) return;
    const f = FONT_FILES[id];
    const faces = f.faces.map(([w, file]) => new FontFace(f.family, `url(${staticFile(`fonts/${file}`)})`, { weight: w }));
    Promise.all(faces.map((ff) => ff.load().then((x) => (document.fonts as unknown as { add: (f: FontFace) => void }).add(x))))
      .catch(() => undefined) // font gagal dimuat: pakai cadangan (Segoe UI/Arial)
      .finally(() => continueRender(handle));
  }, [handle, id]);
};

// ---------- musik & efek suara ----------

const MUSIC_LEVEL: Record<string, number> = { normal: 0.08, pelan: 0.045, kuat: 0.13, hening: 0 };
const SFX_VOLUME: Record<string, number> = { gemuruh: 0.6, dentum: 0.6, angin: 0.3, debu: 0.4, statis: 0.35, whoosh: 0.35 };

/** Volume musik per frame: mengikuti suasana tiap scene, berpindah halus (hening turun cepat, naik pelan). */
const musicVolume = (job: JobData) => {
  const starts: number[] = [];
  let t = 0;
  for (const s of job.scenes) {
    starts.push(t);
    t += s.durationInFrames;
  }
  const lv = (i: number) => MUSIC_LEVEL[job.scenes[i]?.musik ?? "normal"] ?? MUSIC_LEVEL.normal;
  return (f: number) => {
    let i = 0;
    while (i + 1 < starts.length && f >= starts[i + 1]) i++;
    const cur = lv(i);
    const prev = i > 0 ? lv(i - 1) : cur;
    const ramp = cur < prev ? 8 : 20;
    const p = Math.min(1, Math.max(0, (f - starts[i]) / ramp));
    return prev + (cur - prev) * p;
  };
};

/** Frame awal scene i di video (untuk ketukan musik). */
const startOf = (job: JobData, i: number) => job.scenes.slice(0, i).reduce((t, s) => t + s.durationInFrames, 0);

const Music: React.FC<{ job: JobData }> = ({ job }) =>
  job.music ? <Audio src={staticFile(job.music)} volume={musicVolume(job)} loop /> : null;

const SceneSfx: React.FC<{ scene: JobScene }> = ({ scene }) => (
  <>
    {(scene.sfx ?? []).map((x, k) => (
      <Sequence key={k} from={x.at} layout="none">
        <Audio src={staticFile(`sfx/${x.name}.wav`)} volume={SFX_VOLUME[x.name] ?? 0.45} />
      </Sequence>
    ))}
  </>
);

// ---------- angka besar beranimasi (gaya Blender) ----------

/** "384.000 KM" -> bagian angka + teks sebelum/sesudah. Indonesia: titik ribuan, koma desimal; English: kebalikannya. */
const parseAngka = (teks: string, en = false) => {
  if (en) teks = teks.replace(/\d[\d.,]*\d/g, (x) => x.replace(/[.,]/g, (c) => (c === "," ? "." : ",")));
  const m = teks.match(/\d[\d.,]*\d|\d/);
  if (!m || m.index === undefined) return null;
  const raw = m[0];
  let value: number;
  let dec = 0;
  let group = false;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(raw)) {
    group = true;
    dec = raw.includes(",") ? raw.split(",")[1].length : 0;
    value = parseFloat(raw.replace(/\./g, "").replace(",", "."));
  } else if (raw.includes(",")) {
    dec = raw.split(",")[1].length;
    value = parseFloat(raw.replace(",", "."));
  } else {
    dec = raw.includes(".") ? raw.split(".")[1].length : 0;
    value = parseFloat(raw);
  }
  return { value, dec, group, before: teks.slice(0, m.index).trim(), after: teks.slice(m.index + raw.length).trim() };
};

const BigNumber: React.FC<{ teks: string; at: number; until: number }> = ({ teks, at, until }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const font = useContext(FontCtx) ?? '"Segoe UI", Arial, sans-serif';
  const locale = useContext(LocaleCtx);
  const f = frame - at;
  if (f < 0 || frame >= until) return null;
  const landscape = width > height;
  const k = landscape ? width / 1920 : width / 1080;
  const n = parseAngka(teks, locale.startsWith("en"));
  const enter = spring({ frame: f, fps, config: { damping: 14, stiffness: 140 } });
  const out = interpolate(frame, [until - 8, until], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const count = interpolate(f, [0, 34], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) });
  const num = n
    ? (n.value * count).toLocaleString(locale, { minimumFractionDigits: n.dec, maximumFractionDigits: n.dec, useGrouping: n.group })
    : teks;
  const kicker = n && /\p{L}/u.test(n.before) ? n.before : "";
  const prefix = n && !kicker ? n.before : "";
  const unit = n ? n.after : "";
  // Ukuran mengikuti panjang teks akhir (bukan angka yang sedang berhitung) agar stabil dan selalu muat di layar.
  const full = n ? n.value.toLocaleString(locale, { minimumFractionDigits: n.dec, maximumFractionDigits: n.dec, useGrouping: n.group }) : teks;
  const units = (prefix + full).length * 0.64 + (unit ? unit.length * 0.3 + 0.3 : 0);
  const size = Math.min((landscape ? 170 : 190) * k, (width * (landscape ? 0.6 : 0.84)) / Math.max(1, units));
  return (
    <AbsoluteFill style={{ alignItems: "center", fontFamily: font, opacity: Math.min(1, enter * 1.5) * out }}>
      <div
        style={{
          position: "absolute",
          top: landscape ? height * 0.14 : height * 0.2,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          transform: `scale(${0.7 + 0.3 * enter})`,
          padding: `${18 * k}px ${48 * k}px`,
          background: "radial-gradient(ellipse at center, rgba(8,14,28,0.32) 0%, rgba(8,14,28,0) 70%)",
        }}
      >
        {kicker ? (
          <div style={{ fontSize: 34 * k, fontWeight: 600, letterSpacing: "0.3em", color: "#ffd36b", textShadow: "0 2px 12px rgba(0,0,0,0.5)" }}>
            {kicker.toUpperCase()}
          </div>
        ) : null}
        <div style={{ display: "flex", alignItems: "baseline", gap: 18 * k, color: "#fff", whiteSpace: "nowrap" }}>
          <span
            style={{
              fontSize: size,
              fontWeight: 800,
              lineHeight: 1,
              letterSpacing: "-0.02em",
              fontVariantNumeric: "tabular-nums",
              textShadow: "0 0 28px rgba(143,211,255,0.55), 0 6px 26px rgba(0,0,0,0.55)",
            }}
          >
            {prefix}
            {num}
          </span>
          {unit ? (
            <span style={{ fontSize: size * 0.42, fontWeight: 700, color: "#ffd36b", textShadow: "0 4px 18px rgba(0,0,0,0.55)" }}>{unit}</span>
          ) : null}
        </div>
      </div>
    </AbsoluteFill>
  );
};

const SceneNumbers: React.FC<{ scene: JobScene }> = ({ scene }) => {
  const list = [...(scene.angka ?? [])].sort((a, b) => a.at - b.at);
  return (
    <>
      {list.map((a, i) => (
        <BigNumber key={i} teks={a.teks} at={a.at} until={list[i + 1]?.at ?? scene.durationInFrames} />
      ))}
    </>
  );
};

const rise = (frame: number, fps: number, delay: number) => {
  const p = spring({ frame: frame - delay, fps, config: { damping: 16, stiffness: 120 } });
  return { opacity: Math.min(1, p * 1.4), transform: `translateY(${(1 - p) * 28}px)` };
};

const StepText: React.FC<{ scene: JobScene; steps: number }> = ({ scene, steps }) => {
  const frame = useCurrentFrame();
  const UI_FONT = useContext(FontCtx) ?? fontStack("poppins")!;
  const en = useContext(LocaleCtx).startsWith("en");
  const { fps, width, height } = useVideoConfig();
  const landscape = width > height;
  const k = landscape ? width / 1920 : width / 1080;
  if (!scene.tahap && !scene.ket) return null;
  const label = scene.nomor ? `${en ? "STEP" : "TAHAP"} ${String(scene.nomor).padStart(2, "0")} / ${String(steps).padStart(2, "0")}` : null;
  return (
    <div
      style={{
        position: "absolute",
        left: 66 * k,
        right: landscape ? width * 0.42 : 66 * k,
        bottom: (landscape ? 96 : 150) * k,
        fontFamily: UI_FONT,
        color: "#fff",
      }}
    >
      {label ? (
        <div style={{ ...rise(frame, fps, 2), fontSize: 24 * k, fontWeight: 500, letterSpacing: "0.28em", color: UI_ACCENT, opacity: 0.85 * rise(frame, fps, 2).opacity }}>
          {label}
        </div>
      ) : null}
      {scene.tahap ? (
        <div style={{ ...rise(frame, fps, 5), fontSize: (landscape ? 92 : 96) * k, fontWeight: 700, lineHeight: 1.05, marginTop: 10 * k, textShadow: "0 4px 24px rgba(0,0,0,0.35)" }}>
          {scene.tahap}
        </div>
      ) : null}
      {scene.ket ? (
        <div style={{ ...rise(frame, fps, 10), fontSize: (landscape ? 34 : 40) * k, fontWeight: 400, lineHeight: 1.3, marginTop: 14 * k, opacity: 0.92 * rise(frame, fps, 10).opacity }}>
          {scene.ket}
        </div>
      ) : null}
    </div>
  );
};

const DioramaFrame: React.FC<{ job: JobData }> = ({ job }) => {
  const frame = useCurrentFrame();
  const UI_FONT = useContext(FontCtx) ?? fontStack("poppins")!;
  const { fps, width, height } = useVideoConfig();
  const landscape = width > height;
  const k = landscape ? width / 1920 : width / 1080;
  const intro = rise(frame, fps, 4);
  // progress bersegmen: satu segmen per scene, segmen aktif terisi sesuai waktu
  let start = 0;
  const segs = job.scenes.map((s) => {
    const p = Math.max(0, Math.min(1, (frame - start) / s.durationInFrames));
    start += s.durationInFrames;
    return p;
  });
  return (
    <AbsoluteFill style={{ fontFamily: UI_FONT, color: "#fff" }}>
      <AbsoluteFill style={{ background: "linear-gradient(to top, rgba(12,16,28,0.88) 0%, rgba(12,16,28,0.55) 22%, rgba(12,16,28,0) 45%)" }} />
      <AbsoluteFill style={{ background: "linear-gradient(to bottom, rgba(12,16,28,0.35) 0%, rgba(12,16,28,0) 18%)" }} />
      <div style={{ position: "absolute", left: 66 * k, top: (landscape ? 58 : 110) * k, ...intro }}>
        {job.kicker ? (
          <div style={{ fontSize: 22 * k, fontWeight: 500, letterSpacing: "0.32em", opacity: 0.88, textTransform: "uppercase" }}>{job.kicker}</div>
        ) : null}
        {job.title ? (
          <div style={{ fontSize: (landscape ? 50 : 54) * k, fontWeight: 700, marginTop: 4 * k, textShadow: "0 3px 18px rgba(0,0,0,0.3)" }}>{job.title}</div>
        ) : null}
      </div>
      <div style={{ position: "absolute", left: 66 * k, right: 66 * k, bottom: (landscape ? 52 : 90) * k, display: "flex", gap: 14 * k }}>
        {segs.map((p, i) => (
          <div key={i} style={{ flex: 1, height: 6 * k, borderRadius: 6 * k, background: "rgba(255,255,255,0.28)", overflow: "hidden" }}>
            <div style={{ width: `${p * 100}%`, height: "100%", background: UI_ACCENT }} />
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};

const DioramaVideo: React.FC<{ job: JobData; scenes: SceneComponent[] }> = ({ job, scenes }) => {
  const steps = job.scenes.filter((s) => s.nomor).length;
  return (
    <AbsoluteFill style={{ backgroundColor: "#0c0c10" }}>
      <Music job={job} />
      <Series>
        {job.scenes.map((s, i) => {
          const Scene = scenes[i];
          const words = s.words?.length ? s.words : estimateWords(s.narasi, s.durationInFrames);
          return (
            <Series.Sequence key={i} durationInFrames={s.durationInFrames}>
              <BeatCtx.Provider value={{ bpm: job.bpm ?? 0, start: startOf(job, i) }}>
                {Scene ? <Scene durationInFrames={s.durationInFrames} words={words} /> : null}
              </BeatCtx.Provider>
              <SceneVoice scene={s} />
              <SceneSfx scene={s} />
            </Series.Sequence>
          );
        })}
      </Series>
      <DioramaFrame job={job} />
      <Series>
        {job.scenes.map((s, i) => (
          <Series.Sequence key={i} durationInFrames={s.durationInFrames}>
            <StepText scene={s} steps={steps} />
            <SceneNumbers scene={s} />
          </Series.Sequence>
        ))}
      </Series>
    </AbsoluteFill>
  );
};

/** Narasi scene: file sendiri (job lama) atau potongan dari narasi utuh yang dibacakan sekali jalan. */
const SceneVoice: React.FC<{ scene: JobData["scenes"][number] }> = ({ scene }) => {
  if (!scene.audio) return null;
  if (scene.audioFrom === undefined) return <Audio src={staticFile(scene.audio)} />;
  return <Audio src={staticFile(scene.audio)} trimBefore={scene.audioFrom} durationInFrames={Math.max(1, scene.audioLen ?? scene.durationInFrames)} />;
};

export const AutoVideo: React.FC<{ job: JobData; scenes: SceneComponent[] }> = ({ job, scenes }) => {
  // Diorama selalu memakai huruf infografis (bawaan Poppins); gaya lain hanya jika job memilih huruf.
  const font = job.style === "diorama" ? job.font ?? "poppins" : job.font;
  useFont(font);
  return (
    <LocaleCtx.Provider value={job.lang === "en" ? "en-US" : "id-ID"}>
      <FontCtx.Provider value={fontStack(font)}>
        {job.style === "diorama" ? <DioramaVideo job={job} scenes={scenes} /> : <StandardVideo job={job} scenes={scenes} />}
      </FontCtx.Provider>
    </LocaleCtx.Provider>
  );
};

const StandardVideo: React.FC<{ job: JobData; scenes: SceneComponent[] }> = ({ job, scenes }) => {
  const total = job.scenes.reduce((s, sc) => s + sc.durationInFrames, 0);
  return (
    <AbsoluteFill style={{ backgroundColor: "#0c0c10" }}>
      <Music job={job} />
      <Series>
        {job.scenes.map((s, i) => {
          const Scene = scenes[i];
          const words = s.words?.length ? s.words : estimateWords(s.narasi, s.durationInFrames);
          return (
            <Series.Sequence key={i} durationInFrames={s.durationInFrames}>
              <BeatCtx.Provider value={{ bpm: job.bpm ?? 0, start: startOf(job, i) }}>
                <SceneIn first={i === 0}>{Scene ? <Scene durationInFrames={s.durationInFrames} words={words} /> : null}</SceneIn>
              </BeatCtx.Provider>
              {i > 0 && job.sfx ? <Audio src={staticFile("sfx/whoosh.wav")} volume={0.35} /> : null}
              <SceneVoice scene={s} />
              <SceneSfx scene={s} />
              <SceneNumbers scene={s} />
              <Captions words={words} />
            </Series.Sequence>
          );
        })}
      </Series>
      <ProgressBar total={total} />
    </AbsoluteFill>
  );
};
