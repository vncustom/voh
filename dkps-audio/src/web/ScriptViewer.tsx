import { useState } from "react";
import { Button, Space } from "antd";

/** Xem file kịch bản .doc/.docx ngay trên web (máy chủ trả bản PDF do Dropbox chuyển đổi). */
export function ScriptViewer({ fileId, defaultOpen = false }: { fileId: number; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const url = `/api/files/${fileId}/preview`;
  return (
    <div style={{ width: "100%" }}>
      <Space wrap>
        <Button size="small" type={open ? "default" : "primary"} onClick={() => setOpen(!open)}>{open ? "Ẩn kịch bản" : "Xem kịch bản"}</Button>
        <Button size="small" href={url} target="_blank">Mở tab mới</Button>
        <Button size="small" href={`/api/files/${fileId}/download`}>Tải về</Button>
      </Space>
      {open && <iframe src={url} title="Kịch bản" style={{ width: "100%", height: "70vh", border: "1px solid #d9d9d9", marginTop: 8 }} />}
    </div>
  );
}
