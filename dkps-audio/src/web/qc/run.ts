// Chạy QC một file trong Web Worker rồi lưu kết quả lên máy chủ. Trạng thái "đang chạy" để trong cache của
// react-query để khung kết quả (QcResult) thấy được, kể cả khi người dùng chuyển qua trang khác rồi quay lại.
import type { QueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type { QcReport } from "./core";
import type { WorkerMessage } from "./worker";

export type QcRun = { busy: true; text: string; percent: number | null } | { busy: false; error: string };
export const qcRunKey = (fileId: number) => ["qc-run", fileId];

function analyse(file: Blob, signal: AbortSignal | undefined, onProgress: (percent: number) => void): Promise<QcReport> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Đã hủy", "AbortError"));
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    const end = () => {
      signal?.removeEventListener("abort", stop);
      worker.terminate();
    };
    const stop = () => {
      end();
      reject(new DOMException("Đã hủy", "AbortError"));
    };
    signal?.addEventListener("abort", stop, { once: true });
    worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
      const m = e.data;
      if (m.type === "progress") return onProgress(m.percent);
      end();
      if (m.type === "done") resolve(m.report);
      else reject(new Error(m.message));
    };
    worker.onerror = () => {
      end();
      reject(new Error("Không chạy được bộ kiểm tra QC, hãy tải lại trang"));
    };
    worker.postMessage({ file });
  });
}

/** QC file trên máy người upload, chạy song song với upload (chưa biết mã file). */
export function startQc(file: Blob, signal?: AbortSignal) {
  let percent = 0;
  let listener: (p: number) => void = () => {};
  const result = analyse(file, signal, (p) => listener((percent = p)));
  result.catch(() => {}); // lỗi được báo ở saveQc
  return {
    result,
    watch(cb: (p: number) => void) {
      listener = cb;
      cb(percent);
    },
  };
}

async function store(qc: QueryClient, formId: string, fileId: number, report: Promise<QcReport>) {
  try {
    await api(`/api/files/${fileId}/qc`, { method: "PUT", body: await report });
    await qc.invalidateQueries({ queryKey: ["form", formId] });
    qc.setQueryData(qcRunKey(fileId), null);
  } catch (e) {
    qc.setQueryData<QcRun>(qcRunKey(fileId), { busy: false, error: (e as Error).message });
  }
}

/** Upload xong: theo dõi tiếp bộ kiểm tra đang chạy rồi lưu kết quả cho file vừa gắn. */
export function saveQc(qc: QueryClient, formId: string, fileId: number, job: ReturnType<typeof startQc>) {
  job.watch((percent) => qc.setQueryData<QcRun>(qcRunKey(fileId), { busy: true, text: "Đang kiểm tra kỹ thuật", percent }));
  return store(qc, formId, fileId, job.result);
}

/** File đã upload từ trước (hoặc lần kiểm tra trước bị ngắt): tải về rồi kiểm tra. */
export function recheckQc(qc: QueryClient, formId: string, fileId: number) {
  qc.setQueryData<QcRun>(qcRunKey(fileId), { busy: true, text: "Đang tải file về để kiểm tra", percent: null });
  const report = (async () => {
    const res = await fetch(`/api/files/${fileId}/download`);
    if (!res.ok) throw new Error("Không tải được file từ kho lưu trữ");
    const job = startQc(await res.blob());
    job.watch((percent) => qc.setQueryData<QcRun>(qcRunKey(fileId), { busy: true, text: "Đang kiểm tra kỹ thuật", percent }));
    return job.result;
  })();
  return store(qc, formId, fileId, report);
}
