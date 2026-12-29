// Chạy QC ở luồng nền: đọc từng khung MP3 rồi giải mã bằng WebCodecs, giữ nguyên sample rate và số kênh
// (không resample), tính dần nên file 3 giờ cũng không tốn thêm bộ nhớ.
import { LevelAnalyzer, PhaseAnalyzer, buildReport, mp3Frames, newStats, parseHeader, type Decoded, type QcReport, type Reader } from "./core";

export type WorkerMessage = { type: "progress"; percent: number } | { type: "done"; report: QcReport } | { type: "failed"; message: string };

const send = (m: WorkerMessage) => self.postMessage(m);
const MAX_QUEUE = 64;

/** Đợi bộ giải mã tiêu bớt hàng đợi. */
const drained = (decoder: AudioDecoder) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      decoder.removeEventListener("dequeue", done);
      resolve();
    };
    const t = setTimeout(done, 20);
    decoder.addEventListener("dequeue", done);
  });

async function analyse(file: Blob): Promise<QcReport> {
  if (typeof AudioDecoder === "undefined") throw new Error("Trình duyệt này không kiểm tra được QC. Hãy dùng Chrome hoặc Edge bản mới.");
  const reader: Reader = { size: file.size, read: async (off, len) => new Uint8Array(await file.slice(off, off + len).arrayBuffer()) };
  const stats = newStats();
  let decoder: AudioDecoder | null = null;
  let decoded: Decoded | null = null;
  let failure = "";
  let index = 0;
  let percent = 0;

  const output = (data: AudioData) => {
    try {
      const d = decoded!;
      const channels = Array.from({ length: Math.min(data.numberOfChannels, 2) }, (_, planeIndex) => {
        const x = new Float32Array(data.numberOfFrames);
        data.copyTo(x, { planeIndex, format: "f32-planar" });
        return x;
      });
      if (channels.length < stats.channels) channels.push(channels[0]);
      d.samples += data.numberOfFrames;
      d.level.feed(channels);
      d.phase?.feed(channels[0], channels[1]);
    } catch (e) {
      failure ||= (e as Error).message;
    } finally {
      data.close();
    }
  };

  try {
    for await (const frame of mp3Frames(reader, stats)) {
      if (!decoder) {
        const { sampleRate, channels } = stats;
        const config: AudioDecoderConfig = { codec: "mp3", sampleRate, numberOfChannels: channels };
        if (!(await AudioDecoder.isConfigSupported(config)).supported) throw new Error("Trình duyệt này không giải mã được MP3 để kiểm tra QC. Hãy dùng Chrome hoặc Edge bản mới.");
        decoded = { samples: 0, level: new LevelAnalyzer(sampleRate, channels), phase: channels >= 2 ? new PhaseAnalyzer(sampleRate) : null };
        decoder = new AudioDecoder({ output, error: (e) => void (failure ||= e.message) });
        decoder.configure(config);
      }
      if (decoder.state !== "configured") continue; // đã lỗi: vẫn đếm nốt khung để báo đúng
      const h = parseHeader(frame, 0)!;
      decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: Math.round((index++ * h.samples * 1e6) / h.sampleRate), data: frame }));
      while (decoder.state === "configured" && decoder.decodeQueueSize > MAX_QUEUE) await drained(decoder);
      const p = Math.floor((stats.position / stats.size) * 100);
      if (p > percent) send({ type: "progress", percent: (percent = p) });
    }
    if (decoder?.state === "configured") await decoder.flush().catch((e) => void (failure ||= (e as Error).message));
  } finally {
    if (decoder && decoder.state !== "closed") decoder.close();
  }
  return buildReport(stats, failure ? `không giải mã được file (${failure.slice(0, 150)})` : decoded!);
}

self.onmessage = async (e: MessageEvent<{ file: Blob }>) => {
  try {
    send({ type: "done", report: await analyse(e.data.file) });
  } catch (err) {
    send({ type: "failed", message: (err as Error).message || "Không kiểm tra được file" });
  }
};
