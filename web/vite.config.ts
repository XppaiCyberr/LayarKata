import { resolve } from "node:path";
import { defineConfig } from "vite";

const backend = "http://127.0.0.1:7777";

export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        overlay: resolve(import.meta.dirname, "overlay/index.html"),
        panel: resolve(import.meta.dirname, "panel/index.html"),
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": backend,
      "/ws": { target: backend.replace("http", "ws"), ws: true },
    },
  },
});
