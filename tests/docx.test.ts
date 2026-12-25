import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import { extractDocx } from "../src/import/docx";

/** 构造最小合法 ZIP（含中央目录），用于验证本地 DOCX 读取。 */
function zip(entries: { name: string; data: Uint8Array; deflate?: boolean }[]): Uint8Array {
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name); const raw = Buffer.from(entry.data);
    const compressed = entry.deflate ? deflateRawSync(raw) : raw;
    const method = entry.deflate ? 8 : 0;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    locals.push(local, name, compressed);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + compressed.length;
  }
  const cd = Buffer.concat(centrals); const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

const body = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>1. 简述栈与队列的区别。</w:t></w:r></w:p>
<w:p><w:r><w:t>参考答案：</w:t></w:r><w:r><w:t>栈后进先出，队列先进先出。</w:t></w:r></w:p>
<w:p><w:del w:id="1"><w:r><w:delText>已删除的旧答案</w:delText></w:r></w:del><w:r><w:t>保留的新段落 &amp; 符号</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>题干</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>答案</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>TCP 是面向什么的协议？</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>连接</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:t>尾段</w:t><w:tab/><w:t>制表符保留</w:t><w:br/><w:t>换行</w:t></w:r></w:p>
</w:body></w:document>`;

describe("DOCX 本地抽取", () => {
  it("读取 deflate 压缩的正文，保留段落、合并连续 run、丢弃修订删除文字与域代码", async () => {
    const file = zip([
      { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>"), deflate: false },
      { name: "word/document.xml", data: new TextEncoder().encode(body), deflate: true },
    ]);
    const result = await extractDocx(file);
    expect(result.text).toContain("1. 简述栈与队列的区别。");
    expect(result.text).toContain("参考答案：栈后进先出，队列先进先出。");
    expect(result.text).toContain("保留的新段落 & 符号");
    expect(result.text).not.toContain("已删除的旧答案");
    expect(result.text).toContain("题干\t答案");
    expect(result.text).toContain("TCP 是面向什么的协议？\t连接");
    expect(result.text).toContain("尾段\t制表符保留\n换行");
    expect(result.warnings.some((w) => w.includes("表格"))).toBe(true);
  });
  it("也支持 stored 条目的最小 DOCX，避免依赖特定压缩器", async () => {
    const file = zip([{ name: "word/document.xml", data: new TextEncoder().encode("<w:document><w:body><w:p><w:r><w:t>1. 简答题：什么是进程？</w:t></w:r></w:p></w:body></w:document>") }]);
    expect((await extractDocx(file)).text).toContain("什么是进程");
  });
  it("拒绝非 ZIP、缺少正文、只有图片没有文字的文档", async () => {
    await expect(extractDocx(new TextEncoder().encode("not a zip"))).rejects.toThrow(/DOCX/);
    await expect(extractDocx(zip([{ name: "a.txt", data: new TextEncoder().encode("x") }]))).rejects.toThrow(/document\.xml/);
    await expect(extractDocx(zip([{ name: "word/document.xml", data: new TextEncoder().encode("<w:document><w:body><w:p/></w:body></w:document>") }]))).rejects.toThrow(/OCR/);
  });
});
