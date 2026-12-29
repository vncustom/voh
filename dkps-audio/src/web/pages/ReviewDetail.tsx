import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Descriptions, Input, Modal, Radio, Result, Space, Spin, Tag, Timeline, Typography, message } from "antd";
import { ACTIVE_SLOT, RADIO_TYPE, SLOTS, SLOT_LABEL, api } from "../api";
import { useAuth } from "../auth";
import { STATUS, fmtDuration, fmtSize } from "../upload";
import { RESULT } from "./Review";
import { ScriptViewer } from "../ScriptViewer";
import { WaveformPlayer } from "../waveform";
import QcResult, { type QcView } from "../qc/QcResult";

interface FileInfo { id: number; name: string; size: number; version: number; durationSec: number | null; md5: string; qc?: QcView }
interface Rev { round: number; slot: string; result: string; reviewerName: string; comment: string; reviewedAt: string }
interface Detail {
  id: string; channelName: string; programName: string; title: string; sapo: string; airDate: string | null; airTime: string | null; radioNo: string; radioType: string;
  durationSec: number | null; airEnd: string | null; status: string; round: number; creatorName: string; submittedAt: string;
  files: { script: FileInfo | null; tape: FileInfo | null }; reviews: Rev[];
  etereAssetId: string; etereTitle: string; assetFormStatus: boolean; canEditEtere: boolean; mySlots: string[];
}
interface Conflict { id: string; title: string }

const DONE_MESSAGE: Record<string, string> = {
  tra_lai: "Đã trả lại phiếu cho biên tập",
  da_duyet_nd: "Đã duyệt nội dung, chờ biên tập gửi duyệt phát sóng",
  dat_chuan: "Đạt chuẩn phát sóng, chuyển người duyệt phát sóng",
  hoan_thanh: "Đã duyệt phát sóng — phiếu hoàn thành",
};
const REOPENABLE = ["cho_duyet_nd", "da_duyet_nd", "cho_duyet_ps", "dat_chuan", "hoan_thanh"];

const fmtTime = (iso: string) => (iso ? new Date(iso).toLocaleString("vi-VN") : "");

export default function ReviewDetail() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { user, canReview } = useAuth();
  const back = canReview ? "/review" : "/forms";
  const isAdmin = !!user?.roles.includes("admin");
  const q = useQuery({ queryKey: ["form", id], queryFn: () => api<{ form: Detail; conflicts: Conflict[] }>(`/api/forms/${id}`) });
  const [result, setResult] = useState<"dat" | "khong_dat">("dat");
  const [comment, setComment] = useState("");
  const [reopen, setReopen] = useState<string | null>(null);

  const f = q.data?.form;
  const current = (f?.reviews ?? []).filter((r) => r.round === f?.round);
  const mine = f?.mySlots[0]; // bước đang đến lượt mình (nếu có)
  // bước phát sóng: file chưa đạt kỹ thuật thì chỉ được "Không đạt" (máy chủ cũng chặn)
  const qcBad = mine && mine !== "noi_dung" ? f?.files.tape?.qc?.blocked ?? null : null;

  const afterChange = async () => {
    await qc.invalidateQueries({ queryKey: ["form", id] });
    await qc.invalidateQueries({ queryKey: ["review"] });
  };
  const decide = useMutation({
    mutationFn: () => api<{ status: string }>(`/api/review/${id}/decide`, { body: { slot: mine, result, comment } }),
    onSuccess: async (r) => {
      message.success(DONE_MESSAGE[r.status] ?? "Đã ghi kết quả");
      setComment("");
      await afterChange();
    },
    onError: async (e) => {
      message.error((e as Error).message);
      await afterChange();
    },
  });
  const doReopen = useMutation({
    mutationFn: () => api(`/api/review/${id}/reopen`, { body: { reason: reopen } }),
    onSuccess: async () => {
      message.success("Đã mở lại phiếu, biên tập có thể sửa và gửi lại");
      setReopen(null);
      await afterChange();
    },
    onError: (e) => message.error((e as Error).message),
  });

  if (q.isLoading) return <Spin />;
  if (q.error || !f) return <Result status="404" title="Không tìm thấy phiếu" extra={<Button onClick={() => nav(back)}>Quay lại</Button>} />;
  const st = STATUS[f.status];
  const live = f.radioType === "truc_tiep";
  const rounds = [...new Set(f.reviews.map((r) => r.round))].sort((a, b) => b - a);

  return (
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <Typography.Title level={2} style={{ margin: 0, color: "#1677ff" }}>{f.id}</Typography.Title>
        <Tag color={st?.color}>{st?.label}</Tag>
        <Typography.Text type="secondary">Lần duyệt thứ {f.round}</Typography.Text>
        <div style={{ flex: 1 }} />
        {isAdmin && REOPENABLE.includes(f.status) && <Button danger onClick={() => setReopen("")}>Mở lại phiếu</Button>}
        <Button onClick={() => nav(back)}>{canReview ? "Về hàng chờ" : "Về danh sách phiếu"}</Button>
      </div>

      {(q.data?.conflicts.length ?? 0) > 0 && f.status !== "hoan_thanh" && (
        <Alert type="warning" showIcon title={`Lưu ý: khung giờ này trùng với ${q.data!.conflicts.map((c) => c.id).join(", ")}`} />
      )}

      <Card title="Thông tin phiếu">
        <Descriptions column={{ xs: 1, md: 2 }} size="small" bordered>
          <Descriptions.Item label="Tiêu đề" span={2}><b>{f.title}</b></Descriptions.Item>
          <Descriptions.Item label="Kênh sóng">{f.channelName}</Descriptions.Item>
          <Descriptions.Item label="Chương trình">{f.programName}</Descriptions.Item>
          <Descriptions.Item label="Ngày phát sóng">{f.airDate?.split("-").reverse().join("/")}</Descriptions.Item>
          <Descriptions.Item label="Số radio">{f.radioNo || "—"}</Descriptions.Item>
          <Descriptions.Item label="Thể loại radio">{live ? <Tag color="volcano">Trực tiếp</Tag> : RADIO_TYPE[f.radioType]}</Descriptions.Item>
          <Descriptions.Item label="Giờ phát">{f.airTime} – {f.airEnd?.slice(11, 16)} ({fmtDuration(f.durationSec)})</Descriptions.Item>
          <Descriptions.Item label="Người tạo">{f.creatorName}</Descriptions.Item>
          <Descriptions.Item label="AssetForm ID">{f.etereAssetId || "—"}</Descriptions.Item>
          <Descriptions.Item label="Title Etere">{f.etereTitle || "—"}</Descriptions.Item>
          <Descriptions.Item label="AssetForm Status" span={2}>{f.assetFormStatus ? "True (đang chờ cấp ID)" : "False"}</Descriptions.Item>
          <Descriptions.Item label="Gửi duyệt lúc" span="filled">{fmtTime(f.submittedAt)}</Descriptions.Item>
          <Descriptions.Item label="Giới thiệu ngắn" span={2}><span style={{ whiteSpace: "pre-wrap" }}>{f.sapo}</span></Descriptions.Item>
        </Descriptions>
      </Card>

      {f.canEditEtere && <EtereCard key={f.id} id={f.id} assetId={f.etereAssetId} title={f.etereTitle} onSaved={afterChange} />}

      <Card title="Nội dung duyệt">
        <Space orientation="vertical" size={12} style={{ width: "100%" }}>
          <div>
            <Typography.Text strong>File tape: </Typography.Text>
            {live && <Typography.Text type="secondary">{f.files.tape ? "(phiếu trực tiếp) " : "Không có (trực tiếp không bắt buộc) "}</Typography.Text>}
            {f.files.tape ? <><a href={`/api/files/${f.files.tape.id}/stream`} target="_blank" rel="noreferrer">{f.files.tape.name}</a> <Typography.Text type="secondary">({fmtSize(f.files.tape.size)})</Typography.Text></> : live ? null : "—"}
            {f.files.tape?.md5 && <div><Typography.Text type="secondary" copyable={{ text: f.files.tape.md5 }}>MD5: {f.files.tape.md5}</Typography.Text></div>}
            {f.files.tape?.qc && <div style={{ marginTop: 6 }}><QcResult key={f.files.tape.id} formId={f.id} fileId={f.files.tape.id} qc={f.files.tape.qc} /></div>}
            {f.files.tape && <div style={{ marginTop: 6 }}><WaveformPlayer key={f.files.tape.id} fileId={f.files.tape.id} size={f.files.tape.size} /></div>}
          </div>
          <div>
            <Typography.Text strong>Kịch bản: </Typography.Text>
            {f.files.script ? (
              <>
                {f.files.script.name} <Typography.Text type="secondary">({fmtSize(f.files.script.size)})</Typography.Text>
                <div style={{ marginTop: 6 }}><ScriptViewer key={f.files.script.id} fileId={f.files.script.id} defaultOpen /></div>
              </>
            ) : "—"}
          </div>
        </Space>
      </Card>

      <Card title="Các bước duyệt (lần hiện tại)">
        <Space wrap size={[16, 12]}>
          {SLOTS.map((s, i) => {
            const r = current.find((x) => x.slot === s);
            const waiting = ACTIVE_SLOT[f.status] === s;
            const res = r && r.result !== "chua" ? RESULT[r.result] : { label: waiting ? "Đang chờ duyệt" : "Chưa đến lượt", color: waiting ? "processing" : "default" };
            return (
              <Card key={s} size="small" style={{ minWidth: 240, borderColor: waiting ? "#1677ff" : undefined }} title={`${i + 1}. ${SLOT_LABEL[s]}`}>
                <Tag color={res.color}>{res.label}</Tag>
                {r && r.result !== "chua" && <div style={{ marginTop: 6 }}><Typography.Text>{r.reviewerName}</Typography.Text><br /><Typography.Text type="secondary" style={{ fontSize: 12 }}>{fmtTime(r.reviewedAt)}</Typography.Text>{r.comment && <div style={{ marginTop: 4 }}>“{r.comment}”</div>}</div>}
              </Card>
            );
          })}
        </Space>
      </Card>

      {mine && (
        <Card title={`Quyết định của bạn — ${SLOT_LABEL[mine]}`} style={{ borderColor: "#1677ff" }}>
          <Space orientation="vertical" size={12} style={{ width: "100%", maxWidth: 560 }}>
            <Radio.Group value={result} onChange={(e) => setResult(e.target.value)}>
              <Radio.Button value="dat">Đạt</Radio.Button>
              <Radio.Button value="khong_dat">Không đạt</Radio.Button>
            </Radio.Group>
            <Input.TextArea rows={3} maxLength={1000} showCount value={comment} onChange={(e) => setComment(e.target.value)}
              placeholder={result === "khong_dat" ? "Nhận xét (bắt buộc khi Không đạt)" : "Nhận xét (không bắt buộc)"} />
            {result === "khong_dat" && <Alert type="warning" showIcon title={mine === "noi_dung" ? "Không đạt sẽ trả phiếu về biên tập để sửa và gửi duyệt nội dung lại." : `Không đạt sẽ trả phiếu về biên tập để ${live ? "" : "thay mp3 hoặc "}đổi giờ, không phải duyệt nội dung lại.`} />}
            {result === "dat" && qcBad && <Alert type="error" showIcon title={qcBad} />}
            <Button type="primary" danger={result === "khong_dat"} loading={decide.isPending}
              disabled={(result === "khong_dat" && comment.trim().length < 3) || (result === "dat" && !!qcBad)}
              onClick={() => Modal.confirm({ title: `Xác nhận ${result === "dat" ? "Đạt" : "Không đạt"}?`, content: "Kết quả không sửa lại được.", okText: "Xác nhận", cancelText: "Hủy", onOk: () => decide.mutateAsync().catch(() => undefined) })}>
              Gửi kết quả
            </Button>
          </Space>
        </Card>
      )}

      {rounds.length > 1 && (
        <Card title="Lịch sử các lần duyệt trước">
          <Timeline items={rounds.filter((r) => r !== f.round).map((r) => ({
            content: (
              <div>
                <b>Lần {r}</b>
                {f.reviews.filter((x) => x.round === r && x.result !== "chua").map((x) => (
                  <div key={x.slot}>{SLOT_LABEL[x.slot]}: <Tag color={RESULT[x.result].color}>{RESULT[x.result].label}</Tag> {x.reviewerName}{x.comment ? ` — “${x.comment}”` : ""}</div>
                ))}
              </div>
            ),
          }))} />
        </Card>
      )}

      <Modal open={reopen !== null} title="Mở lại phiếu" okText="Mở lại" cancelText="Hủy" okButtonProps={{ danger: true, disabled: (reopen ?? "").trim().length < 3 }} confirmLoading={doReopen.isPending}
        onCancel={() => setReopen(null)} onOk={() => doReopen.mutate()}>
        <Typography.Paragraph>Phiếu chuyển về trạng thái “Bị trả lại”; mọi kết quả duyệt hiện tại mất hiệu lực, phiếu phải duyệt lại từ bước nội dung.</Typography.Paragraph>
        <Input.TextArea rows={3} placeholder="Lý do (bắt buộc)" value={reopen ?? ""} onChange={(e) => setReopen(e.target.value)} />
      </Modal>
    </Space>
  );
}

function EtereCard({ id, assetId, title, onSaved }: { id: string; assetId: string; title: string; onSaved: () => Promise<void> }) {
  const [a, setA] = useState(assetId);
  const [t, setT] = useState(title);
  const save = useMutation({
    mutationFn: () => api(`/api/forms/${id}/etere`, { method: "PATCH", body: { etereAssetId: a, etereTitle: t } }),
    onSuccess: async () => {
      message.success("Đã lưu mã Etere");
      await onSaved();
    },
    onError: (e) => message.error((e as Error).message),
  });
  return (
    <Card title="Mã Etere (MOD nhập)">
      <Space orientation="vertical" size={12} style={{ width: "100%", maxWidth: 560 }}>
        <div><Typography.Text>AssetForm ID</Typography.Text><Input maxLength={100} value={a} onChange={(e) => setA(e.target.value)} /></div>
        <div><Typography.Text>Title Etere</Typography.Text><Input maxLength={300} value={t} onChange={(e) => setT(e.target.value)} /></div>
        <Button type="primary" loading={save.isPending} disabled={a.trim() === assetId && t.trim() === title} onClick={() => save.mutate()}>Lưu</Button>
      </Space>
    </Card>
  );
}
