// Kit motion design untuk video explainer vertikal (gaya kinetik: shot cepat, teks besar, kartu UI).
// Dipakai oleh kode yang ditulis Claude di src/generated/Scenes.tsx.
// Semua komponen memakai useCurrentFrame() lokal, jadi `delay` dihitung dari awal shot/Sequence tempat ia berada.
import React, { createContext, useContext } from "react";
import {
  AbsoluteFill,
  Audio,
  Easing,
  Sequence,
  interpolate,
  random,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { SceneWord } from "./types";

export const W = 1080;
export const H = 1920;
export const FONT = '"Segoe UI", Arial, sans-serif';
export const MONO = '"Cascadia Mono", Consolas, monospace';
export const CLAMP = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/* ============================== Tema ============================== */

export type ThemeName = "dark" | "cream" | "accent" | "night";
export type Theme = {
  bg: string;
  bg2: string;
  fg: string;
  muted: string;
  card: string;
  cardBorder: string;
  accent: string;
  accent2: string;
  grid: string;
  glow: string;
  shadow: string;
  vignette: number;
};

export const THEMES: Record<ThemeName, Theme> = {
  dark: {
    bg: "#0c0c10", bg2: "#17161d", fg: "#ffffff", muted: "#8d8b99", card: "#1c1b23",
    cardBorder: "rgba(255,255,255,0.09)", accent: "#ff5a36", accent2: "#ffc53d",
    grid: "rgba(255,255,255,0.045)", glow: "rgba(255,90,54,0.22)", shadow: "0 30px 80px rgba(0,0,0,0.55)", vignette: 0.35,
  },
  cream: {
    bg: "#f3f0ea", bg2: "#e9e4da", fg: "#141414", muted: "#7a756c", card: "#ffffff",
    cardBorder: "rgba(0,0,0,0.07)", accent: "#ff5a36", accent2: "#2f6bff",
    grid: "rgba(0,0,0,0.055)", glow: "rgba(255,90,54,0.13)", shadow: "0 24px 60px rgba(60,40,20,0.16)", vignette: 0.06,
  },
  accent: {
    bg: "#ff5a36", bg2: "#ff8d4d", fg: "#ffffff", muted: "rgba(255,255,255,0.78)", card: "rgba(255,255,255,0.16)",
    cardBorder: "rgba(255,255,255,0.32)", accent: "#1a1a1a", accent2: "#ffe08a",
    grid: "rgba(255,255,255,0.09)", glow: "rgba(255,235,190,0.4)", shadow: "0 30px 70px rgba(120,20,0,0.35)", vignette: 0.15,
  },
  night: {
    bg: "#071022", bg2: "#10224a", fg: "#ffffff", muted: "#8ea3cc", card: "#13244d",
    cardBorder: "rgba(120,170,255,0.2)", accent: "#3fd0ff", accent2: "#ffd23f",
    grid: "rgba(120,170,255,0.06)", glow: "rgba(63,208,255,0.22)", shadow: "0 30px 80px rgba(0,0,0,0.5)", vignette: 0.35,
  },
};

const ThemeCtx = createContext<Theme>(THEMES.dark);
/** Warna tema dari Stage/Shots terdekat. */
export const useTheme = (): Theme => useContext(ThemeCtx);

/* ============================== Hook waktu ============================== */

/** Spring 0→1 yang mulai pada `delay` frame. */
export const useEnter = (delay = 0, config: { damping?: number; stiffness?: number; mass?: number } = {}): number => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - delay, fps, config: { damping: 14, stiffness: 160, ...config } });
};

/** Progres linear (ber-easing) 0→1 dari `delay` selama `duration` frame. */
export const useProgress = (delay = 0, duration = 30, easing: (t: number) => number = Easing.out(Easing.cubic)): number => {
  const frame = useCurrentFrame();
  return interpolate(frame, [delay, delay + Math.max(1, duration)], [0, 1], { ...CLAMP, easing });
};

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Frame saat `word` mulai diucapkan (kemunculan ke-`nth`). Jika tidak ditemukan, kembalikan `fallback`. */
export const wordAt = (words: SceneWord[], word: string, fallback: number, nth = 1): number => {
  const target = norm(word);
  let seen = 0;
  for (const w of words) {
    const n = norm(w.t);
    if (n === target || (target.length >= 4 && n.startsWith(target))) {
      seen++;
      if (seen === nth) return w.s;
    }
  }
  return fallback;
};

/* ============================== Panggung & Shot ============================== */

/** Latar penuh bertema: gradien, grid bergerak, cahaya melayang, vignette, dan dorongan kamera pelan. */
export const Stage: React.FC<{
  theme?: ThemeName;
  seed?: string;
  grid?: boolean;
  drift?: boolean;
  children?: React.ReactNode;
}> = ({ theme = "dark", seed = "stage", grid = true, drift = true, children }) => {
  const t = THEMES[theme];
  const f = useCurrentFrame();
  const r = random(seed);
  const gx = 50 + Math.sin(f / 55 + r * 6) * 28;
  const gy = 38 + Math.cos(f / 70 + r * 4) * 16;
  const zoom = drift ? interpolate(f, [0, 240], [1, 1.05], CLAMP) : 1;
  return (
    <ThemeCtx.Provider value={t}>
      <AbsoluteFill
        style={{ background: `linear-gradient(170deg, ${t.bg} 0%, ${t.bg2} 100%)`, fontFamily: FONT, color: t.fg, overflow: "hidden" }}
      >
        {grid ? (
          <AbsoluteFill
            style={{
              backgroundImage: `linear-gradient(${t.grid} 2px, transparent 2px), linear-gradient(90deg, ${t.grid} 2px, transparent 2px)`,
              backgroundSize: "90px 90px",
              backgroundPosition: `${-f * 0.35}px ${-f * 0.55}px`,
            }}
          />
        ) : null}
        <AbsoluteFill style={{ background: `radial-gradient(circle at ${gx}% ${gy}%, ${t.glow} 0%, rgba(0,0,0,0) 55%)` }} />
        <AbsoluteFill style={{ transform: `scale(${zoom})` }}>{children}</AbsoluteFill>
        <AbsoluteFill
          style={{ background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 55%, rgba(0,0,0,${t.vignette}) 100%)` }}
        />
      </AbsoluteFill>
    </ThemeCtx.Provider>
  );
};

/** Efek masuk tiap shot: punch zoom + blur + geser. */
const ShotIn: React.FC<{ index: number; children?: React.ReactNode }> = ({ index, children }) => {
  const f = useCurrentFrame();
  if (index === 0) return <AbsoluteFill>{children}</AbsoluteFill>;
  const p = interpolate(f, [0, 8], [0, 1], { ...CLAMP, easing: Easing.out(Easing.cubic) });
  const dir = index % 2 === 0 ? 1 : -1;
  const flash = interpolate(f, [0, 5], [0.28, 0], CLAMP);
  return (
    <AbsoluteFill>
      <AbsoluteFill
        style={{
          transform: `translateX(${(1 - p) * 140 * dir}px) scale(${1.12 - 0.12 * p})`,
          filter: p < 1 ? `blur(${(1 - p) * 14}px)` : undefined,
        }}
      >
        {children}
      </AbsoluteFill>
      <AbsoluteFill style={{ background: "#ffffff", opacity: flash }} />
    </AbsoluteFill>
  );
};

export type Shot = { theme?: ThemeName; grid?: boolean; content: React.ReactNode };

/**
 * Pecah satu scene menjadi beberapa shot cepat (idealnya 1,5–3 detik per shot).
 * `cuts` = frame awal shot ke-2, ke-3, dst (panjang shots.length - 1), mis. dari wordAt(...).
 * Tanpa `cuts`, durasi dibagi rata. Tema default bergantian dark / cream.
 */
export const Shots: React.FC<{ durationInFrames: number; shots: Shot[]; cuts?: number[]; sfx?: boolean }> = ({
  durationInFrames,
  shots,
  cuts,
  sfx = true,
}) => {
  const n = Math.max(1, shots.length);
  let starts: number[] = Array.from({ length: n }, (_, i) => Math.round((i * durationInFrames) / n));
  if (cuts && cuts.length === n - 1) {
    starts = [0, ...cuts.map((c) => Math.round(c))];
    for (let i = 1; i < n; i++) {
      const minStart = starts[i - 1] + 12;
      const maxStart = durationInFrames - (n - i) * 12;
      starts[i] = Math.min(Math.max(starts[i], minStart), maxStart);
    }
  }
  return (
    <AbsoluteFill>
      {shots.map((s, i) => {
        const from = starts[i];
        const to = i < n - 1 ? starts[i + 1] : durationInFrames;
        return (
          <Sequence key={i} from={from} durationInFrames={Math.max(1, to - from)}>
            <ShotIn index={i}>
              <Stage theme={s.theme ?? (i % 2 === 0 ? "dark" : "cream")} seed={`shot-${i}`} grid={s.grid}>
                {s.content}
              </Stage>
            </ShotIn>
            {sfx && i > 0 ? <Audio src={staticFile("sfx/whoosh.wav")} volume={0.3} /> : null}
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};

/** Efek suara pendek pada frame `at`. name: "pop" | "whoosh" | "tick". */
export const Sfx: React.FC<{ name: "pop" | "whoosh" | "tick"; at?: number; volume?: number }> = ({ name, at = 0, volume = 0.4 }) => (
  <Sequence from={Math.max(0, Math.round(at))} durationInFrames={20} layout="none">
    <Audio src={staticFile(`sfx/${name}.wav`)} volume={volume} />
  </Sequence>
);

/* ============================== Tata letak ============================== */

/** Ukuran kanvas video saat ini. */
export const useSize = (): { w: number; h: number } => {
  const { width, height } = useVideoConfig();
  return { w: width, h: height };
};

/** Area konten aman (di atas zona subtitle), isi ditumpuk vertikal di tengah. Menyesuaikan 9:16 atau 16:9. */
export const Safe: React.FC<{ children?: React.ReactNode; gap?: number; align?: "center" | "flex-start"; style?: React.CSSProperties }> = ({
  children,
  gap = 48,
  align = "center",
  style,
}) => {
  const { w, h } = useSize();
  const landscape = w > h;
  const top = landscape ? 70 : 180;
  const bottom = landscape ? h - 230 : h - 420;
  return (
    <div
      style={{
        position: "absolute",
        left: landscape ? 120 : 60,
        right: landscape ? 120 : 60,
        top,
        height: bottom - top,
        display: "flex",
        flexDirection: "column",
        alignItems: align,
        justifyContent: "center",
        gap,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

/** Taruh anak dengan titik tengahnya di (x, y). */
export const At: React.FC<{ x: number; y: number; children?: React.ReactNode; style?: React.CSSProperties }> = ({ x, y, children, style }) => (
  <div style={{ position: "absolute", left: x, top: y, transform: "translate(-50%, -50%)", ...style }}>{children}</div>
);

export type Dir = "up" | "down" | "left" | "right" | "scale" | "none";

/** Entrance pegas generik. */
export const Pop: React.FC<{
  delay?: number;
  from?: Dir;
  distance?: number;
  float?: boolean;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({ delay = 0, from = "up", distance = 80, float = false, style, children }) => {
  const f = useCurrentFrame();
  const e = useEnter(delay, { damping: 13, stiffness: 170 });
  const k = 1 - e;
  let tr = "";
  if (from === "up") tr = `translateY(${k * distance}px)`;
  if (from === "down") tr = `translateY(${-k * distance}px)`;
  if (from === "left") tr = `translateX(${-k * distance * 1.5}px)`;
  if (from === "right") tr = `translateX(${k * distance * 1.5}px)`;
  const scale = from === "scale" ? 0.4 + 0.6 * e : 0.92 + 0.08 * e;
  const bob = float ? Math.sin((f - delay) / 18) * 8 : 0;
  return (
    <div
      style={{
        opacity: from === "none" ? 1 : Math.min(1, e * 1.6),
        transform: `${tr} translateY(${bob}px) scale(${scale})`,
        filter: k > 0.02 ? `blur(${k * 8}px)` : undefined,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

/* ============================== Tipografi ============================== */

/**
 * Teks kinetik: kata muncul satu per satu. Kata di dalam *bintang* diberi warna aksen. "\n" = baris baru.
 * Contoh: <Kinetic text={"BUANG WAKTU\nLEBIH DARI *DUA JAM*"} size={120} />
 */
export const Kinetic: React.FC<{
  text: string;
  delay?: number;
  stagger?: number;
  size?: number;
  weight?: number;
  color?: string;
  accent?: string;
  align?: "center" | "left";
  maxWidth?: number;
  lineHeight?: number;
  uppercase?: boolean;
  style?: React.CSSProperties;
}> = ({ text, delay = 0, stagger = 4, size = 110, weight = 900, color, accent, align = "center", maxWidth = 960, lineHeight = 1.04, uppercase = false, style }) => {
  const t = useTheme();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const lines = text.split("\n");
  let idx = 0;
  let inAccent = false;
  return (
    <div
      style={{
        fontFamily: FONT,
        fontWeight: weight,
        fontSize: size,
        lineHeight,
        letterSpacing: "-0.02em",
        textAlign: align,
        maxWidth,
        color: color ?? t.fg,
        textTransform: uppercase ? "uppercase" : undefined,
        ...style,
      }}
    >
      {lines.map((line, li) => (
        <div key={li}>
          {line
            .split(/\s+/)
            .filter(Boolean)
            .map((raw, wi) => {
              const starts = raw.startsWith("*");
              const ends = raw.endsWith("*") && raw.length > 1;
              if (starts) inAccent = true;
              const isAccent = inAccent;
              if (ends) inAccent = false;
              const word = raw.replace(/\*/g, "");
              const i = idx++;
              const e = spring({ frame: frame - delay - i * stagger, fps, config: { damping: 13, stiffness: 190 } });
              const k = 1 - e;
              return (
                <span
                  key={wi}
                  style={{
                    display: "inline-block",
                    marginRight: "0.25em",
                    color: isAccent ? accent ?? t.accent : undefined,
                    opacity: Math.min(1, e * 1.7),
                    transform: `translateY(${k * 0.5 * size}px) scale(${0.75 + 0.25 * e})`,
                    filter: k > 0.02 ? `blur(${k * 10}px)` : undefined,
                  }}
                >
                  {word}
                </span>
              );
            })}
        </div>
      ))}
    </div>
  );
};

/** Teks dengan stabilo yang tersapu di belakangnya. */
export const Marker: React.FC<{ text: string; delay?: number; duration?: number; size?: number; color?: string; textColor?: string }> = ({
  text,
  delay = 0,
  duration = 12,
  size = 90,
  color,
  textColor,
}) => {
  const t = useTheme();
  const p = useProgress(delay, duration);
  return (
    <span style={{ position: "relative", display: "inline-block", fontWeight: 900, fontSize: size, padding: "0 0.18em", color: textColor ?? t.fg }}>
      <span
        style={{
          position: "absolute",
          left: 0,
          bottom: "0.08em",
          height: "0.5em",
          width: `${p * 100}%`,
          background: color ?? t.accent,
          borderRadius: 8,
          opacity: 0.9,
        }}
      />
      <span style={{ position: "relative" }}>{text}</span>
    </span>
  );
};

/** Ketukan musik: tempo lagu + frame awal scene ini di video (diisi AutoVideo). bpm 0 = tanpa musik. */
export const BeatCtx = createContext<{ bpm: number; start: number }>({ bpm: 0, start: 0 });

/**
 * Ketukan musik latar di frame ini. pulse = 1 tepat di ketukan lalu meluruh cepat (0 bila tanpa musik);
 * downbeat = sama tetapi hanya ketukan pertama tiap birama (lebih jarang, lebih kuat).
 * snap(f) = frame lokal ketukan pertama >= f (untuk memulai animasi tepat di ketukan; tanpa musik = f).
 */
export const useBeat = () => {
  const { bpm, start } = useContext(BeatCtx);
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (!bpm) return { bpm: 0, beat: -1, bar: -1, pulse: 0, downbeat: 0, snap: (f: number) => f };
  const per = (fps * 60) / bpm;
  const g = start + frame;
  const beat = Math.floor(g / per);
  const ph = (g - beat * per) / per;
  const pulse = Math.exp(-ph * 7);
  return {
    bpm,
    beat,
    bar: Math.floor(beat / 4),
    pulse,
    downbeat: beat % 4 === 0 ? pulse : 0,
    snap: (f: number) => Math.round(Math.ceil((start + f - 0.5) / per) * per) - start,
  };
};

/** Membesar halus mengikuti ketukan musik (amount 0.03 = 3%). on="bar" hanya di ketukan pertama birama. */
export const BeatPulse: React.FC<{ amount?: number; on?: "beat" | "bar"; children: React.ReactNode; style?: React.CSSProperties }> = ({
  amount = 0.03,
  on = "beat",
  children,
  style,
}) => {
  const b = useBeat();
  const p = on === "bar" ? b.downbeat : b.pulse;
  return <div style={{ display: "inline-block", transform: `scale(${1 + amount * p})`, ...style }}>{children}</div>;
};

/** Locale angka video ("id-ID" = 2.749, "en-US" = 2,749); diisi AutoVideo dari bahasa job. */
export const LocaleCtx = createContext<string>("id-ID");

/** Angka berjalan, format sesuai bahasa video (Indonesia 2.749, English 2,749). */
export const Counter: React.FC<{
  to: number;
  from?: number;
  delay?: number;
  duration?: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  size?: number;
  color?: string;
  mono?: boolean;
  style?: React.CSSProperties;
}> = ({ to, from = 0, delay = 0, duration = 40, decimals = 0, prefix = "", suffix = "", size = 200, color, mono = false, style }) => {
  const t = useTheme();
  const p = useProgress(delay, duration);
  const v = from + (to - from) * p;
  const locale = useContext(LocaleCtx);
  const txt = v.toLocaleString(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return (
    <span
      style={{
        fontFamily: mono ? MONO : FONT,
        fontWeight: 900,
        fontSize: size,
        lineHeight: 1,
        letterSpacing: "-0.03em",
        fontVariantNumeric: "tabular-nums",
        color: color ?? t.fg,
        ...style,
      }}
    >
      {prefix}
      {txt}
      {suffix}
    </span>
  );
};

/* ============================== Komponen UI ============================== */

/** Kartu bertema dengan entrance pegas. Beri x & y untuk menaruh titik tengahnya di posisi absolut. */
export const Card: React.FC<{
  children?: React.ReactNode;
  delay?: number;
  from?: Dir;
  x?: number;
  y?: number;
  w?: number | string;
  h?: number | string;
  pad?: number;
  radius?: number;
  tilt?: number;
  float?: boolean;
  bg?: string;
  style?: React.CSSProperties;
}> = ({ children, delay = 0, from = "up", x, y, w, h, pad = 44, radius = 40, tilt = 0, float = false, bg, style }) => {
  const t = useTheme();
  const inner = (
    <Pop delay={delay} from={from} float={float}>
      <div
        style={{
          width: w,
          height: h,
          padding: pad,
          borderRadius: radius,
          background: bg ?? t.card,
          border: `2px solid ${t.cardBorder}`,
          boxShadow: t.shadow,
          transform: tilt ? `rotate(${tilt}deg)` : undefined,
          boxSizing: "border-box",
          ...style,
        }}
      >
        {children}
      </div>
    </Pop>
  );
  return x !== undefined && y !== undefined ? <At x={x} y={y}>{inner}</At> : inner;
};

/** Jendela aplikasi (tiga titik + judul mono), cocok untuk tampilan chat/terminal/aplikasi. */
export const Window: React.FC<{ title?: string; children?: React.ReactNode; delay?: number; w?: number; from?: Dir; dark?: boolean }> = ({
  title = "",
  children,
  delay = 0,
  w = 920,
  from = "up",
  dark = true,
}) => (
  <Pop delay={delay} from={from}>
    <div
      style={{
        width: w,
        borderRadius: 32,
        overflow: "hidden",
        background: dark ? "#16151b" : "#ffffff",
        color: dark ? "#ececf1" : "#141414",
        border: `2px solid ${dark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.08)"}`,
        boxShadow: "0 40px 90px rgba(0,0,0,0.45)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          padding: "22px 28px",
          borderBottom: `2px solid ${dark ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.06)"}`,
          fontFamily: MONO,
          fontSize: 30,
          opacity: 0.85,
        }}
      >
        {["#ff5f57", "#febc2e", "#28c840"].map((c) => (
          <span key={c} style={{ width: 20, height: 20, borderRadius: 10, background: c, display: "inline-block" }} />
        ))}
        <span style={{ marginLeft: 16 }}>{title}</span>
      </div>
      <div style={{ padding: 40, fontSize: 40, lineHeight: 1.35 }}>{children}</div>
    </div>
  </Pop>
);

/** Label pil kecil, opsional dengan ikon. tone: soft (transparan), solid (warna teks), accent. */
export const Chip: React.FC<{ text: string; icon?: IconName; delay?: number; tone?: "soft" | "solid" | "accent"; size?: number }> = ({
  text,
  icon,
  delay = 0,
  tone = "soft",
  size = 40,
}) => {
  const t = useTheme();
  const bg = tone === "accent" ? t.accent : tone === "solid" ? t.fg : t.card;
  const fg = tone === "accent" ? "#ffffff" : tone === "solid" ? t.bg : t.fg;
  return (
    <Pop delay={delay} from="scale">
      <div
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: size * 0.35,
          padding: `${size * 0.32}px ${size * 0.7}px`,
          borderRadius: 999,
          background: bg,
          color: fg,
          border: `2px solid ${t.cardBorder}`,
          fontWeight: 800,
          fontSize: size,
          whiteSpace: "nowrap",
          boxShadow: t.shadow,
        }}
      >
        {icon ? <Icon name={icon} size={size * 1.05} color={fg} /> : null}
        {text}
      </div>
    </Pop>
  );
};

/** Progress bar yang terisi sampai `value` (0..1). */
export const Bar: React.FC<{
  value: number;
  delay?: number;
  duration?: number;
  width?: number;
  height?: number;
  color?: string;
  label?: string;
  showPercent?: boolean;
}> = ({ value, delay = 0, duration = 40, width = 900, height = 34, color, label, showPercent = false }) => {
  const t = useTheme();
  const p = useProgress(delay, duration);
  const v = Math.max(0, Math.min(1, value)) * p;
  return (
    <div style={{ width }}>
      {label || showPercent ? (
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 36, fontWeight: 700, color: t.muted, marginBottom: 14 }}>
          <span>{label ?? ""}</span>
          {showPercent ? <span style={{ fontFamily: MONO, color: t.fg }}>{Math.round(v * 100)}%</span> : null}
        </div>
      ) : null}
      <div style={{ width, height, borderRadius: height, background: t.grid.replace(/[\d.]+\)$/, "0.14)"), overflow: "hidden" }}>
        <div style={{ width: `${v * 100}%`, height: "100%", borderRadius: height, background: color ?? t.accent }} />
      </div>
    </div>
  );
};

/** Kartu statistik: ikon berwarna di atas, nilai besar, label kecil (seperti kartu spesifikasi). */
export const StatCard: React.FC<{
  value: React.ReactNode;
  label: string;
  icon?: IconName;
  iconBg?: string;
  delay?: number;
  w?: number;
  h?: number;
}> = ({ value, label, icon, iconBg, delay = 0, w = 300, h = 380 }) => {
  const t = useTheme();
  return (
    <Card delay={delay} w={w} h={h} pad={32} style={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
      {icon ? <IconBadge name={icon} bg={iconBg ?? t.accent} size={100} /> : <div />}
      <div>
        <div style={{ fontWeight: 900, fontSize: 64, lineHeight: 1.02, letterSpacing: "-0.02em" }}>{value}</div>
        <div style={{ fontFamily: MONO, fontSize: 28, color: t.muted, marginTop: 8 }}>{label}</div>
      </div>
    </Card>
  );
};

/** Mengayun pelan naik-turun. */
export const Float: React.FC<{ children?: React.ReactNode; amp?: number; speed?: number; seed?: string }> = ({ children, amp = 10, speed = 1, seed = "f" }) => {
  const f = useCurrentFrame();
  const ph = random(seed) * Math.PI * 2;
  return <div style={{ transform: `translateY(${Math.sin(f / (20 / speed) + ph) * amp}px)` }}>{children}</div>;
};

/** Path SVG yang tergambar bertahap. Pakai di dalam <svg>. */
export const Draw: React.FC<{
  d: string;
  delay?: number;
  duration?: number;
  stroke?: string;
  width?: number;
  fill?: string;
  dash?: boolean;
}> = ({ d, delay = 0, duration = 25, stroke, width = 8, fill = "none", dash = false }) => {
  const t = useTheme();
  const p = useProgress(delay, duration, Easing.inOut(Easing.cubic));
  return (
    <path
      d={d}
      pathLength={1}
      fill={fill}
      stroke={stroke ?? t.accent}
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={dash ? "0.02 0.02" : "1 1"}
      strokeDashoffset={dash ? 0 : 1 - p}
      opacity={dash ? p : 1}
    />
  );
};

/* ============================== Ikon ============================== */

type IconDef = { d?: string[]; c?: [number, number, number][]; r?: [number, number, number, number, number][]; solid?: boolean };
const ICONS = {
  check: { d: ["M5 12.5l4.5 4.5L19 7.5"] },
  bell: { d: ["M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z", "M10 20.5a2 2 0 0 0 4 0"] },
  x: { d: ["M6 6l12 12", "M18 6L6 18"] },
  clock: { c: [[12, 12, 9]], d: ["M12 7v5l3.5 2"] },
  bolt: { d: ["M13 2L4 14h7l-1 8 9-12h-7l1-8z"] },
  fire: { d: ["M12 22c4 0 7-3 7-7 0-4.5-3-6.5-4.5-10.5C12.5 6.5 11.5 8.5 11.5 10.5 10.5 9.5 9.5 8.5 9.5 6.5 6.5 8.5 5 11.5 5 15c0 4 3 7 7 7z"] },
  snow: { d: ["M12 2v20", "M3.5 7l17 10", "M20.5 7l-17 10", "M9 4l3 2 3-2", "M9 20l3-2 3 2"] },
  arrowRight: { d: ["M4 12h16", "M14 6l6 6-6 6"] },
  arrowUp: { d: ["M12 20V4", "M6 10l6-6 6 6"] },
  arrowDown: { d: ["M12 4v16", "M6 14l6 6 6-6"] },
  lock: { r: [[5, 11, 14, 10, 2]], d: ["M8 11V8a4 4 0 018 0v3"] },
  bulb: { d: ["M9 18h6", "M10 21h4", "M12 3a6 6 0 00-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0012 3z"] },
  laptop: { r: [[4, 5, 16, 11, 2]], d: ["M2 19h20"] },
  phone: { r: [[7, 2, 10, 20, 2]], d: ["M11 18h2"] },
  heart: { d: ["M12 20.5s-8-4.8-8-10.5a4.5 4.5 0 018-2.8 4.5 4.5 0 018 2.8c0 5.7-8 10.5-8 10.5z"] },
  star: { d: ["M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"] },
  warning: { d: ["M12 3l10 18H2L12 3z", "M12 10v4.5", "M12 17.5v.01"] },
  question: { c: [[12, 12, 9]], d: ["M9.5 9.2a2.6 2.6 0 015 .6c0 1.7-2.5 2-2.5 3.7", "M12 16.8v.01"] },
  play: { d: ["M7 4l13 8-13 8z"] },
  eye: { d: ["M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"], c: [[12, 12, 3]] },
  drop: { d: ["M12 3s7 7 7 12a7 7 0 01-14 0c0-5 7-12 7-12z"] },
  sun: { c: [[12, 12, 4]], d: ["M12 2v2", "M12 20v2", "M2 12h2", "M20 12h2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4"] },
  chart: { d: ["M4 20V11", "M10 20V5", "M16 20v-7", "M22 20H2"] },
  users: { c: [[9, 8, 3.5]], d: ["M2 20c0-3.5 3-6 7-6s7 2.5 7 6", "M16 4.5a3.5 3.5 0 010 7", "M18 14c2.5.5 4 2.5 4 6"] },
  money: { r: [[2, 6, 20, 12, 2]], c: [[12, 12, 3]] },
  plus: { d: ["M12 5v14", "M5 12h14"] },
  minus: { d: ["M5 12h14"] },
  search: { c: [[11, 11, 7]], d: ["M16.5 16.5L21 21"] },
  gear: { c: [[12, 12, 3.2]], d: ["M12 2v3", "M12 19v3", "M2 12h3", "M19 12h3", "M4.9 4.9l2.1 2.1", "M17 17l2.1 2.1", "M4.9 19.1L7 17", "M17 7l2.1-2.1"] },
  globe: { c: [[12, 12, 9]], d: ["M3 12h18", "M12 3c3 3.5 3 14.5 0 18", "M12 3c-3 3.5-3 14.5 0 18"] },
  rocket: { d: ["M12 2c4 3 5 8 4 13H8C7 10 8 5 12 2z", "M8 15l-3 4h4", "M16 15l3 4h-4"], c: [[12, 9, 1.8]] },
  sparkle: { d: ["M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z"] },
} satisfies Record<string, IconDef>;
export type IconName = keyof typeof ICONS;

/** Ikon garis sederhana (viewBox 24). */
export const Icon: React.FC<{ name: IconName; size?: number; color?: string; stroke?: number }> = ({ name, size = 64, color, stroke = 2.2 }) => {
  const t = useTheme();
  const def: IconDef = ICONS[name];
  const c = color ?? t.fg;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" style={{ display: "block" }}>
      {def.r?.map(([x, y, w, h, rx], i) => <rect key={`r${i}`} x={x} y={y} width={w} height={h} rx={rx} />)}
      {def.c?.map(([cx, cy, r], i) => <circle key={`c${i}`} cx={cx} cy={cy} r={r} />)}
      {def.d?.map((d, i) => <path key={`d${i}`} d={d} />)}
    </svg>
  );
};

/** Ikon putih di kotak membulat berwarna. */
export const IconBadge: React.FC<{ name: IconName; size?: number; bg?: string; color?: string; delay?: number }> = ({
  name,
  size = 140,
  bg,
  color = "#ffffff",
  delay,
}) => {
  const t = useTheme();
  const box = (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.28,
        background: bg ?? t.accent,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        boxShadow: "0 16px 40px rgba(0,0,0,0.25)",
      }}
    >
      <Icon name={name} size={size * 0.56} color={color} stroke={2.4} />
    </div>
  );
  return delay === undefined ? box : <Pop delay={delay} from="scale">{box}</Pop>;
};

/* ============================== Resep shot sinematik ==============================
 * Diadaptasi dari kartu resep "video-shotcraft" (github.com/Vincentwei1021/video-shotcraft, Apache-2.0):
 * crash-zoom-punch, rhythm-interrupt (jump cut), blur-slide, pill-slot-cycle, card-flip-reveal, timeline-travel,
 * gauge needle-sweep, light-play sheen, before-after-slider, flying-words, list-stack-press.
 * Ditulis ulang untuk kit ini (tema, kanvas 9:16/16:9, frame relatif shot).
 */

const ease = (f: number, a: number, b: number, from: number, to: number, e: (t: number) => number = Easing.out(Easing.cubic)) =>
  interpolate(f, [a, Math.max(a + 1, b)], [from, to], { ...CLAMP, easing: e });

/** Pecah teks bergaya Kinetic ("*aksen*", "\n") jadi baris kata. */
const parseWords = (text: string): { w: string; accent: boolean }[][] => {
  let inAccent = false;
  return text.split("\n").map((line) =>
    line.split(/\s+/).filter(Boolean).map((raw) => {
      if (raw.startsWith("*")) inAccent = true;
      const accent = inAccent;
      if (raw.endsWith("*") && raw.length > 1) inAccent = false;
      return { w: raw.replace(/\*/g, ""), accent };
    }),
  );
};

/**
 * Crash zoom: diam/pelan lalu menghentak mendekat ke titik (originX, originY dalam %) pada frame `at` (6 frame).
 * mode "bounce" = lewat sedikit lalu memantul; "slam" = berhenti keras + layar bergetar + kilat putih.
 */
export const CrashZoom: React.FC<{
  at: number;
  to?: number;
  originX?: number;
  originY?: number;
  mode?: "bounce" | "slam";
  children?: React.ReactNode;
}> = ({ at, to = 1.6, originX = 50, originY = 45, mode = "bounce", children }) => {
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pre = ease(f, 0, at, 1, 1.03, Easing.linear);
  const push = ease(f, at, at + 6, 0, 1, Easing.in(Easing.quad));
  let s = pre + (to - pre) * push;
  let dx = 0;
  let dy = 0;
  if (f >= at + 6) {
    if (mode === "bounce") {
      const sp = spring({ frame: f - at - 6, fps, config: { damping: 9, stiffness: 220 } });
      s = to * (1.08 - 0.08 * sp);
    } else {
      const k = Math.max(0, 1 - (f - at - 6) / 10);
      dx = Math.sin((f - at) * 2.7) * 22 * k;
      dy = Math.cos((f - at) * 3.3) * 16 * k;
      s = to;
    }
  }
  const blur = f >= at && f < at + 7 ? 6 * Math.sin(push * Math.PI) : 0;
  const flash = mode === "slam" ? ease(f, at + 6, at + 10, 0.55, 0) * (f >= at + 6 ? 1 : 0) : 0;
  const lines = f >= at ? ease(f, at, at + 3, 0, 0.55) * ease(f, at + 6, at + 14, 1, 0) : 0; // garis kecepatan
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          transform: `translate(${dx}px, ${dy}px) scale(${s})`,
          transformOrigin: `${originX}% ${originY}%`,
          filter: blur > 0.3 ? `blur(${blur}px)` : undefined,
        }}
      >
        {children}
      </AbsoluteFill>
      {lines > 0.01 ? (
        <AbsoluteFill
          style={{
            opacity: lines,
            background: `repeating-conic-gradient(from 0deg at ${originX}% ${originY}%, rgba(255,255,255,0.9) 0deg 0.6deg, rgba(255,255,255,0) 0.6deg 7deg)`,
            WebkitMaskImage: `radial-gradient(circle at ${originX}% ${originY}%, transparent 28%, black 70%)`,
            maskImage: `radial-gradient(circle at ${originX}% ${originY}%, transparent 28%, black 70%)`,
          }}
        />
      ) : null}
      {flash > 0 ? <AbsoluteFill style={{ background: "#ffffff", opacity: flash }} /> : null}
    </AbsoluteFill>
  );
};

/** Jump cut: komposisi yang sama melompat makin dekat (tanpa transisi) di setiap frame `at[i]` ke skala `scales[i]`. */
export const JumpCut: React.FC<{ at: number[]; scales?: number[]; originX?: number; originY?: number; children?: React.ReactNode }> = ({
  at,
  scales = [1.2, 1.45, 1.75],
  originX = 50,
  originY = 45,
  children,
}) => {
  const f = useCurrentFrame();
  let i = -1;
  at.forEach((a, k) => {
    if (f >= a) i = k;
  });
  const base = i < 0 ? 1 : scales[Math.min(i, scales.length - 1)];
  const since = i < 0 ? f : f - at[i];
  const s = base * (1 + Math.min(since, 40) * 0.0012);
  const flash = i >= 0 ? ease(f, at[i], at[i] + 3, 0.18, 0) : 0;
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <AbsoluteFill style={{ transform: `scale(${s})`, transformOrigin: `${originX}% ${originY}%` }}>{children}</AbsoluteFill>
      {flash > 0 ? <AbsoluteFill style={{ background: "#ffffff", opacity: flash }} /> : null}
    </AbsoluteFill>
  );
};

/** Judul sinematik: tiap kata naik halus dari blur (y + blur + opacity satu kurva), lebih elegan dari Kinetic. Mendukung *aksen* & "\n". */
export const BlurSlide: React.FC<{
  text: string;
  delay?: number;
  stagger?: number;
  size?: number;
  weight?: number;
  color?: string;
  align?: "center" | "left";
  maxWidth?: number;
  uppercase?: boolean;
  italicAccent?: boolean;
}> = ({ text, delay = 0, stagger = 4, size = 110, weight = 800, color, align = "center", maxWidth = 960, uppercase = false, italicAccent = false }) => {
  const t = useTheme();
  const f = useCurrentFrame();
  let idx = 0;
  return (
    <div style={{ fontFamily: FONT, fontWeight: weight, fontSize: size, lineHeight: 1.06, letterSpacing: "-0.02em", textAlign: align, maxWidth, color: color ?? t.fg, textTransform: uppercase ? "uppercase" : undefined }}>
      {parseWords(text).map((line, li) => (
        <div key={li}>
          {line.map((wd, wi) => {
            const i = idx++;
            const p = ease(f, delay + i * stagger, delay + i * stagger + 18, 0, 1, Easing.out(Easing.poly(4)));
            return (
              <span
                key={wi}
                style={{
                  display: "inline-block",
                  marginRight: "0.25em",
                  color: wd.accent ? t.accent : undefined,
                  fontStyle: wd.accent && italicAccent ? "italic" : undefined,
                  opacity: p,
                  transform: `translateY(${(1 - p) * 0.38}em)`,
                  filter: p < 0.98 ? `blur(${(1 - p) * 18}px)` : undefined,
                }}
              >
                {wd.w}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
};

/** Kalimat dengan slot kata yang berganti seperti mesin slot: prefix tetap, kata di pil berganti tiap `every` frame, kata terakhir menetap. */
export const SlotCycle: React.FC<{ prefix?: string; suffix?: string; items: string[]; delay?: number; every?: number; size?: number; stacked?: boolean }> = ({
  prefix = "",
  suffix = "",
  items,
  delay = 0,
  every = 20,
  size = 90,
  stacked = true,
}) => {
  const t = useTheme();
  const f = useCurrentFrame() - delay;
  const n = Math.max(1, items.length);
  const idx = Math.max(0, Math.min(n - 1, Math.floor(f / every)));
  const local = f - idx * every;
  const enter = idx === 0 ? ease(f, 0, 10, 0, 1) : ease(local, 2, 11, 0, 1, Easing.out(Easing.back(1.4)));
  const prev = idx > 0 ? items[idx - 1] : null;
  const leave = ease(local, 0, 5, 0, 1, Easing.out(Easing.cubic));
  const longest = items.reduce((m, s) => Math.max(m, s.length), 1);
  const pill = (
    <span
      style={{
        position: "relative",
        display: "inline-block",
        minWidth: `calc(${longest * 0.62}em + 1.1em)`,
        height: "1.3em",
        borderRadius: 999,
        background: t.accent,
        color: "#ffffff",
        overflow: "hidden",
        verticalAlign: "middle",
        boxShadow: t.shadow,
      }}
    >
      {prev && local < 6 ? (
        <span style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", transform: `translateY(${-leave * 100}%)`, opacity: 1 - leave, filter: `blur(${leave * 8}px)` }}>
          {prev}
        </span>
      ) : null}
      <span style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 0.5em", transform: `translateY(${(1 - enter) * 100}%)`, opacity: Math.min(1, enter * 1.5), filter: enter < 0.97 ? `blur(${(1 - enter) * 8}px)` : undefined }}>
        {items[idx]}
      </span>
    </span>
  );
  const appear = ease(f, 0, 12, 0, 1);
  return (
    <div style={{ fontFamily: FONT, fontWeight: 900, fontSize: size, color: t.fg, textAlign: "center", lineHeight: 1.25, opacity: appear, transform: `translateY(${(1 - appear) * 30}px)` }}>
      {prefix ? <span style={{ display: stacked ? "block" : "inline", marginRight: stacked ? 0 : "0.3em" }}>{prefix}</span> : null}
      {pill}
      {suffix ? <span style={{ display: stacked ? "block" : "inline", marginLeft: stacked ? 0 : "0.3em" }}>{suffix}</span> : null}
    </div>
  );
};

/** Kartu yang membalik 180° (sumbu Y) pada frame `at`, menampilkan sisi belakang (mis. angka jawaban). Kilau cahaya lewat saat kartu menipis. */
export const FlipCard: React.FC<{ front: React.ReactNode; back: React.ReactNode; at: number; w?: number; h?: number; delay?: number; backBg?: string }> = ({
  front,
  back,
  at,
  w = 640,
  h = 820,
  delay = 0,
  backBg,
}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const sp = spring({ frame: f - at, fps, config: { damping: 15, stiffness: 120 } });
  const rot = sp * 180;
  const lift = Math.sin(Math.min(1, sp) * Math.PI) * 0.08;
  const sheen = Math.max(0, 1 - Math.abs(rot - 90) / 45);
  const face: React.CSSProperties = {
    position: "absolute",
    inset: 0,
    borderRadius: 44,
    backfaceVisibility: "hidden",
    WebkitBackfaceVisibility: "hidden",
    border: `2px solid ${t.cardBorder}`,
    boxShadow: t.shadow,
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    padding: 48,
    boxSizing: "border-box",
    textAlign: "center",
  };
  return (
    <Pop delay={delay} from="scale">
      <div style={{ width: w, height: h, perspective: 2400 }}>
        <div style={{ position: "relative", width: "100%", height: "100%", transformStyle: "preserve-3d", transform: `scale(${1 + lift}) rotateY(${rot}deg)` }}>
          <div style={{ ...face, background: t.card }}>
            {front}
            <div style={{ position: "absolute", inset: 0, background: `linear-gradient(100deg, rgba(255,255,255,0) 30%, rgba(255,255,255,${0.5 * sheen}) 50%, rgba(255,255,255,0) 70%)` }} />
          </div>
          <div style={{ ...face, background: backBg ?? t.accent, color: "#ffffff", transform: "rotateY(180deg)" }}>
            {back}
            <div style={{ position: "absolute", inset: 0, background: `linear-gradient(80deg, rgba(255,255,255,0) 30%, rgba(255,255,255,${0.45 * sheen}) 50%, rgba(255,255,255,0) 70%)` }} />
          </div>
        </div>
      </div>
    </Pop>
  );
};

export type TimelineItem = { label: string; text?: string; icon?: IconName; at?: number };

/**
 * Perjalanan garis waktu: kamera meluncur di sepanjang sumbu horizontal, berhenti di tiap tanda (tahun/tahap),
 * kartunya meletup, lalu lanjut. Tanda terakhir diberi dorongan dekat. `at` per item = frame tiba (default delay + i*step).
 */
export const Timeline: React.FC<{ items: TimelineItem[]; delay?: number; step?: number; gap?: number; y?: number }> = ({ items, delay = 0, step = 30, gap, y }) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { w, h } = useSize();
  const landscape = w > h;
  const G = gap ?? (landscape ? 620 : 560);
  const cy = y ?? (landscape ? h * 0.52 : h * 0.47);
  const arrive = items.map((it, i) => it.at ?? delay + 12 + i * step);
  // posisi kamera: meluncur ke tiap tanda dengan in-out, tiba di arrive[i]
  let camX = 0;
  for (let i = 1; i < items.length; i++) {
    const a = arrive[i - 1] + 4;
    const b = arrive[i];
    camX += ease(f, a, b, 0, G, Easing.bezier(0.62, 0, 0.16, 1));
  }
  const last = arrive[arrive.length - 1] ?? 0;
  const push = ease(f, last + 6, last + 40, 1, 1.08, Easing.inOut(Easing.cubic));
  const lineP = ease(f, delay, delay + 14, 0, 1);
  const total = G * Math.max(0, items.length - 1);
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <div style={{ position: "absolute", left: w / 2 - camX, top: cy, transform: `scale(${push})`, transformOrigin: `${camX}px 0px` }}>
        <div style={{ position: "absolute", left: -w, top: -4, height: 8, width: (total + 2 * w) * lineP, borderRadius: 8, background: t.muted, opacity: 0.35 }} />
        <div style={{ position: "absolute", left: -w, top: -4, height: 8, width: w + Math.min(camX, total), borderRadius: 8, background: t.accent }} />
        {items.map((it, i) => {
          const x = i * G;
          const e = spring({ frame: f - arrive[i] + 6, fps, config: { damping: 12, stiffness: 170 } });
          const near = Math.max(0, 1 - Math.abs(camX - x) / G);
          const up = i % 2 === 0;
          return (
            <div key={i} style={{ position: "absolute", left: x, top: 0 }}>
              <div style={{ position: "absolute", left: -22, top: -22, width: 44, height: 44, borderRadius: 22, background: f >= arrive[i] - 6 ? t.accent : t.card, border: `6px solid ${t.bg}`, boxShadow: `0 0 0 4px ${t.accent}`, transform: `scale(${0.8 + 0.4 * near})` }} />
              <div style={{ position: "absolute", left: 0, top: up ? -60 : 60, transform: `translate(-50%, ${up ? "-100%" : "0"}) translateY(${(1 - e) * (up ? 60 : -60)}px) scale(${0.85 + 0.15 * e})`, opacity: Math.min(1, e * 1.5) * (0.45 + 0.55 * near), textAlign: "center", width: G * 0.86 }}>
                <div style={{ fontFamily: FONT, fontWeight: 900, fontSize: landscape ? 110 : 120, color: near > 0.6 ? t.accent : t.fg, letterSpacing: "-0.03em", lineHeight: 1 }}>{it.label}</div>
                {it.text ? <div style={{ fontWeight: 700, fontSize: 46, color: t.fg, marginTop: 16, lineHeight: 1.15 }}>{it.text}</div> : null}
                {it.icon ? <div style={{ display: "flex", justifyContent: "center", marginTop: 20 }}><IconBadge name={it.icon} size={110} /></div> : null}
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

/** Pengukur jarum: jarum menyapu penuh (uji nyala) lalu jatuh ke nilai sebenarnya (0..1) dengan pegas. */
export const Gauge: React.FC<{ value: number; label?: string; display?: string; delay?: number; size?: number; color?: string }> = ({
  value,
  label,
  display,
  delay = 0,
  size = 640,
  color,
}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const v = Math.max(0, Math.min(1, value));
  const sweep = ease(f, delay + 4, delay + 20, 0, 1, Easing.inOut(Easing.cubic));
  const settle = spring({ frame: f - delay - 22, fps, config: { damping: 10, stiffness: 90 } });
  const pos = f < delay + 22 ? sweep : 1 + (v - 1) * settle;
  const ang = -120 + 240 * pos;
  const c = color ?? t.accent;
  const R = 42;
  const arc = (a0: number, a1: number) => {
    const p = (a: number) => [50 + R * Math.sin((a * Math.PI) / 180), 56 - R * Math.cos((a * Math.PI) / 180)];
    const [x0, y0] = p(a0);
    const [x1, y1] = p(a1);
    return `M${x0} ${y0} A${R} ${R} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
  };
  const shown = display ?? `${Math.round(Math.max(0, Math.min(1, pos)) * 100)}%`; // ikut jarum, berakhir di nilai
  return (
    <Pop delay={delay} from="scale">
      <div style={{ width: size, textAlign: "center" }}>
        <svg viewBox="0 0 100 80" width={size} height={size * 0.8} style={{ display: "block", overflow: "visible" }}>
          <path d={arc(-120, 120)} stroke={t.muted} strokeOpacity={0.3} strokeWidth={7} fill="none" strokeLinecap="round" />
          <path d={arc(-120, Math.max(-119.9, ang))} stroke={c} strokeWidth={7} fill="none" strokeLinecap="round" />
          {Array.from({ length: 13 }, (_, i) => {
            const a = ((-120 + i * 20) * Math.PI) / 180;
            return <line key={i} x1={50 + 33 * Math.sin(a)} y1={56 - 33 * Math.cos(a)} x2={50 + 29 * Math.sin(a)} y2={56 - 29 * Math.cos(a)} stroke={t.muted} strokeWidth={0.8} />;
          })}
          <g transform={`rotate(${ang} 50 56)`}>
            <path d="M48.6 56 L50 22 L51.4 56 Z" fill={t.fg} />
          </g>
          <circle cx={50} cy={56} r={4.5} fill={t.fg} />
          <circle cx={50} cy={56} r={2} fill={c} />
        </svg>
        <div style={{ fontFamily: FONT, fontWeight: 900, fontSize: size * 0.17, color: t.fg, marginTop: -size * 0.1, fontVariantNumeric: "tabular-nums" }}>{shown}</div>
        {label ? <div style={{ fontFamily: MONO, fontSize: Math.max(28, size * 0.055), color: t.muted, marginTop: 8 }}>{label}</div> : null}
      </div>
    </Pop>
  );
};

/** Teks dengan kilau cahaya yang menyapu dari kiri ke kanan pada frame `at` (untuk kata/angka kunci). */
export const Sheen: React.FC<{ text: string; at?: number; size?: number; color?: string; weight?: number; duration?: number }> = ({
  text,
  at = 10,
  size = 140,
  color,
  weight = 900,
  duration = 18,
}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const p = ease(f, at, at + duration, -0.3, 1.3, Easing.inOut(Easing.cubic));
  const base = color ?? t.fg;
  const glow = Math.max(0, 1 - Math.abs(p - 0.5) * 2);
  return (
    <span
      style={{
        display: "inline-block",
        textAlign: "center",
        fontFamily: FONT,
        fontWeight: weight,
        fontSize: size,
        letterSpacing: "-0.03em",
        lineHeight: 1.05,
        backgroundImage: `linear-gradient(105deg, ${base} 0%, ${base} ${(p - 0.15) * 100}%, #ffffff ${p * 100}%, ${t.accent2} ${(p + 0.04) * 100}%, ${base} ${(p + 0.15) * 100}%, ${base} 100%)`,
        WebkitBackgroundClip: "text",
        backgroundClip: "text",
        color: "transparent",
        filter: `drop-shadow(0 0 ${glow * 24}px ${t.glow})`,
      }}
    >
      {text}
    </span>
  );
};

/** Pembanding sebelum/sesudah: dua panel bertumpuk, garis pemisah menyentak lalu menyapu pelan memperlihatkan versi "sesudah". */
export const BeforeAfter: React.FC<{
  before: React.ReactNode;
  after: React.ReactNode;
  labels?: [string, string];
  delay?: number;
  duration?: number;
  w?: number;
  h?: number;
}> = ({ before, after, labels, delay = 0, duration = 50, w = 900, h = 1000 }) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const whip = ease(f, delay + 6, delay + 14, 0.08, 0.62, Easing.out(Easing.exp));
  const back = ease(f, delay + 14, delay + 22, 0, 0.22, Easing.inOut(Easing.quad));
  const slow = ease(f, delay + 22, delay + 22 + duration, 0, 0.6, Easing.inOut(Easing.cubic));
  const x = Math.min(1, Math.max(0, whip - back + slow)); // 0.08 → sentak 0.62 → mundur 0.40 → sapu pelan 1.0
  const panel: React.CSSProperties = { position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 30, padding: 50, boxSizing: "border-box", textAlign: "center" };
  const tag = (s: string, side: "l" | "r", bg: string) => (
    <div style={{ position: "absolute", top: 28, [side === "l" ? "left" : "right"]: 28, padding: "10px 26px", borderRadius: 999, background: bg, color: "#fff", fontWeight: 800, fontSize: 34, fontFamily: FONT }}>{s}</div>
  );
  return (
    <Pop delay={delay} from="up">
      <div style={{ position: "relative", width: w, height: h, borderRadius: 44, overflow: "hidden", border: `2px solid ${t.cardBorder}`, boxShadow: t.shadow }}>
        <div style={{ ...panel, background: t.card, filter: "grayscale(0.6)" }}>
          {before}
          {labels ? tag(labels[0], "r", "#555") : null}
        </div>
        <div style={{ ...panel, background: `radial-gradient(circle at 50% 40%, ${t.glow} 0%, rgba(0,0,0,0) 70%), ${t.bg2}`, clipPath: `inset(0 ${(1 - x) * 100}% 0 0)` }}>
          {after}
          {labels ? tag(labels[1], "l", t.accent) : null}
        </div>
        <div style={{ position: "absolute", top: 0, bottom: 0, left: `${x * 100}%`, width: 8, marginLeft: -4, background: "#ffffff", boxShadow: `0 0 30px ${t.accent}` }}>
          <div style={{ position: "absolute", top: "50%", left: "50%", width: 70, height: 70, marginLeft: -35, marginTop: -35, borderRadius: 35, background: "#ffffff", boxShadow: "0 6px 20px rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center", color: "#222", fontSize: 30, fontWeight: 900 }}>⇆</div>
        </div>
      </div>
    </Pop>
  );
};

/** Kata-kata kunci terbang dari kejauhan menuju kamera dan melewatinya (latar pembuka/hook yang padat). */
export const FlyingWords: React.FC<{ words: string[]; speed?: number; size?: number; delay?: number }> = ({ words, speed = 1, size = 90, delay = 0 }) => {
  const t = useTheme();
  const f = Math.max(0, useCurrentFrame() - delay);
  const { w, h } = useSize();
  const n = Math.max(1, words.length);
  const period = 90 / speed;
  const golden = Math.PI * (3 - Math.sqrt(5));
  const items = words.map((word, i) => {
    const life = ((f / period + i / n) % 1 + 1) % 1; // 0 = jauh, 1 = melewati kamera
    const z = -3000 + 3400 * life;
    const ang = i * golden;
    const rx = Math.cos(ang) * w * 0.32;
    const ry = Math.sin(ang) * h * 0.2;
    const sc = 900 / (900 - z);
    const op = interpolate(life, [0, 0.15, 0.75, 0.92, 1], [0, 1, 0.6, 0.15, 0], CLAMP);
    return { word, z, x: rx * sc, y: ry * sc, sc, op, i };
  });
  items.sort((a, b) => a.z - b.z);
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      {items.map((it) => (
        <div
          key={it.i}
          style={{
            position: "absolute",
            left: w / 2 + it.x,
            top: h * 0.45 + it.y,
            transform: `translate(-50%, -50%) scale(${it.sc})`,
            opacity: it.op,
            fontFamily: FONT,
            fontWeight: 900,
            fontSize: size,
            whiteSpace: "nowrap",
            color: it.i % 3 === 0 ? t.accent : t.fg,
            filter: it.sc > 1.6 ? `blur(${Math.min(10, (it.sc - 1.6) * 6)}px)` : undefined,
          }}
        >
          {it.word}
        </div>
      ))}
    </AbsoluteFill>
  );
};

/** Daftar yang menumpuk: kartu terbang dari bawah satu per satu tiap `every` frame, tumpukan tertekan saat kartu mendarat, penghitung ikut naik. */
export const StackList: React.FC<{ items: { text: string; icon?: IconName }[]; delay?: number; every?: number; w?: number; counter?: boolean }> = ({
  items,
  delay = 0,
  every = 14,
  w = 860,
  counter = true,
}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const landed = items.filter((_, i) => f >= delay + i * every + 8).length;
  let press = 0;
  items.forEach((_, i) => {
    const d = f - (delay + i * every + 8);
    if (d >= 0 && d < 4) press = Math.max(press, 1 - d / 4);
  });
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 24 }}>
      {counter ? (
        <div style={{ fontFamily: MONO, fontSize: 40, color: t.muted }}>
          <span style={{ color: t.accent, fontWeight: 900 }}>{String(landed).padStart(2, "0")}</span> / {String(items.length).padStart(2, "0")}
        </div>
      ) : null}
      <div style={{ display: "flex", flexDirection: "column", gap: 20, transform: `scaleY(${1 - press * 0.03})`, transformOrigin: "50% 100%" }}>
        {items.map((it, i) => {
          const e = spring({ frame: f - delay - i * every, fps, config: { damping: 14, stiffness: 200 } });
          return (
            <div
              key={i}
              style={{
                width: w,
                display: "flex",
                alignItems: "center",
                gap: 28,
                padding: "26px 36px",
                borderRadius: 30,
                background: t.card,
                border: `2px solid ${t.cardBorder}`,
                boxShadow: t.shadow,
                boxSizing: "border-box",
                opacity: Math.min(1, e * 2),
                transform: `translateY(${(1 - e) * 700}px) rotate(${(1 - e) * (i % 2 ? 6 : -6)}deg)`,
                fontWeight: 800,
                fontSize: 48,
              }}
            >
              {it.icon ? <IconBadge name={it.icon} size={84} /> : <span style={{ fontFamily: MONO, color: t.accent, fontWeight: 900 }}>{String(i + 1).padStart(2, "0")}</span>}
              <span>{it.text}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* ============================== Resep shot sinematik (lanjutan) ==============================
 * Diadaptasi (ditulis ulang) dari kartu shot video-shotcraft (Apache-2.0): typewriter-moves, outline-word-fill,
 * glitch-cycle, chart-live-moves, integration-hub-map, scan-bracket-sweep, spotlight-sweep-moves, circle-match-iris,
 * quad-split-parallel-scenes, countdown-arc-scatter. Semua waktu dalam frame relatif terhadap shot/Sequence.
 */

const rnd01 = (n: number) => {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * Mesin ketik dengan kursor. wrong = kata "salah" yang diketik dulu, ragu, dihapus, lalu `text` diketik lebih cepat
 * (drama "ralat": "cuma tayangan slide" -> "kru film pribadimu"). Huruf lebar tetap (mono) agar baris tidak bergeser.
 */
export const Typewriter: React.FC<{ text: string; wrong?: string; delay?: number; step?: number; size?: number; color?: string; mono?: boolean; prefix?: string }> = ({
  text,
  wrong,
  delay = 0,
  step = 2,
  size = 88,
  color,
  mono = true,
  prefix = "",
}) => {
  const t = useTheme();
  const f = useCurrentFrame() - delay;
  const fast = step * 0.75;
  // fase: ketik salah -> jeda 16f -> hapus -> ketik benar
  const wLen = wrong?.length ?? 0;
  const tTypeW = wLen * step;
  const tPause = wrong ? 16 : 0;
  const tDel = wLen * fast;
  const startRight = tTypeW + tPause + tDel;
  let shown: string;
  let phase: "type" | "pause" | "done";
  if (wrong && f < tTypeW) [shown, phase] = [wrong.slice(0, Math.max(0, Math.floor(f / step))), "type"];
  else if (wrong && f < tTypeW + tPause) [shown, phase] = [wrong, "pause"];
  else if (wrong && f < startRight) [shown, phase] = [wrong.slice(0, wLen - Math.floor((f - tTypeW - tPause) / fast)), "type"];
  else {
    const s = wrong ? fast : step;
    const n = Math.floor((f - startRight) / s);
    [shown, phase] = [text.slice(0, Math.max(0, n)), n >= text.length ? "done" : "type"];
  }
  const doneAt = startRight + text.length * (wrong ? fast : step);
  // kursor: menyala saat mengetik, berkedip saat ragu, berkedip 2x setelah selesai lalu hilang
  const caretOn = phase === "type" ? f >= 0 : phase === "pause" ? Math.floor((f - tTypeW) / 4) % 2 === 0 : f - doneAt < 24 && Math.floor((f - doneAt) / 6) % 2 === 0;
  return (
    <div style={{ fontFamily: mono ? MONO : FONT, fontWeight: mono ? 600 : 800, fontSize: size, color: color ?? t.fg, whiteSpace: "pre", lineHeight: 1.15 }}>
      {prefix ? <span style={{ color: t.muted }}>{prefix}</span> : null}
      {shown}
      <span style={{ display: "inline-block", width: "0.08em", height: "1em", marginLeft: "0.06em", verticalAlign: "-0.12em", background: t.accent, opacity: caretOn ? 1 : 0 }} />
    </div>
  );
};

/**
 * Kata kosong (garis tepi) menyusut cepat dari 3,2x ke posisinya, lingkaran putus-putus "membidik", lalu kata
 * mendadak terisi penuh + kilatan cahaya. Untuk SATU kata kunci yang dipaku. sides = label kecil kiri/kanan (mis. ["SEBELUM 1 minggu", "SESUDAH 4 jam"]).
 */
export const OutlineFill: React.FC<{ word: string; delay?: number; size?: number; color?: string; ring?: boolean; sides?: [string, string] }> = ({
  word,
  delay = 0,
  size = 220,
  color,
  ring = true,
  sides,
}) => {
  const t = useTheme();
  const f = useCurrentFrame() - delay;
  const c = color ?? t.fg;
  const scale = interpolate(f, [2, 11], [3.2, 1], { ...CLAMP, easing: Easing.out(Easing.exp) });
  const op = interpolate(f, [2, 8], [0, 1], CLAMP);
  const blur = interpolate(f, [2, 9, 11], [10, 4, 0], CLAMP);
  const ringS = interpolate(f, [8, 52], [2.8, 1], { ...CLAMP, easing: Easing.out(Easing.cubic) });
  const ringO = interpolate(f, [8, 18], [0, 1], CLAMP);
  const LIT = 54;
  const lit = f >= LIT;
  const preheat = interpolate(f, [44, 53], [0, 1], CLAMP);
  const flash = interpolate(f, [LIT, LIT + 2, LIT + 14], [0, 1, 0], CLAMP);
  const rot = (Math.min(f, LIT) * 0.22) % 360;
  const lines = interpolate(f, [28, 46], [0, 1], { ...CLAMP, easing: Easing.out(Easing.cubic) });
  const R = size * 1.7;
  return (
    <div style={{ position: "relative", width: R * 2.6, height: R * 2.2, display: "flex", alignItems: "center", justifyContent: "center" }}>
      {ring ? (
        <svg width={R * 2.2} height={R * 2.2} style={{ position: "absolute", opacity: ringO, transform: `scale(${ringS}) rotate(${rot}deg)` }} viewBox="-110 -110 220 220">
          <circle r={100} fill="none" stroke={t.muted} strokeWidth={1.2} strokeDasharray="5.4 4.4" />
          {Array.from({ length: 12 }, (_, i) => (
            <line key={i} x1={0} y1={-92} x2={0} y2={i % 3 === 0 ? -84 : -88} stroke={t.muted} strokeWidth={1} transform={`rotate(${i * 30})`} />
          ))}
        </svg>
      ) : null}
      {sides
        ? ([-1, 1] as const).map((dir, k) => (
            <div key={k} style={{ position: "absolute", top: "50%", [dir < 0 ? "right" : "left"]: `calc(50% + ${R + 28}px)`, width: R * 0.5 * lines, borderTop: `2px dashed ${t.muted}`, transform: "translateY(-50%)" }}>
              <div style={{ position: "absolute", bottom: 10, [dir < 0 ? "left" : "right"]: 0, fontFamily: MONO, fontSize: 26, color: t.muted, whiteSpace: "nowrap", opacity: lines }}>{sides[k]}</div>
            </div>
          ))
        : null}
      <div style={{ position: "relative", transform: `scale(${scale})`, opacity: op, filter: `blur(${blur}px)` }}>
        <div
          style={{
            fontFamily: FONT,
            fontWeight: 600,
            fontSize: size,
            lineHeight: 1,
            color: lit ? c : "transparent",
            WebkitTextStroke: lit ? undefined : `2px ${preheat > 0 ? t.accent2 : t.muted}`,
            textShadow: flash > 0 ? `0 0 ${40 * flash}px ${t.accent}` : preheat > 0 && !lit ? `0 0 ${16 * preheat}px ${t.glow}` : undefined,
            whiteSpace: "nowrap",
          }}
        >
          {word}
        </div>
      </div>
    </div>
  );
};

/**
 * Satu baris status yang berganti-ganti dengan efek glitch (huruf acak + pemisahan warna RGB) tiap pergantian.
 * Untuk proses bertahap ("Mengumpulkan data… / Menganalisis… / Selesai"). Frasa terakhir berhenti bersih.
 */
export const GlitchCycle: React.FC<{ phrases: string[]; per?: number; delay?: number; size?: number; color?: string; progress?: boolean }> = ({
  phrases,
  per = 38,
  delay = 0,
  size = 84,
  color,
  progress = true,
}) => {
  const t = useTheme();
  const f = Math.max(0, useCurrentFrame() - delay);
  const n = phrases.length;
  const slot = Math.min(n - 1, Math.floor(f / per));
  const last = slot === n - 1;
  const p = Math.min(1, (f - slot * per) / per);
  const KF = last ? [1, 0, 0, 0.1, 0, 0, 0] : [1, 0, 0, 0.1, 0, 0, 1];
  const g = interpolate(p, KF.map((_, i) => i / (KF.length - 1)), KF, CLAMP);
  const max = Math.max(...phrases.map((s) => s.length));
  const raw = phrases[slot];
  const pad = Math.floor((max - raw.length) / 2);
  const chars = (" ".repeat(pad) + raw).padEnd(max, " ").split("");
  const POOL = "#%&@$*!?<>/\\=+01ABCDEFXZ";
  const bucket = Math.floor(f / 2);
  const jx = (rnd01(bucket * 7.1) - 0.5) * 2 * g * 14;
  const jy = (rnd01(bucket * 3.3) - 0.5) * 2 * g * 5;
  return (
    <div style={{ textAlign: "center" }}>
      <div style={{ fontFamily: MONO, fontWeight: 700, fontSize: size, color: color ?? t.fg, whiteSpace: "pre", transform: `translate(${jx}px, ${jy}px)`, textShadow: g > 0.05 ? `${-g * 5}px 0 #ff3d81, ${g * 5}px 0 #3dd6ff` : undefined }}>
        {chars.map((ch, i) => {
          const hit = ch !== " " && rnd01(i * 31 + bucket * 17 + slot * 97) < g;
          return (
            <span key={i} style={{ display: "inline-block", minWidth: "0.62em", color: hit ? (rnd01(i + bucket) > 0.5 ? t.accent : t.muted) : undefined }}>
              {hit ? POOL[Math.floor(rnd01(i * 13 + bucket) * POOL.length)] : ch}
            </span>
          );
        })}
      </div>
      {progress ? (
        <div style={{ margin: "26px auto 0", width: size * 6, height: 8, borderRadius: 4, background: t.cardBorder, overflow: "hidden" }}>
          <div style={{ width: `${((slot + (last ? 1 : p)) / n) * 100}%`, height: "100%", background: t.accent, borderRadius: 4 }} />
        </div>
      ) : null}
    </div>
  );
};

/**
 * Grafik garis yang tergambar kiri ke kanan; titik kepala membawa label nilai yang berjalan. shock = nilai terakhir
 * menembus "langit-langit" grafik, berhenti sejenak, lalu sumbu Y menskala ulang (cerita "pertumbuhan melonjak").
 */
export const LiveChart: React.FC<{
  values: number[];
  labels?: string[];
  delay?: number;
  dur?: number;
  unit?: string;
  decimals?: number;
  width?: number;
  height?: number;
  color?: string;
  shock?: boolean;
}> = ({ values, labels, delay = 0, dur = 50, unit = "", decimals = 0, width = 900, height = 560, color, shock = false }) => {
  const t = useTheme();
  const f = useCurrentFrame() - delay;
  const { fps } = useVideoConfig();
  const c = color ?? t.accent;
  const n = values.length;
  const pad = { l: 90, r: 40, t: 40, b: 70 };
  const W = width - pad.l - pad.r;
  const Hc = height - pad.t - pad.b;
  const head = interpolate(f, [0, dur], [0, n - 1], { ...CLAMP, easing: Easing.inOut(Easing.quad) });
  const ticks = 4;
  // Batas atas sumbu dibulatkan ke angka "rapi" (1, 2, 2.5, 5 x 10^k per garis) agar label sumbu bulat.
  const nice = (v: number) => {
    const raw = (v * 1.08) / ticks;
    const p10 = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
    const m = [1, 2, 2.5, 5, 10].find((k) => k * p10 >= raw) ?? 10;
    return m * p10 * ticks;
  };
  const maxAll = nice(Math.max(...values));
  const maxBefore = shock && n > 1 ? nice(Math.max(...values.slice(0, -1))) : maxAll;
  const rescale = shock ? spring({ frame: f - dur - 12, fps, config: { damping: 14, mass: 0.8 } }) : 1;
  const yMax = shock ? maxBefore + (maxAll - maxBefore) * rescale : maxAll;
  const fmt = (v: number) => {
    const r = Math.round(v * 10) / 10;
    return r >= 1000 ? `${(r / 1000).toFixed(r >= 10000 ? 0 : 1)}k` : Number.isInteger(r) ? String(r) : r.toFixed(1);
  };
  const shake = shock ? interpolate(f - dur - 12, [0, 3, 6, 9, 12], [0, 10, -7, 4, 0], CLAMP) : 0;
  const xy = (i: number, v: number) => [pad.l + (W * i) / Math.max(1, n - 1), pad.t + Hc - (Hc * v) / yMax];
  const valAt = (x: number) => {
    const i = Math.min(n - 2, Math.floor(x));
    if (n < 2) return values[0];
    return values[i] + (values[i + 1] - values[i]) * (x - i);
  };
  const pts: string[] = [];
  for (let i = 0; i <= Math.floor(head); i++) pts.push(xy(i, values[i]).join(","));
  const hv = valAt(head);
  const [hx, hy] = xy(head, hv);
  pts.push(`${hx},${hy}`);
  return (
    <Pop delay={delay} from="up" distance={40}>
      <svg width={width} height={height} style={{ overflow: "visible", transform: `translateY(${shake}px)` }}>
        {Array.from({ length: ticks + 1 }, (_, k) => {
          const v = (yMax * k) / ticks;
          const y = pad.t + Hc - (Hc * k) / ticks;
          return (
            <g key={k}>
              <line x1={pad.l} x2={pad.l + W} y1={y} y2={y} stroke={t.muted} strokeOpacity={k === 0 ? 0.6 : 0.2} strokeWidth={k === 0 ? 2 : 1} />
              <text x={pad.l - 16} y={y + 9} textAnchor="end" fontFamily={MONO} fontSize={26} fill={t.muted}>
                {fmt(v)}
              </text>
            </g>
          );
        })}
        {labels?.map((l, i) => (
          <text key={i} x={xy(i, 0)[0]} y={pad.t + Hc + 44} textAnchor="middle" fontFamily={MONO} fontSize={26} fill={t.muted} opacity={head >= i - 0.3 ? 1 : 0.25}>
            {l}
          </text>
        ))}
        <polyline points={pts.join(" ")} fill="none" stroke={c} strokeWidth={8} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={hx} cy={hy} r={14} fill={c} />
        <circle cx={hx} cy={hy} r={26} fill={c} opacity={0.25} />
        <g transform={`translate(${hx}, ${hy - 58})`}>
          <rect x={-90} y={-34} width={180} height={56} rx={14} fill={t.fg} />
          <text y={6} textAnchor="middle" fontFamily={FONT} fontWeight={800} fontSize={32} fill={t.bg}>
            {hv.toFixed(decimals)}
            {unit}
          </text>
        </g>
      </svg>
    </Pop>
  );
};

/**
 * Peta hubungan: satu simpul pusat, simpul-simpul di sekelilingnya muncul BERSAMAAN lalu tersambung bersamaan
 * dengan pipa bercahaya; denyut cahaya terus mengalir dari simpul ke pusat ("semua terhubung ke satu inti").
 */
export const HubMap: React.FC<{ center: string; items: { label: string; icon?: IconName }[]; centerIcon?: IconName; delay?: number; radius?: number; color?: string }> = ({
  center,
  items,
  centerIcon,
  delay = 0,
  radius = 330,
  color,
}) => {
  const t = useTheme();
  const f = useCurrentFrame() - delay;
  const { fps } = useVideoConfig();
  const c = color ?? t.accent;
  const S = radius * 2 + 260;
  const mid = S / 2;
  const hub = spring({ frame: f, fps, config: { damping: 12 } });
  const pop = spring({ frame: f - 10, fps, config: { damping: 10, mass: 0.6 } });
  const pipe = interpolate(f, [20, 29], [0, 1], { ...CLAMP, easing: Easing.out(Easing.cubic) });
  const pos = items.map((_, i) => {
    const a = -Math.PI / 2 + (i / items.length) * Math.PI * 2;
    return [mid + Math.cos(a) * radius, mid + Math.sin(a) * radius];
  });
  return (
    <div style={{ position: "relative", width: S, height: S }}>
      <svg width={S} height={S} style={{ position: "absolute", inset: 0, overflow: "visible" }}>
        {pos.map(([x, y], i) => {
          const len = Math.hypot(x - mid, y - mid);
          return (
            <g key={i}>
              <line x1={x} y1={y} x2={x + (mid - x) * pipe} y2={y + (mid - y) * pipe} stroke={c} strokeOpacity={0.35} strokeWidth={10} strokeLinecap="round" />
              {pipe >= 1 ? (
                <line x1={x} y1={y} x2={mid} y2={mid} stroke={c} strokeWidth={6} strokeLinecap="round" strokeDasharray={`18 ${len}`} strokeDashoffset={-((f * 4.6 + i * 37) % (len + 18))} />
              ) : null}
            </g>
          );
        })}
      </svg>
      {items.map((it, i) => (
        <div key={i} style={{ position: "absolute", left: pos[i][0], top: pos[i][1], transform: `translate(-50%, -50%) scale(${pop})`, textAlign: "center" }}>
          <div style={{ width: 120, height: 120, borderRadius: 34, background: t.card, border: `2px solid ${t.cardBorder}`, boxShadow: t.shadow, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto" }}>
            {it.icon ? <Icon name={it.icon} size={64} color={c} /> : <span style={{ fontFamily: FONT, fontWeight: 900, fontSize: 52, color: c }}>{it.label.slice(0, 1)}</span>}
          </div>
          <div style={{ fontFamily: FONT, fontWeight: 700, fontSize: 32, color: t.fg, marginTop: 10, whiteSpace: "nowrap" }}>{it.label}</div>
        </div>
      ))}
      <div style={{ position: "absolute", left: mid, top: mid, transform: `translate(-50%, -50%) scale(${hub * (1 + (pipe >= 1 ? 0.03 * Math.sin(f / 6) : 0))})`, textAlign: "center" }}>
        <div style={{ width: 190, height: 190, borderRadius: 95, background: c, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: `0 0 ${60 + 30 * pipe}px ${t.glow}` }}>
          {centerIcon ? <Icon name={centerIcon} size={96} color="#ffffff" /> : null}
        </div>
        <div style={{ fontFamily: FONT, fontWeight: 900, fontSize: 40, color: t.fg, marginTop: 14, whiteSpace: "nowrap" }}>{center}</div>
      </div>
    </div>
  );
};

/**
 * Bingkai pemindai: empat siku L jatuh ke sudut-sudut isi, lalu garis pindai bercahaya menyapu bolak-balik
 * ("sedang dianalisis/diperiksa"). Isi tetap diam; hanya cahaya yang "membaca".
 */
export const ScanFocus: React.FC<{ children: React.ReactNode; delay?: number; passes?: number; dur?: number; color?: string; pad?: number }> = ({
  children,
  delay = 0,
  passes = 3,
  dur = 70,
  color,
  pad = 26,
}) => {
  const t = useTheme();
  const f = useCurrentFrame() - delay;
  const c = color ?? t.accent2;
  const content = interpolate(f, [0, 8], [0.86, 1], { ...CLAMP, easing: Easing.out(Easing.back(1.6)) });
  const raw = interpolate(f, [12, 12 + dur], [0, passes], CLAMP);
  const k = Math.min(passes - 1, Math.floor(raw));
  const local = raw >= passes ? 1 : raw - k;
  const e = 0.5 - 0.5 * Math.cos(Math.PI * local);
  const down = k % 2 === 0;
  const y = (down ? e : 1 - e) * 100;
  const speed = Math.sin(Math.PI * local);
  const scanning = f >= 12 && raw < passes;
  return (
    <div style={{ position: "relative", padding: pad, transform: `scale(${content})` }}>
      {children}
      {[0, 1, 2, 3].map((i) => {
        const s = interpolate(f, [4 + i * 2, 10 + i * 2], [0, 1], { ...CLAMP, easing: Easing.out(Easing.back(2)) });
        const top = i < 2;
        const left = i % 2 === 0;
        const off = (1 - s) * 16;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              width: 54,
              height: 54,
              opacity: s,
              [top ? "top" : "bottom"]: -off,
              [left ? "left" : "right"]: -off,
              borderColor: c,
              borderStyle: "solid",
              borderWidth: 0,
              [top ? "borderTopWidth" : "borderBottomWidth"]: 7,
              [left ? "borderLeftWidth" : "borderRightWidth"]: 7,
              borderRadius: 6,
            }}
          />
        );
      })}
      {scanning ? (
        <div style={{ position: "absolute", left: 0, right: 0, top: `${y}%`, height: 0 }}>
          <div style={{ position: "absolute", left: 0, right: 0, height: 4, top: -2, background: c, boxShadow: `0 0 18px 4px ${c}` }} />
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              height: 90 * speed,
              [down ? "bottom" : "top"]: 0,
              background: `linear-gradient(${down ? "to top" : "to bottom"}, ${c}55, transparent)`,
            }}
          />
        </div>
      ) : null}
    </div>
  );
};

/**
 * Sorot lampu dalam gelap. mode "sweep": lingkaran cahaya menyapu kiri -> kanan, bagian yang dilewati menyala lalu
 * meredup lagi; "reveal": cahaya dari pojok kiri atas melebar sampai seluruh isi terang (pembuka dramatis).
 */
export const Spotlight: React.FC<{ children: React.ReactNode; mode?: "sweep" | "reveal"; delay?: number; dur?: number; size?: number }> = ({
  children,
  mode = "reveal",
  delay = 0,
  dur = 45,
  size = 520,
}) => {
  const f = useCurrentFrame() - delay;
  const p = interpolate(f, [0, dur], [0, 1], CLAMP);
  const mask =
    mode === "sweep"
      ? `radial-gradient(circle ${size}px at ${-20 + 140 * p}% 50%, #000 0%, #000 45%, transparent 100%)`
      : `radial-gradient(circle at 0% 0%, #000 0%, #000 ${p * 150}%, transparent ${p * 150 + 25}%)`;
  return (
    <div style={{ position: "relative" }}>
      <div style={{ WebkitMaskImage: mask, maskImage: mask }}>{children}</div>
    </div>
  );
};

/**
 * Transisi lingkaran (iris): isi `to` muncul dari dalam lingkaran yang membesar dari titik (x, y) di atas isi `from`.
 * Taruh titiknya di benda bulat yang sama di kedua isi (ikon, tombol, grafik donat) agar potongannya "nyambung".
 */
export const IrisWipe: React.FC<{ from: React.ReactNode; to: React.ReactNode; at: number; x?: number; y?: number; dur?: number; color?: string }> = ({
  from,
  to,
  at,
  x,
  y,
  dur = 22,
  color,
}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const { w, h } = useSize();
  const cx = x ?? w / 2;
  const cy = y ?? h / 2;
  const maxR = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));
  const p = interpolate(f, [at, at + dur], [0, 1], { ...CLAMP, easing: Easing.in(Easing.cubic) });
  const r = p * maxR;
  const ring = interpolate(f, [at - 10, at], [0, 1], CLAMP);
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ transform: `scale(${1 + 0.03 * ring})`, transformOrigin: `${cx}px ${cy}px` }}>{from}</AbsoluteFill>
      {f >= at ? <AbsoluteFill style={{ clipPath: `circle(${r}px at ${cx}px ${cy}px)` }}>{to}</AbsoluteFill> : null}
      {f >= at - 10 && p < 1 ? (
        <div style={{ position: "absolute", left: cx - r - 6, top: cy - r - 6, width: (r + 6) * 2, height: (r + 6) * 2, borderRadius: "50%", border: `6px solid ${color ?? t.accent}`, opacity: 1 - p }} />
      ) : null}
    </AbsoluteFill>
  );
};

/**
 * Layar terbagi 2 atau 4 panel yang masing-masing menjalankan isinya sendiri, muncul berselang beberapa frame
 * ("banyak hal terjadi bersamaan"). 2 panel: atas-bawah di video vertikal, kiri-kanan di horizontal.
 */
export const SplitScreen: React.FC<{ panels: React.ReactNode[]; delay?: number; stagger?: number; gap?: number; themes?: ThemeName[] }> = ({
  panels,
  delay = 0,
  stagger = 5,
  gap = 14,
  themes,
}) => {
  const { w, h } = useSize();
  const f = useCurrentFrame() - delay;
  const quad = panels.length > 2;
  const vertical = h > w;
  const cols = quad ? 2 : vertical ? 1 : 2;
  const rows = quad ? 2 : vertical ? 2 : 1;
  const order: ThemeName[] = themes ?? ["dark", "cream", "accent", "night"];
  return (
    <AbsoluteFill style={{ background: "#0c0c10", padding: gap, display: "grid", gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)`, gap }}>
      {panels.slice(0, 4).map((p, i) => {
        const th = THEMES[order[i % order.length]];
        const s = interpolate(f, [i * stagger, i * stagger + 8], [0, 1], { ...CLAMP, easing: Easing.out(Easing.back(1.4)) });
        return (
          <div key={i} style={{ position: "relative", borderRadius: 22, overflow: "hidden", background: th.bg, transform: `scale(${0.9 + 0.1 * s})`, opacity: s }}>
            <ThemeCtx.Provider value={th}>
              <Sequence from={delay + i * stagger} layout="none">
                <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: th.fg }}>{p}</div>
              </Sequence>
            </ThemeCtx.Provider>
          </div>
        );
      })}
    </AbsoluteFill>
  );
};

/**
 * Angka-angka berjajar di busur lebar berputar seperti piringan lalu berhenti mantap dengan angka target di puncak;
 * angka lain buyar, judul muncul kata demi kata (kata terakhir aksen). Untuk "5 menit", "3 langkah", "10 tahun".
 */
export const CountdownArc: React.FC<{ value: number; title: string; delay?: number; size?: number; color?: string }> = ({
  value,
  title,
  delay = 0,
  size = 150,
  color,
}) => {
  const t = useTheme();
  const f = useCurrentFrame() - delay;
  const { fps } = useVideoConfig();
  const R = size * 5;
  const wind = interpolate(f, [0, 5], [0, 3], CLAMP);
  const sp = spring({ frame: f - 5, fps, config: { damping: 12, stiffness: 60 } });
  const rot = f < 5 ? 99 + wind : 99 * (1 - sp);
  const settled = f > 34;
  const scatter = interpolate(f, [32, 46], [0, 1], CLAMP);
  const words = title.split(/\s+/).filter(Boolean);
  const nums = Array.from({ length: 9 }, (_, i) => value + i - 6);
  return (
    <div style={{ position: "relative", width: R * 1.6, height: size * 4.2, overflow: "visible" }}>
      {nums.map((n, i) => {
        const pa = (i - 6) * 24 + rot;
        const op = Math.max(0, Math.min(1, (70 - Math.abs(pa)) / 22));
        const target = i === 6;
        const a = (pa * Math.PI) / 180;
        const x = R * 0.8 + Math.sin(a) * R;
        const y = size * 1.6 + R - Math.cos(a) * R;
        const lift = target ? interpolate(f, [32, 52], [0, 1], { ...CLAMP, easing: Easing.inOut(Easing.cubic) }) : 0;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: x,
              top: y,
              transform: `translate(-50%, -50%) rotate(${pa * (1 - lift)}deg) scale(${1 + lift * 0.5})`,
              fontFamily: FONT,
              fontWeight: 900,
              fontSize: size,
              fontVariantNumeric: "tabular-nums",
              color: target && settled ? color ?? t.accent : t.fg,
              opacity: target ? op : op * (1 - scatter),
              filter: !target && scatter > 0 ? `blur(${scatter * 12}px)` : undefined,
            }}
          >
            {n}
          </div>
        );
      })}
      <div style={{ position: "absolute", left: 0, right: 0, top: size * 2.75, textAlign: "center", fontFamily: FONT, fontWeight: 800, fontSize: size * 0.48 }}>
        {words.map((wd, i) => {
          const o = interpolate(f, [44 + i * 5, 54 + i * 5], [0, 1], CLAMP);
          return (
            <span key={i} style={{ display: "inline-block", margin: "0 0.14em", opacity: o, filter: `blur(${(1 - o) * 10}px)`, color: i === words.length - 1 ? color ?? t.accent : t.fg }}>
              {wd}
            </span>
          );
        })}
      </div>
    </div>
  );
};

/* ======================= Resep pembuka (hook) & penutup =======================
 * Teknik diadaptasi dari kartu shot video-shotcraft (opening/text-as-mask, opening/fracture,
 * opening/stroke-segment-build, outro/grain-dissolve, outro/logo-shrink-wordmark-lockup,
 * outro/neon-triple-marquee); ditulis ulang untuk video edukasi pendek: hook terbaca dalam < 0,5 detik.
 */

/** Lebar teks satu baris pada ukuran tertentu (kanvas; perkiraan bila tanpa DOM). */
const textWidth = (text: string, size: number, weight = 800): number => {
  if (typeof document === "undefined") return text.length * size * 0.62;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return text.length * size * 0.62;
  ctx.font = `${weight} ${size}px ${FONT}`;
  return ctx.measureText(text).width;
};

/** Ukuran huruf terbesar (<= size) agar baris terpanjang `text` muat di lebar maxW; diukur dengan kanvas. */
const fitCache = new Map<string, number>();
export const fitSize = (text: string, size: number, maxW: number, weight = 800): number => {
  const key = `${text}|${size}|${maxW}|${weight}`;
  const hit = fitCache.get(key);
  if (hit) return hit;
  let out = size;
  const lines = text.split("\n");
  if (typeof document !== "undefined") {
    const ctx = document.createElement("canvas").getContext("2d");
    if (ctx) {
      ctx.font = `${weight} ${size}px ${FONT}`;
      const wide = Math.max(...lines.map((l) => ctx.measureText(l).width));
      if (wide > maxW) out = Math.floor((size * maxW) / wide);
    }
  } else {
    const longest = Math.max(...lines.map((l) => l.length));
    out = Math.min(size, maxW / Math.max(1, longest * 0.72));
  }
  fitCache.set(key, out);
  return out;
};

const isLight = (hex: string) => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 150;
};

/**
 * Kata hook raksasa sebagai jendela: isi kata = `inner` (komposisi layar penuh yang bergerak pelan).
 * Pada frame `at` kata melesat membesar dan `inner` mengambil alih seluruh layar.
 */
export const HookMask: React.FC<{ text: string; size?: number; fill?: React.ReactNode; inner?: React.ReactNode; at?: number; sub?: string }> = ({ text, size = 300, fill, inner, at = 45, sub }) => {
  const t = useTheme();
  const { w, h } = useSize();
  const f = useCurrentFrame();
  const light = isLight(t.bg);
  const enter = interpolate(f, [0, 8], [1.25, 1], { ...CLAMP, easing: Easing.out(Easing.exp) });
  const zoom = f < at ? enter * interpolate(f, [8, at], [1, 1.06], CLAMP) : interpolate(f, [at, at + 14], [1.06, 14], { ...CLAMP, easing: Easing.in(Easing.exp) });
  const cover = interpolate(f, [at + 7, at + 14], [1, 0], CLAMP);
  const drift = interpolate(f, [0, at + 30], [0, -160], CLAMP);
  const subO = interpolate(f, [10, 18, at, at + 4], [0, 1, 1, 0], CLAMP);
  const fs = fitSize(text, size, w * 0.9, 900);
  const innerO = interpolate(f, [at + 6, at + 14], [0, 1], CLAMP);
  const defaultFill = (
    <AbsoluteFill style={{ background: `linear-gradient(120deg, ${t.accent} 0%, ${t.accent2} 45%, ${t.accent} 90%)`, backgroundSize: "200% 200%", backgroundPosition: `${(f * 1.4) % 200}% 50%` }}>
      <AbsoluteFill style={{ backgroundImage: `repeating-linear-gradient(135deg, rgba(255,255,255,0.18) 0 18px, transparent 18px 60px)`, transform: `translateX(${drift}px)` }} />
    </AbsoluteFill>
  );
  return (
    <AbsoluteFill style={{ isolation: "isolate" }}>
      <AbsoluteFill style={{ transform: `translateY(${f < at ? drift * 0.25 : 0}px)` }}>{fill ?? defaultFill}</AbsoluteFill>
      {inner && f >= at + 6 ? (
        <AbsoluteFill style={{ opacity: innerO }}>
          <Sequence from={at + 6} layout="none">
            {inner}
          </Sequence>
        </AbsoluteFill>
      ) : null}
      {cover > 0 ? (
        <AbsoluteFill
          style={{
            background: light ? "#ffffff" : "#000000",
            mixBlendMode: light ? "screen" : "multiply",
            opacity: cover,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              fontFamily: FONT,
              fontWeight: 900,
              fontSize: fs,
              lineHeight: 0.9,
              letterSpacing: "-0.03em",
              color: light ? "#000000" : "#ffffff",
              textAlign: "center",
              whiteSpace: "pre-line",
              transform: `scale(${zoom})`,
            }}
          >
            {text}
          </div>
        </AbsoluteFill>
      ) : null}
      {cover > 0 && light ? <AbsoluteFill style={{ background: t.bg, mixBlendMode: "multiply", opacity: cover, pointerEvents: "none" }} /> : null}
      {sub ? (
        <div style={{ position: "absolute", left: 0, right: 0, top: h / 2 + fs * 0.45 * text.split("\n").length + 40, textAlign: "center", fontFamily: FONT, fontWeight: 600, fontSize: 52, color: t.fg, opacity: subO }}>{sub}</div>
      ) : null}
    </AbsoluteFill>
  );
};

/**
 * Komposisi judul (children) tersusun dari 5x5 kepingan 3D yang merapat dari tengah ke luar dalam ~16 frame
 * (sudah terbaca sejak awal), diam, lalu (opsional) pecah terbang keluar pada frame `out`.
 */
export const HookFracture: React.FC<{ children?: React.ReactNode; grid?: number; out?: number; seed?: number }> = ({ children, grid = 5, out, seed = 3 }) => {
  const { w, h } = useSize();
  const f = useCurrentFrame();
  const cw = w / grid;
  const ch = h / grid;
  const tiles = [];
  for (let r = 0; r < grid; r++) {
    for (let c = 0; c < grid; c++) {
      const k = r * grid + c;
      const dx = c - (grid - 1) / 2;
      const dy = r - (grid - 1) / 2;
      const dist = Math.hypot(dx, dy);
      const lag = dist * 2.2;
      const p = interpolate(f, [lag, lag + 14], [0, 1], { ...CLAMP, easing: Easing.out(Easing.cubic) });
      const rx = (random(`fx${seed}${k}`) - 0.5) * 70;
      const ry = (random(`fy${seed}${k}`) - 0.5) * 70;
      const z = -260 - random(`fz${seed}${k}`) * 380;
      let tx = dx * 70 * (1 - p);
      let ty = dy * 70 * (1 - p);
      let tz = z * (1 - p);
      let rotX = rx * (1 - p);
      let rotY = ry * (1 - p);
      let op = interpolate(p, [0, 0.25], [0.55, 1], CLAMP);
      if (out !== undefined && f >= out) {
        const q = interpolate(f, [out + dist * 1.2, out + dist * 1.2 + 16], [0, 1], { ...CLAMP, easing: Easing.in(Easing.cubic) });
        const ang = Math.atan2(dy || 0.01, dx || 0.01);
        tx += Math.cos(ang) * w * 0.9 * q;
        ty += Math.sin(ang) * h * 0.6 * q;
        tz += 500 * q;
        rotX += rx * 3 * q;
        rotY += ry * 3 * q;
        op *= 1 - q;
      }
      tiles.push(
        <div
          key={k}
          style={{
            position: "absolute",
            inset: 0,
            clipPath: `inset(${r * ch - 0.5}px ${w - (c + 1) * cw - 0.5}px ${h - (r + 1) * ch - 0.5}px ${c * cw - 0.5}px)`,
            transformOrigin: `${(c + 0.5) * cw}px ${(r + 0.5) * ch}px`,
            transform: `translate3d(${tx}px, ${ty}px, ${tz}px) rotateX(${rotX}deg) rotateY(${rotY}deg)`,
            opacity: op,
          }}
        >
          <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>{children}</AbsoluteFill>
        </div>,
      );
    }
  }
  return <AbsoluteFill style={{ perspective: 1400, transformStyle: "preserve-3d" }}>{tiles}</AbsoluteFill>;
};

/**
 * Makna yang tertunda: tiap huruf dipotong jadi beberapa pita yang berserakan dan menyala acak;
 * pada frame `at` semua pita jatuh ke tempatnya sekaligus (kilat aksen) dan kata baru terbaca.
 */
export const HookReveal: React.FC<{ text: string; size?: number; at?: number; bands?: number; color?: string; seed?: number }> = ({ text, size = 230, at = 36, bands = 4, color, seed = 7 }) => {
  const t = useTheme();
  const { w } = useSize();
  const f = useCurrentFrame();
  const fs = fitSize(text, size, w * 0.88, 900);
  const chars = [...text];
  const flash = interpolate(f, [at, at + 2, at + 16], [0, 1, 0], CLAMP);
  const settle = interpolate(f, [at - 4, at], [0, 1], { ...CLAMP, easing: Easing.in(Easing.cubic) });
  return (
    <div style={{ display: "flex", justifyContent: "center", alignItems: "center", fontFamily: FONT, fontWeight: 900, fontSize: fs, lineHeight: 1, letterSpacing: "-0.02em", whiteSpace: "pre" }}>
      {chars.map((ch, i) => (
        <span key={i} style={{ position: "relative", display: "inline-block" }}>
          <span style={{ visibility: "hidden" }}>{ch}</span>
          {Array.from({ length: bands }, (_, b) => {
            const id = `${seed}-${i}-${b}`;
            const on = random(`on${id}`) * (at - 10);
            const lit = interpolate(f, [on, on + 4], [0, 1], CLAMP);
            const ox = (random(`x${id}`) - 0.5) * fs * 0.9;
            const oy = (random(`y${id}`) - 0.5) * fs * 0.7;
            const rot = (random(`r${id}`) - 0.5) * 50;
            const top = (b / bands) * 100;
            const bot = 100 - ((b + 1) / bands) * 100;
            return (
              <span
                key={b}
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  clipPath: `inset(${top}% -5% ${bot}% -5%)`,
                  transform: `translate(${ox * (1 - settle)}px, ${oy * (1 - settle)}px) rotate(${rot * (1 - settle)}deg)`,
                  color: f >= at ? color ?? t.fg : lit > 0 ? (b % 2 ? t.accent : t.fg) : "transparent",
                  opacity: f >= at ? 1 : lit * 0.85,
                  textShadow: flash > 0 ? `0 0 ${36 * flash}px ${t.accent}` : undefined,
                }}
              >
                {ch}
              </span>
            );
          })}
        </span>
      ))}
    </div>
  );
};

/* Titik-titik dari teks yang dirasterisasi di kanvas (sekali per teks/ukuran), untuk OutroGrain. */
const grainCache = new Map<string, [number, number][]>();
const textPoints = (text: string, fontSize: number, maxW: number, step: number): [number, number][] => {
  const key = `${text}|${fontSize}|${maxW}|${step}`;
  const hit = grainCache.get(key);
  if (hit) return hit;
  const pts: [number, number][] = [];
  if (typeof document !== "undefined") {
    const lines = text.split("\n");
    const cv = document.createElement("canvas");
    cv.width = Math.ceil(maxW);
    cv.height = Math.ceil(fontSize * 1.15 * lines.length + fontSize * 0.3);
    const ctx = cv.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `800 ${fontSize}px ${FONT}`;
    lines.forEach((ln, i) => ctx.fillText(ln, cv.width / 2, fontSize * 0.65 + i * fontSize * 1.15, maxW));
    const data = ctx.getImageData(0, 0, cv.width, cv.height).data;
    for (let y = 0; y < cv.height; y += step) for (let x = 0; x < cv.width; x += step) if (data[(y * cv.width + x) * 4 + 3] > 128) pts.push([x - cv.width / 2, y - cv.height / 2]);
  }
  grainCache.set(key, pts);
  return pts;
};

/**
 * Penutup: kalimat `from` buyar jadi butiran yang mendidih di dalam kotak seleksi bergaris,
 * lalu memadat jadi kata pendek `to` yang lebih besar dan menyala (ajakan / kesimpulan).
 */
export const OutroGrain: React.FC<{ from: string; to: string; size?: number; toSize?: number; delay?: number; color?: string }> = ({ from, to, size = 78, toSize = 190, delay = 0, color }) => {
  const t = useTheme();
  const { w } = useSize();
  const f = useCurrentFrame() - delay;
  const c = color ?? t.accent;
  const maxW = w * 0.9;
  const A = textPoints(from, fitSize(from, size, maxW, 800), maxW, 6);
  const fsA = fitSize(from, size, maxW, 800);
  const fsB = fitSize(to, toSize, maxW, 800);
  const B = textPoints(to, fsB, maxW, 7);
  const N = Math.min(1600, Math.max(A.length, B.length));
  const crumble = interpolate(f, [8, 17], [0, 1], { ...CLAMP, easing: Easing.out(Easing.cubic) });
  const gather = interpolate(f, [30, 44], [0, 1], { ...CLAMP, easing: Easing.inOut(Easing.cubic) });
  const crisp = interpolate(f, [44, 52], [0, 1], CLAMP);
  const box = interpolate(f, [10, 16, 40, 46], [0, 1, 1, 0], CLAMP);
  const dots = [];
  if (A.length && B.length && f >= 8 && crisp < 1) {
    for (let i = 0; i < N; i++) {
      const a = A[Math.floor((i * A.length) / N)];
      const b = B[Math.floor((i * B.length) / N)];
      const sx = (random(`gx${i}`) - 0.5) * 90 * crumble;
      const sy = (random(`gy${i}`) - 0.5) * 60 * crumble;
      const boil = Math.sin(f * 0.6 + i) * 6 * crumble * (1 - gather);
      const x = interpolate(gather, [0, 1], [a[0] + sx + boil, b[0]]);
      const y = interpolate(gather, [0, 1], [a[1] + sy - boil, b[1]]);
      dots.push(<circle key={i} cx={x} cy={y} r={gather > 0.5 ? 3.2 : 2.6} fill={gather > 0.3 ? c : t.fg} opacity={(1 - crisp) * (0.55 + 0.45 * random(`go${i}`))} />);
    }
  }
  return (
    <div style={{ position: "relative", width: maxW, height: Math.max(size * 3, toSize * 1.6), display: "flex", alignItems: "center", justifyContent: "center" }}>
      {f < 10 ? <div style={{ fontFamily: FONT, fontWeight: 800, fontSize: fsA, color: t.fg, textAlign: "center", whiteSpace: "pre-line", lineHeight: 1.15 }}>{from}</div> : null}
      {box > 0 ? (
        <div
          style={{
            position: "absolute",
            inset: "8% 2%",
            border: `2px dashed ${t.muted}`,
            borderRadius: 18,
            opacity: box * 0.8,
            backgroundImage: `repeating-linear-gradient(45deg, ${t.glow} 0 6px, transparent 6px 22px)`,
          }}
        />
      ) : null}
      <svg style={{ position: "absolute", left: "50%", top: "50%", overflow: "visible" }} width={1} height={1}>
        {dots}
      </svg>
      {crisp > 0 ? (
        <div
          style={{
            position: "absolute",
            fontFamily: FONT,
            fontWeight: 800,
            fontSize: fsB,
            lineHeight: 1.15,
            color: c,
            textAlign: "center",
            whiteSpace: "pre-line",
            opacity: crisp,
            transform: `scale(${interpolate(crisp, [0, 1], [1.04, 1])})`,
            textShadow: `0 0 ${30 * crisp}px ${t.glow}`,
          }}
        >
          {to}
        </div>
      ) : null}
    </div>
  );
};

/**
 * Penutup lockup: cincin neon besar menyusut cepat jadi lencana bulat berisi ikon (dengan pantulan),
 * lencana bergeser ke kiri, huruf `title` meluncur masuk satu per satu, lalu `tagline` beraksen muncul.
 */
export const OutroLockup: React.FC<{ title: string; tagline?: string; icon?: IconName; delay?: number }> = ({ title, tagline, icon = "bell", delay = 0 }) => {
  const t = useTheme();
  const { w } = useSize();
  const f = useCurrentFrame() - delay;
  const ts = fitSize(title, 150, w * 0.58, 800);
  const badge = ts * 1.25;
  const ringR = interpolate(f, [2, 22], [w * 0.55, badge / 2], { ...CLAMP, easing: Easing.in(Easing.cubic) });
  const over = f < 22 ? 1 : 1 + 0.18 * Math.exp(-(f - 22) / 4) * Math.cos((f - 22) * 0.9);
  const solid = f >= 22;
  const iconIn = interpolate(f, [22, 28], [0, 1], CLAMP);
  const slide = interpolate(f, [34, 50], [0, 1], { ...CLAMP, easing: Easing.inOut(Easing.cubic) });
  const titleW = textWidth(title, ts, 800);
  const gap = 34;
  // Lockup akhir (lencana + celah + judul) berada di tengah: lencana bergeser ke kiri sebesar setengah (celah + judul).
  const shift = (-(titleW + gap) / 2) * slide;
  const titleLeft = (badge + gap - titleW) / 2; // tepi kiri judul relatif ke tengah
  const tagO = interpolate(f, [76, 88], [0, 1], CLAMP);
  return (
    <div style={{ position: "relative", width: w, height: badge * 3, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ position: "absolute", left: "50%", top: "50%", transform: `translate(calc(-50% + ${shift}px), -50%) scale(${over})` }}>
        {solid ? (
          <div style={{ width: badge, height: badge, borderRadius: "50%", background: t.accent, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: `0 0 40px ${t.glow}` }}>
            <div style={{ opacity: iconIn, transform: `scale(${0.6 + 0.4 * iconIn})` }}>
              <Icon name={icon} size={badge * 0.55} color={t.bg} />
            </div>
          </div>
        ) : (
          <svg width={ringR * 2 + 40} height={ringR * 2 + 40} viewBox={`${-ringR - 20} ${-ringR - 20} ${ringR * 2 + 40} ${ringR * 2 + 40}`} style={{ overflow: "visible" }}>
            <circle r={ringR} fill="none" stroke={t.accent} strokeWidth={Math.max(10, ringR * 0.09)} strokeDasharray={`${ringR * 5.6} ${ringR * 0.7}`} transform={`rotate(${f * 9})`} style={{ filter: `drop-shadow(0 0 18px ${t.accent})` }} />
          </svg>
        )}
      </div>
      <div style={{ position: "absolute", left: "50%", top: "50%", transform: `translate(${titleLeft}px, -50%)`, display: "flex", fontFamily: FONT, fontWeight: 800, fontSize: ts, color: t.fg, whiteSpace: "pre" }}>
        {[...title].map((ch, i) => {
          const s = 50 + i * 2.5;
          const p = interpolate(f, [s, s + 8], [0, 1], { ...CLAMP, easing: Easing.out(Easing.cubic) });
          return (
            <span key={i} style={{ display: "inline-block", opacity: p, transform: `translateX(${(1 - p) * -40}px)`, clipPath: "inset(-10% -10% -10% -10%)" }}>
              {ch}
            </span>
          );
        })}
      </div>
      {tagline ? (
        <div style={{ position: "absolute", left: 0, right: 0, top: `calc(50% + ${badge * 0.75}px)`, textAlign: "center", fontFamily: FONT, fontWeight: 600, fontSize: 50, color: t.accent, opacity: tagO, transform: `translateY(${(1 - tagO) * 20}px)`, padding: "0 60px" }}>
          {tagline}
        </div>
      ) : null}
    </div>
  );
};

/**
 * Rekap 3 kata: tiga baris tulisan neon berongga di dinding gelap miring, baris ganjil/genap bergulir berlawanan,
 * menyala bergiliran; pada frame `off` (opsional) padam baris demi baris.
 */
export const OutroMarquee: React.FC<{ words: [string, string, string] | string[]; size?: number; off?: number; speed?: number }> = ({ words, size = 190, off, speed = 6 }) => {
  const t = useTheme();
  const { w, h } = useSize();
  const f = useCurrentFrame();
  const rows = words.slice(0, 3);
  return (
    <AbsoluteFill style={{ background: "#0b0a0f", overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          backgroundImage:
            "repeating-linear-gradient(0deg, rgba(255,255,255,0.05) 0 2px, transparent 2px 64px), repeating-linear-gradient(90deg, rgba(255,255,255,0.035) 0 2px, transparent 2px 128px)",
        }}
      />
      <AbsoluteFill style={{ transform: "rotate(-8deg) scale(1.25)", justifyContent: "center", gap: size * 0.35 }}>
        {rows.map((word, r) => {
          const ign = interpolate(f, [r * 6, r * 6 + 6], [0, 1], CLAMP);
          const down = off === undefined ? 1 : interpolate(f, [off + r * 6, off + r * 6 + 4], [1, 0], CLAMP);
          const phase = (Math.floor(f / 10) + r) % 3 === 0 ? 1 : 0.45;
          const lit = ign * down * phase;
          const dir = r % 2 ? 1 : -1;
          const unit = `${word.toUpperCase()}   ·   `;
          const unitW = textWidth(unit, size, 900);
          const x = ((f * speed * dir) % unitW) - unitW;
          const col = r === 1 ? t.accent2 : t.accent;
          return (
            <div key={r} style={{ whiteSpace: "pre", transform: `translateX(${x}px)`, fontFamily: FONT, fontWeight: 900, fontSize: size, lineHeight: 1, color: "transparent", WebkitTextStroke: `4px ${lit > 0.5 ? col : "rgba(255,255,255,0.22)"}`, textShadow: lit > 0.5 ? `0 0 18px ${col}, 0 0 50px ${col}` : "none", opacity: 0.35 + 0.65 * ign * down }}>
              {unit.repeat(Math.ceil((w * 2.4) / unitW) + 1)}
            </div>
          );
        })}
      </AbsoluteFill>
      <AbsoluteFill style={{ background: `radial-gradient(ellipse at 50% 50%, transparent 40%, rgba(0,0,0,${h > w ? 0.55 : 0.45}) 100%)` }} />
    </AbsoluteFill>
  );
};
