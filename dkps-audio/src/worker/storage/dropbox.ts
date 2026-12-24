// Dropbox client tối giản cho Workers.
// Refresh token và token đầy đủ quyền KHÔNG bao giờ rời Worker. Ngoại lệ duy nhất: getUploadToken() cấp cho
// trình duyệt một token tạm chỉ xin quyền files.content.write (Dropbox tự kèm files.metadata.read: xem được tên,
// dung lượng file nhưng KHÔNG đọc được nội dung) để gửi file thẳng lên Dropbox (nhanh hơn nhiều).

export interface DropboxEnv {
  DROPBOX_APP_KEY: string;
  DROPBOX_APP_SECRET: string;
  DROPBOX_REFRESH_TOKEN: string;
}

const API = "https://api.dropboxapi.com/2";
const CONTENT = "https://content.dropboxapi.com/2";

// Cache trong bộ nhớ isolate (đủ cho M0; sau này có thể thêm KV)
let cached: { token: string; expiresAt: number } | null = null;

export class DropboxError extends Error {
  constructor(public status: number, public body: string) {
    super(`Dropbox ${status}: ${body.slice(0, 300)}`);
  }
}

/** Dropbox-API-Arg là header: ký tự ngoài ASCII phải escape \uXXXX */
function apiArg(obj: unknown): string {
  return JSON.stringify(obj).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

async function requestToken(env: DropboxEnv, scope?: string): Promise<{ access_token: string; expires_in: number; scope?: string }> {
  if (!env.DROPBOX_APP_KEY || !env.DROPBOX_APP_SECRET || !env.DROPBOX_REFRESH_TOKEN) {
    throw new Error("Chưa cấu hình Dropbox (DROPBOX_APP_KEY / DROPBOX_APP_SECRET / DROPBOX_REFRESH_TOKEN)");
  }
  const res = await fetch("https://api.dropbox.com/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: env.DROPBOX_REFRESH_TOKEN,
      client_id: env.DROPBOX_APP_KEY,
      client_secret: env.DROPBOX_APP_SECRET,
      ...(scope ? { scope } : {}),
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new DropboxError(res.status, text);
  return JSON.parse(text) as { access_token: string; expires_in: number; scope?: string };
}

const UPLOAD_SCOPE = "files.content.write";

// quyền Dropbox tự kèm theo quyền ghi; mọi quyền khác (nhất là files.content.read) thì từ chối
const IMPLIED_SCOPES = ["files.metadata.read", "account_info.read"];

/** Token tạm cho trình duyệt: ghi file, không đọc được nội dung file. */
export async function getUploadToken(env: DropboxEnv): Promise<string> {
  const j = await requestToken(env, UPLOAD_SCOPE);
  const got = (j.scope ?? "").split(" ").filter(Boolean);
  if (!got.includes(UPLOAD_SCOPE) || got.some((s) => s !== UPLOAD_SCOPE && !IMPLIED_SCOPES.includes(s))) {
    throw new Error(`Dropbox cấp sai quyền cho token upload: ${j.scope ?? "(không rõ)"}`);
  }
  return j.access_token;
}

export async function getAccessToken(env: DropboxEnv): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const j = await requestToken(env);
  cached = { token: j.access_token, expiresAt: Date.now() + j.expires_in * 1000 };
  return cached.token;
}

async function rpc<T>(env: DropboxEnv, endpoint: string, body?: unknown): Promise<T> {
  const token = await getAccessToken(env);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${API}${endpoint}`, { method: "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new DropboxError(res.status, text);
  return JSON.parse(text) as T;
}

async function contentCall<T>(env: DropboxEnv, endpoint: string, arg: unknown, body: BodyInit | null, length?: number): Promise<T> {
  const token = await getAccessToken(env);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Dropbox-API-Arg": apiArg(arg),
    "Content-Type": "application/octet-stream",
  };
  let payload: BodyInit | null = body;
  if (body instanceof ReadableStream && length !== undefined) {
    // Dropbox cần Content-Length: ép độ dài cố định thay vì chunked
    const { readable, writable } = new FixedLengthStream(length);
    (body as ReadableStream).pipeTo(writable).catch(() => {});
    payload = readable;
    headers["Content-Length"] = String(length);
  }
  const res = await fetch(`${CONTENT}${endpoint}`, { method: "POST", headers, body: payload });
  const text = await res.text();
  if (!res.ok) throw new DropboxError(res.status, text);
  return text ? (JSON.parse(text) as T) : ({} as T);
}

export interface FileMeta {
  name: string;
  path_display: string;
  size: number;
  content_hash?: string;
}

export const dropbox = {
  spaceUsage: (env: DropboxEnv) => rpc<{ used: number; allocation: { allocated?: number } }>(env, "/users/get_space_usage"),

  account: (env: DropboxEnv) => rpc<{ name: { display_name: string }; email: string }>(env, "/users/get_current_account"),

  metadata: (env: DropboxEnv, path: string) => rpc<FileMeta>(env, "/files/get_metadata", { path }),

  move: (env: DropboxEnv, from: string, to: string) =>
    rpc<{ metadata: FileMeta }>(env, "/files/move_v2", { from_path: from, to_path: to, autorename: false }),

  delete: (env: DropboxEnv, path: string) => rpc<unknown>(env, "/files/delete_v2", { path }),

  /** Liệt kê file trong thư mục (không đệ quy). Thư mục chưa tồn tại → danh sách rỗng. */
  listFolder: async (env: DropboxEnv, path: string): Promise<{ name: string; path: string }[]> => {
    try {
      const r = await rpc<{ entries: { ".tag": string; name: string; path_display: string }[] }>(env, "/files/list_folder", { path, limit: 500 });
      return r.entries.filter((e) => e[".tag"] === "file").map((e) => ({ name: e.name, path: e.path_display }));
    } catch (e) {
      if (e instanceof DropboxError && e.status === 409 && e.body.includes("not_found")) return [];
      throw e;
    }
  },

  temporaryLink: (env: DropboxEnv, path: string) =>
    rpc<{ link: string; metadata: FileMeta }>(env, "/files/get_temporary_link", { path }),

  /** File nhỏ (kịch bản ≤ 5 MB) – một lần */
  upload: (env: DropboxEnv, path: string, data: ArrayBuffer) =>
    contentCall<FileMeta>(env, "/files/upload", { path, mode: "add", autorename: false, mute: true }, data),

  /** concurrent = true: các khúc gửi song song, theo thứ tự bất kỳ (khúc bội của 4 MiB, khúc cuối đặt close). */
  sessionStart: async (env: DropboxEnv, concurrent = false) => {
    const arg = concurrent ? { close: false, session_type: "concurrent" } : { close: false };
    const r = await contentCall<{ session_id: string }>(env, "/files/upload_session/start", arg, null);
    return r.session_id;
  },

  /** Stream thẳng body request của trình duyệt sang Dropbox, không buffer */
  sessionAppend: (env: DropboxEnv, sessionId: string, offset: number, body: ReadableStream, length: number) =>
    contentCall<unknown>(env, "/files/upload_session/append_v2", { cursor: { session_id: sessionId, offset }, close: false }, body, length),

  /** Bản xem trước dạng PDF của file Word (.doc/.docx) do Dropbox chuyển đổi. */
  preview: async (env: DropboxEnv, path: string): Promise<Response> => {
    const token = await getAccessToken(env);
    const res = await fetch(`${CONTENT}/files/get_preview`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Dropbox-API-Arg": apiArg({ path }) },
    });
    if (!res.ok) throw new DropboxError(res.status, await res.text());
    return res;
  },

  sessionFinish: (env: DropboxEnv, sessionId: string, offset: number, path: string) =>
    contentCall<FileMeta>(
      env,
      "/files/upload_session/finish",
      { cursor: { session_id: sessionId, offset }, commit: { path, mode: "add", autorename: false, mute: true } },
      null,
    ),
};
