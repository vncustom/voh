import { useState } from "react";
import { Alert, Button, Card, Form, Input, Typography } from "antd";
import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { useAuth } from "../auth";

// VITE_LOCAL chỉ bật khi build bản dự phòng chạy tại đài (local/vite.web.config.ts)
const LOCAL = import.meta.env.VITE_LOCAL === "1";

const SSO_ERRORS: Record<string, string> = {
  not_configured: "Chưa cấu hình máy chủ SSO, liên hệ quản trị.",
  no_token: "Không nhận được thông tin đăng nhập từ HTV SSO. Vui lòng thử lại.",
  expired: "Phiên đăng nhập SSO đã hết hạn. Vui lòng thử lại.",
  invalid: "Thông tin đăng nhập SSO không hợp lệ.",
  no_user: "Tài khoản SSO của bạn chưa được cấp quyền dùng hệ thống này (hoặc đã bị khóa).",
};

function SsoLogin() {
  const error = SSO_ERRORS[new URLSearchParams(window.location.search).get("sso_error") ?? ""];
  return (
    <>
      <Alert type="warning" title="Bản dự phòng (máy tại đài), chỉ dùng khi Cloudflare gặp sự cố" showIcon style={{ marginBottom: 16 }} />
      {error && <Alert type="error" title={error} showIcon style={{ marginBottom: 16 }} />}
      <Button type="primary" block href="/login/sso">
        Đăng nhập bằng HTV SSO
      </Button>
    </>
  );
}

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
        {LOCAL ? (
          <SsoLogin />
        ) : (
          <>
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
          </>
        )}
      </Card>
    </div>
  );
}
