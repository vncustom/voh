// MD5 tính dần theo từng khúc (RFC 1321). WebCrypto không có MD5 và file tape tới 500 MB
// nên không nạp cả file vào bộ nhớ được.

const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));

function block(h: Int32Array, view: DataView, at: number, m: Int32Array) {
  for (let i = 0; i < 16; i++) m[i] = view.getInt32(at + i * 4, true);
  let a = h[0], b = h[1], c = h[2], d = h[3];
  for (let i = 0; i < 64; i++) {
    const round = i >> 4;
    let f: number, g: number;
    if (round === 0) { f = (b & c) | (~b & d); g = i; }
    else if (round === 1) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
    else if (round === 2) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
    else { f = c ^ (b | ~d); g = (7 * i) & 15; }
    const x = (a + f + K[i] + m[g]) | 0;
    const s = S[round * 4 + (i & 3)];
    a = d;
    d = c;
    c = b;
    b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
  }
  h[0] += a;
  h[1] += b;
  h[2] += c;
  h[3] += d;
}

export class Md5 {
  private h = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476);
  private m = new Int32Array(16);
  private tail = new Uint8Array(64);
  private tailView = new DataView(this.tail.buffer);
  private used = 0;
  private bytes = 0;

  update(data: Uint8Array): this {
    let at = 0;
    this.bytes += data.length;
    if (this.used) {
      at = Math.min(64 - this.used, data.length);
      this.tail.set(data.subarray(0, at), this.used);
      this.used += at;
      if (this.used < 64) return this;
      block(this.h, this.tailView, 0, this.m);
      this.used = 0;
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (; at + 64 <= data.length; at += 64) block(this.h, view, at, this.m);
    this.tail.set(data.subarray(at), 0);
    this.used = data.length - at;
    return this;
  }

  /** Kết thúc và trả về 32 ký tự hex. Sau đó không update tiếp được. */
  hex(): string {
    const bits = this.bytes * 8;
    const pad = new Uint8Array((this.used < 56 ? 56 : 120) - this.used + 8);
    pad[0] = 0x80;
    const view = new DataView(pad.buffer);
    view.setUint32(pad.length - 8, bits >>> 0, true);
    view.setUint32(pad.length - 4, Math.floor(bits / 2 ** 32), true);
    this.update(pad);
    const out = new DataView(new ArrayBuffer(16));
    this.h.forEach((v, i) => out.setInt32(i * 4, v, true));
    return [...new Uint8Array(out.buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
}

export async function md5OfStream(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<string> {
  const md5 = new Md5();
  const reader = stream.getReader();
  try {
    for (;;) {
      if (signal?.aborted) throw new DOMException("Đã hủy", "AbortError");
      const { done, value } = await reader.read();
      if (done) return md5.hex();
      md5.update(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
