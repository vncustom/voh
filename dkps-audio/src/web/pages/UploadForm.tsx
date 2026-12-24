import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert, Button, Card, DatePicker, Descriptions, Form, Input, Modal, Popconfirm, Progress, Result, Select, Space, Spin, Tag, TimePicker, Typography, message,
} from "antd";
import dayjs from "dayjs";
import { ApiError, SLOT_LABEL, api } from "../api";
import { STATUS, UploadError, fmtDuration, fmtSize, readMp3Duration, uploadFile, type FinishResult, type ResumeState } from "../upload";
import { ScriptViewer } from "../ScriptViewer";
import { WaveformPlayer, computePeaks, savePeaks } from "../waveform";

interface FileInfo { id: number; name: string; size: number; version: number; durationSec: number | null; uploadedAt: string }
interface Conflict { id: string; title: string; airStart: string; airEnd: string; status: string }
interface Review { round: number; slot: string; result: string; reviewerName: string; comment: string; reviewedAt: string }
interface FormDetail {
  id: string; channelId: number | null; programId: number | null; title: string; sapo: string; airDate: string | null; airTime: string | null; radioNo: string;
  durationSec: number | null; airStart: string | null; airEnd: string | null; status: string; round: number; canEdit: boolean;
  files: { script: FileInfo | null; tape: FileInfo | null }; reviews: Review[];
  etereAssetId: string; etereTitle: string;
}
interface Meta { channels: { id: number; name: string }[]; programs: { id: number; name: string }[] }

const Req = () => <span style={{ color: "#ff4d4f", marginLeft: 4 }}>(*)</span>;
const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const hhmm = (dt: string | null) => (dt ? dt.slice(11, 16) : "");
const fmtAir = (dt: string) => `${dt.slice(8, 10)}/${dt.slice(5, 7)} ${dt.slice(11, 16)}`;

export default function UploadForm() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [newProgram, setNewProgram] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["form", id],
    queryFn: () => api<{ form: FormDetail; conflicts: Conflict[] }>(`/api/forms/${id}`),
  });
  const meta = useQuery({ queryKey: ["meta"], queryFn: () => api<Meta>("/api/forms/meta"), staleTime: 300_000 });
  const f = q.data?.form;

  // nạp dữ liệu vào form một lần (và khi đổi sang phiếu khác)
  const loadedFor = useRef("");
  useEffect(() => {
    if (!f || loadedFor.current === f.id) return;
    loadedFor.current = f.id;
    form.setFieldsValue({
      channelId: f.channelId ?? undefined,
      programId: f.programId ?? undefined,
      title: f.title,
      sapo: f.sapo,
      airDate: f.airDate ? dayjs(f.airDate) : null,
      radioNo: f.radioNo,
      airTime: f.airTime ? dayjs(f.airTime, "HH:mm") : null,
    });
    setConflicts(q.data?.conflicts ?? []);
    setDirty(false);
  }, [f, form, q.data?.conflicts]);

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const refresh = async (resetForm = false) => {
    if (resetForm) loadedFor.current = ""; // nạp lại các trường từ server sau khi lưu
    await qc.invalidateQueries({ queryKey: ["form", id] });
    await qc.invalidateQueries({ queryKey: ["forms-mine"] });
  };

  async function save(): Promise<boolean> {
    const v = form.getFieldsValue();
    try {
      const r = await api<{ conflicts: Conflict[] }>(`/api/forms/${id}`, {
        method: "PATCH",
        body: {
          channelId: v.channelId ?? null,
          programId: v.programId ?? null,
          title: v.title ?? "",
          sapo: v.sapo ?? "",
          airDate: v.airDate ? v.airDate.format("YYYY-MM-DD") : null,
          radioNo: v.radioNo ?? "",
          airTime: v.airTime ? v.airTime.format("HH:mm") : null,
        },
      });
      setConflicts(r.conflicts);
      setDirty(false);
      await refresh(true);
      return true;
    } catch (e) {
      message.error((e as Error).message);
      // 409 kèm danh sách phiếu đang chiếm giờ
      const cf = e instanceof ApiError ? (e.data as { conflicts?: Conflict[] } | null)?.conflicts : undefined;
      if (cf) setConflicts(cf);
      return false;
    }
  }

  // tên file gắn hậu tố theo kênh: phải chọn và lưu kênh trước khi upload
  async function beforeUpload(): Promise<boolean> {
    if (!form.getFieldValue("channelId")) {
      message.error("Chọn Kênh sóng trước khi upload file");
      return false;
    }
    return !dirty || save();
  }

  const saveBtn = useMutation({ mutationFn: save });
  const submit = useMutation({
    mutationFn: async () => {
      await form.validateFields();
      if (dirty && !(await save())) throw new Error("Chưa lưu được phiếu");
      await api(`/api/forms/${id}/submit`, { body: {} });
    },
    onSuccess: async () => {
      message.success("Đã gửi duyệt");
      await refresh();
      nav("/upload/mine");
    },
    onError: async (e) => {
      if (e instanceof ApiError) message.error(e.message);
      await refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: () => api(`/api/forms/${id}/cancel`, { body: {} }),
    onSuccess: async () => {
      message.success("Đã hủy phiếu");
      await refresh();
      nav("/upload/mine");
    },
    onError: (e) => message.error((e as Error).message),
  });

  async function addProgram() {
    const name = (newProgram ?? "").trim();
    if (name.length < 2) return;
    try {
      const r = await api<{ id: number }>("/api/forms/programs", { body: { name } });
      await qc.invalidateQueries({ queryKey: ["meta"] });
      form.setFieldValue("programId", r.id);
      setDirty(true);
      setNewProgram(null);
    } catch (e) {
      message.error((e as Error).message);
    }
  }

  if (q.isLoading) return <Spin />;
  if (q.error || !f) return <Result status="404" title="Không tìm thấy phiếu" extra={<Button onClick={() => nav("/upload/mine")}>Phiếu của tôi</Button>} />;

  const st = STATUS[f.status] ?? { label: f.status, color: "default" };
  const editable = f.canEdit;
  const lastRound = f.reviews.filter((r) => r.round === f.round);
  const rejected = f.status === "tra_lai" ? lastRound.filter((r) => r.result === "khong_dat") : [];
  const ready = !!(f.files.script && f.files.tape && f.durationSec);

  return (
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap" }}>
        <Typography.Title level={2} style={{ margin: 0, color: "#1677ff" }}>{f.id}</Typography.Title>
        <Tag color={st.color}>{st.label}</Tag>
        {f.round > 0 && <Typography.Text type="secondary">Lần duyệt thứ {f.round}</Typography.Text>}
        <div style={{ flex: 1 }} />
        <Button onClick={() => nav("/upload/mine")}>Phiếu của tôi</Button>
        {editable && (
          <Popconfirm title="Hủy phiếu này?" description="Mã phiếu không được dùng lại." okText="Hủy phiếu" cancelText="Không" onConfirm={() => cancel.mutate()}>
            <Button danger>Hủy phiếu</Button>
          </Popconfirm>
        )}
      </div>

      {!editable && <Alert type="info" showIcon title="Phiếu đã gửi duyệt hoặc đã đóng, không thể sửa." />}
      {rejected.length > 0 && (
        <Alert
          type="error"
          showIcon
          title="Phiếu bị trả lại — sửa rồi gửi duyệt lại (cả 3 người duyệt lại từ đầu)"
          description={rejected.map((r) => <div key={r.slot}><b>{SLOT_LABEL[r.slot]} ({r.reviewerName}):</b> {r.comment}</div>)}
        />
      )}
      {conflicts.length > 0 && (
        <Alert
          type="error"
          showIcon
          title="Trùng giờ phát sóng cùng kênh — không thể gửi duyệt"
          description={conflicts.map((c) => <div key={c.id}>{c.id} “{c.title}” {fmtAir(c.airStart)} – {hhmm(c.airEnd)} ({STATUS[c.status]?.label})</div>)}
        />
      )}

      <Card title="1. Khai báo phiếu">
        <Form form={form} layout="vertical" disabled={!editable} onValuesChange={() => setDirty(true)} style={{ maxWidth: 760 }}
          requiredMark={(label, { required }) => <>{label}{required && <Req />}</>}>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            <Form.Item name="channelId" label="Kênh sóng" rules={[{ required: true, message: "Chọn kênh sóng" }]} style={{ flex: "1 1 240px" }}>
              <Select placeholder="Chọn kênh" options={meta.data?.channels.map((c) => ({ value: c.id, label: c.name }))} />
            </Form.Item>
            <Form.Item label="Tên chương trình" required style={{ flex: "2 1 320px" }}>
              <Space.Compact style={{ width: "100%" }}>
                <Form.Item name="programId" noStyle rules={[{ required: true, message: "Chọn chương trình" }]}>
                  <Select showSearch optionFilterProp="label" placeholder="Chọn chương trình" style={{ width: "100%" }} options={meta.data?.programs.map((p) => ({ value: p.id, label: p.name }))} />
                </Form.Item>
                <Button onClick={() => setNewProgram("")} disabled={!editable}>+ Thêm</Button>
              </Space.Compact>
            </Form.Item>
          </div>
          <Form.Item
            name="title"
            label="Tiêu đề (tối đa 22 từ)"
            rules={[
              { required: true, whitespace: true, message: "Nhập tiêu đề" },
              { validator: (_, v) => (!v || wordCount(v) <= 22 ? Promise.resolve() : Promise.reject(new Error(`Tối đa 22 từ (hiện ${wordCount(v)} từ)`))) },
            ]}
            extra={<Form.Item noStyle shouldUpdate={(a, b) => a.title !== b.title}>{() => `${wordCount(form.getFieldValue("title") ?? "")}/22 từ`}</Form.Item>}
          >
            <Input />
          </Form.Item>
          <Form.Item name="sapo" label="Giới thiệu ngắn (Sapo)" rules={[{ required: true, whitespace: true, message: "Nhập giới thiệu ngắn" }]}>
            <Input.TextArea rows={3} maxLength={500} showCount />
          </Form.Item>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            <Form.Item name="airDate" label="Ngày phát sóng" rules={[{ required: true, message: "Chọn ngày" }]} style={{ flex: "1 1 150px" }}>
              <DatePicker format="DD/MM/YYYY" style={{ width: "100%" }} disabledDate={(d) => !!d && d.isBefore(dayjs().startOf("day")) && d.format("YYYY-MM-DD") !== f.airDate} />
            </Form.Item>
            <Form.Item name="radioNo" label="Số radio" style={{ flex: "1 1 100px" }}>
              <Input maxLength={50} />
            </Form.Item>
            <Form.Item name="airTime" label="Giờ bắt đầu" rules={[{ required: true, message: "Chọn giờ" }]} style={{ flex: "1 1 110px" }}>
              <TimePicker format="HH:mm" minuteStep={1} needConfirm={false} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item label="Thời lượng" style={{ flex: "1 1 120px" }}>
              <Input readOnly value={f.durationSec ? fmtDuration(f.durationSec) : "Theo mp3"} />
            </Form.Item>
            <Form.Item label="Giờ kết thúc" style={{ flex: "1 1 100px" }}>
              <Input readOnly value={f.airEnd ? f.airEnd.slice(11, 19) : "—"} />
            </Form.Item>
          </div>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            <Form.Item label="AssetForm ID (MOD nhập)" style={{ flex: "1 1 200px" }}>
              <Input readOnly value={f.etereAssetId} placeholder="—" />
            </Form.Item>
            <Form.Item label="Title Etere (MOD nhập)" style={{ flex: "2 1 320px" }}>
              <Input readOnly value={f.etereTitle} placeholder="—" />
            </Form.Item>
          </div>
          {editable && (
            <Button type="primary" ghost loading={saveBtn.isPending} onClick={() => saveBtn.mutate()} disabled={!dirty}>
              {dirty ? "Lưu nháp" : "Đã lưu"}
            </Button>
          )}
        </Form>
      </Card>

      <Card title="2. Upload file vào phiếu">
        <div style={{ display: "grid", gap: 24 }}>
          {editable && <Typography.Text type="secondary">Tên file sau khi upload được tự gắn thêm _kênh_ngàygiờ, ví dụ tenchuongtrinh_fm999_20261217104810.mp3. Thay file khác thì file cũ bị xóa.</Typography.Text>}
          <FileSlot
            kind="script" title="File kịch bản (.doc, .docx — tối đa 5 MB)" accept=".doc,.docx" formId={f.id}
            current={f.files.script} editable={editable} beforeUpload={beforeUpload} onDone={async (r) => { setConflicts(r.conflicts); await refresh(); }}
          />
          <FileSlot
            kind="tape" title="File tape (.mp3 — tối đa 500 MB)" accept=".mp3,audio/mpeg" formId={f.id}
            current={f.files.tape} editable={editable} beforeUpload={beforeUpload} onDone={async (r) => { setConflicts(r.conflicts); await refresh(); }}
          />
        </div>
      </Card>

      {editable && (
        <Card title="3. Gửi duyệt">
          <Descriptions size="small" column={1} style={{ marginBottom: 12 }}>
            <Descriptions.Item label="Kịch bản">{f.files.script ? "✔ Đã có" : "✘ Chưa có"}</Descriptions.Item>
            <Descriptions.Item label="File tape">{f.files.tape ? (f.durationSec ? `✔ Đã có, ${fmtDuration(f.durationSec)}` : "✘ Chưa đọc được thời lượng") : "✘ Chưa có"}</Descriptions.Item>
            <Descriptions.Item label="Trùng giờ">{conflicts.length ? "✘ Có trùng giờ cùng kênh" : "✔ Không"}</Descriptions.Item>
          </Descriptions>
          <Popconfirm title="Gửi duyệt?" description="Sau khi gửi, bạn không sửa được phiếu cho đến khi bị trả lại." okText="Gửi duyệt" cancelText="Hủy" onConfirm={() => submit.mutate()} disabled={!ready || conflicts.length > 0}>
            <Button type="primary" size="large" loading={submit.isPending} disabled={!ready || conflicts.length > 0}>Gửi duyệt</Button>
          </Popconfirm>
        </Card>
      )}

      <Modal open={newProgram !== null} title="Thêm chương trình mới" okText="Thêm" cancelText="Hủy" onCancel={() => setNewProgram(null)} onOk={() => void addProgram()}>
        <Input autoFocus placeholder="Tên chương trình" value={newProgram ?? ""} onChange={(e) => setNewProgram(e.target.value)} onPressEnter={() => void addProgram()} />
      </Modal>
    </Space>
  );
}

function FileSlot({ kind, title, accept, formId, current, editable, beforeUpload, onDone }: {
  kind: "script" | "tape"; title: string; accept: string; formId: string; current: FileInfo | null; editable: boolean; beforeUpload: () => Promise<boolean>; onDone: (r: FinishResult) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const resume = useRef<{ file: File; state: ResumeState; durationSec?: number } | null>(null);
  const qc = useQueryClient();
  const [pct, setPct] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [err, setErr] = useState("");
  const [canResume, setCanResume] = useState(false);
  const started = useRef(0);

  /** Vẽ sóng âm từ file trên máy, chạy song song với upload rồi lưu lại khi upload xong. */
  function saveWaveform(fileId: number, peaks: Promise<string | null>) {
    qc.setQueryData(["peaks-busy", fileId], true);
    void peaks
      .then(async (p) => {
        if (p) await savePeaks(fileId, p);
        await qc.invalidateQueries({ queryKey: ["peaks", fileId] });
      })
      .catch(() => {}) // không vẽ được thì người dùng còn nút "Vẽ sóng âm"
      .finally(() => qc.setQueryData(["peaks-busy", fileId], false));
  }

  async function run(file: File, state?: ResumeState, durationSec?: number) {
    setBusy(true);
    setErr("");
    setStatus("");
    setCanResume(false);
    abort.current = new AbortController();
    started.current = Date.now();
    try {
      if (kind === "tape" && durationSec === undefined) {
        setStatus("Đang đọc thời lượng…");
        durationSec = await readMp3Duration(file);
      }
      const { signal } = abort.current;
      const peaks = kind === "tape" ? computePeaks(file.stream(), signal).catch(() => null) : null;
      const r = await uploadFile({
        formId, kind, file, durationSec, resume: state, signal,
        onProgress: (sent, total) => {
          setPct(Math.floor((sent / total) * 100));
          const sec = (Date.now() - started.current) / 1000;
          if (sec > 2) setStatus(`${fmtSize(sent)} / ${fmtSize(total)} — ${(sent / 1024 / 1024 / sec).toFixed(1)} MB/s`);
        },
        onStatus: setStatus,
      });
      resume.current = null;
      setPct(100);
      setStatus("");
      if (peaks) saveWaveform(r.fileId, peaks);
      message.success(kind === "tape" ? `Đã upload mp3, thời lượng ${fmtDuration(r.durationSec)}` : "Đã upload kịch bản");
      await onDone(r);
    } catch (e) {
      abort.current?.abort();
      setStatus("");
      if ((e as Error).name === "AbortError") {
        setErr("Đã hủy upload");
        resume.current = null;
      } else {
        const ue = e as UploadError;
        setErr(ue.message);
        if (ue.resume) {
          resume.current = { file, state: ue.resume, durationSec };
          setCanResume(true);
        }
      }
    } finally {
      abort.current = null;
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    if (!(await beforeUpload())) {
      if (input.current) input.current.value = "";
      return;
    }
    resume.current = null;
    setPct(0);
    await run(file);
  }

  return (
    <div>
      <Typography.Text strong>{title}<Req /></Typography.Text>
      <div style={{ marginTop: 8 }}>
        {current ? (
          <Space orientation="vertical" size={8} style={{ width: "100%" }}>
            <Space wrap>
              <Tag color="green">v{current.version}</Tag>
              <a href={`/api/files/${current.id}/stream`} target="_blank" rel="noreferrer">{current.name}</a>
              <Typography.Text type="secondary">{fmtSize(current.size)}{current.durationSec ? ` · ${fmtDuration(current.durationSec)}` : ""}</Typography.Text>
            </Space>
            {kind === "tape" ? <WaveformPlayer key={current.id} fileId={current.id} size={current.size} /> : <ScriptViewer key={current.id} fileId={current.id} />}
          </Space>
        ) : (
          <Typography.Text type="secondary">Chưa có file</Typography.Text>
        )}
      </div>
      {editable && (
        <div style={{ marginTop: 8 }}>
          <input ref={input} type="file" accept={accept} hidden onChange={(e) => void pick(e.target.files?.[0])} />
          <Space>
            <Button disabled={busy} onClick={() => input.current?.click()}>{current ? "Thay bằng file khác" : "Chọn file"}</Button>
            {busy && <Button danger onClick={() => abort.current?.abort()}>Hủy upload</Button>}
            {canResume && resume.current && <Button type="primary" onClick={() => void run(resume.current!.file, resume.current!.state, resume.current!.durationSec)}>Tiếp tục</Button>}
          </Space>
          {(busy || pct > 0) && pct < 100 && <Progress percent={pct} style={{ maxWidth: 520 }} />}
          {status && <div><Typography.Text type="secondary">{status}</Typography.Text></div>}
          {err && <Alert type="error" showIcon title={err} style={{ marginTop: 8, maxWidth: 520 }} />}
        </div>
      )}
    </div>
  );
}
