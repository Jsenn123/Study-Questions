import { describe, expect, it } from "vitest";
import packageInfo from "../package.json";
import { ABOUT } from "../src/about";

describe("设置中的关于信息", () => {
  it("版本号跟随安装包，不在界面硬编码第二份", () => {
    expect(ABOUT.version).toBe(packageInfo.version);
    expect(ABOUT.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("提供项目简介、三条概览和准确的 GitHub 仓库地址", () => {
    expect(ABOUT.name).toBe("Study Questions");
    expect(ABOUT.intro.length).toBeGreaterThan(30);
    expect(ABOUT.highlights).toHaveLength(3);
    expect(ABOUT.highlights.map((item) => item.title)).toEqual(["完整刷题流程", "错题有迹可循", "数据留在本机"]);
    expect(ABOUT.repositoryUrl).toBe("https://github.com/Jsenn123/Study-Questions");
    expect(new URL(ABOUT.repositoryUrl).protocol).toBe("https:");
  });
});
