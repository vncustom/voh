// Trả dữ liệu làm lúc dự phòng về Cloudflare (API /api/sync/v1/return, src/worker/routes/sync-return.ts).
//   1. khóa ghi trên cloud        2. so thử mọi phiếu, chưa ghi gì
//   3. còn xung đột: mở khóa, để người trực chọn rồi bấm lại
//   4. không còn: ghi lên cloud, mở khóa, về chế độ chờ và tải lại toàn bộ từ cloud
// Gửi dở rồi đứt mạng thì bấm lại được: máy đài nhớ bản đã gửi của từng phiếu (return_sent), cloud đang giữ đúng bản
// đó thì không tính là xung đột, kể cả khi tại đài đã sửa tiếp.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { ModeControl } from "./mode";
import { columnsOf, ensureState, getState, setState } from "./tables";
import { SYNC_TABLES } from "../src/worker/lib/sync-tables";

type Row = Record<string, SQLInputValue>;
interface Bundle {
  form: Row | null;
  files: Row[];
  reviews: Row[];
  reruns: Row[];
}
export interface Choice {
  seq: number;
  take: "local" | "cloud";
  seen: string;
}
interface Brief {
  title: string;
  status: string;
  updatedBy: string;
  updatedAt: string;
}
export interface Conflict {
  seq: number;
  id: string;
  reason: string;
  canTakeLocal: boolean;
  local: Brief;
  cloud: Brief | null;
  seen: string;
}
export type ReturnResult =
  | { done: false; conflicts: Conflict[] }
  | { done: true; forms: number; kept: string[]; overlaps: { id: string; others: string[] }[]; report: string; pulled: boolean };

/** Lỗi hiện thẳng lên giao diện. */
export class ReturnError extends Error {}

interface Answer {
  state: "ok" | "applied" | "kept_cloud" | "conflict" | "error";
  canTakeLocal?: boolean;
  cloud?: Row | null;
  seen?: string;
  message?: string;
  retry?: boolean;
  overlaps?: { id: string }[];
  replaced?: Bundle;
}

const AUDIT_CHUNK = 200;
const PROGRAM_CHUNK = 10; // cloud tốn vài câu SQL cho mỗi chương trình, gói Free giới hạn 50 câu một lần gọi
const DERIVED = ["peaks", "qc_status", "qc_json"]; // không cần nhớ trong return_sent, vừa nặng vừa không đem so

function rows(db: DatabaseSync, table: string, from = table): Row[] {
  const cols = columnsOf(db, table).filter((c) => !c.generated).map((c) => c.name);
  return (db.prepare(`SELECT * FROM ${from}`).all() as Row[]).map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
}

const keyOf = (table: string, row: Row) => JSON.stringify(SYNC_TABLES[table].map((k) => row[k]));

/** Mỗi phiếu kèm file, kết quả duyệt, lịch phát lại của nó; prefix "base_" = bản chụp lúc chuyển sang Dự phòng. */
function bundles(db: DatabaseSync, prefix: "" | "base_"): Map<number, Bundle> {
  const map = new Map<number, Bundle>();
  const of = (seq: number) => {
    let b = map.get(seq);
    if (!b) map.set(seq, (b = { form: null, files: [], reviews: [], reruns: [] }));
    return b;
  };
  const sorted = (table: string) => rows(db, table, prefix + table).sort((a, b) => keyOf(table, a).localeCompare(keyOf(table, b)));
  for (const r of sorted("asset_forms")) of(Number(r.seq)).form = r;
  for (const r of sorted("asset_files")) of(Number(r.asset_seq)).files.push(r);
  for (const r of sorted("reviews")) of(Number(r.asset_seq)).reviews.push(r);
  for (const r of sorted("reruns")) of(Number(r.asset_seq)).reruns.push(r);
  return map;
}

/** Những gì đã đổi tại đài so với lúc chuyển sang Dự phòng. */
function collect(db: DatabaseSync) {
  const base = bundles(db, "base_");
  const empty: Bundle = { form: null, files: [], reviews: [], reruns: [] };
  // phiếu đã gửi dở lần trước vẫn phải gửi lại, kể cả khi tại đài đã sửa ngược về như lúc đầu
  const sent = new Set(db.prepare("SELECT seq FROM return_sent").all().map((r) => Number(r.seq)));
  const forms = [...bundles(db, "")]
    .map(([seq, local]) => ({ seq, local, base: base.get(seq) ?? empty }))
    .filter((f) => f.local.form && (sent.has(f.seq) || JSON.stringify(f.local) !== JSON.stringify(f.base)))
    .sort((a, b) => a.seq - b.seq);

  const added = (table: string) => {
    const old = new Set(rows(db, table, `base_${table}`).map((r) => keyOf(table, r)));
    return rows(db, table).filter((r) => !old.has(keyOf(table, r)));
  };
  const audit = db
    .prepare("SELECT * FROM audit_log WHERE id IN (SELECT json_extract(k, '$[0]') FROM backup_changes WHERE tbl = 'audit_log') ORDER BY id")
    .all() as Row[];
  return { forms, programs: added("programs"), links: added("program_channels"), audit: audit.map((r) => ({ ...r })) };
}

const brief = (r: Row | null | undefined): Brief => ({
  title: String(r?.title ?? ""),
  status: String(r?.status ?? ""),
  updatedBy: String(r?.updated_by ?? ""),
  updatedAt: String(r?.updated_at ?? ""),
});

function conflictOf(seq: number, local: Bundle, a: Answer): Conflict {
  const canTakeLocal = a.state !== "error" && a.canTakeLocal !== false;
  const reason =
    a.state === "error"
      ? `Cloudflare không ghi được: ${a.message}`
      : canTakeLocal
        ? "Phiếu bị sửa ở cả hai nơi"
        : "Số này trên Cloudflare đã dùng cho dữ liệu khác, chỉ giữ được bản Cloudflare";
  return { seq, id: `A${seq}`, reason, canTakeLocal, local: brief(local.form), cloud: a.cloud ? brief(a.cloud) : null, seen: a.seen ?? "" };
}

export interface ReturnOptions {
  db: DatabaseSync;
  url: string;
  key: string; // SYNC_KEY
  mode: ModeControl;
  pull: () => Promise<unknown>;
  reportDir: string; // nơi lưu các bản tại đài bị bỏ (chọn giữ bản Cloudflare)
  fetch?: typeof fetch;
}

export function createReturn(o: ReturnOptions) {
  const { db } = o;
  ensureState(db);
  const doFetch = o.fetch ?? fetch;
  let holder = getState(db, "lock_holder");
  if (!holder) setState(db, "lock_holder", (holder = randomUUID()));

  async function post<T>(path: string, body: object): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(`${o.url}/api/sync/v1/return${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${o.key}`, "Content-Type": "application/json", "X-Lock-Holder": holder! },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new ReturnError("Không gọi được Cloudflare. Dữ liệu tại đài vẫn còn nguyên, thử lại sau.");
    }
    if (res.status === 423) throw new ReturnError("Cloudflare đang bị khóa bởi một phiên trả dữ liệu khác, thử lại sau 5 phút");
    if (res.status === 404) throw new ReturnError("Cloudflare chưa có chức năng nhận dữ liệu (chưa triển khai bản mới)");
    if (!res.ok) throw new ReturnError(`Cloudflare trả lỗi ${res.status}. Dữ liệu tại đài vẫn còn nguyên.`);
    return (await res.json()) as T;
  }

  function saveReport(path: string, content: object): string {
    mkdirSync(o.reportDir, { recursive: true });
    writeFileSync(path, JSON.stringify(content, null, 2));
    return path;
  }

  const sentOf = (seq: number): Bundle[] =>
    db.prepare("SELECT bundle FROM return_sent WHERE seq = ? ORDER BY rowid").all(seq).map((r) => JSON.parse(String(r.bundle)) as Bundle);

  function remember(seq: number, b: Bundle) {
    const bare = JSON.stringify(b, (key, value) => (DERIVED.includes(key) ? undefined : value));
    db.prepare("INSERT OR IGNORE INTO return_sent (seq, bundle) VALUES (?, ?)").run(seq, bare);
  }

  return async function giveBack(choices: Choice[], by: string): Promise<ReturnResult> {
    if (o.mode.current() !== "du_phong") throw new ReturnError("Không ở chế độ Dự phòng");
    // không có bản chụp thì không biết đã đổi gì: gửi bừa sẽ đè dữ liệu trên cloud
    if (getState(db, "base_at") !== getState(db, "mode_since")) {
      throw new ReturnError("Phiên dự phòng này bắt đầu bằng bản phần mềm cũ nên không tự trả về được, cần lập trình viên xử lý");
    }
    const data = collect(db);
    const chosen = new Map(choices.map((c) => [c.seq, { take: c.take, seen: c.seen }]));
    const kept: { seq: number; local: Bundle; base: Bundle }[] = [];
    const overlaps: { id: string; others: string[] }[] = [];
    const replaced: { seq: number; cloud: Bundle }[] = [];
    const reportFile = join(o.reportDir, `tra-ve-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    const writeReport = () => saveReport(reportFile, { at: new Date().toISOString(), by, kept, replaced, overlaps });
    let summary: object | undefined;

    await post("/lock", { holder });
    try {
      // số của chương trình thêm tại đài có thể khác số trên cloud (trùng tên hoặc trùng số)
      const remap = (map: Record<string, number>, r: Row): Row => (map[String(r.program_id)] ? { ...r, program_id: map[String(r.program_id)] } : r);
      const send = async (f: (typeof data.forms)[number], map: Record<string, number>, dryRun: boolean) => {
        const local = { ...f.local, form: remap(map, f.local.form!) };
        const sent = sentOf(f.seq);
        if (!dryRun) remember(f.seq, local); // nhớ TRƯỚC khi gửi: ghi được mà mất câu trả lời thì lần sau vẫn nhận ra
        return post<Answer>("/form", { seq: f.seq, base: f.base, local, sent, choice: chosen.get(f.seq), dryRun });
      };

      const sendPrograms = async (dryRun: boolean) => {
        const map: Record<string, number> = {};
        for (let i = 0; i < data.programs.length; i += PROGRAM_CHUNK) {
          const part = await post<{ map: Record<string, number> }>("/programs", { programs: data.programs.slice(i, i + PROGRAM_CHUNK), dryRun });
          Object.assign(map, part.map);
        }
        return map;
      };

      // lượt 1: so thử tất cả, còn xung đột nào thì chưa ghi gì
      const checked = await sendPrograms(true);
      const conflicts: Conflict[] = [];
      for (const f of data.forms) {
        const answer = await send(f, checked, true);
        if (answer.state === "conflict") conflicts.push(conflictOf(f.seq, f.local, answer));
      }
      if (conflicts.length) return { done: false, conflicts };

      // lượt 2: ghi
      const map = await sendPrograms(false);
      if (data.links.length) await post("/links", { links: data.links.map((r) => remap(map, r)) });
      for (const f of data.forms) {
        const answer = await send(f, map, false);
        if (answer.state === "error" && answer.retry) {
          throw new ReturnError(`Cloudflare chưa ghi được phiếu A${f.seq} (${answer.message}). Dữ liệu tại đài còn nguyên, bấm Trả về lại.`);
        }
        if (answer.replaced) {
          replaced.push({ seq: f.seq, cloud: answer.replaced });
          writeReport(); // ghi ngay: trả về đứt giữa chừng thì bản cloud bị đè vẫn còn
        }
        if (answer.state === "conflict" || answer.state === "error") conflicts.push(conflictOf(f.seq, f.local, answer));
        if (answer.state === "kept_cloud") kept.push(f);
        if (answer.overlaps?.length) overlaps.push({ id: `A${f.seq}`, others: answer.overlaps.map((x) => x.id) });
      }
      for (let i = 0; i < data.audit.length; i += AUDIT_CHUNK) await post("/audit", { rows: data.audit.slice(i, i + AUDIT_CHUNK) });
      if (conflicts.length) return { done: false, conflicts };

      summary = { forms: data.forms.length - kept.length, kept: kept.map((f) => `A${f.seq}`), overlaps };
    } finally {
      // mở khóa không được thì khóa cũng tự hết hạn sau vài phút
      await post("/unlock", { holder, by, summary }).catch((e) => console.warn(`Trả về: chưa mở được khóa (${(e as Error).message})`));
    }

    // lưu lại TRƯỚC khi tải đè: bản tại đài bị bỏ chỉ còn ở file này
    const report = kept.length || replaced.length || overlaps.length ? writeReport() : "";
    o.mode.finish(by);
    let pulled = true;
    try {
      await o.pull();
    } catch (e) {
      console.warn(`Trả về: chưa tải lại được từ cloud (${(e as Error).message}), vòng đồng bộ sẽ thử tiếp`);
      pulled = false;
    }
    return { done: true, forms: data.forms.length - kept.length, kept: kept.map((f) => `A${f.seq}`), overlaps, report, pulled };
  };
}
