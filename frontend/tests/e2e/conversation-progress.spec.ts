import { expect, test } from "@playwright/test";

import { mockLangGraphAPI, MOCK_THREAD_ID } from "./utils/mock-api";

test("keeps steps and usage through thin checkpoints and masks private text on replay", async ({
  page,
}) => {
  test.setTimeout(120000);
  const thread = {
    thread_id: MOCK_THREAD_ID,
    title: "Review",
    messages: [] as unknown[],
  };
  mockLangGraphAPI(page, { threads: [thread] });
  let history: unknown[] = [];
  let total = 100;
  await page.route("**/api/models", (route) =>
    route.fulfill({ json: { models: [], token_usage: { enabled: true } } }),
  );
  await page.route("**/api/threads/*/token-usage", (route) =>
    route.fulfill({
      json: {
        total_tokens: total,
        total_input_tokens: 80,
        total_output_tokens: total - 80,
      },
    }),
  );
  await page.route("**/api/threads/*/messages/page*", (route) =>
    route.fulfill({
      json: { data: history, has_more: false, next_before_seq: null },
    }),
  );
  // Deliver each event separately so React actually renders both snapshots.
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (!response.headers.has("x-test-stream")) return response;
      const chunks = (await response.text()).split("\n\n").filter(Boolean);
      const stream = new ReadableStream({
        start(controller) {
          const next = () => {
            const chunk = chunks.shift();
            if (!chunk) {
              controller.close();
              return;
            }
            controller.enqueue(new TextEncoder().encode(chunk + "\n\n"));
          };
          Object.assign(window, { nextEvent: next });
          next();
          next();
        },
      });
      return new Response(stream, {
        headers: { "Content-Type": "text/event-stream" },
      });
    };
  });
  await page.route("**/api/langgraph/threads/*/runs/stream", async (route) => {
    const human = route.request().postDataJSON().input.messages.at(-1);
    const step = {
      type: "ai",
      id: "a",
      content: "",
      additional_kwargs: { reasoning_content: "核对第一项。\n\n核对第二项。" },
      tool_calls: [
        {
          id: "read",
          name: "read_file",
          args: { path: "/mnt/user-data/uploads/report.pdf" },
        },
      ],
      usage_metadata: { input_tokens: 9, output_tokens: 3, total_tokens: 12 },
    };
    const answer = {
      type: "ai",
      id: "b",
      content: "结论已保存至 /home/private/final.pdf。",
      usage_metadata: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    };
    thread.messages = [
      human,
      { ...step, additional_kwargs: {}, usage_metadata: null },
      answer,
    ];
    history = [human, step, answer].map((content, seq) => ({
      content,
      seq: seq + 1,
      run_id: "run",
      metadata: { caller: "lead_agent" },
    }));
    const events: Array<[string, unknown]> = [
      ["metadata", { thread_id: MOCK_THREAD_ID, run_id: "run" }],
      ["values", { messages: [human, step] }],
      ["values", { messages: thread.messages }],
      ["end", {}],
    ];
    await route.fulfill({
      headers: { "x-test-stream": "1", "content-type": "text/event-stream" },
      body: events
        .map(
          ([name, data]) =>
            "event: " + name + "\ndata: " + JSON.stringify(data) + "\n\n",
        )
        .join(""),
    });
  });
  await page.goto("/workspace/chats/" + MOCK_THREAD_ID);
  const header = page.getByRole("button", { name: /Tokens|令牌/ }).first();
  const advance = () => page.evaluate(() => Reflect.get(window, "nextEvent")());
  await expect(header).toContainText("100", { timeout: 20000 });
  const input = page.locator("textarea[name='message']");
  await input.fill("核对报告");
  await input.press("Enter");
  await expect(page.getByText("核对第一项。")).toBeVisible();
  await expect(header).toContainText("112");
  await advance();
  await expect(page.getByText("结论已保存至 final.pdf。")).toBeVisible();
  await expect(page.getByText("核对第一项。")).toBeVisible();
  await expect(header).toContainText("118");
  await advance();
  await advance();
  const toggle = page
    .getByRole("button", { name: /^Thinking$|^思考$/ })
    .first();
  await expect(toggle).toHaveAttribute("data-state", "closed");
  await expect(header).toContainText("118");
  for (const reload of [false, true]) {
    if (reload) {
      total = 118;
      await page.reload();
    }
    await toggle.click();
    await expect(page.getByText("核对第二项。")).toBeVisible();
    await expect(page.getByText("report.pdf", { exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("/mnt/user-data");
    await expect(page.locator("body")).not.toContainText("/home/private");
    await expect(header).toContainText("118");
  }
});
