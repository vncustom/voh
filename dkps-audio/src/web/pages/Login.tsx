import { useState } from "react";
import { Alert, Button, Card, Form, Input, Typography } from "antd";
import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { useAuth } from "../auth";

export default function Login() {
  const { login } = useAuth();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function onFinish(v: { username: string; password: string }) {
    setBusy(true);
    setErr("");
    try {
      await login(v.username, v.password);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f5f5f5", padding: 16 }}>
      <Card style={{ width: 380 }}>
        <img src="/Logo_of_VOH.svg" alt="VOH" style={{ display: "block", height: 80, margin: "0 auto 12px" }} />
        <Typography.Title level={4} style={{ textAlign: "center", marginTop: 0 }}>
          Đăng ký phát sóng Audio
        </Typography.Title>
        {err && <Alert type="error" title={err} showIcon style={{ marginBottom: 16 }} />}
        <Form layout="vertical" onFinish={onFinish} autoComplete="on">
          <Form.Item name="username" label="Tên đăng nhập" rules={[{ required: true, message: "Nhập tên đăng nhập" }]}>
            <Input prefix={<UserOutlined />} autoFocus autoComplete="username" />
          </Form.Item>
          <Form.Item name="password" label="Mật khẩu" rules={[{ required: true, message: "Nhập mật khẩu" }]}>
            <Input.Password prefix={<LockOutlined />} autoComplete="current-password" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={busy}>
            Đăng nhập
          </Button>
        </Form>
      </Card>
    </div>
  );
}
