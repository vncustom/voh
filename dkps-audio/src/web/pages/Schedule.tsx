import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Descriptions, Drawer, Space, Spin, Tabs, Tag, Typography } from "antd";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import viLocale from "@fullcalendar/core/locales/vi";
import type { EventInput } from "@fullcalendar/core";
import dayjs from "dayjs";
import { RADIO_TYPE, SLOTS, SLOT_LABEL, UPLOAD_ROLES, api } from "../api";
import { useAuth } from "../auth";
import SlotDrawer, { type SlotPick } from "../SlotDrawer";
import { STATUS, fmtDuration, fmtSize } from "../upload";
import { RESULT } from "./Review";
import { ScriptViewer } from "../ScriptViewer";
import { WaveformPlayer } from "../waveform";
import FrameSchedule from "./FrameSchedule";
import { COLOR, StatusLegend } from "../statusStyle";
import { DEFAULT_CHANNEL, frameQuery } from "../frame";
import { mergeSchedule, type LiveEvent, type RefEvent } from "../scheduleMerge";

interface Detail {
  id: string; channelName: string; programName: string; title: string; sapo: string; airStart: string | null; airEnd: string | null;
  durationSec: number | null; status: string; round: number; creatorName: string; submittedAt: string; radioNo: string; radioType: string;
  files: { script: { id: number; name: string; size: number } | null; tape: { id: number; name: string; size: number } | null };
  tapeMd5: string;
  reviews: { slot: string; result: string; reviewerName: string; comment: string; reviewedAt: string }[];
  canEdit: boolean; canReview: boolean; canOpenReview: boolean; canViewFiles: boolean;
  etereAssetId: string; etereTitle: string;
}

const VIEWS = ["timeGridWeek", "timeGridDay", "listWeek"];
const hm = (s: string) => s.slice(11, 16);

// Hai tab: lịch phát sóng thực tế (mặc định) và khung phát sóng tham khảo. Dùng chung kênh, kiểu xem, ngày trên URL.
export default function Schedule() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") === "frame" ? "frame" : "live";
  const view = VIEWS.includes(sp.get("view") ?? "") ? sp.get("view")! : "timeGridWeek";
  const update = (patch: Record<string, string | null>) =>
    setSp((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) v === null ? n.delete(k) : n.set(k, v);
      return n;
    }, { replace: true });

  return (
    <>
      <Typography.Title level={4}>Lịch phát sóng</Typography.Title>
      <Tabs
        activeKey={tab}
        onChange={(k) => update({ tab: k === "frame" ? "frame" : null, form: null })}
        items={[{ key: "live", label: "Lịch phát sóng" }, { key: "frame", label: "Khung phát sóng tham khảo" }]}
      />
      {tab === "live" ? (
        <LiveSchedule />
      ) : (
        <FrameSchedule
          channelCode={sp.get("channel") ?? DEFAULT_CHANNEL} onChannel={(code) => update({ channel: code })} view={view} date={sp.get("date") ?? undefined}
          onView={(v, date) => (sp.get("view") !== v || sp.get("date") !== date) && update({ view: v, date })}
          onOpenForm={(id) => update({ form: id })}
        />
      )}
      <DetailDrawer id={sp.get("form")} onClose={() => update({ form: null })} />
    </>
  );
}

const REF_STYLE = { bg: "#ffffff", border: "#c9d1d9", text: "#8c8c8c" };
const minutes = (e: { start: string; end: string }) => (Date.parse(e.end) - Date.parse(e.start)) / 60_000;

function LiveSchedule() {
  const [sp, setSp] = useSearchParams();
  const client = useQueryClient();
  const cal = useRef<FullCalendar>(null);
  const view = VIEWS.includes(sp.get("view") ?? "") ? sp.get("view")! : "timeGridWeek";
  const cur = useRef({ view: sp.get("view"), date: sp.get("date") });
  cur.current = { view: sp.get("view"), date: sp.get("date") };
  const [slot, setSlot] = useState<SlotPick | null>(null); // ô chưa có chương trình thực tế đang mở sidebar

  const meta = useQuery({ queryKey: ["meta"], queryFn: () => api<{ channels: { id: number; code: string; name: string }[] }>("/api/forms/meta"), staleTime: 300_000 });
  const channels = meta.data?.channels ?? [];
  // lịch luôn xem theo một kênh, mặc định FM 99.9 MHz
  const channel = channels.find((c) => c.code === sp.get("channel")) ?? channels.find((c) => c.code === DEFAULT_CHANNEL) ?? channels[0];
  const chRef = useRef(channel);
  chRef.current = channel;

  const update = (patch: Record<string, string | null>) =>
    setSp((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) v === null ? n.delete(k) : n.set(k, v);
      return n;
    }, { replace: true });

  useEffect(() => {
    cal.current?.getApi().refetchEvents();
  }, [channel?.id]);

  // Phải ổn định giữa các lần render: FullCalendar tải lại sự kiện mỗi khi prop events đổi
  const loadEvents = useCallback(async (info: { start: Date; end: Date }, ok: (e: EventInput[]) => void, fail: (e: Error) => void) => {
    const ch = chRef.current;
    if (!ch) return ok([]);
    try {
      const days: string[] = [];
      for (let d = dayjs(info.start).startOf("day"); d.isBefore(dayjs(info.end)); d = d.add(1, "day")) days.push(d.format("YYYY-MM-DD"));
      const [r, frame] = await Promise.all([
        api<{ events: LiveEvent[] }>(
          `/api/schedule?channel=${encodeURIComponent(ch.code)}&start=${dayjs(info.start).format("YYYY-MM-DD")}&end=${dayjs(info.end).format("YYYY-MM-DD")}`,
        ),
        client.fetchQuery(frameQuery(ch.id)),
      ]);
      const { actual, refs } = mergeSchedule(r.events, frame.slots, days);
      ok([
        ...actual.map((e) => {
          const c = COLOR[e.status] ?? COLOR.nhap;
          return {
            id: `${e.id}-${e.rerunId ?? 0}`, title: e.title, start: e.start, end: e.end,
            backgroundColor: c.bg, borderColor: c.border, textColor: c.text,
            classNames: e.estimated ? ["ev-est"] : [],
            extendedProps: { event: e },
          };
        }),
        ...refs.map((ref) => {
          // khung có phiếu chờ mp3: tô màu theo trạng thái phiếu, viền đứt
          const c = (ref.pending[0] && COLOR[ref.pending[0].status]) || REF_STYLE;
          return {
            id: `frame-${ref.slot.id}-${ref.start}`, title: ref.slot.programName, start: ref.start, end: ref.end,
            backgroundColor: c.bg, borderColor: c.border, textColor: c.text,
            classNames: ref.pending.length ? ["ev-est"] : ["ev-ref"],
            extendedProps: { ref },
          };
        }),
      ]);
    } catch (e) {
      fail(e as Error);
    }
  }, [client]);

  if (meta.error) return <Alert type="error" showIcon title={(meta.error as Error).message} />;
  if (!channel) return <Spin />;
  return (
    <>
      <style>{`.ev-est{border-style:dashed !important;border-width:2px !important}
        .fc .fc-event, .fc .fc-timegrid-slot, .fc .fc-timegrid-col{cursor:pointer}
        .ev{padding:1px 3px;line-height:1.2;font-size:11px;overflow:hidden;height:100%}
        .fc-timegrid-slot{height:2em !important}
        .fc-timegrid-event .fc-event-main{overflow:hidden}
        .fc-list-event .ev{font-size:13px}`}</style>
      <Space wrap style={{ marginBottom: 8 }}>
        {channels.map((c) => (
          <Button key={c.id} type={channel.id === c.id ? "primary" : "default"} shape="round" onClick={() => update({ channel: c.code })}>{c.name}</Button>
        ))}
      </Space>
      <StatusLegend empty={REF_STYLE} emptyLabel="Khung tham khảo (chưa có file)" dashedLabel="Đã có phiếu, chưa có mp3" />
      <FullCalendar
        ref={cal}
        plugins={[timeGridPlugin, listPlugin, interactionPlugin]}
        locales={[viLocale]}
        locale="vi"
        firstDay={1}
        initialView={view}
        initialDate={sp.get("date") ?? undefined}
        headerToolbar={{ left: "prev,next today", center: "title", right: "timeGridWeek,timeGridDay,listWeek" }}
        buttonText={{ today: "Hôm nay", week: "Tuần", day: "Ngày", list: "Lịch biểu" }}
        allDaySlot={false}
        nowIndicator
        slotMinTime="00:00:00"
        slotMaxTime="24:00:00"
        scrollTime="06:00:00"
        scrollTimeReset={false}
        slotDuration="00:15:00"
        slotLabelInterval="00:30"
        slotLabelFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        eventMinHeight={14}
        height="max(420px, calc(100vh - 350px))"
        events={loadEvents}
        datesSet={(a) => {
          const date = dayjs(a.view.currentStart).format("YYYY-MM-DD");
          if (cur.current.view !== a.view.type || cur.current.date !== date) update({ view: a.view.type, date });
        }}
        eventClick={(i) => {
          const { event, ref } = i.event.extendedProps as { event?: LiveEvent; ref?: RefEvent };
          if (event) update({ form: event.id });
          else if (ref?.pending.length === 1) update({ form: ref.pending[0].id });
          else if (ref) {
            setSlot({
              channelId: channel.id, channelName: channel.name,
              date: ref.start.slice(0, 10), start: hm(ref.start), end: ref.slot.end,
              programId: ref.slot.programId, programName: ref.slot.programName, pending: ref.pending,
            });
          }
        }}
        dateClick={(i) => {
          // ô giờ không có khung tham khảo lẫn chương trình nào
          const at = dayjs(i.date);
          setSlot({ channelId: channel.id, channelName: channel.name, date: at.format("YYYY-MM-DD"), start: at.format("HH:mm"), end: null, pending: [] });
        }}
        eventDidMount={(i) => {
          const { event, ref } = i.event.extendedProps as { event?: LiveEvent; ref?: RefEvent };
          i.el.title = ref
            ? [`${ref.slot.programName} (khung ${ref.slot.start} – ${ref.slot.end}) — bấm để xem`, ...ref.pending.map((f) => `${f.id} · ${STATUS[f.status]?.label} · chưa có mp3 · ${f.title}`)].join("\n")
            : event ? `${event.id} · ${event.programName} · ${event.title}${event.rerunId ? " · Phát lại" : ""}` : "";
        }}
        eventContent={(a) => {
          const { event, ref } = a.event.extendedProps as { event?: LiveEvent; ref?: RefEvent };
          const short = minutes({ start: a.event.startStr, end: a.event.endStr }) < 30; // khối thấp: chỉ một dòng
          if (ref) {
            const waiting = ref.pending.map((f) => <div key={f.id}>{f.id} · chưa có mp3</div>);
            return (
              <div className="ev">
                <b>{a.timeText}</b> <span style={{ fontWeight: 600 }}>{ref.slot.programName}</span>
                {short ? null : waiting}
              </div>
            );
          }
          if (!event) return undefined;
          return (
            <div className="ev">
              <b>{a.timeText}</b> {event.rerunId ? <i>[Phát lại] </i> : null}
              {short ? <b>{event.programName}</b> : <><div style={{ fontWeight: 600 }}>{event.programName}</div><div>{event.title}</div></>}
            </div>
          );
        }}
        noEventsContent="Không có chương trình nào"
      />
      <SlotDrawer slot={slot} onClose={() => setSlot(null)} onOpenForm={(id) => { setSlot(null); update({ form: id }); }} />
    </>
  );
}

function DetailDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ["sched-detail", id], enabled: !!id, queryFn: () => api<{ form: Detail }>(`/api/schedule/${id}`) });
  const f = q.data?.form;
  const st = f ? STATUS[f.status] : null;
  const { has } = useAuth();
  // trang chi tiết phiếu: người có vai trò Upload xem được phiếu thì vào /upload, còn lại vào trang duyệt
  const href = !f ? null : f.canViewFiles && has(...UPLOAD_ROLES) ? `/upload/${f.id}` : f.canOpenReview ? `/review/${f.id}` : null;
  const linked = (text: string) => (href ? <Link to={href} title={`Mở phiếu ${f?.id}`}>{text}</Link> : text);
  return (
    <Drawer open={!!id} onClose={onClose} size={Math.min(640, window.innerWidth)} title={f ? `${f.channelName} · ${f.airStart ? `${f.airStart.slice(8, 10)}/${f.airStart.slice(5, 7)}/${f.airStart.slice(0, 4)}` : ""}` : "Chi tiết"} destroyOnHidden>
      {q.isLoading && <Spin />}
      {q.error && <Alert type="error" showIcon title={(q.error as Error).message} />}
      {f && (
        <Space orientation="vertical" size={16} style={{ width: "100%" }}>
          <div>
            <Typography.Title level={4} style={{ margin: 0 }}>{linked(f.title || f.programName || f.id)}</Typography.Title>
            <Space style={{ marginTop: 6 }}>
              <Tag color="blue">{f.id}</Tag>
              <Tag color={st?.color}>{st?.label}</Tag>
              {f.airStart && <Typography.Text type="secondary">{hm(f.airStart)}{f.airEnd ? ` – ${hm(f.airEnd)}` : ""}{f.durationSec ? ` (${fmtDuration(f.durationSec)})` : ""}</Typography.Text>}
            </Space>
          </div>
          <Descriptions size="small" column={1} bordered>
            <Descriptions.Item label="Chương trình">{linked(f.programName)}</Descriptions.Item>
            <Descriptions.Item label="Thể loại radio">{RADIO_TYPE[f.radioType]}</Descriptions.Item>
            <Descriptions.Item label="Người tạo">{f.creatorName}</Descriptions.Item>
            {!!f.radioNo && <Descriptions.Item label="Số radio">{f.radioNo}</Descriptions.Item>}
            {!!f.etereAssetId && <Descriptions.Item label="AssetForm ID">{f.etereAssetId}</Descriptions.Item>}
            {!!f.etereTitle && <Descriptions.Item label="Title Etere">{f.etereTitle}</Descriptions.Item>}
            {!!f.tapeMd5 && <Descriptions.Item label="MD5 file mp3"><Typography.Text copyable>{f.tapeMd5}</Typography.Text></Descriptions.Item>}
            {!!f.sapo && <Descriptions.Item label="Giới thiệu"><span style={{ whiteSpace: "pre-wrap" }}>{f.sapo}</span></Descriptions.Item>}
          </Descriptions>

          {f.status !== "nhap" && (
            <div>
              <Typography.Text strong>Người duyệt</Typography.Text>
              <div style={{ marginTop: 6, display: "grid", gap: 6 }}>
                {SLOTS.map((s) => {
                  const r = f.reviews.find((x) => x.slot === s);
                  const res = RESULT[r?.result ?? "chua"];
                  return (
                    <div key={s} style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                      <span style={{ width: 140 }}>{SLOT_LABEL[s]}</span>
                      <Tag color={res.color} style={{ margin: 0 }}>{res.label}</Tag>
                      {r && r.result !== "chua" && <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.reviewerName} · {new Date(r.reviewedAt).toLocaleString("vi-VN")}</Typography.Text>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <Typography.Text strong>File</Typography.Text>
            {f.canViewFiles ? (
              <Space orientation="vertical" style={{ width: "100%", marginTop: 6 }}>
                {f.files.script && (
                  <>
                    <div>Kịch bản: {f.files.script.name} <Typography.Text type="secondary">({fmtSize(f.files.script.size)})</Typography.Text></div>
                    <ScriptViewer key={f.files.script.id} fileId={f.files.script.id} />
                  </>
                )}
                {f.files.tape && (
                  <>
                    <WaveformPlayer key={f.files.tape.id} fileId={f.files.tape.id} size={f.files.tape.size} />
                    <Button href={`/api/files/${f.files.tape.id}/download`}>Tải xuống mp3 ({fmtSize(f.files.tape.size)})</Button>
                  </>
                )}
                {!f.files.script && !f.files.tape && <Typography.Text type="secondary">Chưa có file</Typography.Text>}
              </Space>
            ) : (
              <div><Typography.Text type="secondary">Chỉ người tạo phiếu và người kiểm duyệt xem được file khi phiếu chưa hoàn thành.</Typography.Text></div>
            )}
          </div>

          <Space>
            {f.canEdit && <Link to={`/upload/${f.id}`}><Button type="primary">Mở phiếu</Button></Link>}
            {f.canOpenReview && <Link to={`/review/${f.id}`}><Button type={f.canReview ? "primary" : "default"}>{f.canReview ? "Đi tới duyệt" : "Xem trang duyệt"}</Button></Link>}
          </Space>
        </Space>
      )}
    </Drawer>
  );
}
