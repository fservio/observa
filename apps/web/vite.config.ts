import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ command }) => ({
  plugins: [react()],
  // Production assets are served by the API Worker. Never bake .env.local's
  // localhost API address or demo mode into a published bundle.
  define: command === 'build' ? {
    'import.meta.env.VITE_API_URL': JSON.stringify(''),
    'import.meta.env.VITE_DEMO_MODE': JSON.stringify('false'),
  } : {},
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8787",
    },
  },
}));
