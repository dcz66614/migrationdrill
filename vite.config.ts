import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Minimal Vite skeleton for P041 MigrationDrill (T001).
// The S0 PoC lives in evidence/s0/poc/ (worker + runner); src/ only mounts it.
// No COOP/COEP headers: the PoC uses the single-threaded sqlite-wasm build,
// which does not require SharedArrayBuffer.
export default defineConfig({
  plugins: [react()],
  worker: {
    format: "es",
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
});
