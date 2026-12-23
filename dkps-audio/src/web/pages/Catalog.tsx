import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Form, Input, InputNumber, Modal, Space, Switch, Table, Tabs, Tag, Typography, message } from "antd";
import { api } from "../api";

interface Ch { id: number; code: string; name: string; sortOrder: number; active: boolean; used: number }
interface Pr { id: number; name: string; groupName: string; active: boolean; used: number }

export default function Catalog() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["catalog"], queryFn: () => api<{ channels: Ch[]; programs: Pr[] }>("/api/admin/catalog") });
  const [editCh, setEditCh] = useState<Ch | "new" | null>(null);
  const [editPr, setEditPr] = useState<Pr | "new" | null>(null);
  const [search, setSearch] = useState("");
  const done = async () => {
    await qc.invalidateQueries({ queryKey: ["catalog"] });
    await qc.invalidateQueries({ queryKey: ["meta"] });
  };
  const toggleCh = useMutation({ mutationFn: (v: { id: number; active: boolean }) => api(`/api/admin/channels/${v.id}`, { method: "PATCH", body: { active: v.active } }), onSuccess: done, onError: (e) => message.error((e as Error).message) });
  const togglePr = useMutation({ mutationFn: (v: { id: number; active: boolean }) => api(`/api/admin/programs/${v.id}`, { method: "PATCH", body: { active: v.active } }), onSuccess: done, onError: (e) => message.error((e as Error).message) });

  const programs = (q.data?.programs ?? []).filter((p) => !search || p.name.toLowerCase().includes(search.toLowerCase()));

  return (
    <>
      <Typography.Title level={4}>Danh mục</Typography.Title>
      {q.error && <Alert type="error" showIcon title={(q.error as Error).message} />}
      <Tabs items={[
        {
          key: "ch", label: "Kênh sóng",
          children: (
            <>
              <Button type="primary" style={{ marginBottom: 12 }} onClick={() => setEditCh("new")}>Thêm kênh</Button>
              <Table rowKey="id" size="small" loading={q.isLoading} pagination={false} dataSource={q.data?.channels ?? []} columns={[
                { title: "Thứ tự", dataIndex: "sortOrder", width: 80 },
                { title: "Mã", dataIndex: "code", width: 110 },
                { title: "Tên kênh", dataIndex: "name" },
                { title: "Số phiếu", dataIndex: "used", width: 90 },
                { title: "Đang dùng", dataIndex: "active", width: 100, render: (v: boolean, r) => <Switch size="small" checked={v} onChange={(a) => toggleCh.mutate({ id: r.id, active: a })} /> },
                { title: "", width: 80, render: (_, r) => <Button size="small" onClick={() => setEditCh(r)}>Sửa</Button> },
              ]} />
              <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>Kênh bị tắt không còn xuất hiện khi tạo phiếu mới; phiếu cũ vẫn giữ nguyên.</Typography.Paragraph>
            </>
          ),
        },
        {
          key: "pr", label: "Chương trình",
          children: (
            <>
              <Space style={{ marginBottom: 12 }}>
                <Input.Search allowClear placeholder="Tìm chương trình" style={{ width: 260 }} onChange={(e) => setSearch(e.target.value)} />
                <Button type="primary" onClick={() => setEditPr("new")}>Thêm chương trình</Button>
              </Space>
              <Table rowKey="id" size="small" loading={q.isLoading} dataSource={programs} pagination={{ pageSize: 20 }} columns={[
                { title: "Tên chương trình", dataIndex: "name" },
                { title: "Nhóm", dataIndex: "groupName", width: 160, render: (v: string) => v || "—" },
                { title: "Số phiếu", dataIndex: "used", width: 90 },
                { title: "Trạng thái", dataIndex: "active", width: 110, render: (v: boolean, r) => <Space><Switch size="small" checked={v} onChange={(a) => togglePr.mutate({ id: r.id, active: a })} />{!v && <Tag>Ẩn</Tag>}</Space> },
                { title: "", width: 80, render: (_, r) => <Button size="small" onClick={() => setEditPr(r)}>Sửa</Button> },
              ]} />
            </>
          ),
        },
      ]} />

      {editCh && <EditModal title={editCh === "new" ? "Thêm kênh sóng" : `Sửa kênh ${editCh.code}`} onClose={() => setEditCh(null)} onSaved={async () => { setEditCh(null); await done(); }}
        initial={editCh === "new" ? { sortOrder: (q.data?.channels.length ?? 0) + 1 } : editCh}
        save={(v) => (editCh === "new" ? api("/api/admin/channels", { body: v }) : api(`/api/admin/channels/${editCh.id}`, { method: "PATCH", body: { name: v.name, sortOrder: v.sortOrder } }))}
        fields={<>
          {editCh === "new" && <Form.Item name="code" label="Mã kênh (chữ/số, vd FM1013)" rules={[{ required: true }]}><Input /></Form.Item>}
          <Form.Item name="name" label="Tên hiển thị" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="sortOrder" label="Thứ tự"><InputNumber min={0} /></Form.Item>
        </>} />}

      {editPr && <EditModal title={editPr === "new" ? "Thêm chương trình" : "Sửa chương trình"} onClose={() => setEditPr(null)} onSaved={async () => { setEditPr(null); await done(); }}
        initial={editPr === "new" ? {} : editPr}
        save={(v) => (editPr === "new" ? api("/api/admin/programs", { body: v }) : api(`/api/admin/programs/${editPr.id}`, { method: "PATCH", body: { name: v.name, groupName: v.groupName } }))}
        fields={<>
          <Form.Item name="name" label="Tên chương trình" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="groupName" label="Nhóm (không bắt buộc)"><Input /></Form.Item>
        </>} />}
    </>
  );
}

function EditModal({ title, initial, fields, save, onClose, onSaved }: {
  title: string; initial: object; fields: React.ReactNode; save: (v: Record<string, unknown>) => Promise<unknown>; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  return (
    <Modal open title={title} okText="Lưu" cancelText="Hủy" confirmLoading={busy} onCancel={onClose} destroyOnHidden
      onOk={async () => {
        const v = await form.validateFields();
        setBusy(true);
        try { await save(v); message.success("Đã lưu"); await onSaved(); } catch (e) { message.error((e as Error).message); } finally { setBusy(false); }
      }}>
      <Form form={form} layout="vertical" initialValues={initial}>{fields}</Form>
    </Modal>
  );
}
