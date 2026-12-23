import { useRef, useState } from "react";
import { Alert, Button, Card, Input, InputNumber, Progress, Space, Typography } from "antd";

const MiB = 1024 * 1024;

export default function Spike() {
  const [key, setKey] = useState(sessionStorage.getItem("spikeKey") ?? "");
  const [log, setLog] = useState<string[]>([]);
  const [pct, setPct] = useState(0);
  const [chunkMiB, setChunkMiB] = useState(48);
  const [uploaded, setUploaded] = useState<string>("");
  const [audioSrc, setAudioSrc] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const say = (s: string) => setLog((l) => [`${new Date().toLocaleTimeString()}  ${s}`, ...l].slice(0, 200));

  const api = async (path: string, init: RequestInit = {}) => {
    sessionStorage.setItem("spikeKey", key);
    const res = await fetch(path, { ...init, headers: { ...(init.headers as object), "X-Spike-Key": key } });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* không phải JSON */ }
    if (!res.ok) throw new Error(`${res.status} ${json ? JSON.stringify(json) : text.slice(0, 300)}`);
    return json;
  };

  const run = (label: string, fn: () => Promise<unknown>) => async () => {
    try { say(`${label} …`); say(`${label} → ${JSON.stringify(await fn())}`); }
    catch (e: any) { say(`${label} LỖI: ${e.message}`); }
  };

  const pickFile = () => {
    const f = fileRef.current?.files?.[0];
    if (!f) throw new Error("Chưa chọn file");
    return f;
  };

  // Gửi từng khúc qua Worker
  const chunked = async () => {
    const f = pickFile();
    const size = chunkMiB * MiB;
    const t0 = performance.now();
    const { sessionId } = await api("/api/spike/start", { method: "POST" });
    let offset = 0;
    while (offset < f.size) {
      const part = f.slice(offset, offset + size);
      for (let attempt = 1; ; attempt++) {
        try {
          await api(`/api/spike/chunk?session=${encodeURIComponent(sessionId)}&offset=${offset}`, { method: "PUT", body: part });
          break;
        } catch (e: any) {
          say(`khúc offset=${offset} lỗi (lần ${attempt}): ${e.message}`);
          if (attempt >= 3) throw e;
        }
      }
      offset += part.size;
      setPct(Math.round((offset / f.size) * 100));
    }
    const done = await api(`/api/spike/finish?session=${encodeURIComponent(sessionId)}&offset=${offset}&name=${encodeURIComponent(f.name)}`, { method: "POST" });
    const sec = (performance.now() - t0) / 1000;
    setUploaded(done.path);
    return { ...done, seconds: Math.round(sec), MBps: +(f.size / MiB / sec).toFixed(1) };
  };

  const play = async () => {
    const { link, size } = await api(`/api/spike/link?path=${encodeURIComponent(uploaded)}`);
    setAudioSrc(link);
    return { size, note: "Thử tua (kéo thanh thời gian) để kiểm tra Range" };
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
      <Alert type="warning" showIcon title="Trang tạm cho M0 — sẽ xóa sau khi chốt phương án upload." />
      <Card size="small" title="Khóa spike (SPIKE_KEY)">
        <Input.Password value={key} onChange={(e) => setKey(e.target.value)} placeholder="Giá trị SPIKE_KEY" />
      </Card>
      <Card size="small" title="1. Hạ tầng">
        <Space wrap>
          <Button onClick={run("health", () => api("/api/health"))}>D1 / health</Button>
          <Button onClick={run("pbkdf2", () => api("/api/spike/pbkdf2"))}>PBKDF2 10k</Button>
          <Button onClick={run("dropbox", () => api("/api/spike/dropbox/status"))}>Dropbox status</Button>
        </Space>
      </Card>
      <Card size="small" title="2. Upload file thử (mp3 lớn)">
        <Space orientation="vertical" style={{ width: "100%" }}>
          <input type="file" ref={fileRef} accept="audio/*,.mp3" />
          <Space wrap>
            Khúc (MiB, bội của 4): <InputNumber min={4} max={64} step={4} value={chunkMiB} onChange={(v) => setChunkMiB(v ?? 48)} />
            <Button type="primary" onClick={run("upload theo khúc", chunked)}>Upload theo khúc (qua Worker)</Button>
          </Space>
          <Progress percent={pct} />
          <Space wrap>
            <Typography.Text type="secondary">File trên Dropbox: {uploaded || "(chưa có)"}</Typography.Text>
            <Button disabled={!uploaded} onClick={run("lấy link phát", play)}>Phát thử</Button>
            <Button danger disabled={!uploaded} onClick={run("xóa", async () => { const r = await api(`/api/spike/file?path=${encodeURIComponent(uploaded)}`, { method: "DELETE" }); setUploaded(""); setAudioSrc(""); return r; })}>Xóa file thử</Button>
          </Space>
          {audioSrc && <audio controls src={audioSrc} style={{ width: "100%" }} />}
        </Space>
      </Card>
      <Card size="small" title="Nhật ký">
        <pre style={{ maxHeight: 280, overflow: "auto", margin: 0, fontSize: 12 }}>{log.join("\n")}</pre>
      </Card>
    </Space>
  );
}
