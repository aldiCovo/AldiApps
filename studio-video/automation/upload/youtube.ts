import fs from "node:fs";
import { google } from "googleapis";
import { env } from "../env";
import type { UploadInput } from "./types";

export const YT_REDIRECT = "http://localhost:53682";

export const youtubeOAuth = () =>
  new google.auth.OAuth2(env("YOUTUBE_CLIENT_ID"), env("YOUTUBE_CLIENT_SECRET"), YT_REDIRECT);

export const youtubeReady = () =>
  Boolean(env("YOUTUBE_CLIENT_ID") && env("YOUTUBE_CLIENT_SECRET") && env("YOUTUBE_REFRESH_TOKEN"));

export async function uploadYouTube(input: UploadInput): Promise<string> {
  const auth = youtubeOAuth();
  auth.setCredentials({ refresh_token: env("YOUTUBE_REFRESH_TOKEN") });
  const yt = google.youtube({ version: "v3", auth });
  const title = input.title.includes("#Shorts") ? input.title : `${input.title} #Shorts`;
  const res = await yt.videos.insert({
    part: ["snippet", "status"],
    requestBody: {
      snippet: {
        title: title.slice(0, 100),
        description: input.description,
        tags: input.tags,
        categoryId: "27", // Education
        defaultLanguage: "id",
        defaultAudioLanguage: "id",
      },
      status: {
        privacyStatus: env("YOUTUBE_PRIVACY", "public"),
        selfDeclaredMadeForKids: false,
      },
    },
    media: { body: fs.createReadStream(input.file) },
  });
  if (input.thumbnail && res.data.id) {
    // Custom thumbnail butuh channel terverifikasi (nomor HP); kalau gagal, video tetap terunggah.
    await yt.thumbnails.set({ videoId: res.data.id, media: { mimeType: "image/jpeg", body: fs.createReadStream(input.thumbnail) } }).catch(() => undefined);
  }
  return `https://youtube.com/shorts/${res.data.id}`;
}

/* ---------------- Akun YouTube per pengguna (Hubungkan YouTube di Studio) ---------------- */

// youtube.upload = mengunggah video & thumbnail; youtube.readonly = nama channel, subscriber, daftar upload.
// yt-analytics.readonly = jam tayang & views Shorts untuk dasbor progres monetisasi (YPP).
const YT_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];

/** Client OAuth Google (Web) di server .env: YOUTUBE_CLIENT_ID + YOUTUBE_CLIENT_SECRET. */
export const youtubeKeys = () => Boolean(env("YOUTUBE_CLIENT_ID") && env("YOUTUBE_CLIENT_SECRET"));
const webOAuth = (redirectUri: string) => new google.auth.OAuth2(env("YOUTUBE_CLIENT_ID"), env("YOUTUBE_CLIENT_SECRET"), redirectUri);

export function youtubeAuthorizeUrl(redirectUri: string, state: string): string {
  // prompt=consent + offline agar Google selalu memberi refresh token (juga saat menghubungkan ulang).
  return webOAuth(redirectUri).generateAuthUrl({ access_type: "offline", prompt: "consent select_account", scope: YT_SCOPES, state, include_granted_scopes: true });
}

export class YouTubeLoginNeeded extends Error {}

/** Tukar kode OAuth dengan refresh token, lalu baca channel milik akun itu. */
export async function youtubeLink(code: string, redirectUri: string) {
  const auth = webOAuth(redirectUri);
  const { tokens } = await auth.getToken(code);
  if (!tokens.refresh_token) throw new Error("Google tidak memberi refresh token. Cabut akses Studio di akun Google Anda lalu hubungkan ulang.");
  if (!String(tokens.scope ?? "").includes("youtube.upload")) throw new Error("Izin upload video tidak dicentang. Hubungkan ulang dan centang izin mengelola video YouTube.");
  auth.setCredentials(tokens);
  const yt = google.youtube({ version: "v3", auth });
  const ch = (await yt.channels.list({ part: ["snippet"], mine: true })).data.items?.[0];
  if (!ch?.id) throw new Error("Akun Google ini belum punya channel YouTube. Buat channel dulu di youtube.com, lalu hubungkan ulang.");
  return {
    refreshToken: tokens.refresh_token,
    channelId: ch.id,
    channelTitle: ch.snippet?.title ?? "",
    avatar: ch.snippet?.thumbnails?.default?.url ?? "",
    linkedAt: new Date().toISOString(),
  };
}

export type YouTubePrivasi = "private" | "unlisted" | "public";
export type YouTubeUpload = UploadInput & { privasi: YouTubePrivasi; vertikal: boolean; bahasa: "id" | "en" };

/** Unggah ke channel pengguna (refresh token miliknya), lalu pasang thumbnail bila ada. Kembalikan URL video. */
export async function uploadYouTubeUser(refreshToken: string, input: YouTubeUpload, log: (m: string) => void = () => {}): Promise<string> {
  const auth = webOAuth("postmessage");
  auth.setCredentials({ refresh_token: refreshToken });
  try {
    await auth.getAccessToken();
  } catch {
    throw new YouTubeLoginNeeded("Akses YouTube sudah tidak berlaku. Hubungkan ulang YouTube di Studio.");
  }
  const yt = google.youtube({ version: "v3", auth });
  const res = await yt.videos.insert({
    part: ["snippet", "status"],
    requestBody: {
      snippet: {
        title: input.title.slice(0, 100),
        description: input.description.slice(0, 5000),
        tags: input.tags.slice(0, 30),
        categoryId: "27", // Education
        defaultLanguage: input.bahasa,
        defaultAudioLanguage: input.bahasa,
      },
      status: { privacyStatus: input.privasi, selfDeclaredMadeForKids: false },
    },
    media: { body: fs.createReadStream(input.file) },
  });
  const id = res.data.id;
  if (!id) throw new Error("YouTube tidak mengembalikan id video.");
  if (input.thumbnail) {
    try {
      await yt.thumbnails.set({ videoId: id, media: { mimeType: "image/jpeg", body: fs.createReadStream(input.thumbnail) } });
      log("Thumbnail terpasang.");
    } catch (e) {
      log(`Thumbnail tidak bisa dipasang (${(e as Error).message.slice(0, 160)}). Biasanya karena channel belum verifikasi nomor HP; video tetap terunggah.`);
    }
  }
  const status = res.data.status?.uploadStatus;
  if (status && status !== "uploaded" && status !== "processed") log(`Status upload YouTube: ${status}.`);
  return input.vertikal ? `https://youtube.com/shorts/${id}` : `https://youtu.be/${id}`;
}

/* ---------------- Progres YouTube Partner Program (dasbor YPP) ---------------- */

export type YppData = {
  channel: { title: string; avatar: string; subscribers: number | null; hiddenSubs: boolean; totalViews: number; videoCount: number };
  /** Jam tayang video panjang (bukan Shorts) 365 hari terakhir. null = izin statistik belum diberikan. */
  jamTayang365: number | null;
  /** Tayangan Shorts 90 hari terakhir. */
  viewsShorts90: number | null;
  upload90: number;
  analyticsError: string | null;
  sampai: string; // tanggal akhir data Analytics (biasanya tertunda 2-3 hari)
};

const tgl = (d: Date) => d.toISOString().slice(0, 10);

export async function youtubeYpp(refreshToken: string): Promise<YppData> {
  const auth = webOAuth("postmessage");
  auth.setCredentials({ refresh_token: refreshToken });
  try {
    await auth.getAccessToken();
  } catch {
    throw new YouTubeLoginNeeded("Akses YouTube sudah tidak berlaku. Hubungkan ulang YouTube di Studio.");
  }
  const yt = google.youtube({ version: "v3", auth });
  const ch = (await yt.channels.list({ part: ["snippet", "statistics", "contentDetails"], mine: true })).data.items?.[0];
  if (!ch) throw new Error("Channel YouTube tidak ditemukan.");
  const st = ch.statistics ?? {};
  // Upload 90 hari terakhir dari playlist "uploads" (maks 50 terbaru sudah cukup untuk syarat 3 upload).
  let upload90 = 0;
  const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
  if (uploads) {
    const items = (await yt.playlistItems.list({ part: ["contentDetails"], playlistId: uploads, maxResults: 50 })).data.items ?? [];
    const batas = Date.now() - 90 * 86400e3;
    upload90 = items.filter((i) => Date.parse(i.contentDetails?.videoPublishedAt ?? "") >= batas).length;
  }
  const out: YppData = {
    channel: {
      title: ch.snippet?.title ?? "",
      avatar: ch.snippet?.thumbnails?.default?.url ?? "",
      subscribers: st.hiddenSubscriberCount ? null : Number(st.subscriberCount ?? 0),
      hiddenSubs: Boolean(st.hiddenSubscriberCount),
      totalViews: Number(st.viewCount ?? 0),
      videoCount: Number(st.videoCount ?? 0),
    },
    jamTayang365: null,
    viewsShorts90: null,
    upload90,
    analyticsError: null,
    sampai: tgl(new Date()),
  };
  // YouTube Analytics: menit tayang & views per jenis konten (shorts vs video biasa).
  try {
    const ya = google.youtubeAnalytics({ version: "v2", auth });
    const now = new Date();
    const q = async (hari: number) => {
      const r = await ya.reports.query({
        ids: "channel==MINE",
        startDate: tgl(new Date(now.getTime() - hari * 86400e3)),
        endDate: tgl(now),
        metrics: "views,estimatedMinutesWatched",
        dimensions: "creatorContentType",
      });
      const rows = (r.data.rows ?? []) as [string, number, number][];
      return {
        shortsViews: rows.filter((x) => String(x[0]).toLowerCase() === "shorts").reduce((a, x) => a + Number(x[1]), 0),
        menitPanjang: rows.filter((x) => String(x[0]).toLowerCase() !== "shorts").reduce((a, x) => a + Number(x[2]), 0),
      };
    };
    const [t365, t90] = await Promise.all([q(365), q(90)]);
    out.jamTayang365 = Math.round(t365.menitPanjang / 60);
    out.viewsShorts90 = t90.shortsViews;
  } catch (e) {
    const msg = (e as Error).message;
    out.analyticsError = /insufficient|scope|permission|403/i.test(msg)
      ? "Izin statistik (YouTube Analytics) belum diberikan. Klik Hubungkan ulang untuk memberi izin."
      : `Statistik YouTube Analytics tidak bisa dibaca: ${msg.slice(0, 200)}`;
  }
  return out;
}
