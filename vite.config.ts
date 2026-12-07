import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import vercel from "./vercel.json";

const headers = Object.fromEntries(vercel.headers[0].headers.map(({ key, value }) => [key, value]));

export default defineConfig({
  plugins: [react()],
  worker: { format: "es" },
  optimizeDeps: { exclude: ["@huggingface/transformers"] },
  preview: { headers },
  build: { target: "es2022", sourcemap: false }
});