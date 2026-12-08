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

// youtube.upload = mengunggah video & thumbnail; youtube.readonly = membaca nama channel untuk ditampilkan.
const YT_SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"];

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
