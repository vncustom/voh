import { ApiError, api } from "./api";

/** Thông tin để "Tiếp tục" một lần upload dở: các khúc đã gửi xong không phải gửi lại. */
export interface ResumeState {
  uploadId: string;
  sessionId: string;
  chunkSize: number;
  done: Set<number>;
}

export class UploadError extends Error {
  constructor(
    message: string,
    public resume: ResumeState | null = null,
  ) {
    super(message);
  }
}

export interface FinishResult {
  fileId: number;
  version: number;
  durationSec: number | null;
  md5: string;
  conflicts: { id: string; title: string; airStart: string; airEnd: string; status: string }[];
}

const PARALLEL = 4;
const APPEND_URL = "https://content.dropboxapi.com/2/files/upload_session/append_v2";

const aborted = () => new DOMException("Đã hủy", "AbortError");

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    const stop = () => {
      clearTimeout(t);
      reject(aborted());
    };
    const t = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });

interface AppendArg {
  cursor: { session_id: string; offset: number };
  close: boolean;
}

/** POST một khúc thẳng lên Dropbox bằng XHR để có tiến độ gửi. Lỗi mạng => ném Error. */
function postChunk(token: string, arg: AppendArg, blob: Blob, onProgress: (loaded: number) => void, signal: AbortSignal) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    const xhr = new XMLHttpRequest();
    const stop = () => xhr.abort();
    const end = (fn: () => void) => {
      signal.removeEventListener("abort", stop);
      fn();
    };
    xhr.open("POST", APPEND_URL);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("Dropbox-API-Arg", JSON.stringify(arg));
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => end(() => resolve({ status: xhr.status, text: xhr.responseText }));
    xhr.onerror = () => end(() => reject(new Error("Mất kết nối tới Dropbox")));
    xhr.onabort = () => end(() => reject(aborted()));
    signal.addEventListener("abort", stop, { once: true });
    xhr.send(blob);
  });
}

export interface UploadOpts {
  formId: string;
  kind: "script" | "tape";
  file: File;
  durationSec?: number;
  md5?: Promise<string>; // tính song song với upload, chỉ cần khi chốt file
  resume?: ResumeState; // tiếp tục phiên cũ sau khi lỗi
  onProgress: (sent: number, total: number) => void;
  onStatus?: (msg: string) => void;
  signal?: AbortSignal;
}

/** Upload song song nhiều khúc, mất mạng thì thử lại / "Tiếp tục" từ các khúc còn thiếu. */
export async function uploadFile(o: UploadOpts): Promise<FinishResult> {
  const { file, signal } = o;
  let state = o.resume ?? null;
  const ctl = new AbortController(); // hủy mọi khúc đang gửi khi người dùng hủy hoặc một khúc hỏng hẳn
  const stopAll = () => ctl.abort();
  signal?.addEventListener("abort", stopAll, { once: true });
  try {
    if (signal?.aborted) throw aborted();
    let token: string;
    if (state) {
      token = (await api<{ accessToken: string }>(`/api/uploads/${state.uploadId}/token`)).accessToken;
    } else {
      const s = await api<{ uploadId: string; sessionId: string; accessToken: string; chunkSize: number }>("/api/uploads/start", {
        body: { formId: o.formId, kind: o.kind, name: file.name, size: file.size },
      });
      token = s.accessToken;
      state = { uploadId: s.uploadId, sessionId: s.sessionId, chunkSize: s.chunkSize, done: new Set() };
    }
    const st = state;

    let refreshing: Promise<void> | null = null;
    const refreshToken = () =>
      (refreshing ??= api<{ accessToken: string }>(`/api/uploads/${st.uploadId}/token`)
        .then((r) => void (token = r.accessToken))
        .finally(() => (refreshing = null)));

    const count = Math.ceil(file.size / st.chunkSize);
    const sizeOf = (i: number) => Math.min(st.chunkSize, file.size - i * st.chunkSize);
    const inflight = new Map<number, number>();
    const report = () => {
      let sent = 0;
      for (const i of st.done) sent += sizeOf(i);
      for (const n of inflight.values()) sent += n;
      o.onProgress(Math.min(sent, file.size), file.size);
    };
    report();

    const send = async (i: number) => {
      const offset = i * st.chunkSize;
      const close = i === count - 1;
      let failures = 0;
      while (!st.done.has(i)) {
        let wait = 0;
        try {
          const r = await postChunk(
            token,
            { cursor: { session_id: st.sessionId, offset }, close },
            file.slice(offset, offset + sizeOf(i)),
            (loaded) => {
              inflight.set(i, loaded);
              report();
            },
            ctl.signal,
          );
          // "closed" ở khúc cuối: lần gửi trước đã tới nơi nhưng mất phản hồi
          if (r.status === 200 || (close && r.status === 409 && r.text.includes('"closed"'))) {
            st.done.add(i);
          } else if (r.status === 401) {
            await refreshToken();
            throw new Error("Token upload hết hạn");
          } else if (r.status === 429 || r.status >= 500) {
            wait = Number(/"retry_after"\s*:\s*(\d+)/.exec(r.text)?.[1] ?? 0) * 1000;
            throw new Error(`Dropbox đang bận (${r.status})`);
          } else {
            console.error("Dropbox từ chối khúc", i, r.status, r.text);
            // phiên không còn dùng được: không cho "Tiếp tục", phải upload lại từ đầu
            throw new UploadError(`Dropbox từ chối dữ liệu (lỗi ${r.status}), hãy chọn lại file`);
          }
        } catch (e) {
          if (e instanceof UploadError || (e as Error).name === "AbortError") throw e;
          if (++failures > 8) throw new UploadError(`${(e as Error).message}. Bấm "Tiếp tục" để gửi tiếp phần còn thiếu.`, st);
          o.onStatus?.(`${(e as Error).message}, thử lại lần ${failures}…`);
          await sleep(Math.max(wait, Math.min(1000 * 2 ** (failures - 1), 30_000)), ctl.signal);
        } finally {
          inflight.delete(i);
        }
      }
      report();
    };

    // Các khúc đầu chạy song song; khúc cuối (đóng phiên) gửi sau cùng
    const queue = Array.from({ length: count - 1 }, (_, i) => i).filter((i) => !st.done.has(i));
    let failed: unknown = null;
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
        try {
          for (let i = queue.shift(); i !== undefined && !ctl.signal.aborted; i = queue.shift()) await send(i);
        } catch (e) {
          failed ??= e;
          ctl.abort();
        }
      }),
    );
    if (signal?.aborted) throw aborted();
    if (failed) throw failed;
    await send(count - 1);

    o.onStatus?.("Đang xác nhận với kho lưu trữ…");
    return await api<FinishResult>(`/api/uploads/${st.uploadId}/finish`, { body: { durationSec: o.durationSec, md5: await o.md5 } });
  } catch (e) {
    if (signal?.aborted || (e as Error).name === "AbortError") {
      if (state) void api(`/api/uploads/${state.uploadId}`, { method: "DELETE" }).catch(() => {});
      throw aborted();
    }
    if (e instanceof UploadError) throw e;
    // lỗi API của app: 404/422 nghĩa là phiên đã mất, không "Tiếp tục" được
    if (e instanceof ApiError) throw new UploadError(e.message, e.status === 404 || e.status === 422 ? null : state);
    throw new UploadError((e as Error).message, state);
  } finally {
    signal?.removeEventListener("abort", stopAll);
  }
}

/** Đọc thời lượng mp3 ngay trên trình duyệt (giây, làm tròn). */
export function readMp3Duration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    a.preload = "metadata";
    const done = () => URL.revokeObjectURL(url);
    a.onloadedmetadata = () => {
      const d = a.duration;
      done();
      if (!Number.isFinite(d) || d < 1) reject(new Error("Không đọc được thời lượng, file mp3 có thể bị lỗi"));
      else resolve(Math.round(d));
    };
    a.onerror = () => {
      done();
      reject(new Error("Trình duyệt không đọc được file mp3 này"));
    };
    a.src = url;
  });
}

export function fmtDuration(sec: number | null | undefined): string {
  if (!sec) return "—";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

export function fmtSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const STATUS: Record<string, { label: string; color: string }> = {
  nhap: { label: "Nháp", color: "default" },
  cho_duyet_nd: { label: "Chờ duyệt nội dung", color: "processing" },
  da_duyet_nd: { label: "Đã duyệt nội dung", color: "cyan" },
  cho_duyet_ps: { label: "Chờ duyệt phát sóng", color: "orange" },
  dat_chuan: { label: "Đạt chuẩn phát sóng", color: "purple" },
  hoan_thanh: { label: "Hoàn thành", color: "success" },
  tra_lai: { label: "Bị trả lại", color: "error" },
  huy: { label: "Đã hủy", color: "default" },
};
