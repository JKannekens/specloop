import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // The server allows http://localhost:5173 by default (SPECLOOP_WEB_ORIGIN), so keep this port.
  server: { port: 5173, strictPort: true },
  test: { environment: "node" },
});
