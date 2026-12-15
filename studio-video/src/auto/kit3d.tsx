// Kit "3D Ringan": adegan 3D sederhana (three.js lewat @remotion/three) untuk kode yang ditulis Claude.
// Semua gerak dihitung dari frame (bukan jam/realtime), sehingga setiap frame bisa dirender terpisah & paralel.
// Fisika (Drop) disimulasikan deterministik dengan Rapier: langkah tetap 1/fps, dihitung sekali lalu dibaca per frame.
// Tema terang: bloom hanya untuk benda glow (emisif > 1), bukan latar putih.
// Pengaturan efek sengaja ringan (bloom + vignette, bayangan 1024, tanpa MSAA/depth of field): render di CPU tetap wajar.
import RAPIER from "@dimforge/rapier3d-compat";
import { useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, Vignette } from "@react-three/postprocessing";
import { ThreeCanvas } from "@remotion/three";
import React, { useEffect, useMemo, useState } from "react";
import { continueRender, delayRender, Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import * as THREE from "three";
import { FONT } from "./kit";
import { isLand } from "./landmask";

type V3 = [number, number, number];

let rapierReady: Promise<void> | null = null;
let rapierOk = false;

/* ============================== Panggung ============================== */

export type Theme3D = "night" | "day" | "studio" | "space";
const THEMES: Record<Theme3D, { bg: string; floor: string; grid: [string, string] | null; fog: [number, number]; amb: number; sun: number; sky: string; ground: string; bloom: number; dark: boolean }> = {
  night: { bg: "#0b0a1f", floor: "#1b1840", grid: ["#3a3480", "#24205a"], fog: [10, 30], amb: 0.35, sun: 2.2, sky: "#8f86ff", ground: "#1b1840", bloom: 1.2, dark: true },
  day: { bg: "#cfe8ff", floor: "#eef2f7", grid: null, fog: [14, 40], amb: 0.55, sun: 2.4, sky: "#ffffff", ground: "#c9d6e6", bloom: 0.6, dark: false },
  studio: { bg: "#f3eee6", floor: "#efe8dd", grid: null, fog: [12, 36], amb: 0.6, sun: 2.0, sky: "#fff7ec", ground: "#d9cbb6", bloom: 0.5, dark: false },
  space: { bg: "#03030a", floor: "#000000", grid: null, fog: [30, 80], amb: 0.15, sun: 2.6, sky: "#9fb4ff", ground: "#000000", bloom: 1.4, dark: true },
};

export type Camera3D = {
  /** Posisi kamera di awal shot. */
  from: V3;
  /** Posisi kamera di akhir shot (kosong = diam di `from`). */
  to?: V3;
  /** Titik yang dilihat kamera (bawaan [0, 1, 0]). */
  look?: V3;
  /** Titik yang dilihat di akhir shot (kosong = sama dengan look). */
  lookTo?: V3;
  /** Berputar mengelilingi titik look sejauh sudut ini (radian) selama shot. */
  orbit?: number;
  fov?: number;
  /** Lama gerak kamera dalam frame (bawaan: durasi shot/Sequence). */
  dur?: number;
};

const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const CameraRig: React.FC<{ cam: Camera3D }> = ({ cam }) => {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const t = interpolate(frame, [0, Math.max(1, cam.dur ?? durationInFrames)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.inOut(Easing.cubic),
  });
  const look = lerp3(cam.look ?? [0, 1, 0], cam.lookTo ?? cam.look ?? [0, 1, 0], t);
  let p = lerp3(cam.from, cam.to ?? cam.from, t);
  if (cam.orbit) {
    const a = cam.orbit * t;
    const dx = p[0] - look[0];
    const dz = p[2] - look[2];
    p = [look[0] + dx * Math.cos(a) - dz * Math.sin(a), p[1], look[2] + dx * Math.sin(a) + dz * Math.cos(a)];
  }
  // Diatur langsung saat render (bukan di useEffect): Remotion memotret frame tepat setelah render.
  if (cam.fov && camera.fov !== cam.fov) {
    camera.fov = cam.fov;
    camera.updateProjectionMatrix();
  }
  camera.position.set(...p);
  camera.lookAt(...look);
  camera.updateMatrixWorld();
  return null;
};

const Stars: React.FC<{ count?: number; color?: string }> = ({ count = 900, color = "#ffffff" }) => {
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    let s = 1;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < count; i++) {
      const v = new THREE.Vector3(rnd(), rnd(), rnd()).normalize().multiplyScalar(40 + 20 * Math.abs(rnd()));
      pos.set([v.x, v.y, v.z], i * 3);
    }
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    return g;
  }, [count]);
  return (
    <points geometry={geo}>
      <pointsMaterial color={color} size={0.12} sizeAttenuation />
    </points>
  );
};

/**
 * Panggung 3D satu shot (penuh layar). Taruh PERTAMA di isi shot; teks 2D kit (Kinetic, Card, Counter) boleh di atasnya.
 * theme: night (gelap ungu, lantai bergaris) | day (langit cerah) | studio (krem terang) | space (bintang, tanpa lantai).
 */
export const Stage3D: React.FC<{
  theme?: Theme3D;
  camera?: Camera3D;
  floor?: boolean;
  /** Efek cahaya (bloom + vignette). Bawaan true. */
  glow?: boolean;
  children?: React.ReactNode;
}> = ({ theme = "night", camera = { from: [0, 3.5, 11] }, floor = theme !== "space", glow = true, children }) => {
  const { width, height } = useVideoConfig();
  const th = THEMES[theme];
  // Mesin fisika dimuat SEBELUM kanvas dipasang: kanvas three tidak menggambar ulang sendiri saat state di dalamnya
  // berubah belakangan, jadi Drop harus bisa menghitung simulasinya langsung pada render pertama.
  const [handle] = useState(() => (rapierOk ? null : delayRender("Memuat mesin fisika")));
  const [ok, setOk] = useState(rapierOk);
  useEffect(() => {
    if (ok) return;
    rapierReady ??= RAPIER.init().then(() => {
      rapierOk = true;
    });
    rapierReady.then(() => {
      setOk(true);
      if (handle !== null) continueRender(handle);
    });
  }, [ok, handle]);
  // Kanvas vertikal sempit: sudut pandang lebih lebar agar benda tidak terpotong.
  const fov = camera.fov ?? (height > width ? 55 : 38);
  if (!ok) return null;
  return (
    <ThreeCanvas width={width} height={height} shadows camera={{ fov, position: camera.from }} style={{ position: "absolute", inset: 0 }}>
      <color attach="background" args={[th.bg]} />
      <fog attach="fog" args={[th.bg, th.fog[0], th.fog[1]]} />
      <ambientLight intensity={th.amb} />
      <hemisphereLight args={[th.sky, th.ground, 0.6]} />
      <directionalLight
        position={[5, 9, 4]}
        intensity={th.sun}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-8}
        shadow-camera-right={8}
        shadow-camera-top={8}
        shadow-camera-bottom={-8}
        shadow-bias={-0.0004}
      />
      <CameraRig cam={{ ...camera, fov }} />
      {theme === "space" ? <Stars /> : null}
      {floor ? (
        <>
          <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
            <planeGeometry args={[80, 80]} />
            <meshStandardMaterial color={th.floor} roughness={0.95} />
          </mesh>
          {th.grid ? <gridHelper args={[80, 80, th.grid[0], th.grid[1]]} position={[0, 0.003, 0]} /> : null}
        </>
      ) : null}
      {children}
      {glow ? (
        <EffectComposer multisampling={0}>
          <Bloom intensity={th.bloom} luminanceThreshold={th.dark ? 0.75 : 1} mipmapBlur />
          <Vignette darkness={th.dark ? 0.55 : 0.3} />
        </EffectComposer>
      ) : (
        <></>
      )}
    </ThreeCanvas>
  );
};

/* ============================== Benda ============================== */

export type Shape3D = "box" | "sphere" | "cylinder" | "cone" | "torus" | "ico" | "capsule" | "ring" | "pyramid";

const Geometry: React.FC<{ shape: Shape3D }> = ({ shape }) => {
  switch (shape) {
    case "sphere":
      return <sphereGeometry args={[0.5, 40, 24]} />;
    case "cylinder":
      return <cylinderGeometry args={[0.5, 0.5, 1, 40]} />;
    case "cone":
      return <coneGeometry args={[0.5, 1, 40]} />;
    case "pyramid":
      return <coneGeometry args={[0.6, 1, 4]} />;
    case "torus":
      return <torusGeometry args={[0.4, 0.13, 20, 60]} />;
    case "ring":
      return <torusGeometry args={[0.5, 0.03, 12, 90]} />;
    case "ico":
      return <icosahedronGeometry args={[0.5, 0]} />;
    case "capsule":
      return <capsuleGeometry args={[0.3, 0.5, 8, 20]} />;
    default:
      return <boxGeometry args={[1, 1, 1]} />;
  }
};

/** Skala muncul memantul mulai frame `at` (pop-in). */
const usePop = (at: number | undefined) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (at === undefined) return 1;
  return spring({ frame: frame - at, fps, config: { damping: 11, mass: 0.7 } });
};

/**
 * Satu benda 3D. size = angka (kubus/bola seragam) atau [x, y, z]. at = frame muncul (pop-in memantul).
 * spin = putaran sumbu Y (radian/detik). bob = naik-turun lembut. glow = bercahaya (0-4, kena bloom).
 */
export const Obj: React.FC<{
  shape?: Shape3D;
  color?: string;
  pos?: V3;
  rot?: V3;
  size?: number | V3;
  at?: number;
  spin?: number;
  bob?: number;
  glow?: number;
  metal?: number;
  rough?: number;
  opacity?: number;
  children?: React.ReactNode;
}> = ({ shape = "box", color = "#7b4dff", pos = [0, 0.5, 0], rot = [0, 0, 0], size = 1, at, spin = 0, bob = 0, glow = 0, metal = 0.1, rough = 0.4, opacity = 1, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pop = usePop(at);
  const s: V3 = typeof size === "number" ? [size, size, size] : size;
  const t = frame / fps;
  return (
    <group position={[pos[0], pos[1] + Math.sin(t * 2.2) * bob, pos[2]]} rotation={[rot[0], rot[1] + spin * t, rot[2]]} scale={pop}>
      <mesh scale={s} castShadow receiveShadow>
        <Geometry shape={shape} />
        <meshStandardMaterial
          color={color}
          roughness={rough}
          metalness={metal}
          emissive={glow ? color : "#000000"}
          emissiveIntensity={glow}
          toneMapped={!glow}
          transparent={opacity < 1}
          opacity={opacity}
        />
      </mesh>
      {children}
    </group>
  );
};

/* ============================== Teks 3D (papan teks yang selalu menghadap kamera) ============================== */

/**
 * Teks di dunia 3D (sprite: selalu menghadap kamera). size = tinggi huruf dalam satuan dunia.
 * pill = latar kapsul berwarna di belakang teks. at = frame muncul.
 */
export const Label3D: React.FC<{ text: string; pos?: V3; size?: number; color?: string; pill?: string; weight?: number; at?: number }> = ({
  text,
  pos = [0, 2, 0],
  size = 0.45,
  color = "#ffffff",
  pill,
  weight = 800,
  at,
}) => {
  // Konteks React biasa tidak menembus kanvas three (reconciler terpisah), jadi huruf memakai FONT kit.
  const font = FONT;
  const pop = usePop(at);
  const { tex, aspect } = useMemo(() => {
    const px = 128;
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d")!;
    const f = `${weight} ${px}px ${font}`;
    ctx.font = f;
    const w = Math.ceil(ctx.measureText(text).width + px * (pill ? 0.9 : 0.2));
    c.width = w;
    c.height = Math.ceil(px * 1.45);
    ctx.font = f;
    if (pill) {
      ctx.fillStyle = pill;
      const r = c.height / 2;
      ctx.beginPath();
      ctx.roundRect(0, 0, w, c.height, r);
      ctx.fill();
    }
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, w / 2, c.height / 2 + px * 0.04);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return { tex: t, aspect: w / c.height };
  }, [text, color, pill, weight, font]);
  const h = size * 1.45;
  return (
    <sprite position={pos} scale={[h * aspect * pop, h * pop, 1]}>
      <spriteMaterial map={tex} transparent depthWrite={false} toneMapped={false} fog={false} />
    </sprite>
  );
};

/* ============================== Grafik batang 3D ============================== */

/**
 * Grafik batang 3D yang tumbuh satu per satu. values: [{ label, value, color? }]. height = tinggi batang terbesar.
 * Angka di atas batang ikut berjalan; unit ditempel di belakang angka (mis. " jt"). Taruh di tengah panggung (x = 0).
 */
export const Bars3D: React.FC<{
  values: { label: string; value: number; color?: string }[];
  height?: number;
  gap?: number;
  delay?: number;
  stagger?: number;
  unit?: string;
  labelColor?: string;
  decimals?: number;
}> = ({ values, height = 4, gap = 1.4, delay = 0, stagger = 8, unit = "", labelColor = "#ffffff", decimals = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const max = Math.max(...values.map((v) => v.value), 1e-9);
  const colors = ["#7b4dff", "#ffd23f", "#ff5a36", "#22d3ee", "#34d399", "#f472b6"];
  return (
    <group position={[(-(values.length - 1) * gap) / 2, 0, 0]}>
      {values.map((v, i) => {
        const g = spring({ frame: frame - delay - i * stagger, fps, config: { damping: 16, mass: 0.9 } });
        const h = Math.max(0.001, (v.value / max) * height * g);
        const n = v.value * g;
        return (
          <group key={i} position={[i * gap, 0, 0]}>
            <mesh position={[0, h / 2, 0]} scale={[0.8, h, 0.8]} castShadow receiveShadow>
              <boxGeometry args={[1, 1, 1]} />
              <meshStandardMaterial color={v.color ?? colors[i % colors.length]} roughness={0.35} />
            </mesh>
            <Label3D text={`${n.toFixed(decimals)}${unit}`} pos={[0, h + 0.45, 0]} size={0.32} color={labelColor} />
            <Label3D text={v.label} pos={[0, -0.01 + 0.3, 0.9]} size={0.26} color={labelColor} pill="rgba(0,0,0,0.35)" />
          </group>
        );
      })}
    </group>
  );
};

/* ============================== Bola dunia ============================== */

/** Titik di permukaan bola untuk lintang/bujur (derajat). */
const latLon = (lat: number, lon: number, r: number): V3 => {
  const phi = ((90 - lat) * Math.PI) / 180;
  const th = ((lon + 180) * Math.PI) / 180;
  return [-r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th)];
};

/** Titik-titik daratan di permukaan bola (sampel Fibonacci merata, hanya yang jatuh di darat). Dihitung sekali. */
const landCache = new Map<string, Float32Array>();
const landDots = (radius: number, count: number) => {
  const key = `${radius}:${count}`;
  const hit = landCache.get(key);
  if (hit) return hit;
  const out: number[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count;
    const lat = (Math.asin(y) * 180) / Math.PI;
    const lon = ((((i * golden * 180) / Math.PI) % 360) + 360) % 360 - 180;
    if (isLand(lat, lon)) out.push(...latLon(lat, lon, radius));
  }
  const arr = new Float32Array(out);
  landCache.set(key, arr);
  return arr;
};

/** Tekstur titik bulat untuk pointsMaterial (titik bawaan WebGL berbentuk kotak). */
let dotTex: THREE.Texture | null = null;
const roundDot = () => {
  if (dotTex) return dotTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(32, 32, 28, 0, Math.PI * 2);
  ctx.fill();
  dotTex = new THREE.CanvasTexture(c);
  return dotTex;
};

/**
 * Bola dunia dengan benua dari titik-titik bercahaya (Natural Earth) + garis lintang-bujur tipis, berputar pelan.
 * markers: titik + label yang muncul di frame `at`. land=false: hanya garis (gaya hologram polos).
 * focus = [lat, lon]: bola diputar sehingga titik itu menghadap kamera (yang berada di depan, sumbu +Z).
 */
export const Globe: React.FC<{
  pos?: V3;
  radius?: number;
  color?: string;
  line?: string;
  spin?: number;
  focus?: [number, number];
  markers?: { lat: number; lon: number; label?: string; color?: string; at?: number }[];
  land?: boolean;
  landColor?: string;
}> = ({ pos = [0, 2.2, 0], radius = 2, color = "#16135a", line = "#7b8cff", spin = 0.15, focus, markers = [], land = true, landColor = "#9fe7ff" }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const grid = useMemo(() => {
    const pts: number[] = [];
    const seg = 72;
    for (let lat = -60; lat <= 60; lat += 30)
      for (let k = 0; k < seg; k++) pts.push(...latLon(lat, (k / seg) * 360 - 180, radius * 1.002), ...latLon(lat, ((k + 1) / seg) * 360 - 180, radius * 1.002));
    for (let lon = -180; lon < 180; lon += 30)
      for (let k = 0; k < seg; k++) pts.push(...latLon((k / seg) * 180 - 90, lon, radius * 1.002), ...latLon(((k + 1) / seg) * 180 - 90, lon, radius * 1.002));
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return g;
  }, [radius]);
  const dots = useMemo(() => {
    if (!land) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(landDots(radius * 1.004, 42000), 3));
    return g;
  }, [radius, land]);
  // Putaran: tanpa focus berputar terus; dengan focus berputar menuju bujur itu lalu berhenti.
  const baseY = focus ? -((focus[1] + 90) * Math.PI) / 180 : 0;
  const toFocus = focus ? spring({ frame, fps, config: { damping: 20, mass: 2 } }) : 0;
  const rotY = focus ? baseY * toFocus + (1 - toFocus) * (baseY - 1.2) : (spin * frame) / fps;
  const rotX = focus ? ((focus[0] * Math.PI) / 180) * toFocus : 0.25;
  return (
    <group position={pos} rotation={[rotX, 0, 0]}>
      <group rotation={[0, rotY, 0]}>
        <mesh castShadow>
          <sphereGeometry args={[radius, 64, 40]} />
          <meshStandardMaterial color={color} roughness={0.6} metalness={0.2} />
        </mesh>
        <lineSegments geometry={grid}>
          <lineBasicMaterial color={line} transparent opacity={land ? 0.18 : 0.55} />
        </lineSegments>
        {dots ? (
          <points geometry={dots}>
            <pointsMaterial color={landColor} size={radius * 0.026} sizeAttenuation map={roundDot()} alphaTest={0.5} toneMapped={false} />
          </points>
        ) : null}
        {markers.map((m, i) => {
          const p = latLon(m.lat, m.lon, radius * 1.01);
          const pop = spring({ frame: frame - (m.at ?? 0), fps, config: { damping: 10 } });
          const lp = latLon(m.lat, m.lon, radius * 1.35);
          return (
            <group key={i}>
              <mesh position={p} scale={pop}>
                <sphereGeometry args={[radius * 0.045, 16, 12]} />
                <meshStandardMaterial color={m.color ?? "#ffd23f"} emissive={m.color ?? "#ffd23f"} emissiveIntensity={2.5} toneMapped={false} />
              </mesh>
              {m.label ? <Label3D text={m.label} pos={lp} size={radius * 0.095} pill="rgba(0,0,0,0.55)" at={(m.at ?? 0) + 4} /> : null}
            </group>
          );
        })}
      </group>
      {/* halo atmosfer */}
      <mesh scale={1.08}>
        <sphereGeometry args={[radius, 48, 32]} />
        <meshBasicMaterial color={line} transparent opacity={0.08} side={THREE.BackSide} />
      </mesh>
    </group>
  );
};

/* ============================== Garis / lintasan yang tergambar ============================== */

/**
 * Lintasan tabung yang tergambar dari titik pertama ke terakhir antara frame `at` dan `at + dur`.
 * Cocok untuk rute, orbit, alur proses. closed = lingkaran tertutup (orbit).
 */
export const Path3D: React.FC<{ points: V3[]; color?: string; width?: number; at?: number; dur?: number; closed?: boolean; glow?: number }> = ({
  points,
  color = "#ffd23f",
  width = 0.06,
  at = 0,
  dur = 30,
  closed = false,
  glow = 1.5,
}) => {
  const frame = useCurrentFrame();
  const geo = useMemo(() => {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed);
    return new THREE.TubeGeometry(curve, Math.max(32, points.length * 24), width, 10, closed);
  }, [points, width, closed]);
  const p = interpolate(frame, [at, at + dur], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.inOut(Easing.quad) });
  const idx = geo.index ? geo.index.count : 0;
  geo.setDrawRange(0, Math.floor((idx * p) / 6) * 6);
  return (
    <mesh geometry={geo}>
      <meshStandardMaterial color={color} emissive={color} emissiveIntensity={glow} toneMapped={false} />
    </mesh>
  );
};

/** Lingkaran orbit (Path3D tertutup) di bidang datar dengan pusat & jari-jari. */
export const orbitPoints = (r: number, center: V3 = [0, 0, 0], tilt = 0, n = 64): V3[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return [center[0] + Math.cos(a) * r, center[1] + Math.sin(a) * r * Math.sin(tilt), center[2] + Math.sin(a) * r * Math.cos(tilt)];
  });

/** Posisi benda yang mengitari orbitPoints yang sama: periode = detik per putaran. */
export const useOrbit = (r: number, period: number, center: V3 = [0, 0, 0], tilt = 0, phase = 0): V3 => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = phase + ((frame / fps) / period) * Math.PI * 2;
  return [center[0] + Math.cos(a) * r, center[1] + Math.sin(a) * r * Math.sin(tilt), center[2] + Math.sin(a) * r * Math.cos(tilt)];
};

/* ============================== Partikel ============================== */

/** Partikel melayang (debu, salju, bintang kecil) di dalam kotak area. Deterministik dari frame. */
export const Particles: React.FC<{ count?: number; area?: V3; center?: V3; color?: string; size?: number; speed?: number; fall?: boolean }> = ({
  count = 300,
  area = [14, 8, 10],
  center = [0, 3, 0],
  color = "#ffffff",
  size = 0.06,
  speed = 0.3,
  fall = false,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const seeds = useMemo(() => {
    let s = 7;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    return Array.from({ length: count }, () => [rnd(), rnd(), rnd(), rnd()]);
  }, [count]);
  const geo = useMemo(() => new THREE.BufferGeometry(), []);
  const t = frame / fps;
  const pos = new Float32Array(count * 3);
  seeds.forEach(([a, b, c, d], i) => {
    const y = fall ? ((b - t * speed * (0.5 + d)) % 1 + 1) % 1 : b + Math.sin(t * speed * 2 + d * 6.28) * 0.03;
    pos.set([center[0] + (a - 0.5) * area[0] + Math.sin(t * speed + d * 9) * 0.2, center[1] + (y - 0.5) * area[1], center[2] + (c - 0.5) * area[2]], i * 3);
  });
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  return (
    <points geometry={geo}>
      <pointsMaterial color={color} size={size} sizeAttenuation transparent opacity={0.85} toneMapped={false} />
    </points>
  );
};

/* ============================== Fisika: benda jatuh & bertumpuk ============================== */

const simCache = new Map<string, { p: V3; q: [number, number, number, number]; on: boolean }[][]>();

export type DropItem = { shape?: "box" | "sphere"; color?: string; size?: number; x?: number; z?: number; y?: number; at?: number };

/**
 * Benda-benda jatuh ke lantai, memantul, lalu bertumpuk (fisika sungguhan, deterministik).
 * items: [{ shape, color, size, x, z, y (tinggi jatuh, bawaan 6), at (frame mulai jatuh) }]. bounce 0-0.8.
 */
export const Drop: React.FC<{ items: DropItem[]; bounce?: number; dur?: number }> = ({ items, bounce = 0.35, dur }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const total = Math.max(1, dur ?? durationInFrames);
  const ready = rapierOk; // dimuat oleh Stage3D sebelum kanvas dipasang
  const key = JSON.stringify([items, bounce, total, fps]);
  const sim = useMemo(() => {
    if (!ready) return null;
    const hit = simCache.get(key);
    if (hit) return hit;
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = 1 / fps;
    world.createCollider(RAPIER.ColliderDesc.cuboid(40, 0.1, 40).setTranslation(0, -0.1, 0));
    const bodies = items.map((it, i) => {
      const s = it.size ?? 0.7;
      const b = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(it.x ?? Math.sin(i * 2.4) * 1.5, it.y ?? 6 + i * 0.6, it.z ?? Math.cos(i * 1.7) * 1.1)
          .setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(i * 0.9, i * 0.7, i * 0.4)))
          .setEnabled(!(it.at && it.at > 0)),
      );
      const col = it.shape === "sphere" ? RAPIER.ColliderDesc.ball(s / 2) : RAPIER.ColliderDesc.cuboid(s / 2, s / 2, s / 2);
      world.createCollider(col.setRestitution(bounce).setFriction(0.8), b);
      return b;
    });
    const out: { p: V3; q: [number, number, number, number]; on: boolean }[][] = [];
    for (let f = 0; f < total; f++) {
      items.forEach((it, i) => {
        if (it.at && f === it.at) bodies[i].setEnabled(true);
      });
      out.push(
        bodies.map((b, i) => {
          const t = b.translation();
          const r = b.rotation();
          return { p: [t.x, t.y, t.z], q: [r.x, r.y, r.z, r.w], on: !(items[i].at && f < items[i].at!) };
        }),
      );
      world.step();
    }
    world.free();
    simCache.set(key, out);
    return out;
  }, [ready, key, items, bounce, total, fps]);
  if (!ready) throw new Error("Drop harus berada di dalam <Stage3D>.");
  if (!sim) return null;
  const poses = sim[Math.min(sim.length - 1, Math.max(0, frame))];
  return (
    <>
      {items.map((it, i) => {
        const s = it.size ?? 0.7;
        const ps = poses[i];
        if (!ps.on) return null;
        return (
          <mesh key={i} position={ps.p} quaternion={new THREE.Quaternion(...ps.q)} scale={s} castShadow receiveShadow>
            {it.shape === "sphere" ? <sphereGeometry args={[0.5, 32, 20]} /> : <boxGeometry args={[1, 1, 1]} />}
            <meshStandardMaterial color={it.color ?? ["#7b4dff", "#ffd23f", "#ff5a36", "#22d3ee", "#34d399"][i % 5]} roughness={0.35} />
          </mesh>
        );
      })}
    </>
  );
};
