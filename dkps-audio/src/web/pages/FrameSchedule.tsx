import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, AutoComplete, Button, Checkbox, Form, Modal, Popconfirm, Space, Tag, TimePicker, Typography, message } from "antd";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import viLocale from "@fullcalendar/core/locales/vi";
import type { EventInput } from "@fullcalendar/core";
import dayjs, { type Dayjs } from "dayjs";
import { api } from "../api";
import { WEEKDAYS, byName, frameQuery, weekdayOf, type FrameSlot } from "../frame";
import { COLOR, StatusLegend } from "../statusStyle";
import { STATUS } from "../upload";

interface Meta { channels: { id: number; code: string; name: string }[]; programs: { id: number; name: string; channelIds: number[] }[] }
/** Phiếu thật trên lịch phát sóng (rút gọn). */
interface Booked { id: string; programId: number | null; status: string; title: string; start: string; end: string; estimated: boolean }
/** Khung đang sửa; id = undefined là thêm mới. `forms`: phiếu đang nằm trong khung ở ngày được bấm. */
interface Draft { id?: number; weekday: number; start: string; end: string; programName: string; programId?: number; forms?: Booked[] }

// Một khung có nhiều phiếu: lấy màu của phiếu đi xa nhất trong quy trình.
const RANK = ["nhap", "tra_lai", "cho_duyet_nd", "da_duyet_nd", "cho_duyet_ps", "dat_chuan", "hoan_thanh"];
const EMPTY = { bg: "#ffffff", border: "#c9d1d9", text: "#262626" };

const toTime = (s: string) => dayjs().hour(Number(s.slice(0, 2)) % 24).minute(Number(s.slice(3, 5))).second(0);

// Để ngoài component: object mới ở mỗi lần vẽ làm FullCalendar tính lại và cuộn về đầu.
const PLUGINS = [timeGridPlugin, listPlugin, interactionPlugin];
const LOCALES = [viLocale];
const TOOLBAR = { left: "prev,next today", center: "title", right: "timeGridWeek,timeGridDay,listWeek" };
const BUTTONS = { today: "Hôm nay", week: "Tuần", day: "Ngày", list: "Lịch biểu" };
const TIME = { hour: "2-digit", minute: "2-digit", hour12: false } as const;

export default function FrameSchedule({ channelCode, onChannel, view, date, onView, onOpenForm }: {
  channelCode: string; onChannel: (code: string) => void; view: string; date?: string; onView: (view: string, date: string) => void;
  onOpenForm: (id: string) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const meta = useQuery({ queryKey: ["meta"], queryFn: () => api<Meta>("/api/forms/meta"), staleTime: 300_000 });
  const channel = meta.data?.channels.find((c) => c.code === channelCode) ?? meta.data?.channels[0];
  const q = useQuery({ ...frameQuery(channel?.id ?? 0), enabled: !!channel });
  const slots = q.data?.slots;
  const canEdit = q.data?.canEdit ?? false;

  // phiếu đã đăng ký trong khoảng ngày đang xem, để tô màu khung theo trạng thái
  // chuỗi "ngàyđầu,ngàycuối": datesSet được gọi lại sau mỗi lần vẽ, giá trị không đổi thì React không vẽ tiếp
  const [range, setRange] = useState("");
  const [from, to] = range.split(",");
  const booked = useQuery({
    queryKey: ["frame-forms", channel?.code, range],
    enabled: !!channel && !!range,
    queryFn: () => api<{ events: Booked[] }>(`/api/schedule?channel=${encodeURIComponent(channel!.code)}&start=${from}&end=${to}`),
    refetchInterval: 60_000,
  });
  const forms = booked.data?.events;

  // Khung mẫu theo thứ -> sự kiện cho đúng những ngày đang xem. Phải ổn định giữa các lần render.
  const events = useMemo(
    () => (info: { start: Date; end: Date }, ok: (e: EventInput[]) => void) => {
      const out: EventInput[] = [];
      for (let d = dayjs(info.start).startOf("day"); d.isBefore(dayjs(info.end)); d = d.add(1, "day")) {
        const day = d.format("YYYY-MM-DD");
        for (const s of slots ?? []) {
          if (s.weekday !== weekdayOf(d)) continue;
          const start = `${day}T${s.start}:00`;
          const end = s.end === "24:00" ? `${d.add(1, "day").format("YYYY-MM-DD")}T00:00:00` : `${day}T${s.end}:00`;
          // phiếu cùng chương trình, có giờ phát chạm vào khung này
          const mine = (forms ?? [])
            .filter((f) => f.programId === s.programId && f.start < end && f.end > start)
            .sort((a, b) => RANK.indexOf(b.status) - RANK.indexOf(a.status));
          const c = (mine[0] && COLOR[mine[0].status]) || EMPTY;
          out.push({
            id: `${s.id}-${day}`, title: s.programName, start, end,
            backgroundColor: c.bg, borderColor: c.border, textColor: c.text,
            classNames: mine[0]?.estimated ? ["ev-est"] : mine.length ? ["has-form"] : [],
            extendedProps: { slot: s, forms: mine },
          });
        }
      }
      ok(out);
    },
    [slots, forms],
  );

  // Ban Chương trình: mở cửa sổ sửa khung (kèm danh sách phiếu). Người khác: mở chi tiết phiếu trong khung.
  const open = (s: FrameSlot, mine: Booked[]) => {
    if (canEdit) setDraft({ id: s.id, weekday: s.weekday, start: s.start, end: s.end, programName: s.programName, programId: s.programId, forms: mine });
    else if (mine[0]) onOpenForm(mine[0].id);
  };

  return (
    <>
      <style>{`.frame-cal .fc-timegrid-slot{height:2em !important}
        .frame-cal .fc-timegrid-event .fc-event-main{overflow:hidden}
        .frame-cal .fc-event.has-form, .frame-cal .fc-event.ev-est, .frame-cal.can-edit .fc-event{cursor:pointer}
        .frame-cal .fc-event.has-form, .frame-cal .fc-event.ev-est{border-width:2px}
        .frame-cal .fc-event.ev-est{border-style:dashed !important}
        .frame-cal .fr{font-size:11px;line-height:1.15;padding:0 3px;overflow:hidden;height:100%}`}</style>
      <Space wrap style={{ marginBottom: 8 }}>
        {meta.data?.channels.map((c) => (
          <Button key={c.id} type={channel?.id === c.id ? "primary" : "default"} shape="round" onClick={() => onChannel(c.code)}>{c.name}</Button>
        ))}
        {canEdit && <Button onClick={() => setDraft({ weekday: 1, start: "06:00", end: "06:30", programName: "" })}>+ Thêm khung giờ</Button>}
      </Space>
      <div style={{ marginBottom: 8 }}>
        <Typography.Text type="secondary">
          Khung tham khảo lặp lại hằng tuần; màu cho biết tình trạng phiếu của chương trình trong ngày đang xem, bấm vào khung có màu để xem phiếu.
          {canEdit && " Bấm vào khung để sửa, hoặc kéo chọn vùng trống để thêm."}
        </Typography.Text>
      </div>
      <StatusLegend empty={EMPTY} />
      {q.error && <Alert type="error" showIcon title={(q.error as Error).message} />}
      {booked.error && <Alert type="error" showIcon title={(booked.error as Error).message} />}
      {slots && !slots.length && <Alert type="info" showIcon style={{ marginBottom: 8 }} title={`Kênh ${channel?.name} chưa có khung phát sóng tham khảo.`} />}
      <div className={`frame-cal${canEdit ? " can-edit" : ""}`}>
        <FullCalendar
          plugins={PLUGINS}
          locales={LOCALES}
          locale="vi"
          firstDay={1}
          initialView={view}
          initialDate={date}
          headerToolbar={TOOLBAR}
          buttonText={BUTTONS}
          weekNumbers
          weekText="Tuần"
          allDaySlot={false}
          nowIndicator
          scrollTime="05:00:00"
          scrollTimeReset={false}
          slotDuration="00:15:00"
          slotLabelInterval="00:15"
          slotLabelFormat={TIME}
          eventTimeFormat={TIME}
          eventMinHeight={8}
          height="max(420px, calc(100vh - 400px))"
          events={events}
          datesSet={(a) => {
            setRange(`${dayjs(a.view.activeStart).format("YYYY-MM-DD")},${dayjs(a.view.activeEnd).format("YYYY-MM-DD")}`);
            onView(a.view.type, dayjs(a.view.currentStart).format("YYYY-MM-DD"));
          }}
          selectable={canEdit}
          selectMirror
          select={(i) => {
            const start = dayjs(i.start);
            const end = dayjs(i.end);
            setDraft({ weekday: weekdayOf(start), start: start.format("HH:mm"), end: end.isAfter(start, "day") ? "24:00" : end.format("HH:mm"), programName: "" });
          }}
          eventClick={(i) => open(i.event.extendedProps.slot as FrameSlot, i.event.extendedProps.forms as Booked[])}
          eventDidMount={(i) => {
            const s = i.event.extendedProps.slot as FrameSlot | undefined;
            if (!s) return;
            const mine = (i.event.extendedProps.forms ?? []) as Booked[];
            i.el.title = [`${s.programName} (${s.start} – ${s.end})`, ...mine.map((f) => `${f.id} · ${STATUS[f.status]?.label} · ${f.title}`)].join("\n");
          }}
          eventContent={(a) => {
            const s = a.event.extendedProps.slot as FrameSlot | undefined;
            if (!s) return undefined; // khung nháp khi đang kéo chọn
            if (a.view.type.startsWith("list")) return <>{s.programName}</>;
            return <div className="fr"><b>{s.programName}</b></div>;
          }}
          noEventsContent="Chưa có khung phát sóng tham khảo"
        />
      </div>
      {draft && channel && (
        <SlotModal key={`${draft.id ?? "new"}-${draft.weekday}-${draft.start}`} draft={draft} channel={channel} slots={slots ?? []} programs={meta.data?.programs ?? []} onClose={() => setDraft(null)}
          onOpenForm={(id) => { setDraft(null); onOpenForm(id); }} />
      )}
    </>
  );
}

function SlotModal({ draft, channel, slots, programs, onClose, onOpenForm }: {
  draft: Draft; channel: { id: number; name: string }; slots: FrameSlot[]; programs: Meta["programs"]; onClose: () => void;
  onOpenForm: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [form] = Form.useForm<{ program: string; weekdays: number[]; start: Dayjs; end: Dayjs }>();
  const [busy, setBusy] = useState(false);
  const checked = Form.useWatch("weekdays", form) ?? [draft.weekday];
  // các thứ khác đang có đúng chương trình này, đúng giờ này
  const twins = draft.id
    ? slots.filter((s) => s.id !== draft.id && s.programId === draft.programId && s.start === draft.start && s.end === draft.end).map((s) => s.weekday).sort()
    : [];
  const removing = [draft.weekday, ...twins.filter((d) => checked.includes(d))].sort();
  const names = (days: number[]) => days.map((d) => WEEKDAYS[d - 1]).join(", ");

  // chương trình của kênh đứng trước
  const onChannel = programs.filter((p) => p.channelIds.includes(channel.id)).sort(byName);
  const others = programs.filter((p) => !p.channelIds.includes(channel.id)).sort(byName);
  const options = [
    { label: `Chương trình của ${channel.name}`, options: onChannel.map((p) => ({ value: p.name })) },
    { label: "Chương trình kênh khác", options: others.map((p) => ({ value: p.name })) },
  ].filter((g) => g.options.length);

  const done = async (text: string) => {
    await qc.invalidateQueries({ queryKey: ["frame", channel.id] });
    await qc.invalidateQueries({ queryKey: ["meta"] });
    await qc.invalidateQueries({ queryKey: ["catalog"] });
    message.success(text);
    onClose();
  };
  const run = async (fn: () => Promise<unknown>, text: string) => {
    setBusy(true);
    try {
      await fn();
      await done(text);
    } catch (e) {
      message.error((e as Error).message);
      await qc.invalidateQueries({ queryKey: ["frame", channel.id] });
    } finally {
      setBusy(false);
    }
  };

  async function save() {
    const v = await form.validateFields();
    const name = v.program.replace(/\s+/g, " ").trim().normalize("NFC");
    const known = programs.find((p) => p.name.toLocaleLowerCase("vi") === name.toLocaleLowerCase("vi"));
    const end = v.end.format("HH:mm");
    await run(
      () => api("/api/frame/slots", {
        body: {
          channelId: channel.id, weekdays: v.weekdays, start: v.start.format("HH:mm"), end: end === "00:00" ? "24:00" : end,
          programId: known?.id, programName: known ? undefined : name, replaceId: draft.id,
        },
      }),
      "Đã lưu khung giờ",
    );
  }

  return (
    <Modal
      open onCancel={onClose} destroyOnHidden
      title={`${draft.id ? "Sửa" : "Thêm"} khung giờ — ${channel.name}`}
      footer={
        <div style={{ display: "flex", gap: 8 }}>
          {draft.id && (
            <Popconfirm
              title="Xóa khung giờ?" description={`Xóa ở: ${names(removing)}`} okText="Xóa" cancelText="Không"
              onConfirm={() => run(() => api(`/api/frame/slots/${draft.id}?days=${removing.join(",")}`, { method: "DELETE" }), "Đã xóa khung giờ")}
            >
              <Button danger disabled={busy}>Xóa</Button>
            </Popconfirm>
          )}
          <div style={{ flex: 1 }} />
          <Button onClick={onClose}>Hủy</Button>
          <Button type="primary" loading={busy} onClick={() => void save()}>Lưu</Button>
        </div>
      }
    >
      {!!draft.forms?.length && (
        <div style={{ marginBottom: 12 }}>
          <Typography.Text strong>Phiếu trong khung này</Typography.Text>
          {draft.forms.map((f) => (
            <div key={f.id} style={{ display: "flex", gap: 8, alignItems: "baseline", marginTop: 4 }}>
              <Button size="small" onClick={() => onOpenForm(f.id)}>Xem {f.id}</Button>
              <Tag color={STATUS[f.status]?.color} style={{ margin: 0 }}>{STATUS[f.status]?.label}</Tag>
              <span>{f.title}</span>
            </div>
          ))}
        </div>
      )}
      <Form form={form} layout="vertical" initialValues={{ program: draft.programName, weekdays: [draft.weekday], start: toTime(draft.start), end: toTime(draft.end) }}>
        <Form.Item name="program" label="Chương trình" rules={[{ required: true, whitespace: true, min: 2, message: "Chọn hoặc gõ tên chương trình" }]} extra="Gõ tên mới nếu chưa có trong danh sách.">
          <AutoComplete options={options} showSearch={{ filterOption: (input, o) => String((o as { value?: string })?.value ?? "").toLocaleLowerCase("vi").includes(input.toLocaleLowerCase("vi")) }} />
        </Form.Item>
        <Space>
          <Form.Item name="start" label="Bắt đầu" rules={[{ required: true, message: "Chọn giờ" }]}>
            <TimePicker format="HH:mm" needConfirm={false} />
          </Form.Item>
          <Form.Item name="end" label="Kết thúc (00:00 = hết ngày)" rules={[{ required: true, message: "Chọn giờ" }]}>
            <TimePicker format="HH:mm" needConfirm={false} />
          </Form.Item>
        </Space>
        <Form.Item name="weekdays" label="Áp dụng cho" rules={[{ required: true, type: "array", min: 1, message: "Chọn ít nhất một thứ" }]} style={{ marginBottom: 4 }}>
          <Checkbox.Group options={WEEKDAYS.map((label, i) => ({ value: i + 1, label }))} />
        </Form.Item>
        {twins.length > 0 && (
          <Typography.Text type="secondary">
            Cùng chương trình, cùng giờ còn có: {names(twins)}.{" "}
            <Button type="link" size="small" style={{ padding: 0 }} onClick={() => form.setFieldValue("weekdays", [...new Set([draft.weekday, ...twins])])}>Chọn cả</Button>
          </Typography.Text>
        )}
      </Form>
    </Modal>
  );
}
