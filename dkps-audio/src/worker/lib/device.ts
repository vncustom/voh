// Xác thực máy đối tác bằng chữ ký: mỗi máy giữ khóa bí mật ECDSA P-256, máy chủ chỉ lưu khóa công khai.
// Phía app: partner/dkps_partner.py (đổi cách ký ở đây thì phải đổi cả bên đó).

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

const fromB64url = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

async function importKey(publicKey: string): Promise<CryptoKey> {
  const raw = new Uint8Array(65);
  raw[0] = 4; // điểm không nén
  raw.set(fromB64url(publicKey), 1);
  return crypto.subtle.importKey("raw", raw, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}

/** "Mã máy" do app đối tác sinh ra: DKPS1-<86 ký tự>. Trả về null nếu sai hoặc thiếu ký tự. */
export async function parseMachineCode(code: string): Promise<{ id: string; publicKey: string } | null> {
  const m = /^DKPS1-([A-Za-z0-9_-]{86})$/.exec(code.replace(/\s/g, ""));
  if (!m) return null;
  try {
    await importKey(m[1]); // từ chối điểm không nằm trên đường cong (mã bị sửa, gõ sai)
    const id = hex(await crypto.subtle.digest("SHA-256", fromB64url(m[1]))).slice(0, 16);
    return { id, publicKey: m[1] };
  } catch {
    return null;
  }
}

export async function verifyRequest(
  publicKey: string,
  req: { method: string; target: string; timestamp: string; body: ArrayBuffer },
  signature: string,
): Promise<boolean> {
  const message = ["DKPS1", req.method, req.target, req.timestamp, hex(await crypto.subtle.digest("SHA-256", req.body))].join("\n");
  try {
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      await importKey(publicKey),
      fromB64url(signature),
      new TextEncoder().encode(message),
    );
  } catch {
    return false;
  }
}
