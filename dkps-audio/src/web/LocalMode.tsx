// Chỉ có trong bản dự phòng chạy tại đài (VITE_LOCAL): chế độ Chờ / Dự phòng, nút chuyển, trả dữ liệu về và cảnh báo mất Cloudflare.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, Button, Card, Modal, Radio, Space, Tag, Typography, message } from "antd";
import { api } from "./api";
import { useAuth } from "./auth";
import { STATUS } from "./upload";

interface LocalState {
  mode: "cho" | "du_phong" | null; // null: máy này không đồng bộ với cloud
  since?: string;
  by?: string;
  changes?: number;
  returning?: boolean;
  cloud?: { ok: boolean | null; at: string };
}

const KEY = ["local", "mode"];
const useLocalState = () => useQuery({ queryKey: KEY, queryFn: () => api<LocalState>("/api/local/mode"), refetchInterval: 10_000 }).data;

const time = (iso?: string) => (iso ? new Date(iso).toLocaleString("vi-VN", { hour12: false }) : "");

interface Brief {
  title: string;
  status: string;
  updatedBy: string;
  updatedAt: string;
}
interface Conflict {
  seq: number;
  id: string;
  reason: string;
  canTakeLocal: boolean;
  local: Brief;
  cloud: Brief | null;
  seen: string;
}
type ReturnResult =
  | { done: false; conflicts: Conflict[] }
  | { done: true; forms: number; kept: string[]; overlaps: { id: string; others: string[] }[]; report: string; pulled: boolean };
interface Choice {
  seq: number;
  take: "local" | "cloud";
  seen: string;
}

const describe = (b: Brief | null) =>
  b ? `${b.title || "(chưa có tiêu đề)"} · ${STATUS[b.status]?.label ?? b.status} · ${b.updatedBy} ${time(b.updatedAt)}` : "(không có)";

/** Các phiếu bị sửa ở cả hai nơi: người trực chọn giữ bản nào. Chưa ghi gì lên Cloudflare cho tới khi chọn xong. */
function ConflictModal({ conflicts, busy, onCancel, onSubmit }: { conflicts: Conflict[]; busy: boolean; onCancel: () => void; onSubmit: (c: Choice[]) => void }) {
  const [take, setTake] = useState<Record<number, Choice["take"]>>({});
  const done = conflicts.every((c) => take[c.seq]);
  return (
    <Modal
      open
      width={680}
      title={`${conflicts.length} phiếu cần chọn bản giữ lại`}
      okText="Trả về theo lựa chọn"
      cancelText="Để sau"
      confirmLoading={busy}
      okButtonProps={{ disabled: !done }}
      onCancel={onCancel}
      onOk={() => onSubmit(conflicts.map((c) => ({ seq: c.seq, take: take[c.seq], seen: c.seen })))}
    >
      <Space direction="vertical" style={{ width: "100%", maxHeight: "60vh", overflow: "auto" }}>
        {conflicts.map((c) => (
          <Card key={c.seq} size="small" title={`${c.id}: ${c.reason}`}>
            <Radio.Group value={take[c.seq]} onChange={(e) => setTake({ ...take, [c.seq]: e.target.value })}>
              <Space direction="vertical">
                <Radio value="local" disabled={!c.canTakeLocal}>
                  <b>Bản tại đài</b>: {describe(c.local)}
                </Radio>
                <Radio value="cloud">
                  <b>Bản Cloudflare</b>: {describe(c.cloud)}
                </Radio>
              </Space>
            </Radio.Group>
          </Card>
        ))}
        <Typography.Text type="secondary">Bản bị bỏ vẫn được lưu vào một file trên máy này.</Typography.Text>
      </Space>
    </Modal>
  );
}

/** Nhãn chế độ trên thanh đầu trang, kèm nút chuyển cho admin. */
export function LocalModeBar() {
  const state = useLocalState();
  const { has } = useAuth();
  const qc = useQueryClient();
  const [modal, modalHolder] = Modal.useModal();
  const [toast, toastHolder] = message.useMessage();

  const change = useMutation({
    mutationFn: (mode: "cho" | "du_phong") => api<LocalState>("/api/local/mode", { body: { mode } }),
    onSuccess: (next) => {
      qc.setQueryData(KEY, next);
      void qc.invalidateQueries();
      void toast.success(next.mode === "du_phong" ? "Đã chuyển sang Dự phòng" : "Đã về chế độ chờ");
    },
    onError: (e: Error) => void toast.error(e.message, 8),
  });

  // các lựa chọn cộng dồn qua từng lượt: Cloudflare có thể hỏi thêm phiếu mới
  const [pending, setPending] = useState<{ conflicts: Conflict[]; choices: Choice[] } | null>(null);
  const giveBack = useMutation({
    mutationFn: (choices: Choice[]) => api<ReturnResult>("/api/local/return", { body: { choices } }),
    onSuccess: (r, choices) => {
      void qc.invalidateQueries();
      if (!r.done) return setPending({ conflicts: r.conflicts, choices });
      setPending(null);
      modal[r.overlaps.length ? "warning" : "success"]({
        title: "Đã trả dữ liệu về Cloudflare",
        content: (
          <>
            <p>Đã đưa lên {r.forms} phiếu. Máy này về chế độ chờ, từ giờ thao tác trên Cloudflare.</p>
            {r.kept.length > 0 && <p>Giữ bản Cloudflare: {r.kept.join(", ")}.</p>}
            {r.overlaps.map((o) => (
              <p key={o.id}>
                <b>Trùng giờ:</b> {o.id} với {o.others.join(", ")}. Cần sửa lại lịch.
              </p>
            ))}
            {r.report && <p>Bản ghi lại: {r.report}</p>}
            {!r.pulled && <p>Chưa tải lại được dữ liệu từ Cloudflare, máy sẽ tự thử tiếp.</p>}
          </>
        ),
      });
    },
    onError: (e: Error) => {
      void qc.invalidateQueries();
      void toast.error(e.message, 8);
    },
  });

  const backup = state?.mode === "du_phong";
  const toCloud = () =>
    modal.confirm({
      title: "Trả dữ liệu về Cloudflare?",
      content: "Đưa những gì đã làm tại đây lên Cloudflare rồi về chế độ chờ. Trong lúc đó Cloudflare và máy này tạm khóa thao tác ghi. Báo mọi người ngừng nhập trước khi bấm.",
      okText: "Trả về",
      cancelText: "Không",
      onOk: () => giveBack.mutateAsync([]).catch(() => {}),
    });
  const toBackup = () =>
    modal.confirm({
      title: "Chuyển sang chế độ Dự phòng?",
      content: (
        <>
          <p>Máy này ngừng lấy dữ liệu từ Cloudflare và cho mọi người tạo phiếu, upload, duyệt tại đây.</p>
          {state?.cloud?.ok && (
            <Alert type="warning" showIcon message="Cloudflare đang gọi được. Chỉ chuyển khi thật sự cần, vì những gì làm ở đây chưa tự đưa lên Cloudflare." />
          )}
        </>
      ),
      okText: "Chuyển sang Dự phòng",
      okButtonProps: { danger: true },
      cancelText: "Không",
      onOk: () => change.mutateAsync("du_phong").catch(() => {}),
    });

  return (
    <Space style={{ marginRight: "auto" }} wrap>
      {modalHolder}
      {toastHolder}
      <Tag color={backup ? "red" : "orange"}>
        {backup ? "ĐANG DỰ PHÒNG (máy tại đài)" : state?.mode === "cho" ? "Bản dự phòng (máy tại đài) · đang chờ, chỉ xem" : "Bản dự phòng (máy tại đài)"}
      </Tag>
      {has() && state?.mode === "cho" && (
        <Button size="small" danger onClick={toBackup} loading={change.isPending}>
          Chuyển sang Dự phòng
        </Button>
      )}
      {has() && backup && (
        <Button size="small" type="primary" onClick={toCloud} loading={giveBack.isPending} disabled={!state?.cloud?.ok}>
          Trả về Cloudflare
        </Button>
      )}
      {has() && backup && !state?.changes && (
        <Button size="small" onClick={() => change.mutate("cho")} loading={change.isPending}>
          Về chế độ chờ
        </Button>
      )}
      {pending && (
        <ConflictModal
          key={pending.conflicts.map((c) => c.seen).join()}
          conflicts={pending.conflicts}
          busy={giveBack.isPending}
          onCancel={() => setPending(null)}
          onSubmit={(picked) => giveBack.mutate([...pending.choices.filter((c) => !picked.some((p) => p.seq === c.seq)), ...picked])}
        />
      )}
    </Space>
  );
}

/** Dải cảnh báo phía trên nội dung trang. */
export function LocalModeNotice() {
  const state = useLocalState();
  if (!state?.mode) return null;
  const down = state.cloud?.ok === false;
  const style = { margin: "16px 16px 0" };

  if (state.returning) {
    return <Alert style={style} type="warning" showIcon message="Đang trả dữ liệu về Cloudflare" description="Đợi một chút, tạm thời chưa tạo phiếu, upload hay duyệt được." />;
  }

  if (state.mode === "cho") {
    if (!down) return null;
    return (
      <Alert
        style={style}
        type="error"
        showIcon
        message={`Không gọi được Cloudflare${state.cloud?.at ? ` (lần cuối liên lạc được: ${time(state.cloud.at)})` : ""}`}
        description="Bản dự phòng đang chỉ xem. Quản trị viên bấm “Chuyển sang Dự phòng” để tiếp tục làm việc tại đây."
      />
    );
  }

  return (
    <Alert
      style={style}
      type={state.cloud?.ok ? "warning" : "info"}
      showIcon
      message={`Đang dự phòng từ ${time(state.since)}${state.by ? ` (${state.by} chuyển)` : ""}`}
      description={
        (state.cloud?.ok
          ? "Cloudflare đang gọi được. Đừng nhập song song ở hai nơi; quản trị viên bấm “Trả về Cloudflare” khi đã sẵn sàng. "
          : "Tạo phiếu, upload và duyệt tại đây. Việc quản trị (người dùng, danh mục, khung) tạm khóa. ") +
        (state.changes ? "Đã có dữ liệu mới làm tại máy này." : "Chưa có dữ liệu nào được làm tại đây.")
      }
    />
  );
}
