// Tipe minimal untuk pixelfx (JavaScript) yang dipakai src/auto/pixel.tsx.
export type PixelFrame = { w: number; h: number; ox: number; oy: number; color: Uint32Array; light: Uint32Array };
export type FxInstance = { update(dt: number): void; draw(frame: PixelFrame, layer?: "back" | "front"): void; readonly t: number };
export function createFrame(w: number, h: number, ox?: number, oy?: number): PixelFrame;
export function clearFrame(f: PixelFrame): PixelFrame;
export function createFx(mod: unknown, o?: Record<string, unknown>): FxInstance;
export function composite(f: PixelFrame, out: Uint8ClampedArray, bg?: number | Uint32Array | null, lightK?: number): Uint8ClampedArray;
