// Khóa ghi tạm trên bản chính trong lúc máy dự phòng đưa dữ liệu về (bảng sync_lock).
// Chưa đặt SYNC_KEY thì không có ai khóa được nên không tốn câu truy vấn nào.
import type { Env } from "../env";

export const LOCK_MS = 5 * 60_000; // mỗi lượt gửi dữ liệu gia hạn thêm

const now = () => new Date().toISOString();
const until = () => new Date(Date.now() + LOCK_MS).toISOString();

export async function writeLocked(env: Pick<Env, "DB" | "SYNC_KEY">): Promise<boolean> {
  if (!env.SYNC_KEY) return false;
  return !!(await env.DB.prepare("SELECT 1 FROM sync_lock WHERE id = 1 AND expires_at > ?").bind(now()).first());
}

/** Lấy khóa. Máy đang giữ lấy lại được ngay; máy khác phải chờ khóa hết hạn. */
export async function acquireLock(db: D1Database, holder: string): Promise<boolean> {
  const r = await db
    .prepare(
      `INSERT INTO sync_lock (id, holder, expires_at) VALUES (1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET holder = ?1, expires_at = ?2 WHERE sync_lock.holder = ?1 OR sync_lock.expires_at <= ?3`,
    )
    .bind(holder, until(), now())
    .run();
  return (r.meta.changes ?? 0) > 0;
}

/** Gia hạn khóa đang giữ; false = đã mất khóa (hết hạn hoặc máy khác lấy), phải dừng lại. */
export async function renewLock(db: D1Database, holder: string): Promise<boolean> {
  const r = await db.prepare("UPDATE sync_lock SET expires_at = ? WHERE id = 1 AND holder = ? AND expires_at > ?").bind(until(), holder, now()).run();
  return (r.meta.changes ?? 0) > 0;
}

export async function releaseLock(db: D1Database, holder: string): Promise<void> {
  await db.prepare("DELETE FROM sync_lock WHERE id = 1 AND holder = ?").bind(holder).run();
}
