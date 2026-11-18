import { execSync } from "node:child_process";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * Версия сборки: 0.5.<номер коммита>, с «+» при незакоммиченных правках.
 * Git может быть недоступен (распакованный архив) — тогда номер 0.
 */
function appVersion() {
  try {
    const commit = execSync("git rev-list --count HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    const dirty = execSync("git status --porcelain", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    return `0.5.${commit}${dirty ? "+" : ""}`;
  } catch {
    return "0.5.0";
  }
}

/**
 * Виртуальный модуль с версией сборки: и dev-сервер, и сборка получают
 * одну и ту же строку, без глобальных переменных и env-файлов.
 */
function versionModule() {
  const id = "virtual:app-version";
  const resolved = "\0" + id;
  return {
    name: "app-version",
    resolveId(source) {
      return source === id ? resolved : null;
    },
    load(source) {
      if (source !== resolved) return null;
      return `export const APP_VERSION = ${JSON.stringify(appVersion())};`;
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), versionModule()],
  // Relative base path works on any hosting (GitHub Pages, custom domain, etc.)
  base: process.env.BASE_URL || "./",
  build: {
    rollupOptions: {
      output: {
        // Разделяем крупные вендоры: движок игры грузится отдельно от React,
        // физических бэкендов и рендера, основной чанк остаётся меньше 500 kB.
        manualChunks: {
          react: ["react", "react-dom"],
          physics: ["planck", "p2-es"],
          render: ["picogl"],
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 3000,
    strictPort: true,
    hmr: {
      port: 3000,
    },
  },
});
