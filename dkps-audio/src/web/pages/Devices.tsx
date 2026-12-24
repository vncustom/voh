import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Form, Input, Popconfirm, Space, Table, Typography, message } from "antd";
import { api } from "../api";

interface Device { id: string; name: string; registeredBy: string; registeredAt: string; lastSeenAt: string; lastIp: string }

const when = (iso: string) => (iso ? new Date(iso).toLocaleString("vi-VN") : "—");

export default function Devices() {
  const qc = useQueryClient();
  const [form] = Form.useForm<{ name: string; code: string }>();
  const q = useQuery({ queryKey: ["devices"], queryFn: () => api<{ devices: Device[]; max: number }>("/api/devices") });
  const refresh = () => qc.invalidateQueries({ queryKey: ["devices"] });
  const add = useMutation({
    mutationFn: (v: { name: string; code: string }) => api("/api/devices", { body: v }),
    onSuccess: () => {
      form.resetFields();
      message.success("Đã đăng ký máy");
      return refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/devices/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (e) => message.error((e as Error).message),
  });

  const list = q.data?.devices ?? [];
  const full = !!q.data && list.length >= q.data.max;

  return (
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      <Typography.Title level={4} style={{ margin: 0 }}>Máy đối tác</Typography.Title>
      {q.error && <Alert type="error" showIcon title={(q.error as Error).message} />}

      <Card title="Đăng ký máy">
        {full ? (
          <Alert type="info" showIcon title={`Đã đủ ${q.data?.max} máy. Muốn đăng ký máy khác thì gỡ một máy bên dưới.`} />
        ) : (
          <Form form={form} layout="vertical" style={{ maxWidth: 640 }} onFinish={(v) => add.mutate(v)}>
            <Form.Item name="name" label="Tên máy" rules={[{ required: true, whitespace: true, message: "Nhập tên máy" }]}>
              <Input maxLength={60} placeholder="ví dụ: Máy Etere phòng phát sóng" />
            </Form.Item>
            <Form.Item name="code" label="Mã máy" extra="Trên máy của đối tác: mở app, bấm Sao chép mã máy, rồi gửi mã cho bạn." rules={[{ required: true, whitespace: true, message: "Dán mã máy" }]}>
              <Input.TextArea rows={2} placeholder="DKPS1-…" style={{ fontFamily: "monospace" }} />
            </Form.Item>
            {add.error && <Alert type="error" showIcon title={(add.error as Error).message} style={{ marginBottom: 12 }} />}
            <Button type="primary" htmlType="submit" loading={add.isPending}>Đăng ký máy</Button>
          </Form>
        )}
      </Card>

      <Card title="Máy đã đăng ký">
        <Table<Device>
          rowKey="id"
          size="small"
          loading={q.isLoading}
          dataSource={list}
          pagination={false}
          scroll={{ x: true }}
          locale={{ emptyText: "Chưa có máy nào, app đối tác chưa đọc được phiếu" }}
          columns={[
            { title: "Tên máy", dataIndex: "name" },
            { title: "Ký hiệu", dataIndex: "id", render: (v: string) => <Typography.Text code>{v}</Typography.Text> },
            { title: "Đăng ký bởi", dataIndex: "registeredBy" },
            { title: "Lúc đăng ký", dataIndex: "registeredAt", render: when },
            { title: "Dùng gần nhất", dataIndex: "lastSeenAt", render: when },
            { title: "IP gần nhất", dataIndex: "lastIp", render: (v: string) => v || "—" },
            {
              title: "",
              key: "act",
              render: (_, d) => (
                <Popconfirm title={`Gỡ máy "${d.name}"?`} description="App trên máy đó sẽ không đọc / ghi được nữa." okText="Gỡ" cancelText="Không" onConfirm={() => remove.mutate(d.id)}>
                  <Button danger size="small">Gỡ</Button>
                </Popconfirm>
              ),
            },
          ]}
        />
      </Card>
    </Space>
  );
}
