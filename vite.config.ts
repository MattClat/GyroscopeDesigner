import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  worker: { format: "es" },
  server: {
    port: 5173,
    // not part of the app: the packaged release and other work folders (watching a file the antivirus
    // is scanning crashed the dev server with EBUSY)
    watch: { ignored: ["**/release/**", "**/blender/**", "**/scratch/**", "**/dist/**"] },
  },
});
