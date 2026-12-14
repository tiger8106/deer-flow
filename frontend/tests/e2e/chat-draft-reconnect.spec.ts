import { expect, test, type Page } from "@playwright/test";

import {
  handleRunStream,
  mockLangGraphAPI,
  MOCK_THREAD_ID,
  MOCK_THREAD_ID_2,
} from "./utils/mock-api";

const chats = [
  { thread_id: MOCK_THREAD_ID, title: "Draft A", messages: [] },
  { thread_id: MOCK_THREAD_ID_2, title: "Draft B", messages: [] },
];

async function openChat(page: Page, id: string) {
  await page
    .locator(`[data-sidebar='sidebar'] a[href='/workspace/chats/${id}']`)
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/workspace/chats/${id}$`), {
    timeout: 15000,
  });
  await expect(page.locator("textarea[name=message]")).toBeEnabled();
}

test("keeps separate new and history drafts, submits the original attachment once", async ({
  page,
}) => {
  test.setTimeout(120000);
  mockLangGraphAPI(page, { threads: chats });
  await page.route("**/api/threads/*/messages/page*", (route) =>
    route.fulfill({
      json: { data: [], has_more: false, next_before_seq: null },
    }),
  );
  const uploads: string[] = [];
  await page.route("**/api/threads/*/uploads", (route) => {
    uploads.push(route.request().postDataBuffer()?.toString() ?? "");
    return route.fulfill({
      json: {
        success: true,
        files: [
          {
            filename: "A.txt",
            virtual_path: "/mnt/user-data/uploads/A.txt",
            size: 7,
          },
        ],
      },
    });
  });
  await page.route("**/runs/stream", (route) => handleRunStream(route));
  await page.goto("/workspace/chats/new");
  const input = page.locator("textarea[name=message]");
  await expect(input).toBeVisible({ timeout: 60000 });
  const attach = (name: string) =>
    page.getByLabel("Upload files").setInputFiles({
      name: name + ".txt",
      mimeType: "text/plain",
      buffer: Buffer.from("bytes " + name),
    });
  await input.fill("新会话草稿");
  await attach("new");
  await openChat(page, MOCK_THREAD_ID);
  await expect(input).toHaveValue("");
  await input.fill("历史草稿A");
  await attach("A");
  await openChat(page, MOCK_THREAD_ID_2);
  await expect(input).toHaveValue("");
  await expect(page.getByText("A.txt", { exact: true })).toHaveCount(0);
  await input.fill("历史草稿B");
  await attach("B");
  await openChat(page, "new");
  await expect(input).toHaveValue("新会话草稿");
  await expect(page.getByText("new.txt", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove attachment" }).click();
  await openChat(page, MOCK_THREAD_ID);
  await expect(input).toHaveValue("历史草稿A");
  await expect(page.getByText("A.txt", { exact: true })).toBeVisible();
  expect(uploads).toHaveLength(0);
  await input.press("Enter");
  await expect.poll(() => uploads.length).toBe(1);
  expect(uploads[0]).toContain("bytes A");
  await expect(input).toHaveValue("");
  await openChat(page, MOCK_THREAD_ID_2);
  await expect(input).toHaveValue("历史草稿B");
  await expect(page.getByText("B.txt", { exact: true })).toBeVisible();
  await openChat(page, "new");
  await expect(input).toHaveValue("新会话草稿");
  await expect(page.getByText("new.txt", { exact: true })).toHaveCount(0);
  await openChat(page, MOCK_THREAD_ID);
  await expect(input).toHaveValue("");
  await expect(
    page.locator("form").getByText("A.txt", { exact: true }),
  ).toHaveCount(0);
});

test("resumes elapsed time for the same run when leaving and returning", async ({
  page,
}) => {
  test.setTimeout(90000);
  mockLangGraphAPI(page, { threads: chats });
  await page.route("**/api/threads/*/messages/page*", (route) =>
    route.fulfill({
      json: { data: [], has_more: false, next_before_seq: null },
    }),
  );
  const runId = "resuming-run";
  const start = new Date(Date.now() - 75000).toISOString();
  await page.addInitScript(
    ({ thread, run }) => {
      sessionStorage.setItem(`lg:stream:${thread}`, run);
      const original = window.fetch;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (!response.headers.has("x-mock-active")) return response;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'event: values\ndata: {"messages":[{"id":"question","type":"human","content":"Continue task"}]}\n\n',
                ),
              );
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      };
    },
    { thread: MOCK_THREAD_ID, run: runId },
  );
  let probes = 0;
  await page.route(`**/runs/${runId}`, (route) =>
    route.fulfill({
      json: {
        status: "running",
        run_id: runId,
        thread_id: MOCK_THREAD_ID,
        created_at: probes++ === 0 ? start : new Date().toISOString(),
      },
    }),
  );
  await page.route(`**/runs/${runId}/stream**`, (route) =>
    route.fulfill({
      body: "",
      headers: { "x-mock-active": "1", "content-type": "text/event-stream" },
    }),
  );
  await page.goto("/workspace/chats/" + MOCK_THREAD_ID);
  const timer = page.getByText(/^\(\d+s\)$/).last();
  const seconds = async () =>
    Number((await timer.textContent({ timeout: 1500 }))?.slice(1, -2));
  await expect(timer).toBeVisible({ timeout: 20000 });
  await expect.poll(seconds).toBeGreaterThanOrEqual(75);
  const before = await seconds();
  await openChat(page, MOCK_THREAD_ID_2);
  await expect(timer).toHaveCount(0);
  await openChat(page, MOCK_THREAD_ID);
  await expect(timer).toBeVisible();
  await expect.poll(seconds).toBeGreaterThanOrEqual(before);
  await expect.poll(seconds).toBeGreaterThan(before);
});

test("an attachment draft survives other workspace pages and an upload error", async ({
  page,
}) => {
  test.setTimeout(90000);
  mockLangGraphAPI(page, { threads: chats });
  await page.route("**/api/threads/*/messages/page*", (route) =>
    route.fulfill({
      json: { data: [], has_more: false, next_before_seq: null },
    }),
  );
  await page.route("**/api/threads/*/uploads", (route) =>
    route.fulfill({ status: 400, json: { detail: "Draft upload failed" } }),
  );
  await page.goto("/workspace/chats/new");
  const input = page.locator("textarea[name=message]");
  await expect(input).toBeVisible({ timeout: 20000 });
  await input.fill("还没有发送");
  await page.getByLabel("Upload files").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("local notes"),
  });
  const failed = page.waitForResponse(
    (response) =>
      response.url().endsWith("/uploads") && response.status() === 400,
  );
  await input.press("Enter");
  await failed;
  await expect(input).toBeEnabled();
  await page
    .locator("[data-sidebar='sidebar'] a[href='/workspace/agents']")
    .first()
    .click();
  await expect(page).toHaveURL(/\/workspace\/agents$/, { timeout: 45000 });
  await openChat(page, "new");
  await expect(input).toHaveValue("还没有发送");
  await expect(page.getByText("notes.txt", { exact: true })).toBeVisible();
});

for (const returnEarly of [true, false]) {
  test(`a delayed upload confirmation clears only its submitted draft (return early: ${returnEarly})`, async ({
    page,
  }) => {
    test.setTimeout(90000);
    mockLangGraphAPI(page, { threads: chats });
    await page.route("**/api/threads/*/messages/page*", (route) =>
      route.fulfill({
        json: { data: [], has_more: false, next_before_seq: null },
      }),
    );
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/threads/*/uploads", async (route) => {
      await wait;
      return route.fulfill({
        json: {
          success: true,
          files: [
            {
              filename: "draft.txt",
              size: 3,
              virtual_path: "/mnt/user-data/uploads/draft.txt",
            },
          ],
        },
      });
    });
    await page.route("**/runs/stream", (route) =>
      route.fulfill({
        headers: {
          "content-location": `/api/threads/${MOCK_THREAD_ID}/runs/delayed`,
          "content-type": "text/event-stream",
        },
        body: 'event: values\ndata: {"messages":[]}\n\nevent: end\ndata: {}\n\n',
      }),
    );
    await page.goto("/workspace/chats/" + MOCK_THREAD_ID);
    const input = page.locator("textarea[name=message]");
    await expect(input).toBeEnabled({ timeout: 20000 });
    await input.fill("发送附件");
    await page.getByLabel("Upload files").setInputFiles({
      name: "draft.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("abc"),
    });
    const upload = page.waitForRequest((req) => req.url().endsWith("/uploads"));
    await input.press("Enter");
    await upload;
    await openChat(page, MOCK_THREAD_ID_2);
    await input.fill("保留另一条输入");
    if (returnEarly) {
      await openChat(page, MOCK_THREAD_ID);
      await expect(input).toHaveValue("发送附件");
      await input.fill("同一会话后续输入");
      await page.getByLabel("Upload files").setInputFiles({
        name: "later.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("later"),
      });
    }
    const run = page.waitForResponse((response) =>
      response.url().endsWith("/runs/stream"),
    );
    release();
    await run;
    if (returnEarly) {
      await expect(input).toHaveValue("同一会话后续输入");
      await expect(
        page.locator("form").getByText("later.txt", { exact: true }),
      ).toBeVisible();
    } else {
      await expect(input).toHaveValue("保留另一条输入");
      await openChat(page, MOCK_THREAD_ID);
      await expect(input).toHaveValue("");
    }
    await expect(
      page.locator("form").getByText("draft.txt", { exact: true }),
    ).toHaveCount(0);
  });
}
