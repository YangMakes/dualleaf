import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
export default defineConfig({
  plugins: [
    {
      name: "pdf-local-cmaps",
      generateBundle() {
        const dir = path.resolve("apps/web/node_modules/pdfjs-dist/cmaps");
        for (const name of fs.readdirSync(dir))
          if (name.endsWith(".bcmap") || name === "LICENSE")
            this.emitFile({
              type: "asset",
              fileName: "assets/cmaps/" + name,
              source: fs.readFileSync(path.join(dir, name)),
            });
      },
    },
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/katex/")) return "math";
          if (id.includes("/react-dom/") || id.includes("/react/"))
            return "react";
        },
      },
    },
  },
});
