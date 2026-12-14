import type { Message } from "@langchain/langgraph-sdk";
import { expect, test } from "@rstest/core";

import { displayText } from "@/core/messages/display-text";
import { visibleProcessingText } from "@/core/messages/processing-display";
import {
  getAssistantTurnCopyData,
  getMessageCopyData,
} from "@/core/messages/utils";

test("redacts file addresses and credentials in visible text and copied answers", () => {
  const raw = String.raw`已处理 /mnt/user-data/uploads/文件.pdf、C:\Users\private\附件.docx、file:///home/team/a.txt、\\server\share\b.csv。Authorization: Bearer secret123，api_key=private-key。https://example.com/download?X-Amz-Signature=private`;
  const answer = { type: "ai", content: raw } as Message;
  for (const text of [
    displayText(raw),
    getMessageCopyData(answer),
    getAssistantTurnCopyData([answer]),
  ]) {
    expect(text).not.toMatch(
      /mnt|private|team|Users|secret123|server|share|Signature/,
    );
    expect(text).toContain("文件.pdf、附件.docx、a.txt、b.csv");
  }
  expect(answer.content).toBe(raw);
  expect(visibleProcessingText("核对 /home/team/a.txt。")).toBe("核对 a.txt。");
  expect(displayText("读取 /mnt/user-data/partial")).not.toContain("partial");
});

test("keeps safe links, citations, formulas and download actions intact", () => {
  const safe =
    "比例 1/2，[来源](https://example.org/data/page) [citation: 1](/knowledge/citation-preview?document_id=doc-1)";
  expect(displayText(safe, true)).toBe(safe);
  const link = "[下载报告](/mnt/user-data/outputs/report.pdf)";
  expect(displayText(link, true)).toBe(link);
  expect(displayText(link)).not.toContain("/mnt");
  expect(displayText(link.slice(0, -1), true)).not.toContain("/mnt");
});

test("masks paths containing spaces, private addresses and credentials across rendered paragraphs", () => {
  const text = String.raw`文件 D:\Team Files\财务\报告.docx 和 /project/team/表格.xlsx。地址 http://192.168.0.4:8000/secret，密钥：example-value`;
  expect(displayText(text)).toBe(
    "文件 报告.docx 和 表格.xlsx。地址 •••，密钥：•••",
  );
  expect(displayText(String.raw`x = 1 \\ y = 2`)).toBe(
    String.raw`x = 1 \\ y = 2`,
  );
});

test("keeps local preview destinations only for complete Markdown actions", () => {
  const address =
    "http://localhost:2026/knowledge/citation-preview?preview=side-panel&preview_key=doc&page=2&highlights=%5B%22evidence%22%5D";
  const citation = `[citation: 1](${address})`;
  const source = `[查看来源文件](${address})`;
  expect(displayText(`${citation} ${source}`, true)).toBe(
    `${citation} ${source}`,
  );
  expect(displayText(`${address} ${citation}`, true)).toBe(`••• ${citation}`);
  expect(displayText(citation)).not.toContain("localhost");
  expect(visibleProcessingText(citation)).not.toContain("localhost");
  expect(
    getMessageCopyData({ type: "ai", content: citation } as Message),
  ).not.toContain("localhost");
  for (const text of [
    citation.slice(0, -1),
    "!" + citation,
    "\\" + citation,
    "`" + citation + "`",
    "```md\n" + citation + "\n```",
    citation.replace("side-panel", "other"),
    citation.replace("page=2", "token=private"),
    citation.replace("page=2", "X-Amz-Signature=private"),
    citation.replace("localhost", "bob:private@localhost"),
    citation.replace(
      "knowledge/citation-preview",
      "api/threads/1/artifacts/doc",
    ),
  ]) {
    expect(displayText(text, true)).not.toMatch(/localhost|private/);
  }
});
