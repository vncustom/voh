import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Descriptions, Input, Modal, Radio, Result, Select, Space, Spin, Tag, Timeline, Typography, message } from "antd";
import { SLOTS, SLOT_LABEL, api } from "../api";
import { useAuth } from "../auth";
import { STATUS, fmtDuration, fmtSize } from "../upload";
import { RESULT } from "./Review";
import { ScriptViewer } from "../ScriptViewer";
import { WaveformPlayer } from "../waveform";

interface FileInfo { id: number; name: string; size: number; version: number; durationSec: number | null }
interface Rev { round: number; slot: string; result: string; reviewerName: string; comment: string; reviewedAt: string }
interface Detail {
  id: string; channelName: string; programName: string; title: string; sapo: string; airDate: string | null; airTime: string | null; radioNo: string;
  durationSec: number | null; airEnd: string | null; status: string; round: number; creatorName: string; submittedAt: string;
  files: { script: FileInfo | null; tape: FileInfo | null }; reviews: Rev[];
  etereAssetId: string; etereTitle: string; canEditEtere: boolean; mySlots: string[];
}
interface Conflict { id: string; title: string }

const fmtTime = (iso: string) => (iso ? new Date(iso).toLocaleString("vi-VN") : "");

export default function ReviewDetail() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { user, canReview } = useAuth();
  const back = canReview ? "/review" : "/forms";
  const isAdmin = !!user?.roles.includes("admin");
  const q = useQuery({ queryKey: ["form", id], queryFn: () => api<{ form: Detail; conflicts: Conflict[] }>(`/api/forms/${id}`) });
  const [slot, setSlot] = useState<string | undefined>();
  const [result, setResult] = useState<"dat" | "khong_dat">("dat");
  const [comment, setComment] = useState("");
  const [reopen, setReopen] = useState<string | null>(null);

  const f = q.data?.form;
  const current = (f?.reviews ?? []).filter((r) => r.round === f?.round);
  const myOpen: string[] = (f?.mySlots ?? []).filter((s) => current.find((r) => r.slot === s)?.result === "chua");
  const activeSlot = slot && myOpen.includes(slot) ? slot : myOpen[0];

  const afterChange = async () => {
    await qc.invalidateQueries({ queryKey: ["form", id] });
    await qc.invalidateQueries({ queryKey: ["review"] });
  };
  const decide = useMutation({
    mutationFn: () => api<{ status: string }>(`/api/review/${id}/decide`, { body: { slot: activeSlot, result, comment } }),
    onSuccess: async (r) => {
      message.success(r.status === "tra_lai" ? "Đã trả lại phiếu cho biên tập" : r.status === "da_duyet" ? "Phiếu đã đủ 3 suất Đạt — đã duyệt" : "Đã ghi kết quả");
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
  const rounds = [...new Set(f.reviews.map((r) => r.round))].sort((a, b) => b - a);

  return (
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <Typography.Title level={2} style={{ margin: 0, color: "#1677ff" }}>{f.id}</Typography.Title>
        <Tag color={st?.color}>{st?.label}</Tag>
        <Typography.Text type="secondary">Lần duyệt thứ {f.round}</Typography.Text>
        <div style={{ flex: 1 }} />
        {isAdmin && (f.status === "cho_duyet" || f.status === "da_duyet") && <Button danger onClick={() => setReopen("")}>Mở lại phiếu</Button>}
        <Button onClick={() => nav(back)}>{canReview ? "Về hàng chờ" : "Về danh sách phiếu"}</Button>
      </div>

      {(q.data?.conflicts.length ?? 0) > 0 && f.status !== "da_duyet" && (
        <Alert type="warning" showIcon title={`Lưu ý: khung giờ này trùng với ${q.data!.conflicts.map((c) => c.id).join(", ")}`} />
      )}

      <Card title="Thông tin phiếu">
        <Descriptions column={{ xs: 1, md: 2 }} size="small" bordered>
          <Descriptions.Item label="Tiêu đề" span={2}><b>{f.title}</b></Descriptions.Item>
          <Descriptions.Item label="Kênh sóng">{f.channelName}</Descriptions.Item>
          <Descriptions.Item label="Chương trình">{f.programName}</Descriptions.Item>
          <Descriptions.Item label="Ngày phát sóng">{f.airDate?.split("-").reverse().join("/")}</Descriptions.Item>
          <Descriptions.Item label="Số radio">{f.radioNo || "—"}</Descriptions.Item>
          <Descriptions.Item label="Giờ phát">{f.airTime} – {f.airEnd?.slice(11, 16)} ({fmtDuration(f.durationSec)})</Descriptions.Item>
          <Descriptions.Item label="Người tạo">{f.creatorName}</Descriptions.Item>
          <Descriptions.Item label="AssetForm ID">{f.etereAssetId || "—"}</Descriptions.Item>
          <Descriptions.Item label="Title Etere">{f.etereTitle || "—"}</Descriptions.Item>
          <Descriptions.Item label="Gửi duyệt lúc" span="filled">{fmtTime(f.submittedAt)}</Descriptions.Item>
          <Descriptions.Item label="Giới thiệu ngắn" span={2}><span style={{ whiteSpace: "pre-wrap" }}>{f.sapo}</span></Descriptions.Item>
        </Descriptions>
      </Card>

      {f.canEditEtere && <EtereCard key={f.id} id={f.id} assetId={f.etereAssetId} title={f.etereTitle} onSaved={afterChange} />}

      <Card title="Nội dung duyệt">
        <Space orientation="vertical" size={12} style={{ width: "100%" }}>
          <div>
            <Typography.Text strong>File tape: </Typography.Text>
            {f.files.tape ? <><a href={`/api/files/${f.files.tape.id}/stream`} target="_blank" rel="noreferrer">{f.files.tape.name}</a> <Typography.Text type="secondary">({fmtSize(f.files.tape.size)})</Typography.Text></> : "—"}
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

      <Card title="Kết quả duyệt (lần hiện tại)">
        <Space wrap size={[16, 12]}>
          {SLOTS.map((s) => {
            const r = current.find((x) => x.slot === s);
            const res = RESULT[r?.result ?? "chua"];
            return (
              <Card key={s} size="small" style={{ minWidth: 240 }} title={SLOT_LABEL[s]}>
                <Tag color={res.color}>{res.label}</Tag>
                {r && r.result !== "chua" && <div style={{ marginTop: 6 }}><Typography.Text>{r.reviewerName}</Typography.Text><br /><Typography.Text type="secondary" style={{ fontSize: 12 }}>{fmtTime(r.reviewedAt)}</Typography.Text>{r.comment && <div style={{ marginTop: 4 }}>“{r.comment}”</div>}</div>}
              </Card>
            );
          })}
        </Space>
      </Card>

      {myOpen.length > 0 && (
        <Card title={`Quyết định của bạn${activeSlot ? ` — ${SLOT_LABEL[activeSlot]}` : ""}`} style={{ borderColor: "#1677ff" }}>
          <Space orientation="vertical" size={12} style={{ width: "100%", maxWidth: 560 }}>
            {myOpen.length > 1 && <Select value={activeSlot} onChange={setSlot} options={myOpen.map((s) => ({ value: s, label: SLOT_LABEL[s] }))} style={{ width: 240 }} />}
            <Radio.Group value={result} onChange={(e) => setResult(e.target.value)}>
              <Radio.Button value="dat">Đạt</Radio.Button>
              <Radio.Button value="khong_dat">Không đạt</Radio.Button>
            </Radio.Group>
            <Input.TextArea rows={3} maxLength={1000} showCount value={comment} onChange={(e) => setComment(e.target.value)}
              placeholder={result === "khong_dat" ? "Nhận xét (bắt buộc khi Không đạt)" : "Nhận xét (không bắt buộc)"} />
            {result === "khong_dat" && <Alert type="warning" showIcon title="Không đạt sẽ trả phiếu về biên tập ngay; các suất còn lại ngừng duyệt." />}
            <Button type="primary" danger={result === "khong_dat"} loading={decide.isPending}
              disabled={result === "khong_dat" && comment.trim().length < 3}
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
        <Typography.Paragraph>Phiếu chuyển về trạng thái “Bị trả lại”; mọi kết quả duyệt hiện tại mất hiệu lực và cả 3 suất phải duyệt lại sau khi biên tập gửi lại.</Typography.Paragraph>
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
