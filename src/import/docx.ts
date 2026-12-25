/**
 * 本地 DOCX 文本抽取：只读取 ZIP 中的 word/document.xml，不执行宏、不解析外链。
 * ZIP 解压使用标准 DecompressionStream("deflate-raw")，无第三方依赖。
 */
export interface DocxExtractResult { text: string; warnings: string[]; }

function u16(b: Uint8Array, p: number) { return b[p] | (b[p + 1] << 8); }
function u32(b: Uint8Array, p: number) { return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0; }
function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    if (e === "amp") return "&"; if (e === "lt") return "<"; if (e === "gt") return ">"; if (e === "quot") return '"'; if (e === "apos") return "'";
    const code = e.startsWith("#x") ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const DS = (globalThis as unknown as { DecompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array> }).DecompressionStream;
  if (!DS) throw new Error("当前运行环境缺少 DecompressionStream，暂不支持 DOCX 解压");
  const copy = new Uint8Array(data.byteLength); copy.set(data);
  const stream = new Blob([copy]).stream().pipeThrough(new DS("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readZipEntry(bytes: Uint8Array, wanted: string): Promise<Uint8Array | null> {
  // 从尾部向前寻找 EOCD（允许最多 64KB 注释）。
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 DOCX/ZIP 文件（缺少目录记录）");
  const count = u16(bytes, eocd + 10); const cdOffset = u32(bytes, eocd + 16);
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || u32(bytes, p) !== 0x02014b50) break;
    const method = u16(bytes, p + 10); const compSize = u32(bytes, p + 20); const nameLen = u16(bytes, p + 28); const extraLen = u16(bytes, p + 30); const commentLen = u16(bytes, p + 32);
    const localOffset = u32(bytes, p + 42);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (name === wanted) {
      if (localOffset + 30 > bytes.length || u32(bytes, localOffset) !== 0x04034b50) throw new Error("DOCX 内部目录损坏");
      const lName = u16(bytes, localOffset + 26); const lExtra = u16(bytes, localOffset + 28);
      const start = localOffset + 30 + lName + lExtra;
      if (start + compSize > bytes.length) throw new Error("DOCX 内部条目被截断");
      const raw = bytes.subarray(start, start + compSize);
      if (method === 0) return raw.slice();
      if (method === 8) return inflateRaw(raw);
      throw new Error(`DOCX 使用了不支持的压缩方式（${method}）`);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/** 将 DOCX 正文转成保留段落、表格单元格和换行的文本。 */
export async function extractDocx(data: Uint8Array): Promise<DocxExtractResult> {
  if (data.length < 22 || data[0] !== 0x50 || data[1] !== 0x4b) throw new Error("文件不是有效的 DOCX（请确认扩展名与实际格式一致）");
  const warnings: string[] = [];
  const entry = await readZipEntry(data, "word/document.xml");
  if (!entry) throw new Error("DOCX 中缺少正文 document.xml");
  let xml = new TextDecoder().decode(entry);
  // 删除修订删除文字与域代码，避免把已删内容导入题库。
  xml = xml.replace(/<w:del\b[\s\S]*?<\/w:del>/g, "").replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, "");
  // 只保留 w:t 文字节点，其余标签丢弃；再把单元格/段落分隔还原。
  const pieces: string[] = [];
  const token = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<\/w:tc>|<\/w:tr>|<\/w:p>|<w:tab\/>|<w:br\/>|<w:cr\/>/g;
  let m: RegExpExecArray | null;
  while ((m = token.exec(xml))) {
    if (m[1] !== undefined) pieces.push(decodeXml(m[1]));
    else if (m[0] === "</w:tc>") pieces.push("\t");
    else if (m[0] === "</w:tr>" || m[0] === "</w:p>") pieces.push("\n");
    else if (m[0] === "<w:tab/>") pieces.push("\t");
    else pieces.push("\n");
  }
  // 单元格内段落先产生换行、随后出现列分隔符：按列格式收拢为制表符，保持每行一条记录。
  let text = pieces.join("").replace(/\n\t/g, "\t").replace(/\t+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
  if (/<w:tbl>/.test(xml)) warnings.push("表格已转为制表符分列文本；合并单元格可能只保留首格内容");
  if (!text) throw new Error("DOCX 正文没有可读取的文字（扫描图片需先做 OCR）");
  return { text, warnings };
}
