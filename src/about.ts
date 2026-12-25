import packageInfo from "../package.json";

/** 关于页的单一事实来源：版本随安装包一起构建，避免页面写死后与更新日志脱节。 */
export const ABOUT = Object.freeze({
  name: "Study Questions",
  title: "在线刷题",
  version: packageInfo.version,
  repositoryUrl: "https://github.com/Jsenn123/Study-Questions",
  intro: "Study Questions 是一个本地优先的个人题库与刷题工作台。它把 Markdown 题库变成可以练习、复盘和追踪的学习资料，让每一道错题都有迹可循。",
  highlights: Object.freeze([
    Object.freeze({ title: "完整刷题流程", text: "支持十三种题型、即时反馈与整套交卷，按自己的节奏开始刷题或专项训练。" }),
    Object.freeze({ title: "错题有迹可循", text: "答题卡区分正确、错误与待自评；到期复习、学习记录和错题档案帮你持续巩固。" }),
    Object.freeze({ title: "数据留在本机", text: "题库、草稿与学习记录保存在本机，支持完整备份、恢复与题库版本历史。" }),
  ]),
});

export type AboutInfo = typeof ABOUT;
