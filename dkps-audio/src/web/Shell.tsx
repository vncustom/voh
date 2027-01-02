import { useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Badge, Button, Dropdown, Layout, Menu, Space, Typography } from "antd";
import { AppstoreOutlined, HistoryOutlined, ProfileOutlined, CalendarOutlined, CloudUploadOutlined, DatabaseOutlined, DesktopOutlined, FileTextOutlined, ScheduleOutlined, SafetyCertificateOutlined, TeamOutlined, UserOutlined } from "@ant-design/icons";
import { useAuth } from "./auth";
import { LocalModeBar, LocalModeNotice } from "./LocalMode";
import { ROLE_LABEL, SLOT_LABEL, UPLOAD_ROLES, api } from "./api";

const { Header, Sider, Content } = Layout;
const LOCAL = import.meta.env.VITE_LOCAL === "1"; // bản dự phòng chạy tại đài

export default function Shell() {
  const { user, has, canReview, logout } = useAuth();
  const loc = useLocation();
  const [collapsed, setCollapsed] = useState(false);

  const pending = useQuery({
    queryKey: ["review", "count"],
    queryFn: () => api<{ count: number }>("/api/review/count"),
    enabled: canReview,
    refetchInterval: 60_000,
  });

  const items = [
    has(...UPLOAD_ROLES) && { key: "/upload/new", icon: <CloudUploadOutlined />, label: <Link to="/upload/new">Upload</Link> },
    has(...UPLOAD_ROLES) && { key: "/upload/mine", icon: <FileTextOutlined />, label: <Link to="/upload/mine">Phiếu của tôi</Link> },
    canReview && {
      key: "/review",
      icon: <SafetyCertificateOutlined />,
      label: <Link to="/review">Kiểm duyệt <Badge count={pending.data?.count ?? 0} size="small" /></Link>,
    },
    { key: "/schedule", icon: <CalendarOutlined />, label: <Link to="/schedule">Lịch phát sóng</Link> },
    (canReview || has("mod")) && { key: "/forms", icon: <ProfileOutlined />, label: <Link to="/forms">Quản lý phiếu</Link> },
    has("sua_khung") && { key: "/frame-edit", icon: <ScheduleOutlined />, label: <Link to="/frame-edit">Sửa khung phát sóng</Link> },
    has("mod") && { key: "/devices", icon: <DesktopOutlined />, label: <Link to="/devices">Máy đối tác</Link> },
    has() && { key: "/catalog", icon: <AppstoreOutlined />, label: <Link to="/catalog">Danh mục</Link> },
    has() && { key: "/storage", icon: <DatabaseOutlined />, label: <Link to="/storage">Storage</Link> },
    has() && { key: "/audit", icon: <HistoryOutlined />, label: <Link to="/audit">Nhật ký</Link> },
    has() && { key: "/users", icon: <TeamOutlined />, label: <Link to="/users">Người dùng</Link> },
  ].filter(Boolean) as { key: string }[];
  // has() không có vai trò: chỉ true với admin
  const selected = loc.pathname === "/upload/mine" ? "/upload/mine" : loc.pathname.startsWith("/upload") ? "/upload/new" : items.find((i) => loc.pathname.startsWith(i.key))?.key;

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Sider collapsible collapsed={collapsed} onCollapse={setCollapsed} theme="light" width={220} style={{ borderRight: "1px solid #f0f0f0" }}>
        <Link to="/" style={{ height: 56, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, fontWeight: 600, color: "#1677ff" }}>
          <img src="/Logo_of_VOH.svg" alt="VOH" style={{ height: collapsed ? 30 : 34 }} />
          {!collapsed && "ĐK Phát sóng Audio"}
        </Link>
        <Menu mode="inline" selectedKeys={selected ? [selected] : []} items={items as never} />
      </Sider>
      <Layout>
        <Header style={{ background: "#fff", borderBottom: "1px solid #f0f0f0", display: "flex", justifyContent: "flex-end", alignItems: "center", padding: "0 16px" }}>
          {LOCAL && <LocalModeBar />}
          <Dropdown
            menu={{
              items: [
                ...(LOCAL ? [] : [{ key: "pw", label: <Link to="/account">Đổi mật khẩu</Link> }]),
                { key: "out", label: "Đăng xuất", onClick: () => void logout() },
              ],
            }}
          >
            <Button type="text" icon={<UserOutlined />}>
              <Space size={6}>
                <span>{user?.fullName || user?.username}</span>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {[...new Set([...(user?.roles.map((r) => ROLE_LABEL[r]) ?? []), ...(user && !has("mod") ? user.reviewSlots.map((s) => SLOT_LABEL[s]) : [])])].join(", ")}
                </Typography.Text>
              </Space>
            </Button>
          </Dropdown>
        </Header>
        {LOCAL && <LocalModeNotice />}
        <Content style={{ margin: 16, padding: 16, background: "#fff", borderRadius: 8 }}>
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
}
