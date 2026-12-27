import { useCallback, useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Descriptions, Drawer, Space, Spin, Tabs, Tag, Typography } from "antd";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import viLocale from "@fullcalendar/core/locales/vi";
import type { EventInput } from "@fullcalendar/core";
import dayjs from "dayjs";
import { SLOTS, SLOT_LABEL, api } from "../api";
import { useAuth } from "../auth";
import { STATUS, fmtDuration, fmtSize } from "../upload";
import { RESULT } from "./Review";
import { ScriptViewer } from "../ScriptViewer";
import { WaveformPlayer } from "../waveform";
import FrameSchedule from "./FrameSchedule";

interface Ev {
  id: string; title: string; programName: string; channelCode: string; channelName: string; status: string; creatorName: string;
  start: string; end: string; estimated: boolean;
}
interface Detail {
  id: string; channelName: string; programName: string; title: string; sapo: string; airStart: string | null; airEnd: string | null;
  durationSec: number | null; status: string; round: number; creatorName: string; submittedAt: string; radioNo: string;
  files: { script: { id: number; name: string; size: number } | null; tape: { id: number; name: string; size: number } | null };
  tapeMd5: string;
  reviews: { slot: string; result: string; reviewerName: string; comment: string; reviewedAt: string }[];
  canEdit: boolean; canReview: boolean; canOpenReview: boolean; canViewFiles: boolean;
  etereAssetId: string; etereTitle: string;
}

const COLOR: Record<string, { bg: string; border: string; text: string }> = {
  nhap: { bg: "#f0f0f0", border: "#bfbfbf", text: "#434343" },
  cho_duyet_nd: { bg: "#e6f4ff", border: "#1677ff", text: "#003a8c" },
  da_duyet_nd: { bg: "#e6fffb", border: "#13c2c2", text: "#00474f" },
  cho_duyet_ps: { bg: "#fff1e0", border: "#fa8c16", text: "#873800" },
  dat_chuan: { bg: "#f9f0ff", border: "#722ed1", text: "#22075e" },
  hoan_thanh: { bg: "#e6f7e1", border: "#52c41a", text: "#135200" },
  tra_lai: { bg: "#fff1f0", border: "#f5222d", text: "#820014" },
};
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
          channelCode={sp.get("channel") ?? ""} onChannel={(code) => update({ channel: code })} view={view} date={sp.get("date") ?? undefined}
          onView={(v, date) => (sp.get("view") !== v || sp.get("date") !== date) && update({ view: v, date })}
        />
      )}
    </>
  );
}

function LiveSchedule() {
  const [sp, setSp] = useSearchParams();
  const { has } = useAuth();
  const cal = useRef<FullCalendar>(null);
  const channel = sp.get("channel") ?? "all";
  const view = VIEWS.includes(sp.get("view") ?? "") ? sp.get("view")! : "timeGridWeek";
  const open = sp.get("form");
  const chRef = useRef(channel);
  chRef.current = channel;
  const cur = useRef({ view: sp.get("view"), date: sp.get("date") });
  cur.current = { view: sp.get("view"), date: sp.get("date") };

  const meta = useQuery({ queryKey: ["meta"], queryFn: () => api<{ channels: { id: number; code: string; name: string }[] }>("/api/forms/meta"), staleTime: 300_000 });

  const update = (patch: Record<string, string | null>) =>
    setSp((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) v === null ? n.delete(k) : n.set(k, v);
      return n;
    }, { replace: true });

  useEffect(() => {
    cal.current?.getApi().refetchEvents();
  }, [channel]);

  // Phải ổn định giữa các lần render: FullCalendar tải lại sự kiện mỗi khi prop events đổi
  const loadEvents = useCallback(async (info: { start: Date; end: Date }, ok: (e: EventInput[]) => void, fail: (e: Error) => void) => {
    try {
      const r = await api<{ events: Ev[] }>(
        `/api/schedule?channel=${encodeURIComponent(chRef.current)}&start=${dayjs(info.start).format("YYYY-MM-DD")}&end=${dayjs(info.end).format("YYYY-MM-DD")}`,
      );
      ok(
        r.events.map((e) => {
          const c = COLOR[e.status] ?? COLOR.nhap;
          return {
            id: e.id, title: e.title, start: e.start, end: e.end,
            backgroundColor: c.bg, borderColor: c.border, textColor: c.text,
            classNames: e.estimated ? ["ev-est"] : [],
            extendedProps: { program: e.programName, channelCode: e.channelCode, creator: e.creatorName, status: e.status },
          };
        }),
      );
    } catch (e) {
      fail(e as Error);
    }
  }, []);

  return (
    <>
      <style>{`.ev-est{border-style:dashed !important;border-width:2px !important}
        .fc .fc-event{cursor:pointer}
        .ev{padding:1px 3px;line-height:1.25;font-size:12px;overflow:hidden;height:100%}
        .fc-timegrid-slot{height:2.6em !important}
        .fc-timegrid-event .fc-event-main{overflow:hidden}
        .fc-list-event .ev{font-size:13px}`}</style>
      <Space wrap style={{ marginBottom: 8 }}>
        <Button type={channel === "all" ? "primary" : "default"} shape="round" onClick={() => update({ channel: null })}>Tất cả kênh</Button>
        {meta.data?.channels.map((c) => (
          <Button key={c.id} type={channel === c.code ? "primary" : "default"} shape="round" onClick={() => update({ channel: c.code })}>{c.name}</Button>
        ))}
      </Space>
      <div style={{ marginBottom: 8, display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12 }}>
        <b>Chú thích màu:</b>
        {Object.entries(COLOR).map(([k, c]) => (
          <span key={k}><span style={{ display: "inline-block", width: 12, height: 12, background: c.bg, border: `2px solid ${c.border}`, borderRadius: 2, verticalAlign: "-2px", marginRight: 4 }} />{STATUS[k].label}</span>
        ))}
        <span><span style={{ display: "inline-block", width: 12, height: 12, border: "2px dashed #8c8c8c", borderRadius: 2, verticalAlign: "-2px", marginRight: 4 }} />Chưa có mp3 (tạm 30 phút)</span>
      </div>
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
        slotDuration="00:30:00"
        slotLabelFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        height="max(420px, calc(100vh - 350px))"
        expandRows
        events={loadEvents}
        datesSet={(a) => {
          const date = dayjs(a.view.currentStart).format("YYYY-MM-DD");
          if (cur.current.view !== a.view.type || cur.current.date !== date) update({ view: a.view.type, date });
        }}
        eventClick={(i) => update({ form: i.event.id })}
        eventContent={(a) => {
          const p = a.event.extendedProps as { program: string; channelCode: string; status: string };
          return (
            <div className="ev">
              <b>{a.timeText}</b> {channel === "all" && p.channelCode ? <i>[{p.channelCode}] </i> : null}
              <div style={{ fontWeight: 600 }}>{p.program}</div>
              <div>{a.event.title}</div>
            </div>
          );
        }}
        noEventsContent="Không có chương trình nào"
      />
      <DetailDrawer id={open} onClose={() => update({ form: null })} />
    </>
  );
}

function DetailDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ["sched-detail", id], enabled: !!id, queryFn: () => api<{ form: Detail }>(`/api/schedule/${id}`) });
  const f = q.data?.form;
  const st = f ? STATUS[f.status] : null;
  return (
    <Drawer open={!!id} onClose={onClose} size={Math.min(640, window.innerWidth)} title={f ? `${f.channelName} · ${f.airStart ? `${f.airStart.slice(8, 10)}/${f.airStart.slice(5, 7)}/${f.airStart.slice(0, 4)}` : ""}` : "Chi tiết"} destroyOnHidden>
      {q.isLoading && <Spin />}
      {q.error && <Alert type="error" showIcon title={(q.error as Error).message} />}
      {f && (
        <Space orientation="vertical" size={16} style={{ width: "100%" }}>
          <div>
            <Typography.Title level={4} style={{ margin: 0 }}>{f.title}</Typography.Title>
            <Space style={{ marginTop: 6 }}>
              <Tag color="blue">{f.id}</Tag>
              <Tag color={st?.color}>{st?.label}</Tag>
              {f.airStart && <Typography.Text type="secondary">{hm(f.airStart)}{f.airEnd ? ` – ${hm(f.airEnd)}` : ""}{f.durationSec ? ` (${fmtDuration(f.durationSec)})` : ""}</Typography.Text>}
            </Space>
          </div>
          <Descriptions size="small" column={1} bordered>
            <Descriptions.Item label="Chương trình">{f.programName}</Descriptions.Item>
            <Descriptions.Item label="Người tạo">{f.creatorName}</Descriptions.Item>
            {f.radioNo && <Descriptions.Item label="Số radio">{f.radioNo}</Descriptions.Item>}
            {f.etereAssetId && <Descriptions.Item label="AssetForm ID">{f.etereAssetId}</Descriptions.Item>}
            {f.etereTitle && <Descriptions.Item label="Title Etere">{f.etereTitle}</Descriptions.Item>}
            {f.tapeMd5 && <Descriptions.Item label="MD5 file mp3"><Typography.Text copyable>{f.tapeMd5}</Typography.Text></Descriptions.Item>}
            {f.sapo && <Descriptions.Item label="Giới thiệu"><span style={{ whiteSpace: "pre-wrap" }}>{f.sapo}</span></Descriptions.Item>}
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
