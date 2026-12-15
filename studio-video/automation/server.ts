// Studio Video: aplikasi web lokal (http://localhost:4321) untuk alur
// Gagasan -> Master Prompt -> Storyboard -> Kode + Render -> Preview -> Revisi / Upload.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ambilFrame, titikCek } from "./qa";
import type { JobData } from "../src/auto/types";
import { apiKeyReady, arahanThumbnail, kandidatThumbnail, cekIklan, cekRetensi, retensiOtomatis, IklanSchema, konteksBab, konteksSeri, konteksShortBab, rencanaSeri, perbaikiIklan, perbaikiRetensi, RetensiSchema, makeMasterPrompt, makePlan, MODE_LABEL, optimizePlan, optimizePrompt, optimizeScene, PlanSchema, type AiMode, type AspekScene } from "./claude";
import { BAHASA_LABEL, DEFAULT_CONFIG, EFEK, FONTS, FORMAT, GAYA_LABEL, MASKOT, MUSIK, normalizeConfig, SFX, SUARA } from "./config";
import { geminiReady } from "./tts";
import { env, ROOT } from "./env";
import { cuplikanMusik } from "./musik";
import { srcHash } from "./srchash";
import { aksiAntrean, ambilBerikutnya, bacaAntrean, jalankanItem, pemilikAntrean, pulihkanAntrean, tambahItem, tandai } from "./antrean";
import { denganTautanPanjang, gabungBab, statusSeri } from "./panjang";
import { jobDetail, jobDirOf, jobOwner, jobSeconds, listJobs, logUpload, loadJob, monthlyUsage, PLATFORMS, usageEntries, buatHookAB, pakaiHook, produce, rerender, revise, trashJob, uploadJob, type Reporter, type Stage } from "./pipeline";
import { appendLedger, cleanEntries, PRE_LANGKAH, recorder, thisMonth, type UsageEntry } from "./usage";
import { clearCookie, sameOrigin, sessionCookie, sessionUser } from "./session";
import { uploadYouTubeUser, youtubeAuthorizeUrl, youtubeKeys, youtubeLink, YouTubeLoginNeeded, youtubeYpp, type YouTubePrivasi } from "./upload/youtube";
import { tiktokAuthorizeUrl, tiktokExchangeCode, tiktokKeys, tiktokProfile } from "./upload/tiktok";
import { checkPost, creatorInfo, directPost, NeedsLogin, parsePostOptions, userAccessToken, waitPublish, type CreatorInfo } from "./upload/tiktok-post";
import { createInvite, DATA_DIR, getUser, inviteUsable, listInvites, listUsers, newUser, normalizeCode, owner, publicUser, revokeInvite, saveUser, takeInvite, updateUser, type User } from "./users";
import { viaAccess } from "./access";
import { posterFor } from "./poster";
import { buatPaket, simpanPilihan, simpanThumbnail } from "./paket";
import { isNuansa, percantikThumbnail } from "./thumbnail-ai";
import { autopilotState, claimToday, runAutopilot, saveSetelan, videoTerakhir } from "./autopilot";
import { latestLaporan, risetViral } from "./viral";
import type { Pasar } from "./claude";
import { appendChunk, checkWorkerAuth, claimNext, complete, fail, isNeededFile, reportProgress, workerStatus } from "./queue";

const PORT = Number(process.env.STUDIO_PORT ?? 4321);
// Default hanya bisa diakses dari komputer ini. Untuk VPN (mis. Tailscale), isi STUDIO_HOST dengan IP VPN server.
const HOST = process.env.STUDIO_HOST?.trim() || "127.0.0.1";
const WEB = path.join(ROOT, "automation", "web");

/* ---------------- Tugas per pengguna, dijalankan satu per satu (render memakai src/generated bersama) ---------------- */

type Task = {
  kind: "produksi" | "revisi" | "upload";
  owner: string; // openId
  jobId: string | null;
  stage: Stage | null;
  logs: string[];
  progress: { stage: string; done: number; total: number } | null;
  error: string | null;
  queued: boolean; // menunggu giliran
  antrean?: boolean; // dijalankan dari antrean video (UI tidak membuka hasilnya otomatis)
  done: boolean;
  startedAt: number;
};
type Pending = { task: Task; priority: boolean; run: () => void };

const tasks = new Map<string, Task>(); // openId -> tugas terakhir
const pending: Pending[] = [];
let running = false;
const clients = new Map<http.ServerResponse, string>(); // koneksi SSE -> openId

const send = (openId: string, event: object) => {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const [c, who] of clients) if (who === openId) c.write(data);
};

/** Storyboard dari browser -> Plan tervalidasi. Klien lama/gaya lain belum punya kolom baru: isi default. */
function parsePlan(input: unknown) {
  const raw = (input ?? {}) as { kicker?: string; judulPendek?: string; musikLatar?: string; scenes?: Record<string, unknown>[] };
  const parsed = PlanSchema.safeParse({
    ...raw,
    kicker: raw.kicker ?? "",
    judulPendek: raw.judulPendek ?? "",
    musikLatar: MUSIK.some((m) => m.id === raw.musikLatar) ? raw.musikLatar : "tenang",
    scenes: Array.isArray(raw.scenes)
      ? raw.scenes.map((s) => ({ tahap: "", ket: "", bernomor: false, musik: "normal", jeda: 0, sfx: [], angka: [], ...s }))
      : raw.scenes,
  });
  return parsed.success && parsed.data.scenes.length ? parsed.data : null;
}

function runNext() {
  if (running) return;
  // Pekerjaan pemilik Studio didahulukan; sisanya urut kedatangan.
  const i = Math.max(0, pending.findIndex((x) => x.priority));
  const next = pending.splice(i, 1)[0];
  if (!next) return;
  running = true;
  next.task.queued = false;
  for (const p of pending) send(p.task.owner, { type: "queue", position: queuePosition(p.task.owner) });
  next.run();
}

const queuePosition = (openId: string) => {
  const i = pending.findIndex((x) => x.task.owner === openId);
  return i < 0 ? 0 : i + 1;
};

function startTask(user: User, kind: Task["kind"], jobId: string | null, fn: (r: Reporter, t: Task) => Promise<string | void>) {
  const t: Task = { kind, owner: user.openId, jobId, stage: null, logs: [], progress: null, error: null, queued: true, done: false, startedAt: Date.now() };
  tasks.set(user.openId, t);
  const r: Reporter = {
    log: (m) => {
      const line = `${new Date().toLocaleTimeString("id-ID")}  ${m}`;
      t.logs.push(line);
      if (t.logs.length > 300) t.logs.shift();
      console.log(`[${user.nama}] ${m}`);
      send(t.owner, { type: "log", line });
    },
    stage: (s) => {
      t.stage = s;
      send(t.owner, { type: "stage", stage: s, jobId: t.jobId });
    },
    progress: (stage, done, total) => {
      t.progress = { stage, done, total };
      send(t.owner, { type: "progress", ...t.progress });
    },
  };
  const run = () => {
    t.startedAt = Date.now();
    fn(r, t)
      .then((id) => {
        if (typeof id === "string") t.jobId = id;
        t.done = true;
        send(t.owner, { type: "done", kind, jobId: t.jobId, antrean: !!t.antrean });
      })
      .catch((e: Error) => {
        t.error = e.message;
        t.done = true;
        r.log(`ERROR: ${e.message}`);
        send(t.owner, { type: "error", kind, jobId: t.jobId, message: e.message, antrean: !!t.antrean });
      })
      .finally(() => {
        running = false;
        runNext();
        setImmediate(lanjutSemuaAntrean);
      });
  };
  pending.push({ task: t, priority: user.role === "owner", run });
  const pos = queuePosition(user.openId);
  if (running && pos) r.log(`Menunggu giliran (antrean ke-${pos}). Halaman ini boleh ditutup.`);
  runNext();
}
const busy = (openId: string) => {
  const t = tasks.get(openId);
  return Boolean(t && !t.done);
};

/* ---------------- Antrean video per pengguna (produksi otomatis satu per satu) ---------------- */

const userOf = (openId: string): User | null => (openId === LOCAL_ID ? LOCAL_USER : getUser(openId));
const milik = (openId: string, isOwner: boolean) => (id: string) => {
  const o = jobOwner(id);
  return o === openId || (o === null && isOwner);
};
/** Mulai item antrean berikutnya untuk pengguna ini bila ia sedang tidak memproses apa pun. */
function lanjutAntrean(u: User) {
  if (busy(u.openId)) return;
  const it = ambilBerikutnya(u.openId);
  if (!it) return;
  send(u.openId, { type: "antrean" });
  startTask(u, "produksi", null, async (r, t) => {
    t.antrean = true;
    try {
      const id = await jalankanItem(it, r, {
        mode: modeFor(u),
        ownerId: u.openId === LOCAL_ID ? null : u.openId,
        ledger: (x) => appendLedger(DATA_DIR, u.openId, x),
        canSee: milik(u.openId, u.role === "owner"),
        onJob: (id) => {
          t.jobId = id;
          tandai(u.openId, it.id, { jobId: id });
        },
      });
      tandai(u.openId, it.id, { status: "selesai", jobId: id, selesai: new Date().toISOString() });
      const sisa = bacaAntrean(u.openId).items.filter((x) => x.status === "menunggu").length;
      r.log(sisa ? `Antrean: lanjut ke video berikutnya (${sisa} menunggu).` : "Antrean selesai.");
      return id;
    } catch (e) {
      tandai(u.openId, it.id, { status: "gagal", error: (e as Error).message.slice(0, 500), selesai: new Date().toISOString() });
      throw e;
    } finally {
      send(u.openId, { type: "antrean" });
    }
  });
}
function lanjutSemuaAntrean() {
  for (const id of pemilikAntrean()) {
    try {
      const u = userOf(id);
      if (u && !u.disabled) lanjutAntrean(u);
    } catch (e) {
      console.error("[antrean]", e);
    }
  }
}
pulihkanAntrean();
setInterval(lanjutSemuaAntrean, 30_000).unref();
setTimeout(lanjutSemuaAntrean, 5_000).unref();

/* ---------------- Autopilot harian (riset viral -> video), hanya untuk pemilik ---------------- */

function startAutopilot(u: User) {
  startTask(u, "produksi", null, (r, t) =>
    runAutopilot(r, {
      mode: modeFor(u),
      ownerId: u.openId === LOCAL_ID ? null : u.openId,
      ledger: (x) => appendLedger(DATA_DIR, u.openId, x),
      onJob: (id) => (t.jobId = id),
    }),
  );
}
// Dicek tiap menit. Kalau pemilik sedang memproses video lain, autopilot menunggu sampai selesai.
setInterval(() => {
  try {
    const u = owner() ?? (localOnly() ? LOCAL_USER : null);
    if (!u || busy(u.openId) || !claimToday()) return;
    console.log("[autopilot] jadwal harian dimulai");
    startAutopilot(u);
  } catch (e) {
    console.error("[autopilot]", e);
  }
}, 60_000).unref();

/* ---------------- Helper HTTP ---------------- */

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
};

/**
 * Untuk langkah AI yang lama (30-120+ detik). Cloudflare memutus request yang diam lebih dari
 * 100 detik (error 524), jadi status 200 dikirim segera, lalu satu spasi tiap 15 detik sampai
 * JSON-nya siap. JSON.parse mengabaikan spasi di depan. Error dikirim sebagai { error } dengan
 * status 200, dan api() di halaman web menganggap `error` sebagai gagal.
 *
 * Koneksi bisa putus di tengah jalan (tunnel Cloudflare goyah) sementara Claude tetap bekerja dan
 * tetap ditagih. Karena itu browser mengirim header X-Studio-Rid (id acak per permintaan) dan hasilnya
 * disimpan di sini selama HASIL_TTL_MS; browser mengambilnya lewat GET /api/hasil/<rid> tanpa
 * memanggil Claude lagi.
 */
const HASIL_TTL_MS = 60 * 60_000;
const hasil = new Map<string, { owner: string; done: boolean; out?: unknown; at: number }>();
setInterval(() => {
  const batas = Date.now() - HASIL_TTL_MS;
  for (const [k, v] of hasil) if (v.done && v.at < batas) hasil.delete(k);
}, 5 * 60_000).unref();
const ridOf = (req: http.IncomingMessage) => {
  const r = String(req.headers["x-studio-rid"] ?? "");
  return /^[A-Za-z0-9-]{8,64}$/.test(r) ? r : null;
};

async function jsonKeepAlive(req: http.IncomingMessage, res: http.ServerResponse, owner: string, fn: () => Promise<unknown>) {
  const rid = ridOf(req);
  if (rid) hasil.set(rid, { owner, done: false, at: Date.now() });
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
  res.write(" ");
  const ping = setInterval(() => res.write(" "), 15_000);
  let out: unknown;
  try {
    out = await fn();
  } catch (e) {
    console.error(e);
    out = { error: (e as Error).message };
  } finally {
    clearInterval(ping);
  }
  if (rid) hasil.set(rid, { owner, done: true, out, at: Date.now() });
  res.end(JSON.stringify(out));
}

const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (d) => {
      s += d;
      if (s.length > 2_000_000) reject(new Error("Body terlalu besar"));
    });
    req.on("end", () => {
      try {
        resolve(s ? JSON.parse(s) : {});
      } catch {
        reject(new Error("JSON tidak valid"));
      }
    });
  });

const readRaw = (req: http.IncomingMessage, limit: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (d: Buffer) => {
      n += d.length;
      if (n > limit) {
        reject(new Error("Potongan terlalu besar"));
        req.destroy();
      } else chunks.push(d);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

const safeId =(id: string) => (/^[\w.-]+$/.test(id) ? id : null);

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".srt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".wav": "audio/wav",
  ".ttf": "font/ttf",
};

/** Kirim file dengan dukungan Range (agar video bisa di-seek di browser). */
function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, download = false, cache = "no-store") {
  if (!fs.existsSync(file)) return json(res, 404, { error: "File tidak ditemukan" });
  const stat = fs.statSync(file);
  const type = MIME[path.extname(file)] ?? "application/octet-stream";
  const headers: http.OutgoingHttpHeaders = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": cache };
  if (download) headers["Content-Disposition"] = `attachment; filename="${path.basename(path.dirname(file))}-${path.basename(file)}"`;
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, "Content-Length": stat.size });
  fs.createReadStream(file).pipe(res);
}

/* ---------------- Login dengan TikTok ---------------- */

// state OAuth yang masih berlaku (10 menit), agar callback hanya menerima login yang dimulai dari Studio ini.
type LoginState = { exp: number; undangan: string | null; klaim: boolean };
const tiktokStates = new Map<string, LoginState>();

/** Harus sama persis dengan Redirect URI di app TikTok. */
function tiktokRedirectUri(req: http.IncomingMessage): string {
  return env("TIKTOK_REDIRECT_URI") || `https://${req.headers.host}/api/tiktok/callback`;
}

const redirect = (res: http.ServerResponse, to: string, cookie?: string) => {
  res.writeHead(302, { Location: to, "Cache-Control": "no-store", ...(cookie ? { "Set-Cookie": cookie } : {}) });
  res.end();
};
/** Kembali ke halaman depan dengan pesan (ditampilkan oleh landing.html / index.html). */
const backWith = (res: http.ServerResponse, msg: string) => redirect(res, `/?masuk=${encodeURIComponent(msg)}`);

function startLogin(req: http.IncomingMessage, res: http.ServerResponse, undangan: string | null, klaim: boolean) {
  if (!tiktokKeys()) return backWith(res, "Login TikTok belum disiapkan di server (TIKTOK_CLIENT_KEY dan TIKTOK_CLIENT_SECRET).");
  const now = Date.now();
  for (const [k, v] of tiktokStates) if (v.exp < now) tiktokStates.delete(k);
  const state = crypto.randomBytes(16).toString("hex");
  tiktokStates.set(state, { exp: now + 10 * 60_000, undangan, klaim });
  redirect(res, tiktokAuthorizeUrl(tiktokRedirectUri(req), state));
}

/* ---------------- Hubungkan channel YouTube (OAuth Google, per pengguna) ---------------- */

const youtubeStates = new Map<string, { exp: number; openId: string; jobId: string }>();
/** Harus sama persis dengan Authorized redirect URI di OAuth client Google (tipe Web). */
const youtubeRedirectUri = (req: http.IncomingMessage) => env("YOUTUBE_REDIRECT_URI") || `https://${req.headers.host}/api/youtube/callback`;
const backYt = (res: http.ServerResponse, msg: string, jobId = "") => redirect(res, `/?${jobId ? `job=${encodeURIComponent(jobId)}&` : ""}masuk=${encodeURIComponent(msg)}`);

const KONTAK = "studio@aldiab.ai.id";

// Studio di laptop (hanya bisa dibuka dari komputer itu sendiri): tanpa login, selalu sebagai pemilik.
const LOCAL_ID = "lokal";
const LOCAL_USER: User = {
  openId: LOCAL_ID, nama: "Pemilik (laptop)", avatar: "", role: "owner", limitUsd: 0, tiktok: null,
  invite: null, createdAt: "", lastLoginAt: "", disabled: false,
};
const localOnly = () => HOST === "127.0.0.1" && env("STUDIO_LOGIN") !== "1";

/**
 * Pengguna yang login dan aktif, atau null. Tanpa sesi TikTok, login Cloudflare Access yang sah
 * dianggap pemilik (Access hanya meloloskan pemilik), sehingga pemilik tetap bisa masuk sebelum
 * login TikTok disiapkan, dan selama path itu masih dikunci Access.
 */
async function currentUser(req: http.IncomingMessage): Promise<User | null> {
  if (localOnly()) return LOCAL_USER;
  const id = sessionUser(req);
  const u = id ? getUser(id) : null;
  if (u) return u.disabled ? null : u;
  if (await viaAccess(req)) return owner() ?? LOCAL_USER;
  return null;
}

/* ---------------- URL video sementara untuk TikTok (PULL_FROM_URL) ---------------- */

// TikTok mengambil video dari https://<host>/pull/<token>/video.mp4. Token acak, berlaku sampai posting
// selesai atau paling lama 1 jam; boleh diminta berulang karena TikTok bisa mengunduh per bagian.
const pulls = new Map<string, { file: string; exp: number }>();
function pullUrl(req: http.IncomingMessage, file: string): { url: string; done: () => void } {
  const now = Date.now();
  for (const [k, v] of pulls) if (v.exp < now) pulls.delete(k);
  const token = crypto.randomBytes(24).toString("hex");
  pulls.set(token, { file, exp: now + 3600_000 });
  return { url: `https://${req.headers.host}/pull/${token}/video.mp4`, done: () => pulls.delete(token) };
}

/** Durasi video job dalam detik, dari job.json. */
/* ---------------- Mode Claude, pemakaian, dan batas ---------------- */

// Video pemilik memakai langganan Claude-nya; video kreator memakai API key (dibayar per pemakaian).
const modeFor = (u: User): AiMode => (u.role === "owner" ? "langganan" : "api");

/** Pemakaian bulan ini. Pemilik: gabungan job tanpa owner.json (lama/laptop) dan job dengan openId-nya. */
function usageFor(u: User, month = thisMonth()) {
  if (u.role !== "owner") return monthlyUsage(u.openId, u.openId, month);
  const a = monthlyUsage(null, LOCAL_ID, month);
  if (u.openId === LOCAL_ID) return a;
  const b = monthlyUsage(u.openId, u.openId, month);
  return { ...b, usd: a.usd + b.usd, tokens: a.tokens + b.tokens, calls: a.calls + b.calls, videos: a.videos + b.videos, renderSeconds: a.renderSeconds + b.renderSeconds };
}

/* ---------------- Rute ---------------- */

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  const p = url.pathname;
  const m = req.method ?? "GET";
  const me = await currentUser(req);

  /* ----- Publik ----- */
  if (m === "GET" && p === "/healthz") return json(res, 200, { ok: true }); // readinessProbe Kubernetes

  const pm = p.match(/^\/pull\/([a-f0-9]{48})\/video\.mp4$/);
  if ((m === "GET" || m === "HEAD") && pm) {
    const it = pulls.get(pm[1]);
    if (!it || it.exp < Date.now()) return json(res, 404, { error: "Tidak ditemukan" });
    return sendFile(req, res, it.file);
  }
  if (m === "GET" && (p === "/" || p === "/index.html")) return sendFile(req, res, path.join(WEB, me ? "index.html" : "landing.html"));
  if (m === "GET" && (p === "/terms" || p === "/privacy")) return sendFile(req, res, path.join(WEB, `${p.slice(1)}.html`));
  // Gambar contoh maskot pemandu (galeri di form Studio).
  // Contoh musik latar (dibuat saat build image) untuk tombol dengar di form Studio.
  const mu = p.match(/^\/musik\/([a-z0-9-]+)\.wav$/);
  const cup = (m === "GET" || m === "HEAD") && mu ? cuplikanMusik(path.join(ROOT, "public"), mu[1]) : null;
  if (cup) {
    res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": cup.length, "Cache-Control": "public, max-age=86400" });
    return res.end(m === "HEAD" ? undefined : cup);
  }
  // Klip contoh gaya animasi & efek sinematik (galeri di form Studio) dan ikon tab browser.
  const ef = p.match(/^\/(efek|gaya)\/([a-z0-9-]+\.(?:jpg|mp4))$/);
  if ((m === "GET" || m === "HEAD") && ef) return sendFile(req, res, path.join(WEB, ef[1], ef[2]), false, "public, max-age=86400");
  if ((m === "GET" || m === "HEAD") && (p === "/favicon.svg" || p === "/favicon.ico")) return sendFile(req, res, path.join(WEB, "favicon.svg"), false, "public, max-age=86400");
  const mk = p.match(/^\/maskot\/([a-z0-9-]+\.jpg)$/);
  if ((m === "GET" || m === "HEAD") && mk) return sendFile(req, res, path.join(WEB, "maskot", mk[1]), false, "public, max-age=3600");

  // Huruf (public/fonts, OFL) untuk editor thumbnail di halaman Studio.
  const fm = p.match(/^\/fonts\/([A-Za-z0-9-]+\.ttf)$/);
  if ((m === "GET" || m === "HEAD") && fm) return sendFile(req, res, path.join(ROOT, "public", "fonts", fm[1]), false, "public, max-age=86400");
  // Contoh video hasil Studio untuk halaman depan (file tetap di automation/web/showcase).
  const sm = p.match(/^\/showcase\/([a-z0-9-]+\.(?:mp4|jpg))$/);
  if ((m === "GET" || m === "HEAD") && sm) return sendFile(req, res, path.join(WEB, "showcase", sm[1]), false, "public, max-age=86400");

  // Link undangan: /masuk?undangan=KODE
  if (m === "GET" && p === "/masuk") {
    if (me) return redirect(res, "/");
    const code = normalizeCode(url.searchParams.get("undangan") ?? "");
    if (code && !inviteUsable(code)) return backWith(res, `Kode undangan tidak berlaku atau sudah dipakai. Hubungi ${KONTAK}.`);
    return startLogin(req, res, code || null, false);
  }
  // Login, atau hubungkan ulang TikTok (izin baru / token kedaluwarsa) bagi yang sudah masuk.
  if (m === "GET" && p === "/api/tiktok/login") {
    if (me && me.openId === LOCAL_ID) return redirect(res, localOnly() ? "/" : "/admin/klaim");
    return startLogin(req, res, null, false);
  }

  if (m === "GET" && p === "/api/tiktok/callback") {
    const key = url.searchParams.get("state") ?? "";
    const st = tiktokStates.get(key);
    tiktokStates.delete(key);
    if (!st || st.exp < Date.now()) return backWith(res, "Login kedaluwarsa atau tidak dimulai dari Studio. Silakan coba lagi.");
    const code = url.searchParams.get("code");
    if (!code) return backWith(res, `TikTok tidak memberi izin: ${url.searchParams.get("error_description") || url.searchParams.get("error") || "dibatalkan"}`);
    try {
      const t = await tiktokExchangeCode(code, tiktokRedirectUri(req));
      const prof = await tiktokProfile(t.accessToken);
      const auth = { refreshToken: t.refreshToken, refreshExpiresAt: t.refreshExpiresAt, scope: t.scope };
      let u = getUser(t.openId);
      if (u) {
        if (u.disabled) return backWith(res, `Akun ini dinonaktifkan. Hubungi ${KONTAK}.`);
        u = saveUser({ ...u, ...prof, tiktok: auth, lastLoginAt: new Date().toISOString(), role: st.klaim && !owner() ? "owner" : u.role });
      } else if (st.klaim) {
        if (owner()) return backWith(res, "Pemilik Studio sudah ditetapkan.");
        u = newUser(t.openId, prof.nama, prof.avatar, "owner", null, auth);
      } else if (st.undangan && takeInvite(st.undangan, t.openId)) {
        u = newUser(t.openId, prof.nama, prof.avatar, "creator", st.undangan, auth);
      } else {
        return backWith(res, `Studio khusus kreator undangan. Minta link undangan ke ${KONTAK}.`);
      }
      return redirect(res, "/", sessionCookie(req, u.openId));
    } catch (e) {
      console.error(e);
      return backWith(res, `Login TikTok gagal: ${(e as Error).message}`);
    }
  }

  // Penetapan pemilik Studio, sekali saja. Path /admin dikunci Cloudflare Access.
  if (m === "GET" && p === "/admin/klaim") {
    if (!(await viaAccess(req))) return json(res, 403, { error: "Hanya lewat Cloudflare Access" });
    if (owner()) return redirect(res, "/");
    const sid = sessionUser(req);
    if (sid && getUser(sid)) {
      updateUser(sid, { role: "owner" });
      return redirect(res, "/");
    }
    return startLogin(req, res, null, true);
  }

  /* ----- Worker (laptop render): memakai token, bukan sesi ----- */
  if (p.startsWith("/api/worker/")) return handleWorker(req, res, url, p, m);

  /* ----- Selain di atas: wajib login ----- */
  if (!me) {
    if (p.startsWith("/api/") || p.startsWith("/media/")) return json(res, 401, { error: "Silakan login dulu." });
    return redirect(res, "/");
  }
  if (m === "POST" && !sameOrigin(req)) return json(res, 403, { error: "Permintaan ditolak (asal tidak cocok)." });

  if (m === "POST" && p === "/keluar") return redirect(res, "/", clearCookie(req));

  const isOwner = me.role === "owner";

  // Admin: dikunci Cloudflare Access di tepi, dan di sini dicek lagi (token Access sah + peran pemilik).
  if (p === "/admin" || p.startsWith("/admin/")) {
    if (!isOwner || !(await viaAccess(req))) return json(res, 403, { error: "Khusus pemilik Studio." });
    return handleAdmin(req, res, url, p, m);
  }
  const mine = (id: string) => {
    const o = jobOwner(id);
    return o === me.openId || (o === null && isOwner);
  };
  // Sampai Claude per pengguna dan batas biaya siap, hanya pemilik yang boleh memakai AI dan upload.
  /** true = sudah dijawab 403 (bukan pemilik), route harus berhenti. */
  const ownerOnly = () => {
    if (isOwner) return false;
    json(res, 403, { error: `Upload TikTok untuk kreator segera dibuka. Info: ${KONTAK}` });
    return true;
  };
  /** Kreator: API key harus ada dan pemakaian bulan ini di bawah batas. true = sudah dijawab, route berhenti. */
  const creatorGate = () => {
    if (isOwner) return false;
    if (!apiKeyReady()) {
      json(res, 503, { error: `Studio belum siap untuk kreator. Info: ${KONTAK}` });
      return true;
    }
    const used = usageFor(me).usd;
    if (used >= me.limitUsd) {
      json(res, 403, { error: `Batas pemakaian bulan ini sudah tercapai ($${used.toFixed(2)} dari $${me.limitUsd.toFixed(2)}). Hubungi ${KONTAK} untuk menaikkan batas.` });
      return true;
    }
    return false;
  };
  const mode = modeFor(me);
  /** Catat langkah prompt/storyboard di server (dasar tagihan), sekaligus kembalikan ke browser untuk tampilan. */
  const ledger = (usage: UsageEntry[]) => (u: UsageEntry) => {
    usage.push(u);
    appendLedger(DATA_DIR, me.openId, u);
  };

  // Ambil hasil langkah AI yang koneksinya sempat putus (lihat jsonKeepAlive).
  const hm = p.match(/^\/api\/hasil\/([A-Za-z0-9-]{8,64})$/);
  if (m === "GET" && hm) {
    const h = hasil.get(hm[1]);
    if (!h || h.owner !== me.openId) return json(res, 404, { error: "Hasil tidak ditemukan." });
    return json(res, 200, h.done ? h.out : { pending: true });
  }

  if (m === "GET" && p === "/api/status") {
    const t = tasks.get(me.openId) ?? null;
    const render = workerStatus();
    return json(res, 200, {
      me: publicUser(me),
      mode: MODE_LABEL[modeFor(me)],
      usage: (({ usd, tokens, videos, renderSeconds }) => ({ month: thisMonth(), usd, tokens, videos, renderSeconds, limitUsd: isOwner ? null : me.limitUsd }))(usageFor(me)),
      // Di server TikTok punya kotak posting sendiri (akun masing-masing). Di laptop tetap lewat .env.
      platforms: PLATFORMS.filter((x) => (localOnly() ? true : isOwner && x.name !== "TikTok")).map((x) => ({ name: x.name, ready: x.ready() })),
      tiktokPost: !localOnly(),
      tiktokLinked: Boolean(me.tiktok),
      tiktokKeys: tiktokKeys(),
      thumbnailAi: Boolean(process.env.GEMINI_API_KEY),
      youtubeKeys: youtubeKeys() && me.openId !== LOCAL_ID,
      youtube: me.youtube ? { channelTitle: me.youtube.channelTitle, avatar: me.youtube.avatar, channelId: me.youtube.channelId } : null,
      defaults: DEFAULT_CONFIG,
      gaya: GAYA_LABEL,
      bahasa: BAHASA_LABEL,
      suara: SUARA.filter((s) => !s.gemini || geminiReady()),
      maskot: MASKOT.map(({ id, nama, ket }) => ({ id, nama, ket })),
      fonts: FONTS,
      format: FORMAT,
      efek: EFEK.map(({ id, nama, ket }) => ({ id, nama, ket })),
      musik: MUSIK,
      sfx: SFX,
      // Kreator tidak melihat job orang lain di antrean render.
      render: isOwner ? render : { ...render, queue: render.queue.map((q) => ({ ...q, jobId: mine(q.jobId) ? q.jobId : "" })) },
      task: t,
      queuePosition: queuePosition(me.openId),
    });
  }

  if (m === "GET" && p === "/dasbor") return sendFile(req, res, path.join(WEB, "dasbor.html"));
  if (m === "GET" && p === "/dasbor/video") return sendFile(req, res, path.join(WEB, "video.html"));
  if (m === "GET" && p === "/dasbor/viral") return sendFile(req, res, path.join(WEB, "viral.html"));
  if (m === "GET" && p === "/dasbor/ypp") return sendFile(req, res, path.join(WEB, "ypp.html"));

  // Riset viral & autopilot: khusus pemilik Studio (memakai langganan Claude dan laptop render pemilik).
  if (p === "/api/viral" || p.startsWith("/api/autopilot")) {
    if (!isOwner) return json(res, 403, { error: "Riset viral & autopilot khusus pemilik Studio." });
    if (m === "GET" && p === "/api/viral") {
      const st = autopilotState();
      return json(res, 200, {
        laporan: { id: latestLaporan("id"), global: latestLaporan("global") },
        autopilot: { ...st, berjalan: busy(me.openId) },
        gemini: geminiReady(),
        render: { online: workerStatus().online },
        suara: SUARA.filter((s) => !s.gemini || geminiReady()),
        maskot: MASKOT.map(({ id, nama }) => ({ id, nama })),
        format: FORMAT,
      });
    }
    if (m === "POST" && p === "/api/viral") {
      const pasar: Pasar = (await readBody(req)).pasar === "global" ? "global" : "id";
      return jsonKeepAlive(req, res, me.openId, async () => {
        const usage: UsageEntry[] = [];
        const laporan = await risetViral(pasar, () => {}, ledger(usage), mode, videoTerakhir(pasar));
        return { laporan, usage };
      });
    }
    if (m === "POST" && p === "/api/autopilot") return json(res, 200, { setelan: saveSetelan((await readBody(req)) as never) });
    if (m === "POST" && p === "/api/autopilot/jalan") {
      if (busy(me.openId)) return json(res, 409, { error: "Masih ada proses berjalan. Tunggu sampai selesai." });
      startAutopilot(me);
      return json(res, 202, { ok: true });
    }
    return json(res, 404, { error: "Tidak ditemukan" });
  }
  if (m === "GET" && p === "/dasbor.css") return sendFile(req, res, path.join(WEB, "dasbor.css"));

  // Dasbor: semua catatan token/biaya milik pengguna ini, plus ringkasan per video. Sumber sama dengan batas bulanan.
  if (m === "GET" && p === "/api/usage") {
    const entries = isOwner
      ? [...usageEntries(null, LOCAL_ID), ...(me.openId === LOCAL_ID ? [] : usageEntries(me.openId, me.openId))].sort((a, b) => a.at.localeCompare(b.at))
      : usageEntries(me.openId, me.openId);
    const jobs = listJobs((o) => o === me.openId || (o === null && isOwner)).map((j) => ({ ...jobDetail(j), rinci: loadJob(j.id)?.biaya ?? null }));
    return json(res, 200, { month: thisMonth(), mode: MODE_LABEL[modeFor(me)], limitUsd: isOwner ? null : me.limitUsd, entries, jobs });
  }

  if (m === "GET" && p === "/api/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(": ok\n\n");
    clients.set(res, me.openId);
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }

  if (m === "GET" && p === "/api/jobs") return json(res, 200, listJobs((o) => o === me.openId || (o === null && isOwner)));

  let mm = p.match(/^\/api\/jobs\/([^/]+)$/);
  if (m === "DELETE" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    if (!id || !mine(id)) return json(res, 404, { error: "Video tidak ditemukan" });
    const sibuk = [...tasks.values()].some((t) => !t.done && t.jobId === id) || workerStatus().queue.some((q) => q.jobId === id);
    if (sibuk) return json(res, 409, { error: "Video ini sedang diproses (produksi, render, revisi, atau upload). Tunggu sampai selesai, lalu hapus." });
    trashJob(id, me.openId);
    return json(res, 200, { ok: true });
  }
  if (m === "GET" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    const j = id && mine(id) ? loadJob(id) : null;
    return j ? json(res, 200, j) : json(res, 404, { error: "Job tidak ditemukan" });
  }

  // Paket YouTube (judul, deskripsi + chapter, tags, komentar, teks thumbnail) dan thumbnail buatan browser.
  mm = p.match(/^\/api\/jobs\/([^/]+)\/(youtube|thumbnail)$/);
  if (m === "POST" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    if (!id || !mine(id)) return json(res, 404, { error: "Video tidak ditemukan" });
    if (mm[2] === "thumbnail") {
      try {
        simpanThumbnail(id, String((await readBody(req)).gambar ?? ""));
      } catch (e) {
        return json(res, 400, { error: (e as Error).message });
      }
      return json(res, 200, { ok: true });
    }
    const body = await readBody(req);
    if (body.simpan && typeof body.simpan === "object") {
      // Simpan pilihan/editan pengguna (tanpa AI): judul yang dipilih, deskripsi, tags, komentar.
      try {
        return json(res, 200, { paket: simpanPilihan(id, body.simpan as Record<string, unknown>) });
      } catch (e) {
        return json(res, 400, { error: (e as Error).message });
      }
    }
    if (creatorGate()) return;
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const track = recorder(jobDirOf(id));
      const paket = await buatPaket(id, (u) => (usage.push(u), track(u)), mode);
      return { paket, usage };
    });
  }

  // Thumbnail otomatis: Claude (langganan / API) melihat frame dan memberi arahan tata letak; efek dibuat di browser.
  // 3 calon thumbnail terbaik: server mengambil beberapa frame dari video, Claude memilih 3 + tata letak + skor klik.
  mm = p.match(/^\/api\/jobs\/([^/]+)\/thumbnail-kandidat$/);
  if (m === "POST" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    if (!id || !mine(id)) return json(res, 404, { error: "Video tidak ditemukan" });
    if (creatorGate()) return;
    const dir = jobDirOf(id);
    const video = path.join(dir, "video.mp4");
    let jobData: JobData | null = null;
    try {
      jobData = JSON.parse(fs.readFileSync(path.join(dir, "job.json"), "utf8")) as JobData;
    } catch {
      jobData = null;
    }
    if (!fs.existsSync(video) || !jobData) return json(res, 400, { error: "Video belum ada." });
    const job = loadJob(id)!;
    const cfg = (job.config ?? {}) as { bahasa?: string; rasio?: string };
    const paket = job.youtube as { thumbnail?: string[]; judulDipilih?: string } | null;
    const plan = job.plan as { judul?: string } | null;
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const track = recorder(dir);
      const tdir = path.join(dir, "thumbkand");
      try {
        const titik = titikCek(jobData, tdir);
        if (!(await ambilFrame(video, titik))) throw new Error("Frame video gagal diambil.");
        const hasil = await kandidatThumbnail(
          titik.map((t) => ({ file: t.file, detik: t.detik })),
          { judul: paket?.judulDipilih || plan?.judul || "", bahasa: cfg.bahasa ?? "id", rasio: cfg.rasio ?? "9:16", pilihan: (paket?.thumbnail ?? []).slice(0, 5) },
          (u) => (usage.push(u), track(u)),
          mode,
        );
        return { pilihan: hasil.pilihan.map((x) => ({ ...x, detik: titik[x.gambar - 1].detik })), ringkasan: hasil.ringkasan, usage };
      } finally {
        fs.rmSync(tdir, { recursive: true, force: true });
      }
    });
  }

  mm = p.match(/^\/api\/jobs\/([^/]+)\/thumbnail-claude$/);
  if (m === "POST" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    if (!id || !mine(id)) return json(res, 404, { error: "Video tidak ditemukan" });
    const body = await readBody(req);
    const fr = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.frame ?? ""));
    if (!fr) return json(res, 400, { error: "Frame harus JPEG." });
    const frame = Buffer.from(fr[1], "base64");
    if (frame.length > 1_500_000 || frame[0] !== 0xff || frame[1] !== 0xd8) return json(res, 400, { error: "Frame tidak valid." });
    if (creatorGate()) return;
    const dir = jobDirOf(id);
    const file = path.join(dir, "thumb-frame.jpg");
    fs.writeFileSync(file, frame);
    const job = loadJob(id);
    const cfg = (job.config ?? {}) as { bahasa?: string };
    const paket = job.youtube as { thumbnail?: string[]; judulDipilih?: string } | null;
    const plan = job.plan as { judul?: string } | null;
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const track = recorder(dir);
      try {
        const arahan = await arahanThumbnail(file, {
          judul: paket?.judulDipilih || plan?.judul || "",
          bahasa: cfg.bahasa ?? "id",
          pilihan: (paket?.thumbnail ?? []).slice(0, 5),
        }, (u) => (usage.push(u), track(u)), mode);
        return { arahan, usage };
      } finally {
        fs.rmSync(file, { force: true });
      }
    });
  }

  mm = p.match(/^\/api\/jobs\/([^/]+)\/thumbnail-ai$/);
  if (m === "POST" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    if (!id || !mine(id)) return json(res, 404, { error: "Video tidak ditemukan" });
    const body = await readBody(req);
    const fr = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.frame ?? ""));
    if (!fr) return json(res, 400, { error: "Frame harus JPEG." });
    const frame = Buffer.from(fr[1], "base64");
    if (frame.length > 1_500_000) return json(res, 400, { error: "Frame terlalu besar." });
    if (creatorGate()) return;
    const cfg = (loadJob(id).config ?? {}) as { rasio?: string };
    const plan = loadJob(id).plan as { judul?: string } | null;
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const track = recorder(jobDirOf(id));
      const img = await percantikThumbnail(frame, {
        rasio: cfg.rasio ?? "9:16",
        judul: plan?.judul ?? "",
        nuansa: isNuansa(body.nuansa) ? body.nuansa : "dramatis",
        ruangTeks: body.posisi === "bawah" ? "bawah" : "atas",
      }, (u) => (usage.push(u), track(u)));
      return { gambar: `data:${img.mime};base64,${img.data}`, usage };
    });
  }

  mm = p.match(/^\/media\/([^/]+)\/poster\.jpg$/);
  if (m === "GET" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    if (!id || !mine(id)) return json(res, 404, { error: "File tidak ditemukan" });
    const poster = await posterFor(jobDirOf(id));
    return poster ? sendFile(req, res, poster) : json(res, 404, { error: "Sampul belum ada" });
  }

  mm = p.match(/^\/media\/([^/]+)\/hook\/(asli|v[1-3])\.mp4$/);
  if (m === "GET" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    if (!id || !mine(id)) return json(res, 404, { error: "File tidak ditemukan" });
    return sendFile(req, res, path.join(jobDirOf(id), "hook", `${mm[2]}.mp4`), false);
  }

  mm = p.match(/^\/media\/([^/]+)\/(video\.mp4|subtitles\.srt|storyboard\.json|thumbnail\.jpg)$/);
  if (m === "GET" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    if (!id || !mine(id)) return json(res, 404, { error: "File tidak ditemukan" });
    return sendFile(req, res, path.join(jobDirOf(id), mm[2]), url.searchParams.has("download"));
  }

  if (m === "POST" && p === "/api/prompt") {
    if (creatorGate()) return;
    const body = await readBody(req);
    const cfg = normalizeConfig(body as never);
    if (!cfg.topik) return json(res, 400, { error: "Gagasan masih kosong." });
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const prompt = await makeMasterPrompt(cfg, ledger(usage), mode);
      return { prompt, config: cfg, usage };
    });
  }

  // Optimalkan (Claude): prompt dari AI mana pun, satu scene, atau storyboard utuh.
  if (m === "POST" && p === "/api/optimize/prompt") {
    if (creatorGate()) return;
    const body = await readBody(req);
    const cfg = normalizeConfig((body.config ?? {}) as never);
    const prompt = String(body.prompt ?? "").trim();
    if (!prompt) return json(res, 400, { error: "Prompt masih kosong." });
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const r = await optimizePrompt(prompt, cfg, ledger(usage), mode);
      return { ...r, usage };
    });
  }
  if (m === "POST" && (p === "/api/optimize/scene" || p === "/api/optimize/plan")) {
    if (creatorGate()) return;
    const body = await readBody(req);
    const cfg = normalizeConfig((body.config ?? {}) as never);
    const parsed = parsePlan(body.plan);
    if (!parsed) return json(res, 400, { error: "Storyboard tidak valid." });
    const prompt = String(body.prompt ?? "");
    if (p === "/api/optimize/scene") {
      const index = Number(body.index);
      const aspek = String(body.aspek) as AspekScene;
      if (!Number.isInteger(index) || index < 0 || index >= parsed.scenes.length) return json(res, 400, { error: "Scene tidak ditemukan." });
      if (!["adegan", "suara", "narasi", "semua"].includes(aspek)) return json(res, 400, { error: "Pilihan optimasi tidak dikenal." });
      return jsonKeepAlive(req, res, me.openId, async () => {
        const usage: UsageEntry[] = [];
        const scene = await optimizeScene(parsed, index, aspek, prompt, cfg, ledger(usage), mode);
        return { scene, usage };
      });
    }
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const r = await optimizePlan(parsed, prompt, cfg, ledger(usage), mode);
      return { ...r, usage };
    });
  }

  // Analisis retensi storyboard (sebelum render) + perbaikan otomatis scene yang lemah.
  if (m === "POST" && (p === "/api/retensi/cek" || p === "/api/retensi/perbaiki")) {
    if (creatorGate()) return;
    const body = await readBody(req);
    const parsed = parsePlan(body.plan);
    if (!parsed) return json(res, 400, { error: "Storyboard tidak valid." });
    const cfg = normalizeConfig((body.config ?? {}) as never);
    if (p === "/api/retensi/cek")
      return jsonKeepAlive(req, res, me.openId, async () => {
        const usage: UsageEntry[] = [];
        return { hasil: await cekRetensi(parsed, cfg, ledger(usage), mode), usage };
      });
    const hasil = RetensiSchema.safeParse(body.hasil);
    if (!hasil.success) return json(res, 400, { error: "Hasil cek retensi tidak valid." });
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const r = await perbaikiRetensi(parsed, String(body.prompt ?? ""), cfg, hasil.data, ledger(usage), mode);
      return { ...r, usage };
    });
  }

  // Cek ramah iklan (pedoman pengiklan YouTube) + perbaikan otomatis bagian yang ditandai.
  if (m === "POST" && (p === "/api/iklan/cek" || p === "/api/iklan/perbaiki")) {
    if (creatorGate()) return;
    const body = await readBody(req);
    const parsed = parsePlan(body.plan);
    if (!parsed) return json(res, 400, { error: "Storyboard tidak valid." });
    if (p === "/api/iklan/cek")
      return jsonKeepAlive(req, res, me.openId, async () => {
        const usage: UsageEntry[] = [];
        return { hasil: await cekIklan(parsed, ledger(usage), mode), usage };
      });
    const hasil = IklanSchema.safeParse(body.hasil);
    if (!hasil.success || !hasil.data.temuan.length) return json(res, 400, { error: "Tidak ada temuan untuk diperbaiki." });
    const cfg = normalizeConfig((body.config ?? {}) as never);
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const r = await perbaikiIklan(parsed, String(body.prompt ?? ""), cfg, hasil.data, ledger(usage), mode);
      return { ...r, usage };
    });
  }

  // Mode seri: rencanakan beberapa episode dari satu topik besar.
  if (m === "POST" && p === "/api/seri") {
    if (creatorGate()) return;
    const body = await readBody(req);
    const cfg = normalizeConfig((body.config ?? {}) as never);
    if (!cfg.topik.trim()) return json(res, 400, { error: "Tulis topik besar seri di kolom gagasan dulu." });
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const jenis = body.jenis === "panjang" ? "panjang" : "shorts";
      const seri = await rencanaSeri(cfg, Number(body.jumlah) || 5, ledger(usage), mode, jenis);
      const nomor = seri.episode.map((_, i) => i + 1);
      return jenis === "panjang"
        ? { seri, jenis, konteks: nomor.map((k) => konteksBab(seri, k)), konteksShort: nomor.map((k) => konteksShortBab(seri, k)), usage }
        : { seri, jenis, konteks: nomor.map((k) => konteksSeri(seri, k)), usage };
    });
  }

  // Antrean video: daftar, tambah, dan aksi (jeda/lanjut/batal/ulangi/naik/bersihkan).
  if (m === "GET" && p === "/api/antrean") return json(res, 200, bacaAntrean(me.openId));
  if (m === "POST" && p === "/api/antrean/tambah") {
    if (creatorGate()) return;
    const body = await readBody(req);
    const raw = Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
    if (!raw.length || raw.length > 40) return json(res, 400, { error: "Daftar video kosong atau terlalu banyak (maks 40)." });
    const items: Parameters<typeof tambahItem>[1] = [];
    for (const x of raw) {
      if (x.jenis === "gabung") {
        const g = (x.gabung ?? {}) as Record<string, unknown>;
        const seriId = String(g.seriId ?? ""), jumlah = Number(g.jumlah), judul = String(g.judul ?? "").trim().slice(0, 100);
        if (!/^[a-z0-9-]{4,40}$/.test(seriId) || !Number.isInteger(jumlah) || jumlah < 2 || jumlah > 20 || !judul) return json(res, 400, { error: "Data gabung tidak valid." });
        items.push({ jenis: "gabung", judul: `Gabungkan: ${judul}`, gabung: { seriId, jumlah, judul, deskripsi: String(g.deskripsi ?? "").slice(0, 2000) } });
      } else {
        const cfg = normalizeConfig((x.config ?? {}) as never);
        if (!cfg.topik.trim()) return json(res, 400, { error: "Ada video tanpa gagasan." });
        items.push({ jenis: "video", judul: String(x.judul ?? cfg.judul ?? cfg.topik).trim().slice(0, 120) || cfg.topik.slice(0, 120), config: cfg });
      }
    }
    try {
      const a = tambahItem(me.openId, items);
      setImmediate(() => lanjutAntrean(me));
      return json(res, 200, a);
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
  }
  if (m === "POST" && p === "/api/antrean/aksi") {
    const body = await readBody(req);
    try {
      const a = aksiAntrean(me.openId, String(body.aksi ?? ""), body.itemId ? String(body.itemId) : undefined);
      if (body.aksi === "lanjut" || body.aksi === "ulangi") setImmediate(() => lanjutAntrean(me));
      return json(res, 200, a);
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
  }

  // Status seri: video yang sudah jadi per bab/episode/short + video panjang gabungan.
  if (m === "GET" && p === "/api/seri/status") {
    const id = String(url.searchParams.get("id") ?? "");
    if (!/^[a-z0-9-]{4,40}$/.test(id)) return json(res, 400, { error: "id seri tidak valid" });
    return json(res, 200, statusSeri(id, mine));
  }

  // Gabungkan semua bab (16:9) menjadi satu video panjang dengan chapter per bab (tanpa render ulang, tanpa AI).
  if (m === "POST" && p === "/api/seri/gabung") {
    if (creatorGate()) return;
    if (busy(me.openId)) return json(res, 409, { error: "Masih ada proses berjalan. Tunggu sampai selesai." });
    const body = await readBody(req);
    const id = String(body.seriId ?? "");
    const jumlah = Number(body.jumlah);
    const judul = String(body.judul ?? "").trim().slice(0, 100);
    if (!/^[a-z0-9-]{4,40}$/.test(id) || !Number.isInteger(jumlah) || jumlah < 2 || jumlah > 20 || !judul) return json(res, 400, { error: "Data seri tidak valid." });
    const st = statusSeri(id, mine);
    const kosong = Array.from({ length: jumlah }, (_, i) => i + 1).filter((k) => !st.bab[k]);
    if (kosong.length) return json(res, 400, { error: `Bab ${kosong.join(", ")} belum punya video. Produksi dulu semua bab.` });
    const ownerId = me.openId === LOCAL_ID ? null : me.openId;
    startTask(me, "produksi", null, (r, t) => gabungBab(id, { judul, deskripsi: String(body.deskripsi ?? "").slice(0, 2000), jumlah }, mine, ownerId, r, (jid) => (t.jobId = jid)));
    return json(res, 202, { ok: true });
  }

  if (m === "POST" && p === "/api/plan") {
    if (creatorGate()) return;
    const body = await readBody(req);
    const cfg = normalizeConfig((body.config ?? {}) as never);
    const prompt = String(body.prompt ?? "").trim();
    if (!prompt) return json(res, 400, { error: "Prompt masih kosong." });
    return jsonKeepAlive(req, res, me.openId, async () => {
      const usage: UsageEntry[] = [];
      const plan = await makePlan(prompt, cfg, ledger(usage), mode);
      if (cfg.cekRetensi === false) return { plan, usage };
      // Cek retensi otomatis; bila skor rendah, storyboard diperbaiki (versi asli ikut dikirim untuk tombol batal).
      try {
        const r = await retensiOtomatis(plan, prompt, cfg, ledger(usage), mode);
        return { plan: r.plan, usage, retensi: { hasil: r.hasil, perubahan: r.perubahan, asli: r.perubahan ? plan : null } };
      } catch (e) {
        return { plan, usage, retensi: { error: (e as Error).message } };
      }
    });
  }

  if (m === "POST" && p === "/api/produce") {
    if (creatorGate()) return;
    if (busy(me.openId)) return json(res, 409, { error: "Masih ada proses berjalan. Tunggu sampai selesai." });
    const body = await readBody(req);
    const plan = parsePlan(body.plan);
    if (!plan) return json(res, 400, { error: "Storyboard tidak valid." });
    plan.scenes = plan.scenes.filter((s) => s.narasi.trim());
    const cfg = normalizeConfig((body.config ?? {}) as never);
    const prompt = String(body.prompt ?? cfg.topik);
    const preUsage = cleanEntries(body.usage, PRE_LANGKAH); // hanya untuk tampilan biaya per video
    const ownerId = me.openId === LOCAL_ID ? null : me.openId;
    startTask(me, "produksi", null, (r, t) => produce(plan, prompt, cfg, r, preUsage, ownerId, (id) => (t.jobId = id), mode));
    return json(res, 202, { ok: true });
  }

  if (m === "POST" && p === "/api/revise") {
    if (creatorGate()) return;
    if (busy(me.openId)) return json(res, 409, { error: "Masih ada proses berjalan." });
    const body = await readBody(req);
    const id = safeId(String(body.jobId ?? ""));
    const suara = String(body.suara ?? "").trim();
    if (suara && !SUARA.some((s) => s.id === suara && (!s.gemini || geminiReady()))) return json(res, 400, { error: "Suara tidak dikenal." });
    const feedback = String(body.feedback ?? "").trim() || (suara ? "Tidak ada perubahan visual; sesuaikan waktu animasi dengan suara baru." : "");
    if (!id || !feedback) return json(res, 400, { error: "Isi masukan revisi." });
    if (!mine(id)) return json(res, 404, { error: "Job tidak ditemukan" });
    startTask(me, "revisi", id, (r) => revise(id, feedback, r, suara || undefined));
    return json(res, 202, { ok: true });
  }

  if (m === "POST" && p === "/api/upload") {
    if (ownerOnly()) return;
    if (busy(me.openId)) return json(res, 409, { error: "Masih ada proses berjalan." });
    const body = await readBody(req);
    const id = safeId(String(body.jobId ?? ""));
    const names = Array.isArray(body.platforms) ? body.platforms.map(String) : [];
    if (!id || !names.length) return json(res, 400, { error: "Pilih minimal satu platform." });
    if (!mine(id)) return json(res, 404, { error: "Job tidak ditemukan" });
    startTask(me, "upload", id, async (r) => {
      await uploadJob(id, names, r);
    });
    return json(res, 202, { ok: true });
  }

  if (m === "GET" && p === "/api/youtube/login") {
    if (!youtubeKeys()) return backYt(res, "Upload YouTube belum disiapkan di server (YOUTUBE_CLIENT_ID dan YOUTUBE_CLIENT_SECRET).");
    if (me.openId === LOCAL_ID) return backYt(res, "Hubungkan YouTube hanya bisa setelah login TikTok di Studio online.");
    const now = Date.now();
    for (const [k, v] of youtubeStates) if (v.exp < now) youtubeStates.delete(k);
    const state = crypto.randomBytes(16).toString("hex");
    const jobId = safeId(url.searchParams.get("jobId") ?? "") || "";
    youtubeStates.set(state, { exp: now + 10 * 60_000, openId: me.openId, jobId });
    return redirect(res, youtubeAuthorizeUrl(youtubeRedirectUri(req), state));
  }

  if (m === "GET" && p === "/api/youtube/callback") {
    const key = url.searchParams.get("state") ?? "";
    const st = youtubeStates.get(key);
    youtubeStates.delete(key);
    if (!st || st.exp < Date.now() || st.openId !== me.openId) return backYt(res, "Hubungkan YouTube kedaluwarsa atau tidak dimulai dari Studio. Silakan coba lagi.");
    const code = url.searchParams.get("code");
    if (!code) return backYt(res, `Google tidak memberi izin: ${url.searchParams.get("error") || "dibatalkan"}`, st.jobId);
    try {
      const yt = await youtubeLink(code, youtubeRedirectUri(req));
      updateUser(me.openId, { youtube: yt });
      return backYt(res, `Channel YouTube "${yt.channelTitle}" terhubung.`, st.jobId);
    } catch (e) {
      console.error(e);
      return backYt(res, `Hubungkan YouTube gagal: ${(e as Error).message}`, st.jobId);
    }
  }

  if (m === "GET" && p === "/api/youtube/ypp") {
    if (!me.youtube) return json(res, 200, { linked: false, keys: youtubeKeys() && me.openId !== LOCAL_ID });
    try {
      return json(res, 200, { linked: true, ...(await youtubeYpp(me.youtube.refreshToken)) });
    } catch (e) {
      if (e instanceof YouTubeLoginNeeded) updateUser(me.openId, { youtube: null });
      return json(res, e instanceof YouTubeLoginNeeded ? 401 : 502, { error: (e as Error).message, needsLogin: e instanceof YouTubeLoginNeeded });
    }
  }

  if (m === "POST" && p === "/api/youtube/unlink") {
    updateUser(me.openId, { youtube: null });
    return json(res, 200, { ok: true });
  }

  if (m === "POST" && p === "/api/youtube/post") {
    if (busy(me.openId)) return json(res, 409, { error: "Masih ada proses berjalan." });
    const yt = me.youtube;
    if (!yt) return json(res, 401, { error: "Channel YouTube belum terhubung.", needsLogin: true });
    const body = await readBody(req);
    const id = safeId(String(body.jobId ?? ""));
    if (!id || !mine(id)) return json(res, 404, { error: "Job tidak ditemukan" });
    const dir = jobDirOf(id);
    const file = path.join(dir, "video.mp4");
    if (!fs.existsSync(file)) return json(res, 400, { error: "Video belum ada." });
    const privasi = String(body.privasi ?? "") as YouTubePrivasi;
    if (!["private", "unlisted", "public"].includes(privasi)) return json(res, 400, { error: "Pilih privasi video." });
    const job = loadJob(id);
    const paket = job.youtube as { judul?: string[]; judulDipilih?: string; deskripsiLengkap?: string; tags?: string[] } | null;
    const plan = job.plan as { judul: string; deskripsi: string; caption: string; tags: string[] } | null;
    const judul = String(body.judul ?? "").trim() || paket?.judulDipilih || paket?.judul?.[0] || plan?.judul || "";
    if (!judul) return json(res, 400, { error: "Judul kosong." });
    const cfg = (job.config ?? {}) as { rasio?: string; bahasa?: string };
    const thumb = path.join(dir, "thumbnail.jpg");
    startTask(me, "upload", id, async (r) => {
      const resultsPath = path.join(dir, "uploads.json");
      const save = (v: string) => {
        const all = fs.existsSync(resultsPath) ? JSON.parse(fs.readFileSync(resultsPath, "utf8")) : {};
        fs.writeFileSync(resultsPath, JSON.stringify({ ...all, YouTube: v }, null, 2));
        logUpload(dir, { platform: "YouTube", result: v, account: yt.channelTitle, privacy: privasi });
      };
      try {
        r.log(`Mengunggah ke YouTube "${yt.channelTitle}" (privasi: ${privasi})...`);
        const out = await uploadYouTubeUser(yt.refreshToken, {
          file,
          title: judul,
          description: denganTautanPanjang(dir, paket?.deskripsiLengkap || plan?.deskripsi || ""),
          caption: plan?.caption || "",
          tags: paket?.tags?.length ? paket.tags : plan?.tags || [],
          ...(fs.existsSync(thumb) ? { thumbnail: thumb } : {}),
          privasi,
          vertikal: cfg.rasio !== "16:9",
          bahasa: cfg.bahasa === "en" ? "en" : "id",
        }, r.log);
        save(out);
        r.log(`Selesai: ${out}`);
      } catch (e) {
        if (e instanceof YouTubeLoginNeeded) updateUser(me.openId, { youtube: null });
        save(`GAGAL: ${(e as Error).message}`);
        throw e;
      }
    });
    return json(res, 202, { ok: true });
  }

  if (m === "GET" && p === "/api/tiktok/creator") {
    const id = safeId(url.searchParams.get("jobId") ?? "");
    if (!id || !mine(id)) return json(res, 404, { error: "Job tidak ditemukan" });
    try {
      const info = await creatorInfo(await userAccessToken(me.openId));
      return json(res, 200, { ...info, durationSec: jobSeconds(id) });
    } catch (e) {
      return json(res, e instanceof NeedsLogin ? 401 : 502, { error: (e as Error).message, needsLogin: e instanceof NeedsLogin });
    }
  }

  if (m === "POST" && p === "/api/tiktok/post") {
    if (busy(me.openId)) return json(res, 409, { error: "Masih ada proses berjalan." });
    const body = await readBody(req);
    const id = safeId(String(body.jobId ?? ""));
    if (!id || !mine(id)) return json(res, 404, { error: "Job tidak ditemukan" });
    const file = path.join(jobDirOf(id), "video.mp4");
    if (!fs.existsSync(file)) return json(res, 400, { error: "Video belum ada." });
    const opts = parsePostOptions(body);
    let token: string;
    let info: CreatorInfo;
    try {
      token = await userAccessToken(me.openId);
      info = await creatorInfo(token); // dibaca ulang, karena izin akun bisa berubah sejak halaman dibuka
    } catch (e) {
      return json(res, e instanceof NeedsLogin ? 401 : 502, { error: (e as Error).message, needsLogin: e instanceof NeedsLogin });
    }
    const bad = checkPost(info, opts, jobSeconds(id));
    if (bad) return json(res, 400, { error: bad });
    const pull = pullUrl(req, file);
    startTask(me, "upload", id, async (r) => {
      const resultsPath = path.join(jobDirOf(id), "uploads.json");
      const save = (v: string) => {
        const all = fs.existsSync(resultsPath) ? JSON.parse(fs.readFileSync(resultsPath, "utf8")) : {};
        fs.writeFileSync(resultsPath, JSON.stringify({ ...all, TikTok: v }, null, 2));
        logUpload(jobDirOf(id), { platform: "TikTok", result: v, account: info.username, privacy: opts.privacy });
      };
      try {
        r.log(`Posting ke TikTok @${info.username} (privasi: ${opts.privacy})...`);
        const publishId = await directPost(token, pull.url, info, opts);
        r.log("Video dikirim. TikTok perlu beberapa menit untuk memprosesnya sebelum tampil di profil.");
        const out = await waitPublish(token, publishId, r.log);
        save(out);
        r.log(out);
      } catch (e) {
        save(`GAGAL: ${(e as Error).message}`);
        throw e;
      } finally {
        pull.done();
      }
    });
    return json(res, 202, { ok: true });
  }

  // Variasi hook A/B: buat 3 versi scene 1, atau pakai salah satunya (render ulang video penuh).
  if (m === "POST" && (p === "/api/hook/buat" || p === "/api/hook/pakai")) {
    if (creatorGate()) return;
    if (busy(me.openId)) return json(res, 409, { error: "Masih ada proses berjalan." });
    const body = await readBody(req);
    const id = safeId(String(body.jobId ?? ""));
    if (!id || !mine(id)) return json(res, 404, { error: "Job tidak ditemukan" });
    if (p === "/api/hook/buat") {
      startTask(me, "revisi", id, (r) => buatHookAB(id, r));
    } else {
      const n = Number(body.n);
      if (![1, 2, 3].includes(n)) return json(res, 400, { error: "Pilih variasi 1-3." });
      startTask(me, "revisi", id, (r) => pakaiHook(id, n, r));
    }
    return json(res, 202, { ok: true });
  }

  if (m === "POST" && p === "/api/rerender") {
    if (creatorGate()) return;
    if (busy(me.openId)) return json(res, 409, { error: "Masih ada proses berjalan." });
    const body = await readBody(req);
    const id = safeId(String(body.jobId ?? ""));
    if (!id || !mine(id)) return json(res, 404, { error: "Job tidak ditemukan" });
    startTask(me, "produksi", id, (r) => rerender(id, r));
    return json(res, 202, { ok: true });
  }

  mm = p.match(/^\/api\/open\/([^/]+)$/);
  if (m === "POST" && mm) {
    const id = safeId(decodeURIComponent(mm[1]));
    if (!id || !mine(id)) return json(res, 404, { error: "Job tidak ditemukan" });
    if (process.platform !== "win32" || HOST !== "127.0.0.1") return json(res, 400, { error: `Folder ada di server: ${jobDirOf(id)}` });
    spawn("explorer", [jobDirOf(id)], { detached: true, stdio: "ignore" }).unref();
    return json(res, 200, { ok: true });
  }

  json(res, 404, { error: "Tidak ditemukan" });
}

/* ----- Admin: undangan, kreator, batas, dan rekap biaya ----- */

const csvCell = (v: unknown) => {
  let t = String(v ?? "");
  // Nama dari TikTok bisa diawali = + - @, yang dibaca Excel sebagai rumus.
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

async function handleAdmin(req: http.IncomingMessage, res: http.ServerResponse, url: URL, p: string, m: string) {
  const bulanParam = url.searchParams.get("bulan") ?? "";
  const bulan = /^\d{4}-\d{2}$/.test(bulanParam) ? bulanParam : thisMonth();

  if (m === "GET" && p === "/admin") return sendFile(req, res, path.join(WEB, "admin.html"));

  const rows = () =>
    listUsers().map((u) => {
      const x = usageFor(u, bulan);
      return {
        ...publicUser(u),
        disabled: u.disabled,
        invite: u.invite,
        createdAt: u.createdAt,
        lastLoginAt: u.lastLoginAt,
        tiktok: Boolean(u.tiktok),
        usage: { videos: x.videos, calls: x.calls, tokens: x.tokens, usd: x.usd, usdPartial: x.usdPartial, renderSeconds: x.renderSeconds },
      };
    });

  if (m === "GET" && p === "/admin/api/data") {
    const base = `https://${req.headers.host}/masuk?undangan=`;
    return json(res, 200, {
      bulan,
      apiKeyReady: apiKeyReady(),
      users: rows(),
      invites: listInvites().reverse().map((i) => ({ ...i, link: base + i.code })),
    });
  }

  if (m === "GET" && p === "/admin/api/rekap.csv") {
    const head = ["bulan", "nama", "open_id", "peran", "video", "panggilan_ai", "token", "usd_harga_api", "jam_render", "batas_usd"];
    const lines = rows().map((u) =>
      [bulan, u.nama, u.openId, u.role, u.usage.videos, u.usage.calls, u.usage.tokens, u.usage.usd.toFixed(4), (u.usage.renderSeconds / 3600).toFixed(2), u.role === "owner" ? "" : u.limitUsd]
        .map(csvCell)
        .join(","),
    );
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="aldi-studio-rekap-${bulan}.csv"`,
      "Cache-Control": "no-store",
    });
    return res.end([head.join(","), ...lines].join("\n") + "\n");
  }

  if (m === "POST" && p === "/admin/api/invite") {
    const body = await readBody(req);
    const inv = createInvite(String(body.catatan ?? ""));
    return json(res, 200, { ...inv, link: `https://${req.headers.host}/masuk?undangan=${inv.code}` });
  }

  if (m === "POST" && p === "/admin/api/invite/revoke") {
    const body = await readBody(req);
    return revokeInvite(String(body.code ?? "")) ? json(res, 200, { ok: true }) : json(res, 400, { error: "Undangan tidak ada atau sudah dipakai." });
  }

  if (m === "POST" && p === "/admin/api/user") {
    const body = await readBody(req);
    const u = getUser(String(body.openId ?? ""));
    if (!u) return json(res, 404, { error: "Pengguna tidak ditemukan" });
    const patch: Partial<User> = {};
    if (body.limitUsd !== undefined) {
      const v = Number(body.limitUsd);
      if (!Number.isFinite(v) || v < 0 || v > 10000) return json(res, 400, { error: "Batas harus angka 0 sampai 10000." });
      patch.limitUsd = Math.round(v * 100) / 100;
    }
    if (body.disabled !== undefined) {
      if (u.role === "owner") return json(res, 400, { error: "Pemilik tidak bisa dinonaktifkan." });
      patch.disabled = Boolean(body.disabled);
    }
    return json(res, 200, publicUser(updateUser(u.openId, patch)!));
  }

  return json(res, 404, { error: "Tidak ditemukan" });
}

/* ----- API worker (laptop render). Wajib header Authorization: Bearer <WORKER_TOKEN> ----- */
async function handleWorker(req: http.IncomingMessage, res: http.ServerResponse, url: URL, p: string, m: string) {
  if (!checkWorkerAuth(req.headers.authorization)) return json(res, 401, { error: "Token worker salah atau WORKER_TOKEN belum diisi" });
  const worker = String(req.headers["x-worker-name"] ?? "laptop").slice(0, 60);

  // Sidik jari kode render server: worker memperbarui dirinya (git pull + npm install) bila berbeda.
  if (m === "GET" && p === "/api/worker/versi") return json(res, 200, { srcHash: srcHash(ROOT) });

  if (m === "POST" && p === "/api/worker/next") {
    const item = claimNext(worker);
    if (!item) {
      res.writeHead(204);
      return res.end();
    }
    return json(res, 200, item);
  }

  if (m === "GET" && p === "/api/worker/file") {
    const rel = String(url.searchParams.get("path") ?? "");
    if (!isNeededFile(rel)) return json(res, 403, { error: "File tidak dibutuhkan oleh render aktif" });
    const file = path.resolve(ROOT, "public", rel);
    if (!file.startsWith(path.resolve(ROOT, "public") + path.sep)) return json(res, 400, { error: "path tidak valid" });
    return sendFile(req, res, file);
  }

  const mm = p.match(/^\/api\/worker\/(progress|upload|complete|fail)\/([\w-]+)$/);
  if (m === "POST" && mm) {
    const [, action, renderId] = mm;
    if (action === "upload") {
      const offset = Number(req.headers["x-offset"] ?? -1);
      const data = await readRaw(req, 16 * 1024 * 1024);
      const r = appendChunk(renderId, worker, offset, data);
      if (!r) return json(res, 404, { error: "Render tidak dikenal" });
      return json(res, r.ok ? 200 : 409, r);
    }
    const body = await readBody(req);
    if (action === "progress") return json(res, reportProgress(renderId, worker, body as never) ? 200 : 404, {});
    if (action === "complete") {
      const err = complete(renderId, worker, Number(body.size));
      return err ? json(res, 409, { error: err }) : json(res, 200, { ok: true });
    }
    return json(res, fail(renderId, worker, String(body.error ?? "")) ? 200 : 404, {});
  }
  return json(res, 404, { error: "Tidak ditemukan" });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e: Error) => {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: e.message });
  });
});
server.requestTimeout = 0; // langkah prompt/storyboard bisa memakan beberapa menit

server.listen(PORT, HOST, () => {
  const url = `http://localhost:${PORT}`;
  console.log(`Studio Video berjalan di ${url}\nBiarkan jendela ini terbuka selama memakai Studio. Tutup jendela untuk berhenti.`);
  console.log(`Render: ${workerStatus().mode === "remote" ? "lewat laptop render (worker)" : "di komputer ini"}`);
  if (process.platform === "win32" && !process.argv.includes("--no-open")) spawn("cmd", ["/c", "start", '""', url], { shell: true, detached: true });
});
