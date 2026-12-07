import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import vercel from "./vercel.json";

// The local preview sends the same headers as the live site.
const liveHeaders: Plugin = {
  name: "live-headers",
  configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      const path = (request.url ?? "/").split("?")[0];
      for (const rule of vercel.headers) {
        if (new RegExp(`^${rule.source}$`).test(path)) for (const { key, value } of rule.headers) response.setHeader(key, value);
      }
      next();
    });
  }
};

export default defineConfig({
  plugins: [react(), liveHeaders],
  // The "-iso" suffix gives every worker a new address, so none is served from an offline
  // cache saved before the isolation headers existed (a browser would refuse to run it).
  worker: { format: "es", rollupOptions: { output: { entryFileNames: "assets/[name]-[hash]-iso.js" } } },
  optimizeDeps: { exclude: ["@huggingface/transformers"] },
  build: { target: "es2022", sourcemap: false }
});