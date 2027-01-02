// Nối HTTP server của Node với handler kiểu Request -> Response.
import { createServer } from "node:http";
import { Readable, pipeline } from "node:stream";

const MAX_BODY = 10 * 1024 * 1024; // file mp3 đi thẳng lên Dropbox, request gửi tới app đều nhỏ

export function serve(handler: (request: Request) => Response | Promise<Response>, port: number, host: string) {
  const server = createServer(async (req, res) => {
    try {
      if (!req.url?.startsWith("/")) {
        res.writeHead(400).end();
        return;
      }
      const url = new URL(`http://${req.headers.host ?? "localhost"}${req.url}`);
      const headers = new Headers();
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
      // worker đọc IP từ header này của Cloudflare; ghi đè để máy khách không tự khai
      headers.set("CF-Connecting-IP", req.socket.remoteAddress ?? "");

      let body: Uint8Array | undefined;
      if (req.method !== "GET" && req.method !== "HEAD") {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += (chunk as Buffer).length;
          if (size > MAX_BODY) {
            res.writeHead(413, { Connection: "close" }).end();
            return;
          }
          chunks.push(chunk as Buffer);
        }
        body = Buffer.concat(chunks);
      }

      const out = await handler(new Request(url, { method: req.method, headers, body: body as BodyInit | undefined }));
      const outHeaders: Record<string, string | string[]> = Object.fromEntries(out.headers);
      const cookies = out.headers.getSetCookie();
      if (cookies.length) outHeaders["set-cookie"] = cookies;
      res.writeHead(out.status, outHeaders);
      if (!out.body || req.method === "HEAD") {
        res.end();
        return;
      }
      pipeline(Readable.fromWeb(out.body as never), res, (err) => {
        if (err && err.code !== "ERR_STREAM_PREMATURE_CLOSE") console.error(err);
      });
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.listen(port, host, () => console.log(`Bản dự phòng đang chạy ở cổng ${port} (http://localhost:${port})`));
  return server;
}
