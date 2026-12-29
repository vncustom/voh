import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert, Button, Card, DatePicker, Descriptions, Form, Input, Modal, Popconfirm, Progress, Result, Select, Space, Spin, Tag, TimePicker, Typography, message,
} from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { ApiError, RADIO_TYPE, SLOT_LABEL, api } from "../api";
import { STATUS, UploadError, fmtDuration, fmtSize, readMp3Duration, uploadFile, type FinishResult, type ResumeState } from "../upload";
import { ScriptViewer } from "../ScriptViewer";
import { md5OfStream } from "../md5";
import { WaveformPlayer, computePeaks, savePeaks } from "../waveform";
import FramePicker from "../FramePicker";
import RerunCard, { type Rerun } from "../RerunCard";
import { byName, frameQuery, weekdayOf, type FrameSlot, type Prefill } from "../frame";
import QcResult, { type QcView } from "../qc/QcResult";
import { saveQc, startQc } from "../qc/run";

interface FileInfo { id: number; name: string; size: number; version: number; durationSec: number | null; uploadedAt: string; md5: string; qc?: QcView }
interface Conflict { id: string; title: string; airStart: string; airEnd: string; status: string; rerun?: boolean }
interface Review { round: number; slot: string; result: string; reviewerName: string; comment: string; reviewedAt: string }
interface FormDetail {
  id: string; channelId: number | null; programId: number | null; title: string; sapo: string; airDate: string | null; airTime: string | null; radioNo: string; radioType: string;
  durationSec: number | null; airStart: string | null; airEnd: string | null; status: string; round: number; canEdit: boolean; editScope: "full" | "broadcast" | null;
  files: { script: FileInfo | null; tape: FileInfo | null }; reviews: Review[];
  etereAssetId: string; etereTitle: string; assetFormStatus: boolean; canRequestEtere: boolean; canRerun: boolean; reruns: Rerun[];
}
interface Meta { channels: { id: number; name: string }[]; programs: { id: number; name: string; channelIds: number[] }[] }

const Req = () => <span style={{ color: "#ff4d4f", marginLeft: 4 }}>(*)</span>;
const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const hhmm = (dt: string | null) => (dt ? dt.slice(11, 16) : "");
const fmtAir = (dt: string) => `${dt.slice(8, 10)}/${dt.slice(5, 7)} ${dt.slice(11, 16)}`;

export default function UploadForm() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const prefill = (useLocation().state as { prefill?: Prefill } | null)?.prefill; // tạo từ một ô trên lịch
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [newProgram, setNewProgram] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ slots: FrameSlot[]; day: number | null; programId?: number } | null>(null);
  const channelId = Form.useWatch("channelId", form) as number | undefined;
  const programId = Form.useWatch("programId", form) as number | undefined;
  const radioType = Form.useWatch("radioType", form) as string | undefined;
  const startTime = Form.useWatch("airTime", form) as Dayjs | null | undefined;
  const endTime = Form.useWatch("endTime", form) as Dayjs | null | undefined;

  const q = useQuery({
    queryKey: ["form", id],
    queryFn: () => api<{ form: FormDetail; conflicts: Conflict[] }>(`/api/forms/${id}`),
    // đang chờ đối tác cấp AssetForm ID: tự hỏi lại để ID hiện lên mà không cần tải lại trang
    refetchInterval: (query) => (query.state.data?.form.assetFormStatus ? 15_000 : false),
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
      radioType: f.radioType,
      endTime: f.radioType === "truc_tiep" && f.airTime && f.durationSec ? dayjs(f.airTime, "HH:mm").add(f.durationSec, "second") : null,
    });
    setConflicts(q.data?.conflicts ?? []);
    // phiếu mới mở từ lịch: điền sẵn kênh, chương trình, giờ (chưa lưu cho đến khi người dùng lưu hoặc upload)
    const fill = prefill && f.editScope === "full" && !f.channelId && !f.programId && !f.airDate;
    if (fill) {
      const time = (t: string) => dayjs().hour(Number(t.slice(0, 2)) % 24).minute(Number(t.slice(3, 5))).second(0);
      form.setFieldsValue({
        channelId: prefill.channelId,
        programId: prefill.programId,
        radioType: prefill.radioType,
        airDate: dayjs(prefill.date),
        airTime: time(prefill.start),
        endTime: prefill.radioType === "truc_tiep" && prefill.end ? time(prefill.end) : null,
      });
    }
    setDirty(!!fill);
  }, [f, form, q.data?.conflicts, prefill]);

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
          radioType: v.radioType,
          endTime: v.endTime ? v.endTime.format("HH:mm") : null,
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
  const requestEtere = useMutation({
    mutationFn: async () => {
      const v = form.getFieldsValue();
      const missing = [!v.channelId && "Kênh sóng", !v.programId && "Tên chương trình", !v.title?.trim() && "Tiêu đề"].filter(Boolean);
      if (missing.length) return void message.warning(`Cần nhập trước khi cấp ID: ${missing.join(", ")}`);
      if (f?.canEdit && dirty && !(await save())) return;
      await api(`/api/forms/${id}/request-etere`, { body: {} });
      message.success(f?.canEdit ? "Đã lưu phiếu và gửi yêu cầu cấp ID Etere" : "Đã gửi yêu cầu cấp ID Etere");
      await refresh();
    },
    onError: async (e) => {
      message.error((e as Error).message);
      await refresh();
    },
  });
  const submit = useMutation({
    mutationFn: async () => {
      await form.validateFields();
      if (dirty && !(await save())) throw new Error("Chưa lưu được phiếu");
      return api<{ status: string }>(`/api/forms/${id}/submit`, { body: {} });
    },
    onSuccess: async (r) => {
      message.success(r.status === "cho_duyet_nd" ? "Đã gửi duyệt nội dung" : "Đã gửi duyệt phát sóng");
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
      const r = await api<{ id: number }>("/api/forms/programs", { body: { name, channelId: form.getFieldValue("channelId") } });
      await qc.invalidateQueries({ queryKey: ["meta"] });
      form.setFieldValue("programId", r.id);
      setDirty(true);
      setNewProgram(null);
    } catch (e) {
      message.error((e as Error).message);
    }
  }

  /** Chương trình phát trên một kênh; kênh chưa phân chương trình nào thì cho chọn tất cả. */
  const programsOf = (ch?: number) => {
    const all = meta.data?.programs ?? [];
    const own = ch ? all.filter((p) => p.channelIds.includes(ch)) : [];
    return own.length ? own : all;
  };

  function applySlot(s: FrameSlot) {
    const date = form.getFieldValue("airDate");
    // khung của thứ khác (hoặc chưa chọn ngày): lấy ngày gần nhất có thứ đó
    const base = date ?? dayjs().startOf("day");
    const next = base.add((s.weekday - weekdayOf(base) + 7) % 7, "day");
    form.setFields([
      { name: "airDate", value: next, errors: [] },
      { name: "airTime", value: dayjs().hour(Number(s.start.slice(0, 2))).minute(Number(s.start.slice(3, 5))).second(0), errors: [] },
      { name: "endTime", value: dayjs().hour(Number(s.end.slice(0, 2)) % 24).minute(Number(s.end.slice(3, 5))).second(0), errors: [] },
    ]);
    setDirty(true);
    setPicker(null);
    message.success(`Đã lấy giờ ${s.start} ngày ${next.format("DD/MM/YYYY")} từ khung tham khảo`);
  }

  async function pickFromFrame() {
    const v = form.getFieldsValue();
    if (!v.channelId) return void message.warning("Chọn Kênh sóng trước");
    try {
      const { slots } = await qc.fetchQuery(frameQuery(v.channelId));
      if (!slots.length) return void message.info("Kênh này chưa có khung phát sóng tham khảo");
      const day = v.airDate ? weekdayOf(v.airDate) : null;
      const exact = slots.filter((s) => s.weekday === day && s.programId === v.programId);
      if (exact.length === 1) applySlot(exact[0]);
      else setPicker({ slots, day, programId: v.programId });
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
  // full: khai báo + kịch bản, gửi duyệt nội dung. broadcast: kịch bản đã duyệt, chỉ còn mp3 + giờ phát, gửi duyệt phát sóng.
  const full = f.editScope === "full";
  const broadcast = f.editScope === "broadcast";
  const live = (radioType ?? f.radioType) === "truc_tiep";
  const liveMinutes = startTime && endTime ? (endTime.hour() * 60 + endTime.minute() - startTime.hour() * 60 - startTime.minute() + 1440) % 1440 : 0;
  const ready = full ? !!f.files.script : live ? !!endTime : !!f.files.tape?.durationSec;
  // file mp3 chưa qua / không đạt QC: không gửi duyệt phát sóng được (máy chủ cũng chặn)
  const qcBad = f.files.tape?.qc?.blocked ?? null;
  const blocked = !ready || (broadcast && (conflicts.length > 0 || !!qcBad));
  const programOptions = programsOf(channelId);
  const current = meta.data?.programs.find((p) => p.id === programId);
  // phiếu cũ có thể đang chọn chương trình không thuộc kênh: vẫn hiện tên
  const options = [...programOptions, ...(current && !programOptions.includes(current) ? [current] : [])].sort(byName).map((p) => ({ value: p.id, label: p.name }));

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

      {!editable && <Alert type="info" showIcon title={f.status === "hoan_thanh" ? "Phiếu đã hoàn thành." : "Phiếu đang chờ duyệt hoặc đã đóng, không thể sửa."} />}
      {broadcast && f.status === "da_duyet_nd" && <Alert type="success" showIcon title={live ? "Kịch bản đã được duyệt. Phiếu trực tiếp không bắt buộc mp3: kiểm tra giờ phát rồi bấm Gửi duyệt phát sóng." : "Kịch bản đã được duyệt. Upload file mp3 rồi bấm Gửi duyệt phát sóng."} />}
      {rejected.length > 0 && (
        <Alert
          type="error"
          showIcon
          title={broadcast ? `Bị trả lại ở bước phát sóng — ${live ? "" : "thay file mp3 hoặc "}đổi giờ phát rồi gửi lại (không phải duyệt nội dung lại)` : "Phiếu bị trả lại — sửa rồi gửi duyệt nội dung lại"}
          description={rejected.map((r) => <div key={r.slot}><b>{SLOT_LABEL[r.slot]} ({r.reviewerName}):</b> {r.comment}</div>)}
        />
      )}
      {conflicts.length > 0 && (
        <Alert
          type="error"
          showIcon
          title="Trùng giờ phát sóng cùng kênh — không thể gửi duyệt phát sóng"
          description={conflicts.map((c) => <div key={c.id + c.airStart}>{c.id} “{c.title}” {fmtAir(c.airStart)} – {hhmm(c.airEnd)} ({c.rerun ? "phát lại" : STATUS[c.status]?.label})</div>)}
        />
      )}

      <Card title="1. Khai báo phiếu">
        <Form form={form} layout="vertical" disabled={!editable} style={{ maxWidth: 760 }}
          onValuesChange={(c, v) => {
            const [changed, all] = [c as { channelId?: number }, v as { programId?: number }];
            setDirty(true);
            // đổi kênh mà chương trình đang chọn không phát trên kênh mới: chọn lại
            if (full && changed.channelId && all.programId && !programsOf(changed.channelId).some((p) => p.id === all.programId)) {
              form.setFieldValue("programId", undefined);
              message.info("Chương trình đã chọn không phát trên kênh này, hãy chọn lại");
            }
          }}
          requiredMark={(label, { required }) => <>{label}{required && <Req />}</>}>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            <Form.Item name="radioType" label="Thể loại radio" style={{ flex: "1 1 160px" }}>
              <Select options={Object.entries(RADIO_TYPE).map(([value, label]) => ({ value, label }))} />
            </Form.Item>
            <Form.Item name="channelId" label="Kênh sóng" rules={[{ required: true, message: "Chọn kênh sóng" }]} style={{ flex: "1 1 240px" }}>
              <Select placeholder="Chọn kênh" options={meta.data?.channels.map((c) => ({ value: c.id, label: c.name }))} />
            </Form.Item>
            <Form.Item label="Tên chương trình" required style={{ flex: "2 1 320px" }}>
              <Space.Compact style={{ width: "100%" }}>
                <Form.Item name="programId" noStyle rules={[{ required: true, message: "Chọn chương trình" }]}>
                  <Select disabled={!full} showSearch optionFilterProp="label" placeholder="Chọn chương trình" style={{ width: "100%" }} options={options} />
                </Form.Item>
                <Button onClick={() => setNewProgram("")} disabled={!full}>+ Thêm</Button>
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
            <Input disabled={!full} />
          </Form.Item>
          <Form.Item name="sapo" label="Giới thiệu ngắn (Sapo)" rules={[{ required: true, whitespace: true, message: "Nhập giới thiệu ngắn" }]}>
            <Input.TextArea disabled={!full} rows={3} maxLength={500} showCount />
          </Form.Item>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            <Form.Item name="airDate" label="Ngày phát sóng" rules={[{ required: true, message: "Chọn ngày" }]} style={{ flex: "1 1 140px" }}>
              <DatePicker format="DD/MM/YYYY" style={{ width: "100%" }} disabledDate={(d) => !!d && d.isBefore(dayjs().startOf("day")) && d.format("YYYY-MM-DD") !== f.airDate} />
            </Form.Item>
            <Form.Item name="radioNo" label="Số radio" style={{ flex: "1 1 70px" }}>
              <Input maxLength={50} />
            </Form.Item>
            <Form.Item label="Giờ bắt đầu" required style={{ flex: "1 1 190px" }}>
              <Space.Compact style={{ width: "100%" }}>
                <Form.Item name="airTime" noStyle rules={[{ required: true, message: "Chọn giờ" }]}>
                  <TimePicker format="HH:mm" minuteStep={1} needConfirm={false} style={{ width: "100%" }} />
                </Form.Item>
                <Button onClick={() => void pickFromFrame()}>Lấy từ khung</Button>
              </Space.Compact>
            </Form.Item>
            {live ? (
              <Form.Item name="endTime" label="Giờ kết thúc" rules={[{ required: true, message: "Chọn giờ kết thúc" }]} style={{ flex: "1 1 120px" }}>
                <TimePicker format="HH:mm" minuteStep={1} needConfirm={false} style={{ width: "100%" }} />
              </Form.Item>
            ) : null}
            <Form.Item label="Thời lượng" style={{ flex: "1 1 90px" }}>
              <Input readOnly value={live ? (liveMinutes ? fmtDuration(liveMinutes * 60) : "—") : f.radioType === "thong_thuong" && f.durationSec ? fmtDuration(f.durationSec) : "Theo mp3"} />
            </Form.Item>
            {!live && (
              <Form.Item label="Giờ kết thúc" style={{ flex: "1 1 80px" }}>
                <Input readOnly value={f.radioType === "thong_thuong" && f.airEnd ? f.airEnd.slice(11, 19) : "—"} />
              </Form.Item>
            )}
          </div>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            <Form.Item label="AssetForm Status" style={{ flex: "1 1 120px" }}>
              {/* chỉ app đối tác và nút Cấp ID Etere đổi được: làm mờ, không cho đặt con trỏ */}
              <Input disabled value={f.assetFormStatus ? "True" : "False"} />
            </Form.Item>
            <Form.Item label="AssetForm ID (MOD nhập)" style={{ flex: "1 1 200px" }}>
              <Input readOnly value={f.etereAssetId} placeholder="—" />
            </Form.Item>
            <Form.Item label="Title Etere (MOD nhập)" style={{ flex: "2 1 320px" }}>
              <Input readOnly value={f.etereTitle} placeholder="—" />
            </Form.Item>
          </div>
          {(editable || f.canRequestEtere) && (
            <Space wrap>
              {f.canRequestEtere && (
                // disabled ghi rõ true/false để không bị khóa theo Form khi phiếu đã gửi duyệt
                <Button type="primary" loading={requestEtere.isPending} onClick={() => requestEtere.mutate()} disabled={!!f.etereAssetId || f.assetFormStatus}>
                  Cấp ID Etere
                </Button>
              )}
              {editable && dirty && <Button type="primary" ghost loading={saveBtn.isPending} onClick={() => saveBtn.mutate()}>Lưu nháp</Button>}
              {f.assetFormStatus && <Typography.Text type="secondary">Đang chờ đối tác cấp AssetForm ID…</Typography.Text>}
            </Space>
          )}
        </Form>
      </Card>

      <Card title="2. Upload file vào phiếu">
        <div style={{ display: "grid", gap: 24 }}>
          {editable && <Typography.Text type="secondary">Tên file sau khi upload được tự gắn thêm _kênh_ngàygiờ, ví dụ tenchuongtrinh_fm999_20261217104810.mp3. Thay file khác thì file cũ bị xóa.</Typography.Text>}
          <FileSlot
            kind="script" title="File kịch bản (.doc, .docx — tối đa 5 MB)" required accept=".doc,.docx" formId={f.id}
            current={f.files.script} editable={full} beforeUpload={beforeUpload} onDone={async (r) => { setConflicts(r.conflicts); await refresh(); }}
          />
          <FileSlot
            kind="tape"
            title={live ? "File tape (.mp3 — tối đa 500 MB, không bắt buộc với phiếu trực tiếp)" : full ? "File tape (.mp3 — tối đa 500 MB, chưa bắt buộc khi gửi duyệt nội dung)" : "File tape (.mp3 — tối đa 500 MB)"}
            required={!full && !live} accept=".mp3,audio/mpeg" formId={f.id}
            current={f.files.tape} editable={editable} beforeUpload={beforeUpload} onDone={async (r) => { setConflicts(r.conflicts); await refresh(); }}
          />
        </div>
      </Card>

      {editable && (
        <Card title={full ? "3. Gửi duyệt nội dung" : "3. Gửi duyệt phát sóng"}>
          <Descriptions size="small" column={1} style={{ marginBottom: 12 }}>
            {full && <Descriptions.Item label="Kịch bản">{f.files.script ? "✔ Đã có" : "✘ Chưa có"}</Descriptions.Item>}
            <Descriptions.Item label="File tape">{live ? (f.files.tape ? "✔ Đã có" : "Không bắt buộc (trực tiếp)") : f.files.tape ? (f.files.tape.durationSec ? `✔ Đã có, ${fmtDuration(f.files.tape.durationSec)}` : "✘ Chưa đọc được thời lượng") : full ? "Chưa có (upload sau khi nội dung được duyệt cũng được)" : "✘ Chưa có"}</Descriptions.Item>
            {f.files.tape && <Descriptions.Item label="Kiểm tra QC">{qcBad ? <Typography.Text type="danger">✘ {qcBad}{full ? " (phải xong trước khi gửi duyệt phát sóng)" : ""}</Typography.Text> : "✔ Đạt"}</Descriptions.Item>}
            {live && <Descriptions.Item label="Giờ kết thúc">{endTime ? `✔ ${endTime.format("HH:mm")}` : "✘ Chưa nhập"}</Descriptions.Item>}
            {broadcast && <Descriptions.Item label="Trùng giờ">{conflicts.length ? "✘ Có trùng giờ cùng kênh" : "✔ Không"}</Descriptions.Item>}
          </Descriptions>
          <Popconfirm
            title={full ? "Gửi duyệt nội dung?" : "Gửi duyệt phát sóng?"}
            description={full ? "Sau khi gửi, bạn không sửa được phiếu cho đến khi có kết quả." : "Khung giờ phát được giữ từ lúc gửi. Bạn không sửa được phiếu trừ khi bị trả lại."}
            okText="Gửi duyệt" cancelText="Hủy" onConfirm={() => submit.mutate()} disabled={blocked}>
            <Button type="primary" size="large" loading={submit.isPending} disabled={blocked}>{full ? "Gửi duyệt nội dung" : "Gửi duyệt phát sóng"}</Button>
          </Popconfirm>
        </Card>
      )}

      <RerunCard formId={f.id} status={f.status} canRerun={f.canRerun} reruns={f.reruns} airEnd={f.airEnd} durationSec={f.durationSec} onChanged={() => refresh()} />

      {picker && <FramePicker {...picker} onPick={applySlot} onClose={() => setPicker(null)} />}

      <Modal open={newProgram !== null} title="Thêm chương trình mới" okText="Thêm" cancelText="Hủy" onCancel={() => setNewProgram(null)} onOk={() => void addProgram()}>
        <Input autoFocus placeholder="Tên chương trình" value={newProgram ?? ""} onChange={(e) => setNewProgram(e.target.value)} onPressEnter={() => void addProgram()} />
      </Modal>
    </Space>
  );
}

function FileSlot({ kind, title, required, accept, formId, current, editable, beforeUpload, onDone }: {
  kind: "script" | "tape"; title: string; required?: boolean; accept: string; formId: string; current: FileInfo | null; editable: boolean; beforeUpload: () => Promise<boolean>; onDone: (r: FinishResult) => Promise<void>;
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
      const md5 = kind === "tape" ? md5OfStream(file.stream(), signal) : undefined;
      const check = kind === "tape" ? startQc(file, signal) : null;
      md5?.catch(() => {}); // lỗi (nếu có) được báo khi chốt file
      const r = await uploadFile({
        formId, kind, file, durationSec, md5, resume: state, signal,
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
      if (check) void saveQc(qc, formId, r.fileId, check);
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
      <Typography.Text strong>{title}{required && <Req />}</Typography.Text>
      <div style={{ marginTop: 8 }}>
        {current ? (
          <Space orientation="vertical" size={8} style={{ width: "100%" }}>
            <Space wrap>
              <Tag color="green">v{current.version}</Tag>
              <a href={`/api/files/${current.id}/stream`} target="_blank" rel="noreferrer">{current.name}</a>
              <Typography.Text type="secondary">{fmtSize(current.size)}{current.durationSec ? ` · ${fmtDuration(current.durationSec)}` : ""}</Typography.Text>
            </Space>
            {kind === "tape" && current.md5 && <Typography.Text type="secondary" copyable={{ text: current.md5 }}>MD5: {current.md5}</Typography.Text>}
            {current.qc && <QcResult key={`qc-${current.id}`} formId={formId} fileId={current.id} qc={current.qc} />}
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
