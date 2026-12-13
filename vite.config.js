const { defineConfig } = require("vite");

module.exports = defineConfig({
  configFile: false,
  publicDir: false,
  build: {
    outDir: "public/assets",
    emptyOutDir: false,
    sourcemap: false,
    rollupOptions: {
      input: "client/index.jsx",
      output: {
        entryFileNames: "jarvis-chart.js",
        chunkFileNames: "jarvis-[name]-[hash].js",
        assetFileNames: "jarvis-[name]-[hash][extname]"
      }
    }
  }
});
