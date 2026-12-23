import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Descriptions, Progress, Space, Spin, Statistic, Tag, Typography } from "antd";
import { api } from "../api";
import { STATUS, fmtSize } from "../upload";

interface Info {
  dropbox: { connected: boolean; error?: string; account?: string; usedBytes?: number; allocatedBytes?: number | null; freeBytes?: number | null };
  forms: { status: string; n: number }[];
  files: { kind: string; n: number; bytes: number; current_bytes: number }[];
  backup: { at: string; ok: boolean; path?: string; bytes?: number; error?: string } | null;
}
interface TestResult { ok: boolean; steps: { step: string; ok: boolean; ms: number; error?: string }[] }

export default function Storage() {
  const q = useQuery({ queryKey: ["storage"], queryFn: () => api<Info>("/api/admin/storage") });
  const qc = useQueryClient();
  const [result, setResult] = useState<TestResult | null>(null);
  const backup = useMutation({ mutationFn: () => api("/api/admin/backup", { body: {} }), onSettled: () => qc.invalidateQueries({ queryKey: ["storage"] }) });
  const test = useMutation({ mutationFn: () => api<TestResult>("/api/admin/storage/test", { body: {} }), onSuccess: setResult });
  if (q.isLoading) return <Spin />;
  if (q.error || !q.data) return <Alert type="error" showIcon title={(q.error as Error)?.message ?? "Lỗi"} />;

  const { dropbox: d, forms, files, backup: bk } = q.data;
  const pctUsed = d.allocatedBytes ? Math.round(((d.usedBytes ?? 0) / d.allocatedBytes) * 100) : null;
  const lowSpace = d.allocatedBytes && d.freeBytes !== null && d.freeBytes !== undefined && d.freeBytes < d.allocatedBytes * 0.1;
  const kindName: Record<string, string> = { tape: "File tape (mp3)", script: "File kịch bản" };

  return (
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      <Typography.Title level={4} style={{ margin: 0 }}>Storage</Typography.Title>

      <Card title="Dropbox" extra={<Button loading={test.isPending} onClick={() => test.mutate()}>Thử ghi / đọc</Button>}>
        {d.connected ? (
          <Space orientation="vertical" style={{ width: "100%" }}>
            <Descriptions size="small" column={1}>
              <Descriptions.Item label="Trạng thái"><Tag color="success">Đã kết nối</Tag></Descriptions.Item>
              <Descriptions.Item label="Tài khoản">{d.account}</Descriptions.Item>
              <Descriptions.Item label="Đã dùng">{fmtSize(d.usedBytes ?? 0)}{d.allocatedBytes ? ` / ${fmtSize(d.allocatedBytes)}` : ""}</Descriptions.Item>
              {d.freeBytes !== null && d.freeBytes !== undefined && <Descriptions.Item label="Còn trống">{fmtSize(d.freeBytes)}</Descriptions.Item>}
            </Descriptions>
            {pctUsed !== null && <Progress percent={pctUsed} status={lowSpace ? "exception" : "normal"} style={{ maxWidth: 480 }} />}
            {lowSpace && <Alert type="warning" showIcon title="Dung lượng Dropbox còn dưới 10%. Cần dọn file cũ hoặc nâng gói trước khi upload tiếp." />}
          </Space>
        ) : (
          <Alert type="error" showIcon title="Không kết nối được Dropbox" description={`${d.error ?? ""} — kiểm tra 3 secret DROPBOX_* hoặc cấp lại refresh token bằng scripts/dropbox-auth.mjs.`} />
        )}
        {result && (
          <Alert style={{ marginTop: 12 }} type={result.ok ? "success" : "error"} showIcon title={result.ok ? "Ghi và đọc thử thành công" : "Thử ghi/đọc thất bại"}
            description={result.steps.map((s) => <div key={s.step}>{s.ok ? "✔" : "✘"} {s.step} ({s.ms} ms){s.error ? ` — ${s.error}` : ""}</div>)} />
        )}
        {test.error && <Alert style={{ marginTop: 12 }} type="error" showIcon title={(test.error as Error).message} />}
      </Card>

      <Card title="Sao lưu dữ liệu" extra={<Button loading={backup.isPending} onClick={() => backup.mutate()}>Sao lưu ngay</Button>}>
        {bk ? (
          <Alert type={bk.ok ? "success" : "error"} showIcon
            title={bk.ok ? `Sao lưu gần nhất thành công: ${new Date(bk.at).toLocaleString("vi-VN")}` : `Sao lưu gần nhất THẤT BẠI: ${new Date(bk.at).toLocaleString("vi-VN")}`}
            description={bk.ok ? `${bk.path} (${fmtSize(bk.bytes ?? 0)})` : bk.error} />
        ) : (
          <Alert type="warning" showIcon title="Chưa có bản sao lưu nào" description="Hệ thống tự sao lưu lúc 01:00 mỗi ngày (giữ 14 bản gần nhất trong thư mục _backup trên Dropbox). Bấm Sao lưu ngay để tạo bản đầu tiên." />
        )}
        {backup.error && <Alert style={{ marginTop: 8 }} type="error" showIcon title={(backup.error as Error).message} />}
        <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
          Bản sao lưu chứa phiếu, người dùng, vai trò, kết quả duyệt và nhật ký (không có mật khẩu). File mp3 và kịch bản đã nằm sẵn trên Dropbox.
        </Typography.Paragraph>
      </Card>

      <Card title="Dữ liệu trong ứng dụng">
        <Space size={32} wrap>
          {files.map((f) => (
            <Statistic key={f.kind} title={`${kindName[f.kind] ?? f.kind}`} value={fmtSize(f.bytes)} suffix={<span style={{ fontSize: 13 }}>{f.n} file (bản đang dùng {fmtSize(f.current_bytes)})</span>} />
          ))}
          {files.length === 0 && <Typography.Text type="secondary">Chưa có file nào</Typography.Text>}
        </Space>
        <div style={{ marginTop: 16 }}>
          <Typography.Text strong>Số phiếu theo trạng thái: </Typography.Text>
          {forms.map((s) => <Tag key={s.status} color={STATUS[s.status]?.color}>{STATUS[s.status]?.label ?? s.status}: {s.n}</Tag>)}
        </div>
        <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          Mỗi lần upload lại tạo một phiên bản mới; bản cũ vẫn nằm trên Dropbox (thư mục Apps của ứng dụng) cho tới khi dọn thủ công.
        </Typography.Paragraph>
      </Card>
    </Space>
  );
}
