// Mật khẩu: PBKDF2-SHA256 10.000 vòng (vừa giới hạn 10 ms CPU của gói Workers Free) + "pepper".
// Pepper là secret PASSWORD_PEPPER, không nằm trong D1: lộ database mà không lộ secret thì không dò được mật khẩu.
// Định dạng: pbkdf2$<vòng>$<salt b64>$<hash b64>   (không pepper, do scripts/set-password.mjs sinh)
//            pbkdf2p$<vòng>$<salt b64>$<hash b64>  (có pepper). Đăng nhập đúng sẽ tự nâng hash cũ lên dạng hiện hành.

const ITERATIONS = 10_000;
const MAX_ITERATIONS = 100_000; // hash cũ; Workers không cho quá 100k
const enc = new TextEncoder();

export function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64url = (bytes: Uint8Array) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => unb64(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

async function applyPepper(password: string, pepper: string): Promise<string> {
  return b64(new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(pepper, "sign"), enc.encode(password))));
}

export async function hashPassword(password: string, pepper = ""): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(pepper ? await applyPepper(password, pepper) : password, salt, ITERATIONS);
  return `${pepper ? "pbkdf2p" : "pbkdf2"}$${ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password: string, stored: string, pepper = ""): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || (parts[0] !== "pbkdf2" && parts[0] !== "pbkdf2p")) return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > MAX_ITERATIONS) return false;
  const peppered = parts[0] === "pbkdf2p";
  if (peppered && !pepper) return false;
  const hash = await derive(peppered ? await applyPepper(password, pepper) : password, unb64(parts[2]), iterations);
  return timingSafeEqualBytes(hash, unb64(parts[3]));
}

/** Hash còn ở số vòng cũ, hoặc chưa có pepper trong khi đã cấu hình pepper. */
export function needsRehash(stored: string, pepper = ""): boolean {
  const [scheme, iterations] = stored.split("$");
  return Number(iterations) !== ITERATIONS || (!!pepper && scheme !== "pbkdf2p");
}

/** Tốn thời gian tương đương một lần kiểm tra mật khẩu thật (dùng khi user không tồn tại). */
export async function dummyVerify(password: string): Promise<void> {
  await derive(password, new Uint8Array(16), ITERATIONS);
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return crypto.subtle.timingSafeEqual(a, b);
}

/** So sánh chuỗi không phụ thuộc độ dài (băm SHA-256 trước). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

// ---- Phiên đăng nhập: cookie "<payload b64url>.<HMAC-SHA256 b64url>" -------------------------

export interface SessionPayload {
  u: string; // username
  v: number; // users.session_ver
  exp: number; // epoch giây
}

async function hmacKey(secret: string, usage: "sign" | "verify") {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function signSession(secret: string, p: SessionPayload): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(p)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

export async function verifySession(secret: string, token: string): Promise<SessionPayload | null> {
  if (!secret) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), unb64url(sig), enc.encode(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(unb64url(body))) as SessionPayload;
    if (typeof p.u !== "string" || typeof p.v !== "number" || typeof p.exp !== "number") return null;
    if (p.exp < Date.now() / 1000) return null;
    return p;
  } catch {
    return null;
  }
}
