// Build giao diện cho bản dự phòng: cùng mã src/web, bật cờ VITE_LOCAL (đăng nhập SSO, nhãn "Bản dự phòng").
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: { "import.meta.env.VITE_LOCAL": JSON.stringify("1") },
  build: { outDir: "dist-local/web", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
