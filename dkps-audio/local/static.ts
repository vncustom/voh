// Trả file giao diện đã build (thay cho static assets của Cloudflare), giữ header bảo mật trong public/_headers.
import { existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/** Định dạng _headers của Cloudflare: dòng đường dẫn, các dòng thụt vào là "Tên: giá trị". */
function headerRules(file: string): { prefix: string; exact: boolean; headers: [string, string][] }[] {
  if (!existsSync(file)) return [];
  const rules: ReturnType<typeof headerRules> = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      const path = line.trim();
      rules.push({ prefix: path.replace(/\*$/, ""), exact: !path.endsWith("*"), headers: [] });
    } else {
      const i = line.indexOf(":");
      if (i > 0) rules.at(-1)?.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
    }
  }
  return rules;
}

export function staticFiles(root: string) {
  const base = normalize(root);
  const rules = headerRules(join(base, "_headers"));

  const isFile = async (path: string) => {
    try {
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  };

  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method Not Allowed", { status: 405 });
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }
    let file = join(base, pathname);
    const inside = file.startsWith(base + sep) && !pathname.includes("\0");
    if (!inside || pathname === "/_headers" || !(await isFile(file))) {
      // file trong /assets/ thiếu thì 404, để trình duyệt không cache nhầm trang HTML
      if (pathname.startsWith("/assets/")) return new Response("Not Found", { status: 404 });
      file = join(base, "index.html"); // SPA: mọi đường dẫn khác trả trang chính
      if (!(await isFile(file))) return new Response("Chưa build giao diện: chạy npm run local:build", { status: 500 });
    }
    const headers = new Headers({ "Content-Type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream" });
    for (const r of rules) {
      if (r.exact ? pathname !== r.prefix : !pathname.startsWith(r.prefix)) continue;
      for (const [k, v] of r.headers) headers.set(k, v);
    }
    return new Response(request.method === "HEAD" ? null : new Uint8Array(await readFile(file)), { headers });
  };
}
