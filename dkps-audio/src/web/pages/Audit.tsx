import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Input, Select, Space, Table, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { api } from "../api";

interface Row { id: number; at: string; username: string; action: string; entity: string; entityId: string; detail: string }

const ACTION_LABEL: Record<string, string> = {
  login_locked: "Khóa tài khoản do đăng nhập sai", change_password: "Đổi mật khẩu", user_create: "Tạo user", user_update: "Sửa user",
  user_reset_password: "Reset mật khẩu", user_import: "Import user", user_bulk_roles: "Gán vai trò hàng loạt", form_create: "Cấp mã phiếu",
  form_update: "Sửa phiếu", form_submit: "Gửi duyệt", form_cancel: "Hủy phiếu", form_autocancel: "Tự hủy phiếu nháp trống", form_reopen: "Mở lại phiếu",
  file_upload: "Upload file", review_decide: "Duyệt phiếu", program_create: "Thêm chương trình", program_update: "Sửa chương trình",
  frame_save: "Sửa khung tham khảo", frame_delete: "Xóa khung tham khảo",
  channel_create: "Thêm kênh", channel_update: "Sửa kênh", storage_test: "Thử Dropbox",
  form_etere: "Nhập mã Etere", device_register: "Đăng ký máy đối tác", device_remove: "Gỡ máy đối tác",
  backup_return: "Trả dữ liệu từ máy dự phòng",
};

export default function Audit() {
  const [f, setF] = useState<{ user: string; action?: string; entityId: string }>({ user: "", entityId: "" });
  const [draft, setDraft] = useState(f);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) params.set(k, v);
  const { data, isLoading, error } = useQuery({
    queryKey: ["audit", f, page, pageSize],
    queryFn: () => api<{ rows: Row[]; total: number; actions: string[] }>(`/api/admin/audit?page=${page}&pageSize=${pageSize}&${params}`),
  });
  const columns: ColumnsType<Row> = [
    { title: "Thời điểm", dataIndex: "at", width: 170, render: (v: string) => new Date(v).toLocaleString("vi-VN") },
    { title: "Người thực hiện", dataIndex: "username", width: 140, render: (v: string) => v || "—" },
    { title: "Hành động", dataIndex: "action", width: 240, render: (v: string) => ACTION_LABEL[v] ?? v },
    { title: "Đối tượng", width: 130, render: (_, r) => (r.entityId ? `${r.entityId}` : r.entity || "—") },
    { title: "Chi tiết", dataIndex: "detail", ellipsis: true, render: (v: string) => <Typography.Text type="secondary" style={{ fontSize: 12 }}>{v}</Typography.Text> },
  ];
  const apply = () => { setF({ ...draft, user: draft.user.trim(), entityId: draft.entityId.trim() }); setPage(1); };
  return (
    <>
      <Typography.Title level={4}>Nhật ký hoạt động</Typography.Title>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input allowClear placeholder="Tên đăng nhập" style={{ width: 170 }} value={draft.user} onChange={(e) => setDraft({ ...draft, user: e.target.value })} onPressEnter={apply} />
        <Select allowClear showSearch placeholder="Hành động" style={{ width: 240 }} value={draft.action} onChange={(v) => setDraft({ ...draft, action: v })} options={(data?.actions ?? []).map((a) => ({ value: a, label: ACTION_LABEL[a] ?? a }))} />
        <Input allowClear placeholder="Mã phiếu (A12)" style={{ width: 150 }} value={draft.entityId} onChange={(e) => setDraft({ ...draft, entityId: e.target.value })} onPressEnter={apply} />
        <Button type="primary" onClick={apply}>Lọc</Button>
      </Space>
      {error && <Alert type="error" showIcon title={(error as Error).message} style={{ marginBottom: 12 }} />}
      <Table rowKey="id" size="small" loading={isLoading} dataSource={data?.rows ?? []} columns={columns} scroll={{ x: 900 }}
        pagination={{ current: page, pageSize, total: data?.total ?? 0, showSizeChanger: true, pageSizeOptions: [20, 50, 100, 200], showTotal: (t) => `${t} dòng`, onChange: (p, s) => { setPage(p); setPageSize(s); } }} />
    </>
  );
}
