// Build phần máy chủ của bản dự phòng (Node). Không dùng plugin Cloudflare.
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  build: {
    ssr: true,
    outDir: "dist-local/server",
    emptyOutDir: true,
    target: "node22",
    rollupOptions: {
      input: { main: "local/main.ts", app: "local/app.ts" },
      preserveEntrySignatures: "strict",
      output: { entryFileNames: "[name].js" },
    },
  },
});
