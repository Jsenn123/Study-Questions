/**
 * 在线刷题 —— 前端入口（Vite 打包为 ES module，由 index.html 引入）
 */
import "./style.css";
import { createApp } from "./app";

const app = createApp();
app.init();

// 开发时方便在控制台查看当前实例（生产构建同样暴露一个只读入口）
declare global {
  interface Window {
    __studyApp?: typeof app;
  }
}
window.__studyApp = app;
