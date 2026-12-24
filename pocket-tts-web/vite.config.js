import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: { input: ["index.html", "dictation.html", "female.html"] }
  },
  optimizeDeps: { exclude: ["pocket-tts-js"] }
});
