/**
 * Gabung potongan scene.py: Claude menulis skrip 3D per bagian dan saat memperbaiki/merevisi hanya mengembalikan
 * fungsi yang berubah. Blok tingkat atas (def/class/konstanta/import) dengan nama sama diganti, yang baru ditambahkan.
 */

type Block = { key: string; lines: string[] };

/** Potong file Python jadi blok tingkat atas; komentar & decorator di atas sebuah def ikut ke def itu. */
function pyBlocks(code: string): Block[] {
  const blocks: Block[] = [];
  let pending: string[] = [];
  let cur: Block | null = null;
  let inString = false;
  let n = 0;
  for (const line of code.replace(/\r\n/g, "\n").split("\n")) {
    const quotes = (line.match(/"""|'''/g) ?? []).length;
    if (inString) {
      cur?.lines.push(...pending, line);
      pending = [];
      if (quotes % 2 === 1) inString = false;
      continue;
    }
    if (/^\s*$/.test(line) || /^[#@]/.test(line)) {
      pending.push(line);
    } else if (/^[\s)\]}]/.test(line) && cur) {
      // baris menjorok atau penutup kurung: lanjutan blok sekarang
      cur.lines.push(...pending, line);
      pending = [];
    } else {
      const m =
        /^(?:async\s+)?def\s+(\w+)/.exec(line) ?? /^class\s+(\w+)/.exec(line) ?? /^([A-Za-z_]\w*)\s*(?::[^=]*)?=(?!=)/.exec(line);
      const key = m ? m[1] : /^(import|from)\s/.test(line) ? `import:${line.trim()}` : `stmt:${n}`;
      cur = { key, lines: [...pending, line] };
      pending = [];
      blocks.push(cur);
      n++;
    }
    if (quotes % 2 === 1) inString = true;
  }
  if (pending.length) {
    if (cur) cur.lines.push(...pending);
    else blocks.push({ key: "stmt:end", lines: pending });
  }
  return blocks;
}

const textOf = (b: Block) => b.lines.join("\n").replace(/^\s*\n/, "").trimEnd();

/** Ganti/tambahkan blok `patch` ke `base`. Blok baru masuk sebelum SCENES (atau di akhir). */
export function mergePython(base: string, patch: string): string {
  const out = pyBlocks(base);
  for (const b of pyBlocks(patch)) {
    const i = b.key.startsWith("stmt:") ? out.findIndex((o) => textOf(o) === textOf(b)) : out.findIndex((o) => o.key === b.key);
    if (i >= 0) {
      out[i] = b;
      continue;
    }
    const at = out.findIndex((o) => o.key === "SCENES");
    if (at >= 0) out.splice(at, 0, b);
    else out.push(b);
  }
  return out.map(textOf).filter(Boolean).join("\n\n\n") + "\n";
}

/** Nomor scene_N yang belum didefinisikan. */
export function missingScenes(code: string, count: number): number[] {
  const have = new Set(pyBlocks(code).map((b) => b.key));
  return Array.from({ length: count }, (_, i) => i + 1).filter((i) => !have.has(`scene_${i}`));
}

/** Pasang daftar SCENES = [scene_1, ...] di akhir file (menggantikan yang lama bila ada). */
export function withScenesList(code: string, count: number): string {
  const blocks = pyBlocks(code).filter((b) => b.key !== "SCENES");
  const list = `SCENES = [${Array.from({ length: count }, (_, i) => `scene_${i + 1}`).join(", ")}]`;
  return [...blocks.map(textOf).filter(Boolean), list].join("\n\n\n") + "\n";
}
