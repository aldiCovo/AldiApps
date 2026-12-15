// Kit gaya Pixel Retro: efek pixel art dari pixelfx (src/pixelfx, MIT, github.com/patch-gg/pixelfx),
// huruf piksel (Pixelify Sans & Press Start 2P, OFL), sprite pixel art dari teks, dan layar CRT.
// Dipakai kode yang ditulis Claude di src/generated/Scenes.tsx: import { ... } from "../auto/pixel".
import React, { useLayoutEffect, useRef } from "react";
import { AbsoluteFill, continueRender, delayRender, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { clearFrame, composite, createFrame, createFx, type FxInstance } from "../pixelfx/core/index.js";
import { effects } from "../pixelfx/fx/index.js";
import { useSize, useTheme } from "./kit";

/* ============================== Huruf piksel ============================== */

export const PIXEL_FONT = '"PixelifySans", "Segoe UI", sans-serif';
export const ARCADE_FONT = '"PressStart2P", monospace';

if (typeof document !== "undefined" && typeof FontFace !== "undefined") {
  const handle = delayRender("Memuat huruf piksel");
  const fonts = [
    new FontFace("PixelifySans", `url(${staticFile("fonts/PixelifySans-Variable.ttf")})`, { weight: "400 700" }),
    new FontFace("PressStart2P", `url(${staticFile("fonts/PressStart2P-Regular.ttf")})`),
  ];
  Promise.all(fonts.map((f) => f.load()))
    .then((loaded) => loaded.forEach((f) => (document.fonts as unknown as { add(x: FontFace): void }).add(f)))
    .catch(() => undefined)
    .finally(() => continueRender(handle));
}

/** Langkah 12 fps ala sprite: f dibulatkan ke bawah per `step` frame. */
const stepped = (f: number, step = 2.5) => Math.floor(f / step) * step;

/**
 * Teks piksel: kata muncul bergiliran dengan gerak patah-patah (12 fps) dan bayangan keras.
 * *bintang* = warna aksen, "\n" = baris baru. arcade = huruf Press Start 2P (lebar, cocok 1-3 kata).
 */
export const PixelText: React.FC<{
  text: string;
  delay?: number;
  stagger?: number;
  size?: number;
  color?: string;
  accent?: string;
  arcade?: boolean;
  align?: "center" | "left";
  maxWidth?: number;
}> = ({ text, delay = 0, stagger = 4, size = 110, color, accent, arcade = false, align = "center", maxWidth = 960 }) => {
  const t = useTheme();
  const f = stepped(useCurrentFrame());
  let idx = 0;
  let inAccent = false;
  const shadow = Math.max(4, Math.round(size / 14));
  return (
    <div
      style={{
        fontFamily: arcade ? ARCADE_FONT : PIXEL_FONT,
        fontWeight: 700,
        fontSize: arcade ? size * 0.62 : size,
        lineHeight: arcade ? 1.35 : 1.05,
        textAlign: align,
        maxWidth,
        color: color ?? t.fg,
        textShadow: `${shadow}px ${shadow}px 0 rgba(0,0,0,0.55)`,
      }}
    >
      {text.split("\n").map((line, li) => (
        <div key={li}>
          {line
            .split(/\s+/)
            .filter(Boolean)
            .map((raw, wi) => {
              if (raw.startsWith("*")) inAccent = true;
              const isAccent = inAccent;
              if (raw.endsWith("*") && raw.length > 1) inAccent = false;
              const i = idx++;
              const local = f - delay - i * stagger;
              const shown = local >= 0;
              const hop = local >= 0 && local < 5 ? -0.18 : 0;
              return (
                <span
                  key={wi}
                  style={{
                    display: "inline-block",
                    marginRight: "0.28em",
                    visibility: shown ? "visible" : "hidden",
                    transform: `translateY(${hop}em)`,
                    color: isAccent ? accent ?? t.accent2 : undefined,
                  }}
                >
                  {raw.replace(/\*/g, "")}
                </span>
              );
            })}
        </div>
      ))}
    </div>
  );
};

/* ============================== Sprite pixel art ============================== */

/**
 * Sprite pixel art dari baris teks: setiap karakter = 1 piksel, "." atau " " = transparan, warna dari `colors`.
 * Contoh: <PixelArt px={14} colors={{ k: "#1a1a1a", y: "#ffd23f" }} rows={["..kkkk..", ".kyyyyk.", "kyykkyyk"]} />
 * bob = naik-turun 2 piksel (langkah 12 fps), pop = muncul membesar patah-patah pada frame `delay`.
 */
export const PixelArt: React.FC<{ rows: string[]; colors: Record<string, string>; px?: number; delay?: number; bob?: boolean; flip?: boolean }> = ({
  rows,
  colors,
  px = 12,
  delay = 0,
  bob = false,
  flip = false,
}) => {
  const f = stepped(useCurrentFrame());
  const w = Math.max(...rows.map((r) => r.length));
  const h = rows.length;
  const local = f - delay;
  if (local < 0) return null;
  const scale = local < 2.5 ? 0.6 : local < 5 ? 1.12 : 1;
  const y = bob ? (Math.floor(local / 10) % 2 === 0 ? 0 : -2 * px) : 0;
  const rects: React.ReactNode[] = [];
  rows.forEach((row, ry) => {
    let rx = 0;
    while (rx < row.length) {
      const ch = row[rx];
      let len = 1;
      while (rx + len < row.length && row[rx + len] === ch) len++;
      const c = colors[ch];
      if (c) rects.push(<rect key={`${ry}-${rx}`} x={rx} y={ry} width={len} height={1} fill={c} />);
      rx += len;
    }
  });
  return (
    <svg
      width={w * px}
      height={h * px}
      viewBox={`0 0 ${w} ${h}`}
      shapeRendering="crispEdges"
      style={{ display: "block", overflow: "visible", transform: `translateY(${y}px) scale(${flip ? -scale : scale}, ${scale})` }}
    >
      {rects}
    </svg>
  );
};

/* ============================== Efek pixelfx ============================== */

type Fx = { meta: { size: [number, number]; origin: [number, number]; duration: number; loop?: boolean; name: string } };
const FX = effects as Record<string, Fx>;

/** Id efek yang tersedia, mis. "fire/campfire", "ui/confetti", "weather/rain". */
export const PIXEL_FX_IDS = Object.keys(FX);

const isScreen = (m: Fx["meta"]) => m.size[0] >= 320 && Math.abs(m.size[0] / m.size[1] - 16 / 9) < 0.05;

// Cahaya yang terpotong tepi kanvas memudar halus agar tidak terlihat kotak (dari tools/lib/fxlib.mjs pixelfx).
function edgeFade(fr: { w: number; h: number; light: Uint32Array }, E = 8) {
  const { w, h, light: L } = fr;
  for (let y = 0; y < h; y++) {
    const ey = Math.min(y, h - 1 - y);
    for (let x = 0; x < w; x++) {
      const e = Math.min(ey, x, w - 1 - x);
      if (e >= E) {
        x = w - 1 - E;
        continue;
      }
      const i = y * w + x;
      const l = L[i];
      if (!(l & 0xffffff)) continue;
      const u = (e + 0.5) / E;
      const k = u * u * (3 - 2 * u);
      L[i] = (l & 0xff000000) | Math.round((l & 255) * k) | (Math.round(((l >>> 8) & 255) * k) << 8) | (Math.round(((l >>> 16) & 255) * k) << 16);
    }
  }
}

// Simulasi pixelfx berjalan maju per frame; cache per efek agar frame berurutan tidak menghitung ulang dari nol.
type Sim = { inst: FxInstance; step: number };
const sims = new Map<string, Sim>();

/**
 * Efek pixel art pixelfx (api, ledakan, air, cuaca, UI game, koin, makhluk kecil, transisi).
 * Titik asal efek (biasanya titik tanah/pusat) ditaruh di (x, y) kanvas; `scale` = ukuran 1 piksel efek (4-10).
 * fill = isi seluruh layar (untuk weather/* dan transitions/*). start = frame mulai (relatif shot).
 * Efek "once" berhenti di frame terakhirnya; efek "loop" berulang tanpa sambungan.
 */
export const PixelFx: React.FC<{
  id: string;
  x?: number;
  y?: number;
  scale?: number;
  start?: number;
  seed?: number;
  flip?: boolean;
  fill?: boolean;
  speed?: number;
  opacity?: number;
  options?: Record<string, unknown>;
}> = ({ id, x, y, scale = 6, start = 0, seed, flip = false, fill = false, speed = 1, opacity = 1, options }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { w: W, h: H } = useSize();
  const ref = useRef<HTMLCanvasElement>(null);
  const mod = FX[id];
  const step = Math.max(0, Math.floor((frame - start) * speed));
  const meta = mod?.meta;
  useLayoutEffect(() => {
    const cv = ref.current;
    if (!cv || !mod || !meta) return;
    const [w, h] = meta.size;
    const [ox, oy] = meta.origin;
    const key = JSON.stringify([id, seed, flip, options, speed, fps]);
    let sim = sims.get(key);
    if (!sim || sim.step > step) {
      sim = { inst: createFx(mod, { x: ox, y: oy, flip, ...(seed !== undefined ? { seed } : {}), ...(options ?? {}) }), step: 0 };
      sims.set(key, sim);
    }
    while (sim.step < step) {
      sim.inst.update(1 / fps);
      sim.step++;
    }
    const fr = createFrame(w, h);
    clearFrame(fr);
    sim.inst.draw(fr);
    if (!isScreen(meta)) edgeFade(fr);
    const rgba = composite(fr, new Uint8ClampedArray(w * h * 4), null);
    const ctx = cv.getContext("2d");
    if (ctx) ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
  });
  if (!mod || !meta || frame < start) return null;
  const [w, h] = meta.size;
  const [ox, oy] = meta.origin;
  const k = fill ? Math.max(W / w, H / h) : scale;
  const left = fill ? (W - w * k) / 2 : (x ?? W / 2) - ox * k;
  const top = fill ? (H - h * k) / 2 : (y ?? H / 2) - oy * k;
  return (
    <canvas
      ref={ref}
      width={w}
      height={h}
      style={{ position: "absolute", left, top, width: w * k, height: h * k, imageRendering: "pixelated", opacity, pointerEvents: "none" }}
    />
  );
};

/* ============================== Layar retro ============================== */

/**
 * Latar game retro penuh layar: langit gradasi berpita (tanpa gradasi halus), bintang berkedip, tanah berpetak.
 * Taruh sebagai anak pertama konten shot. sky: "night" | "dusk" | "day" | "cave".
 */
export const PixelBackdrop: React.FC<{ sky?: "night" | "dusk" | "day" | "cave"; ground?: boolean; stars?: boolean }> = ({ sky = "night", ground = true, stars }) => {
  const f = stepped(useCurrentFrame(), 5);
  const { w, h } = useSize();
  const bands: Record<string, string[]> = {
    night: ["#0b0d2a", "#14174a", "#1f2366", "#2c2f7e"],
    dusk: ["#2b1748", "#5a2464", "#a8366e", "#f2715a"],
    day: ["#4aa3ff", "#66b8ff", "#8fd0ff", "#c4ecff"],
    cave: ["#120c14", "#1d141f", "#2a1d2b", "#3a2a38"],
  };
  const b = bands[sky];
  const groundY = h * (w > h ? 0.82 : 0.78);
  const showStars = stars ?? (sky === "night" || sky === "dusk");
  const P = Math.round(w / 135); // ukuran piksel latar
  return (
    <AbsoluteFill style={{ background: b[0] }}>
      {b.map((c, i) => (
        <div key={i} style={{ position: "absolute", left: 0, right: 0, top: (groundY * i) / b.length, height: groundY / b.length + 1, background: c }} />
      ))}
      {showStars
        ? Array.from({ length: 40 }, (_, i) => {
            const sx = Math.floor(((i * 97) % 131) / 131 * (w / P)) * P;
            const sy = Math.floor(((i * 61) % 89) / 89 * (groundY * 0.7 / P)) * P;
            const on = (i + Math.floor(f / 10)) % 5 !== 0;
            return <div key={i} style={{ position: "absolute", left: sx, top: sy, width: P, height: P, background: "#fff6c8", opacity: on ? 0.9 : 0.25 }} />;
          })
        : null}
      {ground ? (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: groundY,
            bottom: 0,
            background: sky === "cave" ? "#2b2030" : "#3c7d3a",
            backgroundImage: `linear-gradient(90deg, rgba(0,0,0,0.18) 50%, transparent 50%), linear-gradient(rgba(0,0,0,0.18) 50%, transparent 50%)`,
            backgroundSize: `${P * 8}px ${P * 8}px`,
            borderTop: `${P * 2}px solid ${sky === "cave" ? "#4a3a4e" : "#6cc04a"}`,
          }}
        />
      ) : null}
    </AbsoluteFill>
  );
};

/** Lapisan CRT: garis pindai, sedikit kedip, dan sudut gelap. Taruh sebagai anak TERAKHIR konten shot. */
export const Crt: React.FC<{ strength?: number }> = ({ strength = 1 }) => {
  const f = useCurrentFrame();
  const flicker = 0.97 + 0.03 * Math.sin(f * 1.7);
  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <AbsoluteFill
        style={{
          backgroundImage: "repeating-linear-gradient(0deg, rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 2px, transparent 2px, transparent 5px)",
          opacity: 0.55 * strength * flicker,
        }}
      />
      <AbsoluteFill style={{ background: "radial-gradient(ellipse at center, rgba(0,0,0,0) 60%, rgba(0,0,0,0.55) 100%)", opacity: strength }} />
    </AbsoluteFill>
  );
};

/** Kotak dialog/HUD game: bingkai piksel dua lapis, teks muncul huruf demi huruf (seperti RPG). */
export const PixelBox: React.FC<{ text?: string; title?: string; delay?: number; cps?: number; w?: number; size?: number; children?: React.ReactNode }> = ({
  text,
  title,
  delay = 0,
  cps = 30,
  w = 900,
  size = 48,
  children,
}) => {
  const f = useCurrentFrame() - delay;
  const { fps } = useVideoConfig();
  if (f < 0) return null;
  const n = text ? Math.floor((f / fps) * cps) : 0;
  const open = f < 3 ? 0.3 : f < 6 ? 0.8 : 1;
  return (
    <div
      style={{
        width: w,
        boxSizing: "border-box",
        padding: "34px 40px",
        background: "#101028",
        color: "#ffffff",
        fontFamily: PIXEL_FONT,
        fontWeight: 600,
        fontSize: size,
        lineHeight: 1.3,
        border: "8px solid #ffffff",
        boxShadow: "0 0 0 8px #101028, 0 0 0 14px #5a5af0, 12px 12px 0 14px rgba(0,0,0,0.45)",
        transform: `scaleY(${open})`,
      }}
    >
      {title ? <div style={{ fontFamily: ARCADE_FONT, fontSize: size * 0.5, color: "#ffd23f", marginBottom: 18 }}>{title}</div> : null}
      {text ? (
        <span>
          {text.slice(0, n)}
          {n < text.length && Math.floor(f / 8) % 2 === 0 ? "▌" : ""}
        </span>
      ) : null}
      {children}
    </div>
  );
};
