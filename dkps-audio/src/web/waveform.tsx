import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Space, Typography, message } from "antd";
import { api } from "./api";
import { fmtSize } from "./upload";

// Sóng âm kiểu Audacity. File 3 giờ không giải mã một lần được (tốn vài GB RAM) nên cắt mp3 theo
// ranh giới frame thành từng đoạn ~1 MB, giải mã từng đoạn rồi chỉ giữ lại đỉnh và RMS.

const SEGMENT = 1024 * 1024;
const RATE = 22050;
const WINDOW = Math.round(RATE * 0.05); // 50 ms
const BUCKETS = 2000;
const PARALLEL_DECODE = 3;

/** Độ dài frame MPEG Layer III bắt đầu tại i, hoặc 0 nếu không phải đầu frame. */
function frameLength(b: Uint8Array, i: number): number {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return 0;
  const version = (b[i + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = (b[i + 1] >> 1) & 3; // 1 = Layer III
  const br = b[i + 2] >> 4;
  const sr = (b[i + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || br === 0 || br === 15 || sr === 3) return 0;
  const kbps = (version === 3
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[br];
  const hz = [44100, 48000, 32000][sr] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  return Math.floor(((version === 3 ? 144 : 72) * kbps * 1000) / hz) + ((b[i + 2] >> 1) & 1);
}

/** Vị trí đầu frame đầu tiên từ `from` (kiểm tra 3 frame liên tiếp), -1 nếu không thấy. */
function findFrame(b: Uint8Array, from: number): number {
  for (let i = from; i < b.length; i++) {
    const a = frameLength(b, i);
    if (!a) continue;
    const c = frameLength(b, i + a);
    if (c && frameLength(b, i + a + c)) return i;
  }
  return -1;
}

/** Cắt luồng mp3 thành các đoạn trọn frame, bỏ thẻ ID3v2 ở đầu (ảnh bìa có thể rất lớn). */
async function* segments(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const reader = stream.getReader();
  let parts: Uint8Array[] = [];
  let size = 0;
  let skip: number | null = null; // số byte thẻ ID3 còn phải bỏ
  const join = () => {
    const out = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (value) {
        parts.push(value);
        size += value.length;
      }
      if (skip === null && (size >= 10 || done)) {
        const h = join();
        skip = h[0] === 0x49 && h[1] === 0x44 && h[2] === 0x33 ? 10 + ((h[6] << 21) | (h[7] << 14) | (h[8] << 7) | h[9]) : 0;
      }
      while (skip && parts.length) {
        const n = Math.min(skip, parts[0].length);
        if (n === parts[0].length) parts.shift();
        else parts[0] = parts[0].subarray(n);
        skip -= n;
        size -= n;
      }
      while (skip === 0 && size >= SEGMENT + 16 * 1024) {
        const all = join();
        const found = findFrame(all, SEGMENT);
        const cut = found < 0 ? SEGMENT : found;
        yield all.slice(0, cut);
        parts = [all.slice(cut)];
        size = parts[0].length;
      }
      if (done) break;
    }
    if (size) yield join();
  } finally {
    void reader.cancel().catch(() => {});
  }
}

interface Windows {
  channels: number;
  peak: number[][];
  power: number[][];
}

async function analyse(data: Uint8Array<ArrayBuffer>, first: boolean): Promise<Windows | null> {
  let audio: AudioBuffer;
  try {
    audio = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(data.buffer);
  } catch {
    return null; // đoạn hỏng hoặc chỉ toàn thẻ ở cuối file
  }
  const channels = Math.min(audio.numberOfChannels, 2);
  const out: Windows = { channels, peak: [], power: [] };
  for (let ch = 0; ch < channels; ch++) {
    const x = audio.getChannelData(ch);
    const peak: number[] = [];
    const power: number[] = [];
    for (let at = 0; at < x.length; at += WINDOW) {
      const end = Math.min(at + WINDOW, x.length);
      let max = 0;
      let sum = 0;
      for (let i = at; i < end; i++) {
        const v = Math.abs(x[i]);
        if (v > max) max = v;
        sum += v * v;
      }
      peak.push(max);
      power.push(sum / (end - at));
    }
    // cắt giữa luồng làm vài frame đầu giải mã sai (vạch nhọn ở chỗ ghép): lấy giá trị ngay sau đó thay vào
    if (!first && peak.length > 3) {
      peak.fill(peak[3], 0, 3);
      power.fill(power[3], 0, 3);
    }
    out.peak.push(peak);
    out.power.push(power);
  }
  return out;
}

/** Trả về chuỗi base64: [số kênh, rồi mỗi cột x mỗi kênh: đỉnh, RMS] (0–255). */
export async function computePeaks(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<string> {
  const results: (Windows | null)[] = [];
  const running = new Set<Promise<void>>();
  let index = 0;
  for await (const seg of segments(stream, signal)) {
    const at = index++;
    const job = analyse(seg, at === 0).then((w) => {
      results[at] = w;
      running.delete(job);
    });
    running.add(job);
    if (running.size >= PARALLEL_DECODE) await Promise.race(running);
  }
  await Promise.all(running);

  const ok = results.filter((w): w is Windows => !!w);
  if (!ok.length) throw new Error("Trình duyệt không giải mã được file mp3 này");
  const channels = ok[0].channels;
  const peak = Array.from({ length: channels }, (_, ch) => ok.flatMap((w) => w.peak[ch] ?? w.peak[0]));
  const power = Array.from({ length: channels }, (_, ch) => ok.flatMap((w) => w.power[ch] ?? w.power[0]));
  const total = peak[0].length;
  const n = Math.min(BUCKETS, total);
  const bytes = [channels];
  const clamp = (v: number) => Math.round(Math.min(1, v) * 255);
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * total) / n);
    const b = Math.floor(((i + 1) * total) / n);
    for (let ch = 0; ch < channels; ch++) {
      let max = 0;
      let sum = 0;
      for (let k = a; k < b; k++) {
        if (peak[ch][k] > max) max = peak[ch][k];
        sum += power[ch][k];
      }
      bytes.push(clamp(max), clamp(Math.sqrt(sum / (b - a))));
    }
  }
  return btoa(String.fromCharCode(...bytes));
}

export const savePeaks = (fileId: number, peaks: string) => api(`/api/files/${fileId}/peaks`, { method: "PUT", body: { peaks } });

function draw(canvas: HTMLCanvasElement, peaks: string) {
  const bytes = Uint8Array.from(atob(peaks), (c) => c.charCodeAt(0));
  const channels = bytes[0];
  const n = (bytes.length - 1) / (channels * 2);
  const ratio = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * ratio));
  const h = Math.max(1, Math.round(canvas.clientHeight * ratio));
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) return;
  g.fillStyle = "#c0c0c0";
  g.fillRect(0, 0, w, h);
  const lane = h / channels;
  for (let ch = 0; ch < channels; ch++) {
    const mid = lane * ch + lane / 2;
    for (let x = 0; x < w; x++) {
      const a = Math.floor((x * n) / w);
      const b = Math.max(a + 1, Math.floor(((x + 1) * n) / w));
      let max = 0;
      let rms = 0;
      for (let i = a; i < b; i++) {
        const at = 1 + (i * channels + ch) * 2;
        max = Math.max(max, bytes[at]);
        rms += bytes[at + 1];
      }
      const bar = (v: number, color: string) => {
        const half = Math.max(0.5, (v / 255) * (lane / 2 - 2));
        g.fillStyle = color;
        g.fillRect(x, mid - half, 1, half * 2);
      };
      bar(max, "#3232c8");
      bar(rms / (b - a), "#6464dc");
    }
    if (ch) {
      g.fillStyle = "#000";
      g.fillRect(0, Math.round(lane * ch), w, Math.max(1, ratio));
    }
  }
}

/** Trình phát mp3: sóng âm (bấm để tua) + nút điều khiển của trình duyệt. */
export function WaveformPlayer({ fileId, size }: { fileId: number; size: number }) {
  const qc = useQueryClient();
  const canvas = useRef<HTMLCanvasElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const [duration, setDuration] = useState(0);
  const [working, setWorking] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const src = `/api/files/${fileId}/stream`;

  const q = useQuery({
    queryKey: ["peaks", fileId],
    queryFn: () => api<{ peaks: string }>(`/api/files/${fileId}/peaks`),
  });
  const bg = useQuery({ queryKey: ["peaks-busy", fileId], queryFn: () => false, enabled: false, initialData: false });
  const peaks = q.data?.peaks ?? "";
  const busy = working || bg.data; // bg: đang vẽ ngay sau khi upload

  useEffect(() => () => abort.current?.abort(), [fileId]);

  useEffect(() => {
    const el = canvas.current;
    if (!el || !peaks) return;
    const redraw = () => draw(el, peaks);
    redraw();
    const ro = new ResizeObserver(redraw);
    ro.observe(el);
    return () => ro.disconnect();
  }, [peaks]);

  function onTime() {
    const a = audio.current;
    const total = a && Number.isFinite(a.duration) ? a.duration : duration;
    if (a && cursor.current && total) cursor.current.style.left = `${Math.min(100, (a.currentTime / total) * 100)}%`;
  }

  async function seek(e: React.MouseEvent<HTMLDivElement>) {
    const a = audio.current;
    if (!a) return;
    const box = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    if (!Number.isFinite(a.duration)) {
      // chưa tải thông tin file: tải rồi mới tua được
      a.preload = "metadata";
      await new Promise((resolve) => {
        a.addEventListener("loadedmetadata", resolve, { once: true });
        a.load();
      });
    }
    a.currentTime = ratio * a.duration;
    onTime();
    void a.play();
  }

  /** File upload từ trước chưa có sóng âm: tải cả file về trình duyệt để tính. */
  async function generate() {
    setWorking(true);
    abort.current = new AbortController();
    const { signal } = abort.current;
    try {
      // tải thẳng từ Dropbox (nhanh); nếu trình duyệt chặn thì đi qua máy chủ app
      const res = await fetch(src, { signal }).catch((e) => {
        if (signal.aborted) throw e;
        return fetch(`/api/files/${fileId}/download`, { signal });
      });
      if (!res.ok || !res.body) throw new Error("Không tải được file");
      await savePeaks(fileId, await computePeaks(res.body, signal));
      await qc.invalidateQueries({ queryKey: ["peaks", fileId] });
    } catch (e) {
      if (!signal.aborted) message.error((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  return (
    <div style={{ width: "100%" }}>
      {peaks ? (
        <div onClick={(e) => void seek(e)} title="Bấm để nghe từ vị trí này" style={{ position: "relative", cursor: "pointer", height: 170, marginBottom: 6 }}>
          <canvas ref={canvas} style={{ width: "100%", height: "100%", display: "block" }} />
          <div ref={cursor} style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: 2, background: "#f5222d", pointerEvents: "none" }} />
        </div>
      ) : (
        !q.isLoading && (
          <Space wrap style={{ marginBottom: 6 }}>
            {busy ? (
              <Typography.Text type="secondary">Đang vẽ sóng âm, có thể mất vài phút với file dài…</Typography.Text>
            ) : (
              <>
                <Button size="small" onClick={() => void generate()}>Vẽ sóng âm</Button>
                <Typography.Text type="secondary">File chưa có sóng âm; cần tải {fmtSize(size)} để vẽ, chỉ làm một lần.</Typography.Text>
              </>
            )}
          </Space>
        )
      )}
      <audio
        ref={audio}
        controls
        preload="none"
        src={src}
        onTimeUpdate={onTime}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        style={{ width: "100%" }}
      />
    </div>
  );
}
