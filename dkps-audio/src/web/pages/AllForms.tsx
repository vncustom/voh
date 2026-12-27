import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Checkbox, DatePicker, Input, Select, Space, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import { SLOTS, api, type Slot } from "../api";
import { STATUS, fmtDuration } from "../upload";
import { LiveTag } from "../statusStyle";

interface Row {
  id: string; channelName: string; programName: string; title: string; airDate: string | null; airTime: string | null; durationSec: number | null;
  status: string; radioType: string; creatorName: string; updatedByName: string; createdAt: string; updatedAt: string; submittedAt: string; etereAssetId: string;
  approvals: Partial<Record<Slot, { result: string; name: string }>>;
}
interface Filters { q: string; channel?: string; status?: string; from?: string; to?: string; etere?: string }

const SHORT_SLOT: Record<Slot, string> = { noi_dung: "Nội dung", kiem_tra_ps: "Kiểm tra PS", duyet_ps: "Duyệt PS" };
const dateTime = (v: string) => (v ? dayjs(v).format("DD/MM/YYYY HH:mm") : "—");

/** Một dòng "Nhãn: giá trị" trong ô nhiều dòng. */
const Line = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="af-line"><b>{label}:</b> {children}</div>
);

/** Còn bao lâu đến giờ lên sóng (giờ Việt Nam). */
function OnAir({ row, now }: { row: Row; now: number }) {
  if (!row.airDate || !row.airTime || row.status === "huy") return <>—</>;
  const start = Date.parse(`${row.airDate}T${row.airTime.slice(0, 5)}:00+07:00`);
  if (now >= start && now < start + (row.durationSec ?? 0) * 1000) return <Tag color="red">Đang phát</Tag>;
  const min = Math.floor(Math.abs(start - now) / 60_000);
  const [d, h, m] = [Math.floor(min / 1440), Math.floor((min % 1440) / 60), min % 60];
  const span = d ? `${d} ngày${h ? ` ${h} giờ` : ""}` : h ? `${h} giờ${m ? ` ${m} phút` : ""}` : `${m} phút`;
  return start > now ? <b>{span} tới</b> : <Typography.Text type="secondary">Đã qua {span}</Typography.Text>;
}

export default function AllForms() {
  const nav = useNavigate();
  const [draft, setDraft] = useState<Filters>({ q: "" });
  const [f, setF] = useState<Filters>({ q: "" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const meta = useQuery({ queryKey: ["meta"], queryFn: () => api<{ channels: { code: string; name: string }[] }>("/api/forms/meta"), staleTime: 300_000 });

  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) params.set(k, v);
  const { data, isLoading, error } = useQuery({
    queryKey: ["forms-all", f, page, pageSize],
    queryFn: () => api<{ forms: Row[]; total: number }>(`/api/forms?scope=all&page=${page}&pageSize=${pageSize}&${params}`),
  });

  const columns: ColumnsType<Row> = [
    { title: "Mã phiếu", dataIndex: "id", width: 70, render: (v: string) => <b>{v}</b> },
    {
      title: "Chương trình",
      render: (_, r) => (
        <>
          <div className="af-title" title={r.title}>{r.radioType === "truc_tiep" && <LiveTag />}{r.title || "—"}</div>
          <Typography.Text type="secondary">{r.programName}</Typography.Text>
        </>
      ),
    },
    { title: "Kênh", dataIndex: "channelName", width: 115, render: (v: string) => (v ? <Tag color="magenta">{v}</Tag> : "—") },
    { title: "Trạng thái", dataIndex: "status", width: 155, render: (v: string) => <Tag color={STATUS[v]?.color}>{STATUS[v]?.label ?? v}</Tag> },
    {
      title: "Phát sóng", width: 125,
      render: (_, r) =>
        r.airDate ? (
          <>
            <div>{r.airDate.split("-").reverse().join("/")} {r.airTime?.slice(0, 5)}</div>
            {!!r.durationSec && <Typography.Text type="secondary">Dài {fmtDuration(r.durationSec)}</Typography.Text>}
          </>
        ) : "—",
    },
    { title: "ONAIR", width: 105, render: (_, r) => <OnAir row={r} now={now} /> },
    {
      title: "Người thực hiện", width: 190,
      render: (_, r) => (
        <>
          <Line label="Khởi tạo">{r.creatorName}</Line>
          <Line label="Cập nhật">{r.updatedByName || "—"}</Line>
        </>
      ),
    },
    {
      title: "Người duyệt", width: 205,
      render: (_, r) =>
        SLOTS.map((s) => {
          const a = r.approvals[s];
          return (
            <Line key={s} label={SHORT_SLOT[s]}>
              {a?.result === "dat" ? a.name : a?.result === "tra_lai" ? <Typography.Text type="danger">{a.name} trả lại</Typography.Text> : "—"}
            </Line>
          );
        }),
    },
    {
      title: "Thời gian", width: 200,
      render: (_, r) => (
        <>
          <Line label="Khởi tạo">{dateTime(r.createdAt)}</Line>
          <Line label="Gửi duyệt">{dateTime(r.submittedAt)}</Line>
          <Line label="Cập nhật">{dateTime(r.updatedAt)}</Line>
        </>
      ),
    },
    { title: "AssetForm ID", dataIndex: "etereAssetId", width: 95, render: (v: string) => <span style={{ wordBreak: "break-all" }}>{v || "—"}</span> },
  ];

  const apply = () => { setF({ ...draft, q: draft.q.trim() }); setPage(1); };

  return (
    <>
      <style>{`.af-table td{vertical-align:top}
        .af-title{font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        .af-line{font-size:13px;line-height:1.55}`}</style>
      <Typography.Title level={4}>Quản lý phiếu</Typography.Title>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input allowClear placeholder="Mã phiếu, tiêu đề, chương trình, người tạo, số radio, mã Etere" style={{ width: 340 }} value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} onPressEnter={apply} />
        <Select allowClear placeholder="Kênh" style={{ width: 160 }} value={draft.channel} onChange={(v) => setDraft({ ...draft, channel: v })} options={meta.data?.channels.map((c) => ({ value: c.code, label: c.name }))} />
        <Select allowClear placeholder="Trạng thái" style={{ width: 210 }} value={draft.status} onChange={(v) => setDraft({ ...draft, status: v })} options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label }))} />
        <DatePicker.RangePicker format="DD/MM/YYYY" placeholder={["Phát từ ngày", "đến ngày"]} onChange={(d) => setDraft({ ...draft, from: d?.[0]?.format("YYYY-MM-DD"), to: d?.[1]?.format("YYYY-MM-DD") })} />
        <Checkbox checked={!!draft.etere} onChange={(e) => setDraft({ ...draft, etere: e.target.checked ? "missing" : undefined })}>Chưa nhập mã Etere</Checkbox>
        <Button type="primary" onClick={apply}>Lọc</Button>
        <Button href={`/api/forms/export?${params}`}>Xuất CSV (Excel)</Button>
      </Space>
      {error && <Alert type="error" showIcon title={(error as Error).message} style={{ marginBottom: 12 }} />}
      <Table className="af-table" rowKey="id" size="small" loading={isLoading} dataSource={data?.forms ?? []} columns={columns} scroll={{ x: 1460 }}
        pagination={{ current: page, pageSize, total: data?.total ?? 0, showSizeChanger: true, showTotal: (t) => `${t} phiếu`, onChange: (p, s) => { setPage(p); setPageSize(s); } }}
        onRow={(r) => ({ onClick: () => nav(`/review/${r.id}`), style: { cursor: "pointer" } })} />
    </>
  );
}
