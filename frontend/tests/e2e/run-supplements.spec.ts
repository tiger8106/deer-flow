import { test, expect } from "@playwright/test";

import { mockLangGraphAPI, MOCK_THREAD_ID } from "./utils/mock-api";

test("steers the current stream, keeps Stop separate and retains a rejected draft", async ({
  page,
}) => {
  test.setTimeout(120000);
  const thread = { thread_id: MOCK_THREAD_ID, title: "Design", messages: [] };
  mockLangGraphAPI(page, { threads: [thread] });
  let runs = 0;
  let cancellations = 0;
  const updates: { text: string; filenames: string[] }[] = [];
  const runPath = `/api/threads/${MOCK_THREAD_ID}/runs/active`;
  await page.route("**/api/threads/*/messages/page*", (route) =>
    route.fulfill({
      json: { data: [], has_more: false, next_before_seq: null },
    }),
  );
  await page.route("**/api/threads/*/uploads", (route) =>
    route.fulfill({
      json: { success: true, files: [{ filename: "extra.txt", size: 4 }] },
    }),
  );
  await page.route("**/runs/*/cancel*", (route) => {
    cancellations++;
    return route.fulfill({ status: 202 });
  });
  await page.route("**" + runPath + "/supplements", (route) => {
    updates.push(route.request().postDataJSON());
    return route.fulfill(
      updates.length === 3
        ? { status: 409, json: {} }
        : {
            status: 202,
            json: { id: "supplement-" + updates.length, status: "queued" },
          },
    );
  });
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (!response.headers.has("x-steer")) return response;
      const stream = new ReadableStream({
        async start(controller) {
          controller.enqueue(new Uint8Array(await response.arrayBuffer()));
          Object.assign(window, {
            pushUpdate(messages: unknown[]) {
              controller.enqueue(
                new TextEncoder().encode(
                  "event: values\ndata: " +
                    JSON.stringify({ messages }) +
                    "\n\n",
                ),
              );
            },
          });
        },
      });
      return new Response(stream, { headers: response.headers });
    };
  });
  const first = { type: "human", id: "original", content: "制作演示文稿" };
  await page.route("**/api/langgraph/threads/*/runs/stream", (route) => {
    runs++;
    return route.fulfill({
      headers: {
        "x-steer": "1",
        "content-type": "text/event-stream",
        "content-location": runPath,
      },
      body:
        "event: metadata\ndata: " +
        JSON.stringify({ thread_id: MOCK_THREAD_ID, run_id: "active" }) +
        "\n\nevent: values\ndata: " +
        JSON.stringify({ messages: [first] }) +
        "\n\n",
    });
  });
  await page.goto("/workspace/chats/" + MOCK_THREAD_ID);
  const input = page.locator("textarea[name=message]");
  await expect(input).toBeEnabled({ timeout: 70000 });
  await input.fill(first.content);
  await input.press("Enter");
  const stop = page.getByRole("button", { name: /Stop generating|停止生成/ });
  const send = page.getByRole("button", { name: /Send update|发送补充要求/ });
  await expect(stop).toBeVisible();
  await expect(send).toBeDisabled();
  await input.fill("增加图表");
  await send.click();
  await expect(input).toHaveValue("");
  await expect(page.getByText(/Update queued|已收到补充/)).toBeVisible();
  await page.getByLabel("Upload files").setInputFiles({
    name: "extra.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("data"),
  });
  await input.fill("用新材料");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(updates).toMatchObject([
    { text: "增加图表", filenames: [] },
    { text: "用新材料", filenames: ["extra.txt"] },
  ]);
  await page.evaluate(
    (first) =>
      Reflect.get(
        window,
        "pushUpdate",
      )([
        first,
        {
          type: "human",
          id: "supplement-1",
          content:
            "<run_supplement>private instruction</run_supplement>增加图表",
          additional_kwargs: { run_supplement: true },
        },
        {
          type: "human",
          id: "supplement-2",
          content: "用新材料",
          additional_kwargs: { run_supplement: true },
        },
        { type: "ai", id: "answer", content: "已调整" },
      ]),
    first,
  );
  await expect(page.getByText(/Update queued|已收到补充/)).toHaveCount(0);
  await expect(page.getByText("增加图表", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("private instruction");
  await input.fill("保留草稿");
  await send.click();
  await expect.poll(() => updates.length).toBe(3);
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue("保留草稿");
  await expect(stop).toBeEnabled();
  expect(runs).toBe(1);
  expect(cancellations).toBe(0);
});
