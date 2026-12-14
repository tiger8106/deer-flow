import { expect, test } from "@playwright/test";

import { mockLangGraphAPI, MOCK_THREAD_ID } from "./utils/mock-api";

for (const width of [1440, 390]) {
  test(`source-only file links open the sidebar without a new tab at width ${width}`, async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width, height: 850 });
    const source = `${process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000"}/knowledge/citation-preview?preview=side-panel&preview_key=book&document_id=book&sheet=s_bank&page=3&title=bank.xlsx&source_pages=%5B3%5D&highlights=%5B%22A3%22%5D`;
    mockLangGraphAPI(page, {
      threads: [
        {
          thread_id: MOCK_THREAD_ID,
          title: "Excel lookup",
          messages: [
            {
              type: "ai",
              id: "source-only",
              content: `已找到记录。\n\n检索来源（未标注具体引用位置）：[citation: 1](${source})\n\n[查看来源文件](${source})\n\n[不安全的地址](${source}&token=private)`,
            },
          ],
        },
      ],
    });
    await page.route("**/api/threads/*/messages/page*", (route) =>
      route.fulfill({
        json: { data: [], has_more: false, next_before_seq: null },
      }),
    );
    await page.route("**/knowledge/citation-preview?**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<main>Bank sheet PDF</main>",
      }),
    );
    await page.goto(`/workspace/chats/${MOCK_THREAD_ID}`);
    const chatUrl = page.url();
    const badge = page.getByRole("link", { name: "[1]", exact: true }).first();
    await expect(badge).toBeVisible({ timeout: 30000 });
    await expect(badge).not.toHaveAttribute("target", "_blank");
    await expect(page.getByRole("link", { name: "不安全的地址" })).toHaveCount(
      0,
    );
    await expect(page.locator("body")).not.toContainText("token=private");
    await badge.click();
    const frame = page.locator('iframe[title="bank.xlsx"]');
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute("src", source);
    expect(page.context().pages()).toHaveLength(1);
    expect(page.url()).toBe(chatUrl);
    await page
      .getByRole("button", { name: "Close", exact: true })
      .last()
      .click();
    await page.getByRole("link", { name: "查看来源文件", exact: true }).click();
    await expect(page.locator('iframe[src*="sheet=s_bank"]')).toBeVisible();
    expect(page.context().pages()).toHaveLength(1);
    await page
      .getByRole("button", { name: "Close", exact: true })
      .last()
      .click();
    await page.locator("summary").filter({ hasText: "Used 1 source" }).click();
    await page
      .locator("details[open] a")
      .filter({ hasText: "bank.xlsx" })
      .click();
    await expect(page.locator('iframe[src*="sheet=s_bank"]')).toBeVisible();
    expect(page.context().pages()).toHaveLength(1);
  });
}
