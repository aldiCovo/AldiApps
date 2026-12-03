import { useEffect, useState } from "react";
import {
  AbsoluteFill,
  Audio,
  Easing,
  Series,
  continueRender,
  delayRender,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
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
          fontFamily: '"Segoe UI", Arial, sans-serif',
          fontWeight: 900,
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

const UI_FONT = '"Poppins", "Segoe UI", Arial, sans-serif';
const UI_ACCENT = "#8fd3ff";

/** Muat Poppins (public/fonts, lisensi OFL) sebelum frame pertama dirender. */
const usePoppins = () => {
  const [handle] = useState(() => delayRender("Memuat font Poppins"));
  useEffect(() => {
    const faces = [400, 500, 600, 700].map((w) => {
      const name = { 400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold" }[w];
      return new FontFace("Poppins", `url(${staticFile(`fonts/Poppins-${name}.ttf`)})`, { weight: String(w) });
    });
    Promise.all(faces.map((f) => f.load().then((ff) => (document.fonts as unknown as { add: (f: FontFace) => void }).add(ff))))
      .catch(() => undefined) // font gagal dimuat: pakai cadangan (Segoe UI/Arial)
      .finally(() => continueRender(handle));
  }, [handle]);
};

const rise = (frame: number, fps: number, delay: number) => {
  const p = spring({ frame: frame - delay, fps, config: { damping: 16, stiffness: 120 } });
  return { opacity: Math.min(1, p * 1.4), transform: `translateY(${(1 - p) * 28}px)` };
};

const StepText: React.FC<{ scene: JobScene; steps: number }> = ({ scene, steps }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const landscape = width > height;
  const k = landscape ? width / 1920 : width / 1080;
  if (!scene.tahap && !scene.ket) return null;
  const label = scene.nomor ? `TAHAP ${String(scene.nomor).padStart(2, "0")} / ${String(steps).padStart(2, "0")}` : null;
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
  usePoppins();
  const steps = job.scenes.filter((s) => s.nomor).length;
  return (
    <AbsoluteFill style={{ backgroundColor: "#0c0c10" }}>
      {job.music ? <Audio src={staticFile(job.music)} volume={0.08} loop /> : null}
      <Series>
        {job.scenes.map((s, i) => {
          const Scene = scenes[i];
          const words = s.words?.length ? s.words : estimateWords(s.narasi, s.durationInFrames);
          return (
            <Series.Sequence key={i} durationInFrames={s.durationInFrames}>
              {Scene ? <Scene durationInFrames={s.durationInFrames} words={words} /> : null}
              {s.audio ? <Audio src={staticFile(s.audio)} /> : null}
            </Series.Sequence>
          );
        })}
      </Series>
      <DioramaFrame job={job} />
      <Series>
        {job.scenes.map((s, i) => (
          <Series.Sequence key={i} durationInFrames={s.durationInFrames}>
            <StepText scene={s} steps={steps} />
          </Series.Sequence>
        ))}
      </Series>
    </AbsoluteFill>
  );
};

export const AutoVideo: React.FC<{ job: JobData; scenes: SceneComponent[] }> = ({ job, scenes }) => {
  if (job.style === "diorama") return <DioramaVideo job={job} scenes={scenes} />;
  const total = job.scenes.reduce((s, sc) => s + sc.durationInFrames, 0);
  return (
    <AbsoluteFill style={{ backgroundColor: "#0c0c10" }}>
      {job.music ? <Audio src={staticFile(job.music)} volume={0.08} loop /> : null}
      <Series>
        {job.scenes.map((s, i) => {
          const Scene = scenes[i];
          const words = s.words?.length ? s.words : estimateWords(s.narasi, s.durationInFrames);
          return (
            <Series.Sequence key={i} durationInFrames={s.durationInFrames}>
              <SceneIn first={i === 0}>{Scene ? <Scene durationInFrames={s.durationInFrames} words={words} /> : null}</SceneIn>
              {i > 0 && job.sfx ? <Audio src={staticFile("sfx/whoosh.wav")} volume={0.35} /> : null}
              {s.audio ? <Audio src={staticFile(s.audio)} /> : null}
              <Captions words={words} />
            </Series.Sequence>
          );
        })}
      </Series>
      <ProgressBar total={total} />
    </AbsoluteFill>
  );
};
