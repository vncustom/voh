import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert, Button, Checkbox, Descriptions, Form, Input, Modal, Popconfirm, Progress, Select, Space, Switch, Table, Tag, Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { ALL_ROLES, ROLE_LABEL, api, type Role } from "../api";
import { csvToObjects } from "../csv";

interface U {
  username: string;
  fullName: string;
  dsBan: string;
  dsPhong: string;
  dsTo: string;
  dsVaiTro: string;
  jobTitle: string;
  email: string;
  phone: string;
  active: boolean;
  mustChangePw: boolean;
  hasPassword: boolean;
  lastLoginAt: string;
  roles: Role[];
  checkChannels: number[];
  approveChannels: number[];
  isAppAdmin: boolean;
  autoLeader: boolean; // ds_vai_tro đã là chức vụ lãnh đạo
}

const BATCH = 80;
const LEADER_HINT = "Duyệt nội dung: duyệt kịch bản của Biên tập cùng Ban (người có chức vụ trưởng/phó trong CSV đã tự có quyền). Kiểm tra / Duyệt phát sóng: chọn từng kênh. MOD: nhập mã Etere, upload, duyệt mọi bước của mọi Ban và kênh.";
const CHECK_LABEL = "Kiểm tra phát sóng";
const APPROVE_LABEL = "Duyệt phát sóng";
const WRAP = { whiteSpace: "normal" } as const; // nhãn dài thì xuống dòng, không tràn sang cột bên

/** Danh sách kênh để chọn và tra tên. */
function useChannels() {
  const q = useQuery({ queryKey: ["meta"], queryFn: () => api<{ channels: { id: number; name: string }[] }>("/api/forms/meta"), staleTime: 300_000 });
  const options = (q.data?.channels ?? []).map((c) => ({ value: c.id, label: c.name }));
  const name = (id: number) => options.find((o) => o.value === id)?.label ?? `kênh #${id}`;
  return { options, name };
}
const roleOptions = ALL_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }));
const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
const fmtTime = (iso: string) => (iso ? new Date(iso).toLocaleString("vi-VN") : "—");

export default function Users() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["users"], queryFn: () => api<{ users: U[] }>("/api/users") });
  const [q, setQ] = useState("");
  const [roleF, setRoleF] = useState<Role | "kiem_tra_ps" | "duyet_ps" | "none" | undefined>();
  const channels = useChannels();
  const [banF, setBanF] = useState<string | undefined>();
  const [selected, setSelected] = useState<React.Key[]>([]);
  const [edit, setEdit] = useState<U | "new" | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const reload = () => qc.invalidateQueries({ queryKey: ["users"] });

  const all = data?.users ?? [];
  const bans = useMemo(() => [...new Set(all.map((u) => u.dsBan).filter(Boolean))].sort(), [all]);
  const rows = useMemo(() => {
    const k = norm(q.trim());
    return all.filter((u) => {
      if (k && !norm(`${u.username} ${u.fullName} ${u.email} ${u.dsPhong} ${u.dsTo}`).includes(k)) return false;
      const hasRole = (r: NonNullable<typeof roleF>) =>
        r === "kiem_tra_ps" ? u.checkChannels.length > 0
        : r === "duyet_ps" ? u.approveChannels.length > 0
        : u.roles.includes(r as Role) || (r === "ban_phu_trach" && u.autoLeader);
      const noRole = !u.roles.length && !u.autoLeader && !u.checkChannels.length && !u.approveChannels.length;
      if (roleF === "none" ? !noRole : roleF && !hasRole(roleF)) return false;
      if (banF && u.dsBan !== banF) return false;
      return true;
    });
  }, [all, q, roleF, banF]);

  const resetPw = useMutation({
    mutationFn: (v: { username: string; password?: string }) =>
      api(`/api/users/${encodeURIComponent(v.username)}/reset-password`, { body: { password: v.password } }),
    onSuccess: () => {
      message.success("Đã đặt lại mật khẩu (user phải đổi ở lần đăng nhập tới)");
      void reload();
    },
    onError: (e) => message.error((e as Error).message),
  });
  const toggleActive = useMutation({
    mutationFn: (v: { username: string; active: boolean }) =>
      api(`/api/users/${encodeURIComponent(v.username)}`, { method: "PATCH", body: { active: v.active } }),
    onSuccess: () => void reload(),
    onError: (e) => message.error((e as Error).message),
  });

  const columns: ColumnsType<U> = [
    { title: "Tên đăng nhập", dataIndex: "username", width: 150, sorter: (a, b) => a.username.localeCompare(b.username), render: (v, u) => <b>{v}{u.isAppAdmin && <Tag color="red" style={{ marginLeft: 6 }}>admin app</Tag>}</b> },
    { title: "Họ tên", dataIndex: "fullName", sorter: (a, b) => a.fullName.localeCompare(b.fullName, "vi") },
    { title: "Ban / Phòng", render: (_, u) => [u.dsBan, u.dsPhong].filter(Boolean).join(" / ") || "—", ellipsis: true },
    { title: "Email", dataIndex: "email", ellipsis: true, responsive: ["xl"] },
    {
      title: "Vai trò",
      width: 280,
      dataIndex: "roles",
      render: (rs: Role[], u) => {
        const auto = u.autoLeader && !rs.includes("ban_phu_trach");
        if (!rs.length && !auto && !u.checkChannels.length && !u.approveChannels.length) return <span style={{ color: "#999" }}>—</span>;
        return (
          <>
            {rs.map((r) => <Tag key={r} color={r === "admin" ? "red" : "blue"}>{ROLE_LABEL[r]}</Tag>)}
            {auto && <Tag style={WRAP}>Duyệt nội dung (theo chức vụ)</Tag>}
            {u.checkChannels.length > 0 && <Tag color="orange" style={WRAP}>{CHECK_LABEL}: {u.checkChannels.map(channels.name).join(", ")}</Tag>}
            {u.approveChannels.length > 0 && <Tag color="green" style={WRAP}>{APPROVE_LABEL}: {u.approveChannels.map(channels.name).join(", ")}</Tag>}
          </>
        );
      },
    },
    {
      title: "Mật khẩu",
      width: 120,
      render: (_, u) => (u.hasPassword && !u.mustChangePw ? <Tag color="green">Đã đặt</Tag> : <Tag color="orange">Chờ đổi</Tag>),
    },
    {
      title: "Hoạt động",
      dataIndex: "active",
      width: 90,
      render: (v: boolean, u) => <Switch size="small" checked={v} disabled={u.isAppAdmin} onChange={(c) => toggleActive.mutate({ username: u.username, active: c })} />,
    },
    {
      title: "",
      width: 190,
      render: (_, u) => (
        <Space size="small">
          <Button size="small" onClick={() => setEdit(u)}>Sửa</Button>
          <Popconfirm
            title="Đặt lại mật khẩu?"
            description="User quay về mật khẩu mặc định và phải đổi ở lần đăng nhập kế."
            okText="Đặt lại"
            cancelText="Hủy"
            onConfirm={() => resetPw.mutate({ username: u.username })}
          >
            <Button size="small">Reset MK</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <>
      <Typography.Title level={4}>Người dùng</Typography.Title>
      {error && <Alert type="error" title={(error as Error).message} showIcon style={{ marginBottom: 12 }} />}
      <Space wrap style={{ marginBottom: 12 }}>
        <Input.Search allowClear placeholder="Tìm tên, tên đăng nhập, email, phòng…" style={{ width: 300 }} onChange={(e) => setQ(e.target.value)} />
        <Select
          allowClear
          placeholder="Vai trò"
          style={{ width: 200 }}
          value={roleF}
          onChange={setRoleF}
          options={[{ value: "none", label: "(Chưa có vai trò)" }, ...roleOptions, { value: "kiem_tra_ps", label: CHECK_LABEL }, { value: "duyet_ps", label: APPROVE_LABEL }]}
        />
        <Select allowClear showSearch placeholder="Ban" style={{ width: 220 }} value={banF} onChange={setBanF} options={bans.map((b) => ({ value: b, label: b }))} />
        <Button type="primary" onClick={() => setEdit("new")}>Thêm user</Button>
        <Button onClick={() => setImportOpen(true)}>Import CSV</Button>
        <Button disabled={selected.length === 0} onClick={() => setBulkOpen(true)}>Gán vai trò ({selected.length})</Button>
      </Space>
      <Table
        rowKey="username"
        size="small"
        loading={isLoading}
        dataSource={rows}
        columns={columns}
        rowSelection={{ selectedRowKeys: selected, onChange: setSelected, preserveSelectedRowKeys: true }}
        pagination={{ pageSize: 50, showSizeChanger: true, pageSizeOptions: [20, 50, 100], showTotal: (t) => `${t} user` }}
        scroll={{ x: 1200 }}
      />
      {edit && <EditModal user={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload(); }} onResetCustom={(username, password) => resetPw.mutate({ username, password })} />}
      <BulkRolesModal open={bulkOpen} usernames={selected as string[]} onClose={() => setBulkOpen(false)} onDone={() => { setBulkOpen(false); setSelected([]); void reload(); }} />
      <ImportModal open={importOpen} onClose={() => { setImportOpen(false); void reload(); }} />
    </>
  );
}

function EditModal({ user, onClose, onSaved, onResetCustom }: { user: U | null; onClose: () => void; onSaved: () => void; onResetCustom: (u: string, p: string) => void }) {
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState("");
  const channels = useChannels();
  async function save() {
    const v = await form.validateFields();
    setBusy(true);
    try {
      if (user) await api(`/api/users/${encodeURIComponent(user.username)}`, { method: "PATCH", body: v });
      else await api("/api/users", { body: v });
      message.success("Đã lưu");
      onSaved();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open title={user ? `Sửa ${user.username}` : "Thêm user"} onCancel={onClose} onOk={() => void save()} confirmLoading={busy} okText="Lưu" cancelText="Hủy" width={640} destroyOnHidden>
      <Form form={form} layout="vertical" initialValues={user ?? { roles: [], checkChannels: [], approveChannels: [] }}>
        <Form.Item name="username" label="Tên đăng nhập" rules={[{ required: !user }]}>
          <Input disabled={!!user} />
        </Form.Item>
        <Form.Item name="fullName" label="Họ tên" rules={[{ required: true, message: "Nhập họ tên" }]}><Input /></Form.Item>
        <div style={{ display: "flex", gap: 8 }}>
          <Form.Item name="dsBan" label="Ban" style={{ flex: 1 }}><Input /></Form.Item>
          <Form.Item name="dsPhong" label="Phòng" style={{ flex: 1 }}><Input /></Form.Item>
          <Form.Item name="dsTo" label="Tổ" style={{ flex: 1 }}><Input /></Form.Item>
        </div>
        <Form.Item name="jobTitle" label="Chức danh"><Input /></Form.Item>
        <div style={{ display: "flex", gap: 8 }}>
          <Form.Item name="email" label="Email" style={{ flex: 1 }}><Input /></Form.Item>
          <Form.Item name="phone" label="Điện thoại" style={{ flex: 1 }}><Input /></Form.Item>
        </div>
        <Form.Item name="roles" label="Vai trò trong app" extra={LEADER_HINT}>
          <Checkbox.Group options={roleOptions} />
        </Form.Item>
        <Form.Item name="checkChannels" label={`${CHECK_LABEL} các kênh`}>
          <Select mode="multiple" allowClear options={channels.options} placeholder="Không kiểm tra kênh nào" />
        </Form.Item>
        <Form.Item name="approveChannels" label={`${APPROVE_LABEL} các kênh`}>
          <Select mode="multiple" allowClear options={channels.options} placeholder="Không duyệt kênh nào" />
        </Form.Item>
      </Form>
      {user ? (
        <Descriptions size="small" column={1} bordered style={{ marginTop: 8 }}>
          <Descriptions.Item label="Đăng nhập gần nhất">{fmtTime(user.lastLoginAt)}</Descriptions.Item>
          <Descriptions.Item label="Đặt mật khẩu cụ thể">
            <Space.Compact>
              <Input.Password placeholder="≥ 8 ký tự" value={pw} onChange={(e) => setPw(e.target.value)} style={{ width: 220 }} />
              <Button disabled={pw.length < 8} onClick={() => { onResetCustom(user.username, pw); setPw(""); }}>Đặt (user phải đổi lại)</Button>
            </Space.Compact>
          </Descriptions.Item>
        </Descriptions>
      ) : (
        <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>User mới dùng mật khẩu mặc định của hệ thống và phải đổi ở lần đăng nhập đầu.</Typography.Paragraph>
      )}
    </Modal>
  );
}

interface BulkChange { add: Role[]; remove: Role[]; addCheck: number[]; removeCheck: number[]; addApprove: number[]; removeApprove: number[] }
const NO_CHANGE: BulkChange = { add: [], remove: [], addCheck: [], removeCheck: [], addApprove: [], removeApprove: [] };

function BulkRolesModal({ open, usernames, onClose, onDone }: { open: boolean; usernames: string[]; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState<BulkChange>(NO_CHANGE);
  const [busy, setBusy] = useState(false);
  const channels = useChannels();
  async function run() {
    setBusy(true);
    try {
      for (let i = 0; i < usernames.length; i += BATCH) {
        await api("/api/users/bulk-roles", { body: { usernames: usernames.slice(i, i + BATCH), ...v } });
      }
      message.success(`Đã cập nhật ${usernames.length} user`);
      setV(NO_CHANGE);
      onDone();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const pick = (key: keyof BulkChange, options: { value: string | number; label: string }[], placeholder: string) => (
    <Select mode="multiple" style={{ width: "100%", marginBottom: 8 }} value={v[key] as (string | number)[]} onChange={(x) => setV({ ...v, [key]: x })} options={options} placeholder={placeholder} />
  );
  return (
    <Modal open={open} title={`Gán vai trò cho ${usernames.length} user`} onCancel={onClose} onOk={() => void run()} confirmLoading={busy} okButtonProps={{ disabled: Object.values(v).every((x) => !x.length) }} okText="Áp dụng" cancelText="Hủy" destroyOnHidden>
      <Typography.Paragraph type="secondary">{LEADER_HINT}</Typography.Paragraph>
      <Typography.Text strong>Thêm</Typography.Text>
      {pick("add", roleOptions, "Vai trò cần thêm")}
      {pick("addCheck", channels.options, `${CHECK_LABEL}: thêm kênh`)}
      {pick("addApprove", channels.options, `${APPROVE_LABEL}: thêm kênh`)}
      <Typography.Text strong>Gỡ</Typography.Text>
      {pick("remove", roleOptions, "Vai trò cần gỡ")}
      {pick("removeCheck", channels.options, `${CHECK_LABEL}: gỡ kênh`)}
      {pick("removeApprove", channels.options, `${APPROVE_LABEL}: gỡ kênh`)}
    </Modal>
  );
}

function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [fileName, setFileName] = useState("");
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ created: number; updated: number; skipped: string[] } | null>(null);
  const [err, setErr] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function pick(f: File | undefined) {
    setResult(null);
    setErr("");
    setProgress(0);
    if (!f) return;
    const text = await f.text();
    // file lưu kiểu ANSI từ Excel sẽ hỏng dấu tiếng Việt: chặn ngay, không nạp nhầm
    if (text.includes("\uFFFD")) {
      setRows([]);
      setErr('File không phải UTF-8 (sẽ hỏng dấu tiếng Việt). Trong Excel chọn Save As → "CSV UTF-8 (Comma delimited)" rồi chọn lại.');
      return;
    }
    const objs = csvToObjects(text);
    if (objs.length === 0 || !("username" in objs[0])) {
      setRows([]);
      setErr("Không đọc được file: cần dòng tiêu đề có cột username (và full_name, ds_ban, ds_phong, ds_to, ds_vai_tro, JobTitles, Email, phone).");
      return;
    }
    setFileName(f.name);
    setRows(
      objs.map((o) => ({
        username: o.username,
        fullName: o.full_name,
        dsBan: o.ds_ban,
        dsPhong: o.ds_phong,
        dsTo: o.ds_to,
        dsVaiTro: o.ds_vai_tro,
        jobTitle: o.jobtitles ?? o.job_title,
        email: o.email,
        phone: o.phone,
      })),
    );
  }

  async function run() {
    setBusy(true);
    setErr("");
    const total = { created: 0, updated: 0, skipped: [] as string[] };
    try {
      for (let i = 0; i < rows.length; i += BATCH) {
        const r = await api<typeof total>("/api/users/import", { body: { rows: rows.slice(i, i + BATCH) } });
        total.created += r.created;
        total.updated += r.updated;
        total.skipped.push(...r.skipped);
        setProgress(Math.round((Math.min(i + BATCH, rows.length) / rows.length) * 100));
      }
      setResult(total);
    } catch (e) {
      setErr(`${(e as Error).message} — đã xử lý ${total.created + total.updated} dòng trước khi lỗi; có thể chạy lại an toàn.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title="Import user từ CSV" onCancel={onClose} footer={[
      <Button key="c" onClick={onClose}>Đóng</Button>,
      <Button key="r" type="primary" disabled={rows.length === 0 || busy || !!result} loading={busy} onClick={() => void run()}>Import {rows.length || ""} dòng</Button>,
    ]} destroyOnHidden width={560}>
      <Typography.Paragraph type="secondary">
        Chỉ cập nhật hồ sơ (họ tên, ban/phòng/tổ, email…). Không đổi mật khẩu, vai trò hay trạng thái của user đã có. User mới chưa có vai trò nào.
        File chứa dữ liệu cá nhân: không đưa vào git.
      </Typography.Paragraph>
      <input ref={input} type="file" accept=".csv,text/csv" onChange={(e) => void pick(e.target.files?.[0])} />
      {rows.length > 0 && <Typography.Paragraph style={{ marginTop: 12 }}>{fileName}: {rows.length} dòng.</Typography.Paragraph>}
      {busy && <Progress percent={progress} />}
      {err && <Alert type="error" showIcon title={err} style={{ marginTop: 12 }} />}
      {result && (
        <Alert type="success" showIcon style={{ marginTop: 12 }} title={`Xong: thêm mới ${result.created}, cập nhật ${result.updated}${result.skipped.length ? `, bỏ qua ${result.skipped.length} dòng tên đăng nhập không hợp lệ` : ""}.`} description={result.skipped.length ? result.skipped.slice(0, 10).join(", ") : undefined} />
      )}
    </Modal>
  );
}
