import { defineConfig } from "vitest/config";

// Vite 只负责 TypeScript 前端的开发服务器与产物构建；
// `npm run tauri dev` / `npm run tauri build` 会读取这里的 1420 端口与 dist 目录。
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // 规范正文只有 md/FORMAT.md 这一份，位于项目根内；前端与测试都直接导入它。
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "es2021",
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
