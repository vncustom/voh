import { useState } from "react";
import { Alert, Button, Card, Form, Input, Typography, message } from "antd";
import { api } from "../api";
import { useAuth } from "../auth";

export default function ChangePassword({ forced = false }: { forced?: boolean }) {
  const { user, refresh, logout } = useAuth();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();

  async function onFinish(v: { current: string; next: string }) {
    setBusy(true);
    setErr("");
    try {
      await api("/api/auth/change-password", { body: { current: v.current, next: v.next } });
      message.success("Đã đổi mật khẩu");
      form.resetFields();
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const card = (
    <Card style={{ width: 420, maxWidth: "100%" }}>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        Đổi mật khẩu
      </Typography.Title>
      {forced && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title={`Xin chào ${user?.fullName || user?.username}. Bạn cần đặt mật khẩu mới trước khi sử dụng.`}
        />
      )}
      {err && <Alert type="error" title={err} showIcon style={{ marginBottom: 16 }} />}
      <Form form={form} layout="vertical" onFinish={onFinish}>
        <Form.Item name="current" label="Mật khẩu hiện tại" rules={[{ required: true, message: "Nhập mật khẩu hiện tại" }]}>
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Form.Item
          name="next"
          label="Mật khẩu mới (tối thiểu 8 ký tự)"
          rules={[{ required: true, min: 8, message: "Tối thiểu 8 ký tự" }]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="again"
          label="Nhập lại mật khẩu mới"
          dependencies={["next"]}
          rules={[
            { required: true, message: "Nhập lại mật khẩu mới" },
            ({ getFieldValue }) => ({
              validator: (_, v) => (!v || getFieldValue("next") === v ? Promise.resolve() : Promise.reject(new Error("Hai mật khẩu không khớp"))),
            }),
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={busy} block={forced}>
          Đổi mật khẩu
        </Button>
        {forced && (
          <Button type="link" onClick={() => void logout()} style={{ marginTop: 8 }} block>
            Đăng xuất
          </Button>
        )}
      </Form>
    </Card>
  );

  return forced ? <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f5f5f5", padding: 16 }}>{card}</div> : card;
}
