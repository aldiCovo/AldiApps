// Variasi hook A/B: Claude menulis 3 versi lain dari scene 1 (pembuka) video yang sudah jadi. Tiap versi dirender
// sebagai klip pendek (job mini berisi scene 1 saja, lewat jalur render biasa), lalu kreator memilih satu untuk
// menggantikan scene 1 dan video penuh dirender ulang. Narasi tidak berubah; hanya visual & teks hook di layar.
import fs from "node:fs";
import path from "node:path";
import type { JobData } from "../src/auto/types";

export type VarianHook = { nama: string; ide: string; kode: string; kitImports: string[]; remotionImports: string[]; ok?: boolean; error?: string; dipakai?: boolean };

const KIT_RE = /import\s*\{([^}]*)\}\s*from\s*["']\.\.\/auto\/kit["'];?/;
const REMOTION_RE = /import\s*\{([^}]*)\}\s*from\s*["']remotion["'];?/;
const names = (list: string) => list.split(",").map((s) => s.trim()).filter(Boolean);
const IDENT = /^[A-Za-z_$][\w$]*$/;

/** Tambahkan nama ke import { ... } from <modul>; buat baris import baru bila belum ada. */
function mergeImport(code: string, re: RegExp, modul: string, extra: string[]): string {
  const want = extra.map((s) => s.trim()).filter((s) => IDENT.test(s));
  if (!want.length) return code;
  const m = re.exec(code);
  if (!m) return `import { ${[...new Set(want)].join(", ")} } from "${modul}";\n${code}`;
  const all = [...new Set([...names(m[1]), ...want])];
  return code.replace(re, `import { ${all.join(", ")} } from "${modul}";`);
}

/**
 * File Scenes.tsx dengan scene 1 diganti varian: kode asli dipertahankan (SCENES diganti nama jadi SCENES_ASLI),
 * komponen HOOK_V ditambahkan. preview = hanya HOOK_V (untuk job mini scene 1); selain itu HOOK_V + scene 2 dst.
 */
export function fileVarian(asli: string, v: Pick<VarianHook, "kode" | "kitImports" | "remotionImports">, preview: boolean): string {
  if (!/export\s+const\s+SCENES\b/.test(asli)) throw new Error("Kode video tidak punya export SCENES.");
  // Hook yang pernah dipasang (atau nama yang sama di kode revisi) diberi akhiran unik agar tidak dideklarasi ulang.
  let k = 0;
  while (new RegExp(`\\b(HOOK_V|SCENES_ASLI)_${k}\\b`).test(asli)) k++;
  let code = asli.replace(/\bHOOK_V\b/g, `HOOK_V_${k}`).replace(/\bSCENES_ASLI\b/g, `SCENES_ASLI_${k}`);
  code = code.replace(/export\s+const\s+SCENES\b/, "const SCENES_ASLI");
  code = mergeImport(code, KIT_RE, "../auto/kit", v.kitImports);
  code = mergeImport(code, REMOTION_RE, "remotion", v.remotionImports);
  if (!/SceneComponent/.test(code.split("\n").filter((l) => l.startsWith("import")).join("\n"))) code = `import type { SceneComponent } from "../auto/types";\n${code}`;
  return `${code}\n\n// ---- Hook pilihan (variasi A/B) ----\n${v.kode.trim()}\n\nvoid SCENES_ASLI;\nexport const SCENES: SceneComponent[] = ${preview ? "[HOOK_V]" : "[HOOK_V, ...SCENES_ASLI.slice(1)]"};\n`;
}

/** Job mini berisi scene 1 saja, untuk pratinjau pembuka. */
export const jobScene1 = (job: JobData): JobData => ({ ...job, scenes: job.scenes.slice(0, 1) });

export const hookDir = (jobDir: string) => path.join(jobDir, "hook");
export const varianFile = (jobDir: string) => path.join(hookDir(jobDir), "varian.json");
/** Catatan untuk revisi berikutnya: scene 1 diganti di luar percakapan Claude. */
export const nilaiFile = (jobDir: string) => path.join(hookDir(jobDir), "nilai.json");
export const hookTerpilihFile = (jobDir: string) => path.join(jobDir, "hook-terpilih.tsx");

export function bacaVarian(jobDir: string): VarianHook[] {
  try {
    return JSON.parse(fs.readFileSync(varianFile(jobDir), "utf8")) as VarianHook[];
  } catch {
    return [];
  }
}
