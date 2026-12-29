// Kiểm tra kỹ thuật (QC) file mp3: viết lại từ bộ qc_kit (qc_check.py, QC_SPEC.md) để chạy trên trình duyệt.
// Giữ NGUYÊN các ngưỡng và câu thông báo của kit; đổi ngưỡng thì phải nghiệm thu lại bằng bộ file thử của kit.
// File này thuần tính toán (không đụng DOM, không import) nên chạy được cả trong Web Worker lẫn Node khi thử.
// Mục thứ 6 (trùng nội dung theo MD5) do máy chủ tự đối chiếu: src/worker/lib/qc.ts.

export const QC_CONFIG = {
  accepted: [
    { bitrate: 128, sampleRate: 44100, channels: 2 },
    { bitrate: 320, sampleRate: 44100, channels: 2 },
  ],
  maxDurationDiffSec: 0.5,
  phaseMinSec: 1.0,
  silenceMinSec: 7.0,
  silenceDbfs: -45.0,
  channelLossMinSec: 7.0,
};

export type QcStatus = "PASS" | "WARN" | "FAIL" | "ERROR" | "SKIP";
export interface QcIssue { type: string; start_sec: number; end_sec: number }
export interface QcCheck { status: QcStatus; message: string; issues: QcIssue[] }
export type QcCheckName = "standard" | "mp3_duration" | "phase" | "silence" | "channel_loss";
export interface QcReport {
  info: { bitrateKbps: number; sampleRate: number; channels: number; durationSec: number } | null;
  checks: Record<QcCheckName, QcCheck>;
}

const MAX_ISSUES = 20; // file hỏng nặng có thể sinh hàng trăm đoạn: chỉ liệt kê các đoạn đầu

const check = (status: QcStatus, message: string, issues: QcIssue[] = []): QcCheck => ({ status, message, issues });
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const issue = (start: number, end: number, type: string): QcIssue => ({ type, start_sec: round3(start), end_sec: round3(end) });

/** m:ss.mmm hoặc h:mm:ss.mmm */
export function hms(sec: number): string {
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${h ? `${h}:${p(m)}` : m}:${p(s)}.${p(ms % 1000, 3)}`;
}

// ---- Cấu trúc khung MP3 ------------------------------------------------------------------------------
const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
const CBR_RATIO = 0.99; // ≥ 99% số khung cùng bitrate -> bitrate cố định
const MIN_COVERAGE = 0.95; // khung hợp lệ phải phủ ≥ 95% dữ liệu

export interface Header { length: number; kbps: number; sampleRate: number; samples: number; padding: number; channels: number }

/** 4 byte đầu khung MPEG Layer III tại b[i], null nếu không hợp lệ. */
export function parseHeader(b: Uint8Array, i: number): Header | null {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe6) !== 0xe2) return null;
  const version = (b[i + 1] >> 3) & 3;
  const rate = b[i + 2] >> 4;
  const srIndex = (b[i + 2] >> 2) & 3;
  if (version === 1 || rate === 0 || rate === 15 || srIndex === 3) return null;
  const kbps = (version === 3 ? BITRATES_V1 : BITRATES_V2)[rate];
  const sampleRate = SAMPLE_RATES[version][srIndex];
  const samples = version === 3 ? 1152 : 576;
  const padding = (b[i + 2] >> 1) & 1;
  return { length: Math.floor(((samples / 8) * kbps * 1000) / sampleRate) + padding, kbps, sampleRate, samples, padding, channels: b[i + 3] >> 6 === 3 ? 1 : 2 };
}

export interface Reader { size: number; read(offset: number, length: number): Promise<Uint8Array> }

export interface Mp3Stats {
  frames: number;
  paddedFrames: number;
  audioBytes: number;
  byKbps: Map<number, number>;
  sampleRate: number;
  channels: number;
  samplesPerFrame: number;
  size: number;
  start: number; // vị trí khung đầu tiên
  end: number; // hết dữ liệu âm thanh (bỏ thẻ ID3v1)
  position: number; // đang đọc tới đâu (để báo tiến độ)
}

/** Duyệt file theo từng khúc, không nạp cả file vào bộ nhớ. */
class Window {
  private buf: Uint8Array = new Uint8Array(0);
  private base = 0;
  private reader: Reader;
  constructor(reader: Reader) {
    this.reader = reader;
  }
  /** Mảng con bắt đầu tại pos, dài tối thiểu `need` byte (trừ khi hết file). */
  async at(pos: number, need: number): Promise<Uint8Array> {
    const have = this.base + this.buf.length;
    if (pos < this.base || (pos + need > have && have < this.reader.size)) {
      this.buf = await this.reader.read(pos, Math.max(need, 4 * 1024 * 1024));
      this.base = pos;
    }
    return this.buf.subarray(pos - this.base);
  }
}

const LOOKAHEAD = 8192; // đủ chứa một khung dài nhất và đầu khung kế tiếp

/** Khung hợp lệ gần nhất từ `pos`: khung kế tiếp nó cũng phải hợp lệ. -1 nếu không còn. */
async function nextFrame(w: Window, pos: number, end: number, sampleRate: number | null): Promise<number> {
  while (pos < end) {
    const b = await w.at(pos, LOOKAHEAD);
    const limit = Math.min(b.length, end - pos);
    const i = b.indexOf(0xff);
    if (i < 0 || i >= limit) {
      pos += limit;
      continue;
    }
    if (i > 0) {
      pos += i;
      continue;
    }
    const a = parseHeader(b, 0);
    if (a && (sampleRate === null || a.sampleRate === sampleRate)) {
      if (pos + a.length === end) return pos;
      const next = parseHeader(b.subarray(0, Math.min(b.length, end - pos)), a.length);
      if (next && next.sampleRate === a.sampleRate) return pos;
    }
    pos += 1;
  }
  return -1;
}

export function newStats(): Mp3Stats {
  return { frames: 0, paddedFrames: 0, audioBytes: 0, byKbps: new Map(), sampleRate: 0, channels: 0, samplesPerFrame: 0, size: 0, start: 0, end: 0, position: 0 };
}

/** Lần lượt trả từng khung âm thanh (bỏ thẻ ID3, khung Xing/Info, dữ liệu lạ), đồng thời ghi số liệu vào `stats`. */
export async function* mp3Frames(reader: Reader, stats: Mp3Stats): AsyncGenerator<Uint8Array> {
  const w = new Window(reader);
  const size = (stats.size = reader.size);
  let start = 0;
  for (;;) {
    const b = await w.at(start, 10);
    if (!(b.length >= 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33)) break;
    start += 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]);
  }
  let end = size;
  if (size - start >= 128) {
    const tag = await reader.read(size - 128, 3);
    if (tag[0] === 0x54 && tag[1] === 0x41 && tag[2] === 0x47) end = size - 128;
  }
  stats.end = end;

  let pos = await nextFrame(w, start, end, null);
  if (pos < 0) return;
  stats.start = pos;
  const first = await w.at(pos, LOOKAHEAD);
  const head = parseHeader(first, 0)!;
  stats.sampleRate = head.sampleRate;
  stats.channels = head.channels;
  stats.samplesPerFrame = head.samples;
  const info = String.fromCharCode(...first.subarray(0, Math.min(head.length, 200)));
  if (info.includes("Xing") || info.includes("Info")) pos += head.length; // khung chỉ chứa thông tin

  const known = new Map<number, Header>(); // theo 2 byte đầu khung
  while (pos + 4 <= end) {
    const b = await w.at(pos, LOOKAHEAD);
    const key = b[0] === 0xff ? (b[1] << 8) | b[2] : -1;
    let h = known.get(key);
    if (!h) {
      const found = await nextFrame(w, pos, end, stats.sampleRate);
      if (found < 0) break;
      if (found !== pos) {
        pos = found;
        continue;
      }
      h = parseHeader(await w.at(pos, LOOKAHEAD), 0)!;
      known.set(key, h);
    }
    if (pos + h.length > end) break; // khung cuối bị cắt cụt
    const frame = (await w.at(pos, h.length)).subarray(0, h.length);
    stats.frames++;
    stats.paddedFrames += h.padding;
    stats.audioBytes += h.length;
    stats.byKbps.set(h.kbps, (stats.byKbps.get(h.kbps) ?? 0) + 1);
    pos += h.length;
    stats.position = pos;
    yield frame;
  }
}

function duration(stats: Mp3Stats) {
  const [nominal, count] = [...stats.byKbps].sort((a, b) => b[1] - a[1])[0];
  const real = (stats.frames * stats.samplesPerFrame) / stats.sampleRate;
  const isCbr = count >= CBR_RATIO * stats.frames;
  return {
    real,
    estimated: ((stats.size - stats.start) * 8) / (nominal * 1000),
    isCbr,
    bitrate: isCbr ? nominal : Math.round((stats.audioBytes * 8) / real / 1000),
  };
}

// ---- Nghịch pha (coherence + góc pha trên phổ chéo) ----------------------------------------------------
const NFFT = 2048;
const HOP = 1024;
const FRAME_SEC = 0.4;
const MAX_FFT_BLOCKS = 8;
const PHASE_GATE_RMS = 10 ** (-55 / 20); // kênh nhỏ hơn mức này: không kết luận
// [cancel_db, anti, coherence, bandwidth]
const SEVERE = [-14, 0.8, 0.85, 0.85];
const PARTIAL = [-6, 0.45, 0.6, 0.45];
const MONO_BASS_OF_TOTAL = 0.01;
const MONO_BASS_OF_LOW = 0.5;
const GAP_FRAMES = 2;
const ABSORB_SEC = 3.0;

type Cls = "" | "severe" | "partial";

const HANN = Float32Array.from({ length: NFFT }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (NFFT - 1)));
const COS = Float64Array.from({ length: NFFT / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / NFFT));
const SIN = Float64Array.from({ length: NFFT / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / NFFT));

/** FFT cơ số 2 tại chỗ, NFFT điểm phức. */
function fft(re: Float64Array, im: Float64Array) {
  for (let i = 1, j = 0; i < NFFT; i++) {
    let bit = NFFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= NFFT; len <<= 1) {
    const half = len >> 1;
    const step = NFFT / len;
    for (let i = 0; i < NFFT; i += len) {
      for (let k = 0; k < half; k++) {
        const wr = COS[k * step];
        const wi = SIN[k * step];
        const a = i + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

export interface PhaseFrame { cls: Cls; cancelDb: number; coherence: number }

export class PhaseAnalyzer {
  frames: PhaseFrame[] = [];
  readonly frameSec: number;
  private blocks: number;
  private step: number;
  private need: number;
  private picked: number[];
  private bandFrom: number;
  private bandTo: number;
  private lowTo: number;
  private l: Float32Array;
  private r: Float32Array;
  private len = 0;
  private re = new Float64Array(NFFT);
  private im = new Float64Array(NFFT);

  constructor(sampleRate: number) {
    this.blocks = Math.max(1, Math.round((FRAME_SEC * sampleRate) / HOP));
    this.step = this.blocks * HOP;
    this.frameSec = this.step / sampleRate;
    this.need = this.step + NFFT - HOP;
    const n = Math.min(this.blocks, MAX_FFT_BLOCKS);
    this.picked = Array.from({ length: n }, (_, k) => Math.floor((k * this.blocks) / n));
    const hz = sampleRate / NFFT;
    this.bandFrom = Math.ceil(50 / hz);
    this.bandTo = Math.floor(Math.min(12000, sampleRate * 0.45) / hz);
    this.lowTo = Math.floor(400 / hz);
    this.l = new Float32Array(this.need + 8192);
    this.r = new Float32Array(this.need + 8192);
  }

  feed(left: Float32Array, right: Float32Array) {
    let at = 0;
    while (at < left.length) {
      const n = Math.min(left.length - at, this.l.length - this.len);
      this.l.set(left.subarray(at, at + n), this.len);
      this.r.set(right.subarray(at, at + n), this.len);
      this.len += n;
      at += n;
      while (this.len >= this.need) {
        this.frames.push(this.classify());
        this.l.copyWithin(0, this.step, this.len);
        this.r.copyWithin(0, this.step, this.len);
        this.len -= this.step;
      }
    }
  }

  private classify(): PhaseFrame {
    const blank: PhaseFrame = { cls: "", cancelDb: 0, coherence: 0 };
    let el = 0;
    let er = 0;
    for (let b = 0; b < this.blocks; b++) {
      for (let i = b * HOP, end = i + NFFT; i < end; i++) {
        el += this.l[i] * this.l[i];
        er += this.r[i] * this.r[i];
      }
    }
    const count = this.blocks * NFFT;
    if (Math.min(Math.sqrt(el / count), Math.sqrt(er / count)) < PHASE_GATE_RMS) return blank;

    const bins = this.bandTo + 1;
    const sxx = new Float64Array(bins);
    const syy = new Float64Array(bins);
    const xyRe = new Float64Array(bins);
    const xyIm = new Float64Array(bins);
    const { re, im } = this;
    for (const block of this.picked) {
      // một FFT phức cho cả 2 kênh: phần thực = trái, phần ảo = phải
      for (let i = 0; i < NFFT; i++) {
        re[i] = this.l[block * HOP + i] * HANN[i];
        im[i] = this.r[block * HOP + i] * HANN[i];
      }
      fft(re, im);
      for (let k = this.bandFrom; k < bins; k++) {
        const j = NFFT - k;
        const lr = (re[k] + re[j]) / 2;
        const li = (im[k] - im[j]) / 2;
        const rr = (im[k] + im[j]) / 2;
        const ri = (re[j] - re[k]) / 2;
        sxx[k] += lr * lr + li * li;
        syy[k] += rr * rr + ri * ri;
        xyRe[k] += lr * rr + li * ri;
        xyIm[k] += li * rr - lr * ri;
      }
    }

    let total = 0, sumL = 0, sumR = 0, coherence = 0, anti = 0, bandwidth = 0, mid = 0, monoBass = 0, lowTotal = 0;
    for (let k = this.bandFrom; k < bins; k++) {
      const mag = Math.hypot(xyRe[k], xyIm[k]);
      const pp = sxx[k] * syy[k];
      const coh = pp > 1e-20 ? Math.min(1, Math.max(0, (mag * mag) / pp)) : 0;
      const cos = mag > 1e-20 ? xyRe[k] / mag : 0;
      const w = sxx[k] + syy[k];
      total += w;
      sumL += sxx[k];
      sumR += syy[k];
      coherence += w * coh;
      anti += w * coh * Math.max(0, -cos);
      if (coh > 0.5 && cos < -0.5) bandwidth += w;
      mid += w + 2 * xyRe[k];
      if (k <= this.lowTo) {
        monoBass += w * coh * Math.max(0, cos);
        lowTotal += w;
      }
    }
    if (total <= 0) return blank;
    coherence /= total;
    anti /= total;
    bandwidth /= total;
    const cancelDb = 10 * Math.log10(Math.max(mid / 4, 1e-20) / Math.max(sumL, sumR));
    const meets = ([c, a, h, bw]: number[]) => cancelDb <= c && anti >= a && coherence >= h && bandwidth >= bw;
    let cls: Cls = meets(SEVERE) ? "severe" : meets(PARTIAL) ? "partial" : "";
    // trầm chung 2 kênh = mix nhạc làm rộng stereo, không phải lỗi
    if (cls && monoBass >= MONO_BASS_OF_TOTAL * total && monoBass >= MONO_BASS_OF_LOW * lowTotal) cls = "";
    return { cls, cancelDb, coherence };
  }
}

/** Các đoạn [đầu, cuối) thuộc `wanted`, cho phép hở ≤ GAP_FRAMES khung trống. */
function phaseRuns(classes: Cls[], wanted: Cls[]): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  let end = 0;
  classes.forEach((c, i) => {
    if (wanted.includes(c)) {
      if (start < 0) start = i;
      end = i + 1;
    } else if (start >= 0 && (c !== "" || i - end >= GAP_FRAMES)) {
      runs.push([start, end]);
      start = -1;
    }
  });
  if (start >= 0) runs.push([start, end]);
  return runs;
}

/** Phần "severe" trong vùng lỗi [start, end), nhập các khúc nhẹ ngắn kề nó. */
function severeSpans(classes: Cls[], start: number, end: number, minFrames: number, absorb: number): [number, number][] {
  let spans: [number, number][] = [];
  let lastLen = 0;
  for (const [x, y] of phaseRuns(classes.slice(start, end), ["severe"])) {
    const a = x + start;
    const b = y + start;
    if (spans.length && a - spans[spans.length - 1][1] <= Math.min(absorb, lastLen, b - a)) spans[spans.length - 1][1] = b;
    else spans.push([a, b]);
    lastLen = b - a;
  }
  spans = spans.filter(([a, b]) => b - a >= minFrames);
  if (spans.length) {
    const first = spans[0];
    const last = spans[spans.length - 1];
    if (first[0] - start <= Math.min(absorb, first[1] - first[0])) first[0] = start;
    if (end - last[1] <= Math.min(absorb, last[1] - last[0])) last[1] = end;
  }
  return spans;
}

/** Gộp khung thành đoạn không chồng nhau, mỗi đoạn 1 mức độ. */
export function mergePhaseFrames(frames: PhaseFrame[], frameSec: number, minSec: number, totalSec: number): QcIssue[] {
  const classes = frames.map((f) => f.cls);
  const minFrames = Math.max(1, Math.ceil(minSec / frameSec - 1e-9));
  const absorb = Math.floor(ABSORB_SEC / frameSec);
  const sec = (i: number) => Math.min(i * frameSec, totalSec);
  const issues: QcIssue[] = [];
  const add = (a: number, b: number, type: string) => {
    if (classes.slice(a, b).some(Boolean)) issues.push(issue(sec(a), sec(b), type));
  };
  for (const [start, end] of phaseRuns(classes, ["severe", "partial"])) {
    if (sec(end) - sec(start) < minSec) continue;
    let pos = start;
    for (const [a, b] of severeSpans(classes, start, end, minFrames, absorb)) {
      add(pos, a, "partial");
      add(a, b, "severe");
      pos = b;
    }
    add(pos, end, "partial");
  }
  return issues;
}

// ---- Khoảng trắng và mất kênh: mức năng lượng từng cửa sổ 50 ms ------------------------------------------
const WINDOW_SEC = 0.05;
const CLICK_MAX_SEC = 0.1;
const CLICK_SIDE_SEC = 1.0;
const SILENT_DBFS = -65;
const DEAD_DBFS = -60;
const ALIVE_DBFS = -45;
const dbPower = (db: number) => 10 ** (db / 10);

export class LevelAnalyzer {
  private win: number;
  private winSec: number;
  private sums: number[];
  private filled = 0;
  power: number[][];

  constructor(sampleRate: number, channels: number) {
    this.win = Math.max(1, Math.floor(sampleRate * WINDOW_SEC));
    this.winSec = this.win / sampleRate;
    this.sums = Array<number>(channels).fill(0);
    this.power = Array.from({ length: channels }, () => [] as number[]);
  }

  feed(channels: Float32Array[]) {
    const n = channels[0].length;
    for (let at = 0; at < n; ) {
      const take = Math.min(n - at, this.win - this.filled);
      for (let c = 0; c < this.sums.length; c++) {
        const x = channels[c];
        let s = 0;
        for (let i = at; i < at + take; i++) s += x[i] * x[i];
        this.sums[c] += s;
      }
      this.filled += take;
      at += take;
      if (this.filled === this.win) {
        for (let c = 0; c < this.sums.length; c++) {
          this.power[c].push(this.sums[c] / this.win);
          this.sums[c] = 0;
        }
        this.filled = 0;
      }
    }
  }

  private sec(i: number, totalSec: number) {
    return i >= this.power[0].length ? totalSec : i * this.winSec;
  }

  /** Các đoạn [đầu, cuối) cửa sổ im liên tục, bỏ qua tiếng tách ngắn. */
  private quietRuns(quiet: (i: number) => boolean): [number, number][] {
    const maxClick = Math.round(CLICK_MAX_SEC / this.winSec);
    const minSide = CLICK_SIDE_SEC / this.winSec;
    const runs: [number, number][] = [];
    let prevLen = 0;
    const n = this.power[0].length;
    for (let a = 0; a < n; a++) {
      if (!quiet(a)) continue;
      let b = a + 1;
      while (b < n && quiet(b)) b++;
      const last = runs[runs.length - 1];
      if (last && a - last[1] <= maxClick && prevLen >= minSide && b - a >= minSide) last[1] = b;
      else runs.push([a, b]);
      prevLen = b - a;
      a = b;
    }
    return runs;
  }

  silence(thresholdDb: number, minSec: number, totalSec: number): QcIssue[] {
    const count = this.power.length;
    const mean = this.power[0].map((_, i) => this.power.reduce((s, p) => s + p[i], 0) / count);
    const limit = dbPower(thresholdDb);
    const issues: QcIssue[] = [];
    for (const [a, b] of this.quietRuns((i) => mean[i] < limit)) {
      const s = this.sec(a, totalSec);
      const e = this.sec(b, totalSec);
      if (e - s <= minSec) continue;
      const sorted = mean.slice(a, b).sort((x, y) => x - y);
      const median = (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
      const level = Math.max(-120, 10 * Math.log10(Math.max(median, 1e-12)));
      issues.push(issue(s, e, level < SILENT_DBFS ? "silent" : "background"));
    }
    return issues;
  }

  channelLoss(minSec: number, totalSec: number): QcIssue[] {
    const issues: QcIssue[] = [];
    (["left", "right"] as const).forEach((name, ch) => {
      const own = this.power[ch];
      const other = this.power[1 - ch];
      for (const [a, b] of this.quietRuns((i) => own[i] < dbPower(DEAD_DBFS))) {
        let first = -1;
        let last = -1;
        let on = 0; // số cửa sổ kênh kia thực sự có tiếng
        for (let i = a; i < b; i++) {
          if (other[i] <= dbPower(ALIVE_DBFS)) continue;
          if (first < 0) first = i;
          last = i;
          on++;
        }
        if (on * this.winSec > minSec) issues.push(issue(this.sec(first, totalSec), this.sec(last + 1, totalSec), name));
      }
    });
    return issues.sort((x, y) => x.start_sec - y.start_sec);
  }
}

// ---- Ghép kết quả ------------------------------------------------------------------------------------
const ISSUE_TEXT: Record<string, string> = {
  severe: "nghịch pha hoàn toàn", partial: "nghịch pha không hoàn toàn",
  silent: "im lặng", background: "chỉ còn tiếng nền nhỏ",
  left: "mất kênh L", right: "mất kênh R",
};

function fromIssues(issues: QcIssue[], ok: string): QcCheck {
  if (!issues.length) return check("PASS", ok);
  const listed = issues.slice(0, MAX_ISSUES);
  const more = issues.length - listed.length;
  return check("FAIL", listed.map((i) => `${ISSUE_TEXT[i.type]} ${hms(i.start_sec)}-${hms(i.end_sec)}`).join("; ") + (more ? `; còn ${more} đoạn nữa` : ""), listed);
}

function standardCheck(bitrate: number, sampleRate: number, channels: number): QcCheck {
  const mismatches = QC_CONFIG.accepted.map((s) => {
    const out: string[] = [];
    if (Math.abs(bitrate - s.bitrate) > Math.max(4, Math.floor(s.bitrate * 0.05))) out.push(`bitrate ${bitrate}, cần ${s.bitrate} kbps`);
    if (sampleRate !== s.sampleRate) out.push(`sample rate ${sampleRate}, cần ${s.sampleRate} Hz`);
    if (channels !== s.channels) out.push(`số kênh ${channels}, cần ${s.channels}`);
    return out;
  });
  const best = mismatches.reduce((a, b) => (b.length < a.length ? b : a));
  return best.length ? check("FAIL", `Sai chuẩn: ${best.join("; ")}`) : check("PASS", "Đúng chuẩn");
}

const errorCheck = (reason: string) => check("ERROR", `KHÔNG QUÉT ĐƯỢC: ${reason}`);

/** File không đọc được gì: mọi mục là ERROR, không bao giờ là PASS. */
export function errorReport(reason: string): QcReport {
  return {
    info: null,
    checks: { standard: errorCheck(reason), mp3_duration: errorCheck(reason), phase: errorCheck(reason), silence: errorCheck(reason), channel_loss: errorCheck(reason) },
  };
}

export interface Decoded { samples: number; phase: PhaseAnalyzer | null; level: LevelAnalyzer }

/** Ghép số liệu khung MP3 và kết quả giải mã. `decoded` là chuỗi = lý do không giải mã được. */
export function buildReport(stats: Mp3Stats, decoded: Decoded | string): QcReport {
  if (!stats.frames) return errorReport("không đọc được cấu trúc khung MP3");
  const d = duration(stats);
  const covered = stats.audioBytes >= MIN_COVERAGE * (stats.end - stats.start);
  let durationSec = d.real;

  let phase: QcCheck, silence: QcCheck, channelLoss: QcCheck;
  // giải mã thiếu quá 5% số mẫu thì coi như chưa quét trọn file
  const short = typeof decoded !== "string" && decoded.samples < MIN_COVERAGE * stats.frames * stats.samplesPerFrame;
  if (typeof decoded === "string" || short) {
    const reason = typeof decoded === "string" ? decoded : "giải mã không trọn vẹn file";
    phase = errorCheck(reason);
    silence = errorCheck(reason);
    channelLoss = errorCheck(reason);
  } else {
    const total = (durationSec = decoded.samples / stats.sampleRate);
    phase = decoded.phase
      ? fromIssues(mergePhaseFrames(decoded.phase.frames, decoded.phase.frameSec, QC_CONFIG.phaseMinSec, total), "Không nghịch pha")
      : check("SKIP", "File mono");
    silence = fromIssues(decoded.level.silence(QC_CONFIG.silenceDbfs, QC_CONFIG.silenceMinSec, total), "Không có khoảng trắng");
    channelLoss = stats.channels >= 2 ? fromIssues(decoded.level.channelLoss(QC_CONFIG.channelLossMinSec, total), "Đủ 2 kênh") : check("SKIP", "File mono");
  }

  let mp3: QcCheck;
  const diff = d.real - d.estimated;
  if (!covered) mp3 = errorCheck("khung MP3 hợp lệ không phủ đủ file, file có thể bị hỏng");
  else if (!d.isCbr) mp3 = check("SKIP", "MP3 bitrate thay đổi (VBR), không áp dụng");
  else if (Math.abs(diff) <= QC_CONFIG.maxDurationDiffSec) mp3 = check("PASS", "Thời lượng khớp");
  else {
    const cause = diff > 0 && stats.paddedFrames === 0 ? "thiếu frame padding" : "dung lượng không khớp bitrate khai báo";
    mp3 = check("WARN", `Thời lượng thật ${hms(d.real)}, ước tính theo dung lượng ${hms(d.estimated)}, lệch ${Math.abs(diff).toFixed(2)}s (${cause})`);
  }

  return {
    info: { bitrateKbps: d.bitrate, sampleRate: stats.sampleRate, channels: stats.channels, durationSec: round3(durationSec) },
    checks: { standard: standardCheck(d.bitrate, stats.sampleRate, stats.channels), mp3_duration: mp3, phase, silence, channel_loss: channelLoss },
  };
}
