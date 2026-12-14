import type { Message, Run } from "@langchain/langgraph-sdk";
import { expect, test } from "@rstest/core";

import {
  buildRunMessagesUrl,
  buildThreadMessagesUrl,
  buildVisibleHistoryMessages,
  computeSummarizationMovedMessages,
  findLatestUnloadedRunIndex,
  getNextRunMessagesBeforeSeq,
  getNextThreadMessagesBeforeSeq,
  getOldestRunMessageSeq,
  getPendingUsageMessages,
  getSupersededRunIds,
  getSummarizationMiddlewareMessages,
  getVisibleOptimisticMessages,
  MAX_CONSECUTIVE_EMPTY_RUN_LOADS,
  mergeLiveMessageSnapshots,
  mergeMessages,
  preserveSubmittedInputOrder,
  removeUnacknowledgedInput,
  pruneConfirmedArchivedMessages,
  removeSetItems,
  resolvePreservedHistory,
  runMessagesPageHasMore,
  shouldAutoContinueOnEmptyRun,
  threadMessagesPageHasMore,
} from "@/core/threads/hooks";
import type { RunMessage } from "@/core/threads/types";

function runMessage(seq?: number): RunMessage {
  return {
    run_id: "run-1",
    ...(seq === undefined ? {} : { seq }),
    content: {} as Message,
    metadata: { caller: "" },
    created_at: "2026-05-22T00:00:00Z",
  };
}

test("framework ID swaps acknowledge one input without deduplicating repeated questions", () => {
  const input = { id: "input", type: "human", content: "生成PPT" } as Message;
  const reminder = {
    id: "input",
    type: "system",
    content: "date",
    additional_kwargs: { hide_from_ui: true },
  } as Message;
  const rewritten = {
    ...input,
    id: "input__user",
    additional_kwargs: { deerflow_original_message_id: "input" },
  } as Message;
  expect(getVisibleOptimisticMessages([input], 0, 0, [reminder])).toEqual([
    input,
  ]);
  expect(
    getVisibleOptimisticMessages([input], 0, 1, [reminder, rewritten]),
  ).toEqual([]);
  const merged = mergeMessages([input], [reminder, rewritten], []);
  expect(merged.filter((m) => m.type === "human")).toEqual([rewritten]);
  const second = { ...input, id: "second" } as Message;
  expect(
    mergeMessages(merged, [second], []).filter((m) => m.type === "human"),
  ).toHaveLength(2);
  const progress = {
    id: "progress",
    type: "ai",
    content: "working",
  } as Message;
  expect(
    preserveSubmittedInputOrder([progress, rewritten], {
      messageId: "input",
      baselineIds: new Set(),
    }),
  ).toEqual([rewritten, progress]);
});

test("late historical rows never move a submitted input before its journal predecessors", () => {
  const messages = [
    {
      id: "old",
      type: "ai",
      content: "older",
      additional_kwargs: { deerflow_seq: 1 },
    },
    {
      id: "progress",
      type: "ai",
      content: "working",
      additional_kwargs: { deerflow_seq: 4 },
    },
    {
      id: "input",
      type: "human",
      content: "new",
      additional_kwargs: { deerflow_seq: 3 },
    },
  ] as Message[];
  expect(
    preserveSubmittedInputOrder(messages, {
      messageId: "input",
      baselineIds: new Set(),
    }).map((m) => m.id),
  ).toEqual(["old", "input", "progress"]);
});

test("retains an earlier live turn when a settled snapshot contains only the latest turn", () => {
  const firstTurn = [
    { id: "human-1", type: "human", content: "第一张图" },
    { id: "answer-1", type: "ai", content: "已完成第一份PPT" },
  ] as Message[];
  const secondTurn = [
    { id: "human-2", type: "human", content: "第二张图" },
    { id: "answer-2", type: "ai", content: "已完成第二份PPT" },
  ] as Message[];

  expect(mergeLiveMessageSnapshots(firstTurn, secondTurn)).toEqual([
    ...firstTurn,
    ...secondTurn,
  ]);
});

test("does not move the next user turn ahead of an interrupted processing turn", () => {
  const processing = {
    id: "ppt-ai-1",
    type: "ai",
    content: "正在分析图片",
    additional_kwargs: { ppt_processing: true },
  } as Message;
  const human = {
    id: "human-2",
    type: "human",
    content: "把两张图转成PPT",
  } as Message;

  expect(mergeLiveMessageSnapshots([], [processing, human])).toEqual([
    processing,
    human,
  ]);
  expect(mergeMessages([], [processing], [human])).toEqual([processing, human]);
});

test("late canonical snapshot restores input position without losing intermediate steps", () => {
  const human = { id: "h", type: "human", content: "图片" } as Message;
  const processing = { id: "p", type: "ai", content: "分析" } as Message;
  const answer = { id: "a", type: "ai", content: "已完成" } as Message;
  const result = mergeLiveMessageSnapshots(
    [processing, answer],
    [human, answer],
  );
  expect(result.map((m) => m.id)).toEqual(["h", "p", "a"]);
});

test("live content wins while retaining turns absent from a shortened snapshot", () => {
  const h1 = { id: "h1", type: "human", content: "第一张" } as Message;
  const a1 = { id: "a1", type: "ai", content: "第一份" } as Message;
  const h2 = { id: "h2", type: "human", content: "第二张" } as Message;
  const a2 = { id: "a2", type: "ai", content: "第二份" } as Message;
  const next = { ...a2, content: "第二份完成" } as Message;
  expect(mergeLiveMessageSnapshots([h1, a1, h2, a2], [h2, next])).toEqual([
    h1,
    a1,
    h2,
    next,
  ]);
});

test("optimistic acknowledgement uses identity even after compaction changes human count", () => {
  const human = { id: "submitted", type: "human", content: "图片" } as Message;
  expect(getVisibleOptimisticMessages([human], 3, 1, [human])).toEqual([]);
  expect(
    getVisibleOptimisticMessages([human], 0, 3, [{ ...human, id: "older" }]),
  ).toEqual([human]);
});

test("pinned user input stays before early assistant chunks that omit that input", () => {
  const first = { id: "a1", type: "ai", content: "第一份完成" } as Message;
  const human = { id: "h2", type: "human", content: "再生成" } as Message;
  const early = { id: "a2", type: "ai", content: "开始" } as Message;
  expect(mergeLiveMessageSnapshots([first, human], [first, early])).toEqual([
    first,
    human,
    early,
  ]);
});

test("submitted input remains ahead of its response across reordered and compacted snapshots", () => {
  const old = { id: "a1", type: "ai", content: "第一份完成" } as Message;
  const human = { id: "h2", type: "human", content: "第二次生成" } as Message;
  const early = { id: "a2", type: "ai", content: "处理中" } as Message;
  const submitted = { messageId: "h2", baselineIds: new Set(["message:a1"]) };
  let cached = [old, human];
  for (const snapshot of [
    [old, early],
    [old, early, human],
    [old, human, early],
    [early],
  ]) {
    cached = preserveSubmittedInputOrder(
      mergeLiveMessageSnapshots(cached, snapshot),
      submitted,
    );
    expect(cached.map((message) => message.id)).toEqual(["a1", "h2", "a2"]);
  }
});

test("known journal positions take precedence over snapshot arrival order", () => {
  const human = {
    id: "h",
    type: "human",
    content: "图片",
    additional_kwargs: { deerflow_seq: 3 },
  } as Message;
  const ai = {
    id: "a",
    type: "ai",
    content: "生成",
    additional_kwargs: { deerflow_seq: 4 },
  } as Message;
  expect(mergeLiveMessageSnapshots([human, ai], [ai, human])).toEqual([
    human,
    ai,
  ]);
});

test("admission failures remove only unacknowledged inputs, not accepted turns", () => {
  const old = { id: "a1", type: "ai", content: "完成" } as Message;
  const human = { id: "h2", type: "human", content: "再生成" } as Message;
  const submitted = { messageId: "h2", baselineIds: new Set(["message:a1"]) };
  expect(removeUnacknowledgedInput([old, human], submitted, false)).toEqual([
    old,
  ]);
  expect(removeUnacknowledgedInput([old, human], submitted, true)).toEqual([
    old,
    human,
  ]);
});

test("mergeMessages removes duplicate messages already present in history", () => {
  const human = {
    id: "human-1",
    type: "human",
    content: "Design an agent",
  } as Message;
  const ai = {
    id: "ai-1",
    type: "ai",
    content: "Let's design it.",
  } as Message;

  expect(mergeMessages([human, ai, human, ai], [], [])).toEqual([human, ai]);
});

test("mergeMessages lets live thread messages replace overlapping history", () => {
  const oldHuman = {
    id: "human-1",
    type: "human",
    content: "old",
  } as Message;
  const liveHuman = {
    id: "human-1",
    type: "human",
    content: "live",
  } as Message;
  const oldAi = {
    id: "ai-1",
    type: "ai",
    content: "old",
  } as Message;
  const liveAi = {
    id: "ai-1",
    type: "ai",
    content: "live",
  } as Message;

  expect(mergeMessages([oldHuman, oldAi], [liveHuman, liveAi], [])).toEqual([
    liveHuman,
    liveAi,
  ]);
});

test("mergeMessages places compacted live messages before the loaded history window", () => {
  const oldLive = {
    id: "human-old",
    type: "human",
    content: "old question",
    additional_kwargs: { deerflow_seq: 3 },
  } as Message;
  const recentHistory = {
    id: "ai-recent",
    type: "ai",
    content: "recent answer",
    additional_kwargs: { deerflow_seq: 12 },
  } as Message;

  expect(mergeMessages([recentHistory], [oldLive], [])).toEqual([
    oldLive,
    recentHistory,
  ]);
});

test("mergeMessages deduplicates tool messages by tool_call_id", () => {
  const oldTool = {
    id: "tool-message-old",
    type: "tool",
    tool_call_id: "call-1",
    content: "old",
  } as Message;
  const liveTool = {
    id: "tool-message-live",
    type: "tool",
    tool_call_id: "call-1",
    content: "live",
  } as Message;

  expect(mergeMessages([oldTool], [liveTool], [])).toEqual([liveTool]);
});

test("mergeMessages keeps a visible history message when a hidden live message reuses its id", () => {
  const historyHuman = {
    id: "human-1",
    type: "human",
    content: "visible user prompt",
  } as Message;
  const hiddenReminder = {
    id: "human-1",
    type: "human",
    content: "<system-reminder>hidden</system-reminder>",
    additional_kwargs: { hide_from_ui: true },
  } as Message;
  const liveAi = {
    id: "ai-1",
    type: "ai",
    content: "live answer",
  } as Message;

  expect(mergeMessages([historyHuman], [hiddenReminder, liveAi], [])).toEqual([
    historyHuman,
    liveAi,
  ]);
});

test("mergeMessages lets a visible live message replace overlapping hidden history", () => {
  const hiddenHistoryHuman = {
    id: "human-1",
    type: "human",
    content: "<system-reminder>hidden</system-reminder>",
    additional_kwargs: { hide_from_ui: true },
  } as Message;
  const liveHuman = {
    id: "human-1",
    type: "human",
    content: "visible user prompt",
  } as Message;

  expect(mergeMessages([hiddenHistoryHuman], [liveHuman], [])).toEqual([
    liveHuman,
  ]);
});

test("getSummarizationMiddlewareMessages matches DeerFlow summarization update keys", () => {
  const removeAll = {
    id: "__remove_all__",
    type: "remove",
    content: "",
  } as Message;
  const summary = {
    id: "summary-1",
    type: "human",
    name: "summary",
    content: "summary",
  } as Message;

  expect(
    getSummarizationMiddlewareMessages({
      "DeerFlowSummarizationMiddleware.before_model": {
        messages: [removeAll, summary],
      },
    }),
  ).toEqual([removeAll, summary]);
});

test("getSummarizationMiddlewareMessages matches base LangChain summarization update keys", () => {
  const summary = {
    id: "summary-1",
    type: "human",
    name: "summary",
    content: "summary",
  } as Message;

  expect(
    getSummarizationMiddlewareMessages({
      "SummarizationMiddleware.before_model": {
        messages: [summary],
      },
    }),
  ).toEqual([summary]);
});

test("getSummarizationMiddlewareMessages ignores unrelated suffix-sharing update keys", () => {
  const summary = {
    id: "summary-1",
    type: "human",
    name: "summary",
    content: "summary",
  } as Message;

  expect(
    getSummarizationMiddlewareMessages({
      "OtherSummarizationMiddleware.before_model": {
        messages: [summary],
      },
    }),
  ).toBeUndefined();
});

test("getVisibleOptimisticMessages hides optimistic user input after server human arrives", () => {
  const optimisticHuman = {
    id: "opt-human-1",
    type: "human",
    content: "hello",
  } as Message;

  expect(getVisibleOptimisticMessages([optimisticHuman], 0, 1)).toEqual([]);
});

test("mergeMessages shows server human instead of optimistic duplicate after first response", () => {
  const serverHuman = {
    id: "server-human-1",
    type: "human",
    content: "hello",
  } as Message;
  const optimisticHuman = {
    id: "opt-human-1",
    type: "human",
    content: "hello",
  } as Message;
  const visibleOptimistic = getVisibleOptimisticMessages(
    [optimisticHuman],
    0,
    1,
  );

  expect(mergeMessages([], [serverHuman], visibleOptimistic)).toEqual([
    serverHuman,
  ]);
});

test("getVisibleOptimisticMessages keeps optimistic user input until server human arrives", () => {
  const optimisticHuman = {
    id: "opt-human-1",
    type: "human",
    content: "hello",
  } as Message;

  expect(getVisibleOptimisticMessages([optimisticHuman], 0, 0)).toEqual([
    optimisticHuman,
  ]);
});

test("getVisibleOptimisticMessages keeps non-human optimistic status messages", () => {
  const optimisticAi = {
    id: "opt-ai-1",
    type: "ai",
    content: "Uploading files...",
  } as Message;

  expect(getVisibleOptimisticMessages([optimisticAi], 0, 1)).toEqual([
    optimisticAi,
  ]);
});

test("getVisibleOptimisticMessages hides the upload optimistic pair after server human arrives", () => {
  const optimisticHuman = {
    id: "opt-human-1",
    type: "human",
    content: "upload this",
  } as Message;
  const optimisticUploadingAi = {
    id: "opt-ai-uploading",
    type: "ai",
    content: "Uploading files...",
  } as Message;

  expect(
    getVisibleOptimisticMessages(
      [optimisticHuman, optimisticUploadingAi],
      0,
      1,
    ),
  ).toEqual([]);
});

test("getVisibleOptimisticMessages hides optimistic user input after later server turns", () => {
  const optimisticHuman = {
    id: "opt-human-2",
    type: "human",
    content: "follow up",
  } as Message;

  expect(getVisibleOptimisticMessages([optimisticHuman], 3, 4)).toEqual([]);
  expect(getVisibleOptimisticMessages([optimisticHuman], 3, 3)).toEqual([
    optimisticHuman,
  ]);
});

test("runMessagesPageHasMore reads backend snake_case pagination field", () => {
  expect(runMessagesPageHasMore({ data: [], has_more: true })).toBe(true);
  expect(runMessagesPageHasMore({ data: [], has_more: false })).toBe(false);
});

test("runMessagesPageHasMore keeps compatibility with camelCase pagination field", () => {
  expect(runMessagesPageHasMore({ data: [], hasMore: true })).toBe(true);
});

test("thread history pagination uses the explicit global cursor", () => {
  expect(
    threadMessagesPageHasMore({ data: [], has_more: true, next_before_seq: 7 }),
  ).toBe(true);
  expect(
    getNextThreadMessagesBeforeSeq({
      data: [runMessage(5)],
      has_more: true,
      next_before_seq: 7,
    }),
  ).toBe(7);
  expect(
    getNextThreadMessagesBeforeSeq({ data: [], has_more: false }),
  ).toBeNull();
});

test("getOldestRunMessageSeq returns the cursor for the next older run page", () => {
  expect(
    getOldestRunMessageSeq([runMessage(8), runMessage(9), runMessage(10)]),
  ).toBe(8);
});

test("getOldestRunMessageSeq ignores rows without seq", () => {
  expect(getOldestRunMessageSeq([runMessage()])).toBeNull();
});

test("getNextRunMessagesBeforeSeq keeps runs pending when has_more lacks seq", () => {
  expect(
    getNextRunMessagesBeforeSeq({ data: [runMessage()], has_more: true }),
  ).toBeUndefined();
});

test("getNextRunMessagesBeforeSeq marks runs loaded when no more pages exist", () => {
  expect(
    getNextRunMessagesBeforeSeq({ data: [runMessage()], has_more: false }),
  ).toBeNull();
});

test("buildRunMessagesUrl encodes path segments and optional before_seq", () => {
  expect(
    buildRunMessagesUrl(
      "https://api.example.test/",
      "thread/with space",
      "run?one",
      18,
    ),
  ).toBe(
    "https://api.example.test/api/threads/thread%2Fwith%20space/runs/run%3Fone/messages?before_seq=18",
  );
});

test("buildRunMessagesUrl omits before_seq when loading the latest page", () => {
  expect(
    buildRunMessagesUrl("https://api.example.test", "thread-1", "run-1"),
  ).toBe("https://api.example.test/api/threads/thread-1/runs/run-1/messages");
});

test("buildRunMessagesUrl returns a relative URL when using the nginx proxy", () => {
  expect(buildRunMessagesUrl("", "thread-1", "run-1", 42)).toBe(
    "/api/threads/thread-1/runs/run-1/messages?before_seq=42",
  );
});

test("buildThreadMessagesUrl encodes the thread and optional cursor", () => {
  expect(buildThreadMessagesUrl("", "thread/with space", 42)).toBe(
    "/api/threads/thread%2Fwith%20space/messages/page?before_seq=42",
  );
});

test("findLatestUnloadedRunIndex loads the newest run first from a newest-first list", () => {
  const runs = [
    { run_id: "R6" },
    { run_id: "R5" },
    { run_id: "R4" },
    { run_id: "R3" },
    { run_id: "R2" },
    { run_id: "R1" },
  ] as unknown as Run[];
  expect(findLatestUnloadedRunIndex(runs, new Set())).toBe(0);
});

test("findLatestUnloadedRunIndex skips already-loaded runs and returns the next newest unloaded run", () => {
  const runs = [
    { run_id: "R6" },
    { run_id: "R5" },
    { run_id: "R4" },
  ] as unknown as Run[];
  expect(findLatestUnloadedRunIndex(runs, new Set(["R6"]))).toBe(1);
});

test("findLatestUnloadedRunIndex returns -1 when every run is already loaded", () => {
  const runs = [{ run_id: "R2" }, { run_id: "R1" }] as unknown as Run[];
  expect(findLatestUnloadedRunIndex(runs, new Set(["R1", "R2"]))).toBe(-1);
});

test("getSupersededRunIds combines completed regenerate metadata with pending ids", () => {
  const runs = [
    {
      run_id: "run-new",
      status: "success",
      metadata: { regenerate_from_run_id: "run-old" },
    },
    {
      run_id: "run-normal",
      status: "success",
      metadata: {},
    },
  ] as unknown as Run[];

  expect(getSupersededRunIds(runs, new Set(["run-pending"]))).toEqual(
    new Set(["run-old", "run-pending"]),
  );
});

test("getSupersededRunIds ignores failed regenerate runs but keeps pending ids", () => {
  const runs = [
    {
      run_id: "run-error",
      status: "error",
      metadata: { regenerate_from_run_id: "run-old" },
    },
    {
      run_id: "run-interrupted",
      status: "interrupted",
      metadata: { regenerate_from_run_id: "run-older" },
    },
  ] as unknown as Run[];

  expect(getSupersededRunIds(runs, new Set(["run-pending"]))).toEqual(
    new Set(["run-pending"]),
  );
});

test("removeSetItems removes pending superseded ids after submit failure", () => {
  expect(
    removeSetItems(new Set(["run-old", "run-other"]), ["run-old"]),
  ).toEqual(new Set(["run-other"]));
});

test("buildVisibleHistoryMessages filters superseded runs but keeps regenerated run", () => {
  const oldHuman = {
    id: "human-1",
    type: "human",
    content: "question",
  } as Message;
  const oldAi = {
    id: "ai-old",
    type: "ai",
    content: "old answer",
  } as Message;
  const newHuman = {
    id: "human-1",
    type: "human",
    content: "question",
  } as Message;
  const newAi = {
    id: "ai-new",
    type: "ai",
    content: "new answer",
  } as Message;
  const rows: RunMessage[] = [
    {
      run_id: "run-old",
      content: oldHuman,
      metadata: { caller: "lead_agent" },
      created_at: "2026-06-18T00:00:00Z",
    },
    {
      run_id: "run-old",
      content: oldAi,
      metadata: { caller: "lead_agent" },
      created_at: "2026-06-18T00:00:01Z",
    },
    {
      run_id: "run-new",
      content: newHuman,
      metadata: { caller: "lead_agent" },
      created_at: "2026-06-18T00:00:02Z",
    },
    {
      run_id: "run-new",
      content: newAi,
      metadata: { caller: "lead_agent" },
      created_at: "2026-06-18T00:00:03Z",
    },
  ];

  // run_id is carried onto each content message (#3779) so historical subtask
  // cards can fetch their persisted step history on expand.
  expect(buildVisibleHistoryMessages(rows, new Set(["run-old"]), [])).toEqual([
    { ...newHuman, run_id: "run-new" },
    { ...newAi, run_id: "run-new" },
  ]);
});

test("buildVisibleHistoryMessages attaches run_id to each content message (#3779)", () => {
  const rows: RunMessage[] = [
    {
      run_id: "run-1",
      content: { id: "ai-1", type: "ai", content: "answer" } as Message,
      metadata: { caller: "lead_agent" },
      created_at: "2026-06-26T00:00:00Z",
    },
  ];

  const result = buildVisibleHistoryMessages(rows, new Set(), []);

  expect((result[0] as { run_id?: string }).run_id).toBe("run-1");
});

test("buildVisibleHistoryMessages carries the global feed seq onto content", () => {
  const result = buildVisibleHistoryMessages(
    [
      {
        run_id: "run-1",
        seq: 42,
        content: { id: "ai-1", type: "ai", content: "answer" } as Message,
        metadata: { caller: "lead_agent" },
        created_at: "2026-06-26T00:00:00Z",
      },
    ],
    new Set(),
    [],
  );

  expect(result[0]?.additional_kwargs?.deerflow_seq).toBe(42);
});

test("loading runs in newest-first order and prepending pages yields chronological messages (regression for #3352)", () => {
  // Simulate backend list_by_thread returning newest first.
  const runs = [
    { run_id: "R6" },
    { run_id: "R5" },
    { run_id: "R4" },
    { run_id: "R3" },
    { run_id: "R2" },
    { run_id: "R1" },
  ] as unknown as Run[];
  const runIdToContent: Record<string, string> = {
    R1: "A",
    R2: "B",
    R3: "C",
    R4: "D",
    R5: "E",
    R6: "F",
  };

  const loaded = new Set<string>();
  let messages: Message[] = [];

  while (true) {
    const index = findLatestUnloadedRunIndex(runs, loaded);
    if (index === -1) break;
    const run = runs[index]!;
    const pageMessages = [
      {
        id: run.run_id,
        type: "human",
        content: runIdToContent[run.run_id],
      } as Message,
    ];
    // Mirror loadMessages: prepend new page to existing messages.
    messages = [...pageMessages, ...messages];
    loaded.add(run.run_id);
  }

  expect(messages.map((m) => m.content)).toEqual([
    "A",
    "B",
    "C",
    "D",
    "E",
    "F",
  ]);
});

test("shouldAutoContinueOnEmptyRun does not continue when the run produced messages", () => {
  expect(shouldAutoContinueOnEmptyRun(3, 0)).toBe(false);
  expect(shouldAutoContinueOnEmptyRun(1, 4)).toBe(false);
});

test("shouldAutoContinueOnEmptyRun continues when an empty run is below the safety cap", () => {
  expect(shouldAutoContinueOnEmptyRun(0, 0)).toBe(true);
  expect(
    shouldAutoContinueOnEmptyRun(0, MAX_CONSECUTIVE_EMPTY_RUN_LOADS - 1),
  ).toBe(true);
});

test("shouldAutoContinueOnEmptyRun stops once consecutive empty loads reach the cap", () => {
  expect(shouldAutoContinueOnEmptyRun(0, MAX_CONSECUTIVE_EMPTY_RUN_LOADS)).toBe(
    false,
  );
  expect(
    shouldAutoContinueOnEmptyRun(0, MAX_CONSECUTIVE_EMPTY_RUN_LOADS + 1),
  ).toBe(false);
});

test("shouldAutoContinueOnEmptyRun honors a custom safety cap when provided", () => {
  expect(shouldAutoContinueOnEmptyRun(0, 0, 1)).toBe(true);
  expect(shouldAutoContinueOnEmptyRun(0, 1, 1)).toBe(false);
});

test("simulating auto-continue across empty runs skips empty contributions and lands on the next run with content (issue #3352 follow-up)", () => {
  const runs = [
    { run_id: "R6" },
    { run_id: "R5" },
    { run_id: "R4" },
    { run_id: "R3" },
    { run_id: "R2" },
    { run_id: "R1" },
  ] as unknown as Run[];
  const runIdToMessages: Record<string, Message[]> = {
    R6: [{ id: "R6", type: "human", content: "F" } as Message],
    R5: [{ id: "R5", type: "human", content: "E" } as Message],
    R4: [],
    R3: [],
    R2: [],
    R1: [{ id: "R1", type: "human", content: "A" } as Message],
  };

  const loaded = new Set<string>();
  let messages: Message[] = [];

  loaded.add("R6");
  loaded.add("R5");
  messages = [...runIdToMessages.R5!, ...runIdToMessages.R6!];

  let consecutiveEmptyLoads = 0;
  let visited = 0;
  const visitedRunIds: string[] = [];
  while (true) {
    const index = findLatestUnloadedRunIndex(runs, loaded);
    if (index === -1) break;
    const run = runs[index]!;
    visited += 1;
    visitedRunIds.push(run.run_id);
    const pageMessages = runIdToMessages[run.run_id] ?? [];
    messages = [...pageMessages, ...messages];
    loaded.add(run.run_id);
    if (
      !shouldAutoContinueOnEmptyRun(pageMessages.length, consecutiveEmptyLoads)
    ) {
      consecutiveEmptyLoads = 0;
      break;
    }
    consecutiveEmptyLoads += 1;
  }

  expect(visitedRunIds).toEqual(["R4", "R3", "R2", "R1"]);
  expect(visited).toBe(4);
  expect(messages.map((m) => m.content)).toEqual(["A", "E", "F"]);
});

test("shouldAutoContinueOnEmptyRun input must use the post-filter visible count, not the raw page size (middleware-only runs should still trigger auto-continue)", () => {
  const filteredVisibleCount = 0;
  const rawPageSize = 3; // pretend the raw page had 3 middleware-only entries
  expect(shouldAutoContinueOnEmptyRun(filteredVisibleCount, 0)).toBe(true);
  expect(shouldAutoContinueOnEmptyRun(rawPageSize, 0)).toBe(false);
});

// Regression coverage for #3825: after context summarization the backend emits
// RemoveMessage(ALL) + summary + retained, and onUpdateEvent rescues the removed
// messages into history via an async setState. The live thread.messages (an
// external store) and the archived history (React state) update through two
// independent scheduling channels, so a render can observe the post-summary
// (shrunk) thread while the rescued messages have NOT yet landed in
// visibleHistory. resolvePreservedHistory overlays a synchronous archive buffer
// so the merge never loses those messages regardless of the interleaving.

const summarizationHuman1 = {
  id: "human-1",
  type: "human",
  content: "round 1 question",
} as Message;
const summarizationAi1 = {
  id: "ai-1",
  type: "ai",
  content: "round 1 answer",
} as Message;
const summarizationHuman2 = {
  id: "human-2",
  type: "human",
  content: "round 2 question",
} as Message;
const summarizationAi2 = {
  id: "ai-2",
  type: "ai",
  content: "round 2 answer (retained)",
} as Message;
const summarizationMovedMessages = [
  summarizationHuman1,
  summarizationAi1,
  summarizationHuman2,
];

test("resolvePreservedHistory keeps rescued messages while history state is still stale (regression for #3825)", () => {
  // visibleHistory has not yet absorbed the rescued messages (async setState
  // from appendMessages is still pending in this render).
  const staleHistory: Message[] = [];

  expect(
    resolvePreservedHistory(staleHistory, summarizationMovedMessages),
  ).toEqual(summarizationMovedMessages);
});

test("resolvePreservedHistory appends rescued messages after already-loaded history", () => {
  const olderLoadedHuman = {
    id: "older-human",
    type: "human",
    content: "older loaded turn",
  } as Message;

  expect(
    resolvePreservedHistory([olderLoadedHuman], summarizationMovedMessages),
  ).toEqual([olderLoadedHuman, ...summarizationMovedMessages]);
});

test("resolvePreservedHistory does not duplicate or reorder once history state catches up", () => {
  // visibleHistory now contains the rescued messages (appendMessages committed),
  // but the synchronous buffer still holds them this render.
  expect(
    resolvePreservedHistory(
      summarizationMovedMessages,
      summarizationMovedMessages,
    ),
  ).toEqual(summarizationMovedMessages);
});

test("resolvePreservedHistory returns history unchanged when nothing is pending archival", () => {
  const history = [summarizationHuman1, summarizationAi1];
  expect(resolvePreservedHistory(history, [])).toBe(history);
});

test("merge keeps the full conversation across summarization even when visibleHistory lags (regression for #3825)", () => {
  // Hidden summary (name === "summary") + the retained latest answer is all the
  // live thread carries after RemoveMessage(ALL).
  const hiddenSummary = {
    id: "summary-1",
    type: "human",
    name: "summary",
    content: "conversation summary",
  } as Message;
  const postSummaryThread = [hiddenSummary, summarizationAi2];

  // The bad render: visibleHistory is still empty, so without the buffer the
  // rescued round-1/2 messages exist in neither merge input and are lost.
  const effectiveHistory = resolvePreservedHistory(
    [],
    summarizationMovedMessages,
  );
  const merged = mergeMessages(effectiveHistory, postSummaryThread, []);

  expect(merged.map((m) => m.id)).toEqual([
    "human-1",
    "ai-1",
    "human-2",
    "summary-1",
    "ai-2",
  ]);
});

test("pruneConfirmedArchivedMessages drops messages history has absorbed but keeps the rest", () => {
  // History has caught up on the first two rescued messages only.
  expect(
    pruneConfirmedArchivedMessages(summarizationMovedMessages, [
      summarizationHuman1,
      summarizationAi1,
    ]),
  ).toEqual([summarizationHuman2]);
});

test("pruneConfirmedArchivedMessages keeps every pending message while history has not caught up", () => {
  expect(
    pruneConfirmedArchivedMessages(summarizationMovedMessages, []),
  ).toEqual(summarizationMovedMessages);
});

test("resolvePreservedHistory prefers the live history copy over a stale buffered duplicate (#3825 review #3)", () => {
  // Same identity, but the buffered copy is an older snapshot. The live history
  // copy (e.g. the finalized answer) must win — the buffer only fills gaps, it
  // must never overwrite a message history already shows.
  const staleBuffered = {
    id: "ai-1",
    type: "ai",
    content: "streaming partial",
  } as Message;
  const liveFinal = {
    id: "ai-1",
    type: "ai",
    content: "finalized answer",
  } as Message;

  expect(resolvePreservedHistory([liveFinal], [staleBuffered])).toEqual([
    liveFinal,
  ]);
});

test("computeSummarizationMovedMessages returns the live turns dropped before the retained boundary (regression for #3825)", () => {
  const removeAll = {
    id: "__remove_all__",
    type: "remove",
    content: "",
  } as Message;
  const hiddenSummary = {
    id: "summary-1",
    type: "human",
    name: "summary",
    content: "conversation summary",
  } as Message;
  const liveThreadBeforeSummary = [
    summarizationHuman1,
    summarizationAi1,
    summarizationHuman2,
    summarizationAi2,
  ];
  // Summarization emits RemoveMessage(ALL) + hidden summary + retained answer.
  const summarizationMessages = [removeAll, hiddenSummary, summarizationAi2];

  expect(
    computeSummarizationMovedMessages(
      liveThreadBeforeSummary,
      summarizationMessages,
      new Set([hiddenSummary.id!]),
    ),
  ).toEqual([summarizationHuman1, summarizationAi1, summarizationHuman2]);
});

test("computeSummarizationMovedMessages excludes already-summarized control messages", () => {
  const priorSummary = {
    id: "summary-0",
    type: "human",
    name: "summary",
    content: "earlier summary",
  } as Message;
  const liveThreadBeforeSummary = [
    priorSummary,
    summarizationHuman1,
    summarizationAi1,
    summarizationAi2,
  ];
  const summarizationMessages = [
    { id: "__remove_all__", type: "remove", content: "" } as Message,
    {
      id: "summary-1",
      type: "human",
      name: "summary",
      content: "new summary",
    } as Message,
    summarizationAi2,
  ];

  // priorSummary is in the summarized set, so it must not be re-archived.
  expect(
    computeSummarizationMovedMessages(
      liveThreadBeforeSummary,
      summarizationMessages,
      new Set([priorSummary.id!, "summary-1"]),
    ),
  ).toEqual([summarizationHuman1, summarizationAi1]);
});

test("full summarization rescue pipeline keeps the conversation when history state lags (regression for #3825)", () => {
  // Exercises the whole rescue algorithm the hook runs: derive the moved
  // messages, buffer them, then merge against the post-summary thread while the
  // archived-history React state is still stale (empty).
  const removeAll = {
    id: "__remove_all__",
    type: "remove",
    content: "",
  } as Message;
  const hiddenSummary = {
    id: "summary-1",
    type: "human",
    name: "summary",
    content: "conversation summary",
  } as Message;
  const liveThreadBeforeSummary = [
    summarizationHuman1,
    summarizationAi1,
    summarizationHuman2,
    summarizationAi2,
  ];
  const summarizationMessages = [removeAll, hiddenSummary, summarizationAi2];

  const moved = computeSummarizationMovedMessages(
    liveThreadBeforeSummary,
    summarizationMessages,
    new Set([hiddenSummary.id!]),
  );
  const staleHistory: Message[] = [];
  const postSummaryThread = [hiddenSummary, summarizationAi2];

  const merged = mergeMessages(
    resolvePreservedHistory(staleHistory, moved),
    postSummaryThread,
    [],
  );

  expect(merged.map((m) => m.id)).toEqual([
    "human-1",
    "ai-1",
    "human-2",
    "summary-1",
    "ai-2",
  ]);
});

test("compacted checkpoints keep history-only reasoning inside each human turn", () => {
  const history = [
    { id: "h1", type: "human", content: "first question" },
    {
      id: "r1",
      type: "ai",
      content: "",
      additional_kwargs: { reasoning_content: "first reasoning" },
    },
    { id: "a1", type: "ai", content: "first answer" },
    { id: "h2", type: "human", content: "second question" },
    {
      id: "r2",
      type: "ai",
      content: "",
      additional_kwargs: { reasoning_content: "second reasoning" },
    },
    { id: "a2", type: "ai", content: "second answer" },
  ] as Message[];
  const checkpoint = [
    history[0]!,
    history[2]!,
    history[3]!,
    { ...history[5]!, content: "updated answer" },
  ] as Message[];
  for (const withSeq of [false, true]) {
    const rows = withSeq
      ? history.map(
          (message, index) =>
            ({
              ...message,
              additional_kwargs: {
                ...message.additional_kwargs,
                deerflow_seq: index + 1,
              },
            }) as Message,
        )
      : history;
    const merged = mergeMessages(rows, checkpoint, []);
    expect(merged.map((message) => message.id)).toEqual(
      history.map((message) => message.id),
    );
    expect(merged.at(-1)?.content).toBe("updated answer");
    expect(history.at(-1)?.content).toBe("second answer");
  }
});

test("missing live steps are inserted before their next shared answer", () => {
  const human = { id: "h", type: "human", content: "question" } as Message;
  const answer = { id: "a", type: "ai", content: "answer" } as Message;
  const reasoning = {
    id: "r",
    type: "ai",
    content: "",
    additional_kwargs: { reasoning_content: "thinking" },
  } as Message;
  const tool = {
    id: "t",
    type: "tool",
    tool_call_id: "call",
    content: "evidence",
  } as Message;
  const nextHuman = {
    id: "next",
    type: "human",
    content: "next question",
  } as Message;
  expect(
    mergeMessages(
      [human, answer],
      [human, reasoning, tool, answer],
      [nextHuman],
    ).map((message) => message.id),
  ).toEqual(["h", "r", "t", "a", "next"]);
});

test("thin checkpoints retain visible reasoning and metered usage, not stale answer text", () => {
  const early = {
    id: "call",
    type: "ai",
    content: "partial",
    additional_kwargs: {
      reasoning_content: "核对汇总。\n\n对比明细。",
      unrelated: "old",
    },
    usage_metadata: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
  } as Message;
  const final = {
    id: "call",
    type: "ai",
    content: "final",
    additional_kwargs: {
      reasoning_content: "",
      presented_files: ["report.pdf"],
    },
  } as Message;
  for (const merged of [
    mergeLiveMessageSnapshots([early], [final]),
    mergeMessages([early], [final], []),
    mergeMessages([], [early, final], []),
  ]) {
    expect(merged).toEqual([
      {
        ...final,
        additional_kwargs: {
          ...final.additional_kwargs,
          reasoning_content: "核对汇总。\n\n对比明细。",
        },
        usage_metadata: {
          input_tokens: 10,
          output_tokens: 4,
          total_tokens: 14,
        },
      },
    ]);
  }
  const hidden = {
    ...early,
    additional_kwargs: { reasoning_content: "private", hide_from_ui: true },
  };
  expect(mergeMessages([hidden], [final], [])).toEqual([final]);
  const revised = {
    ...final,
    additional_kwargs: { reasoning_content: "revised" },
  };
  expect(mergeMessages([early], [revised], [])[0]?.additional_kwargs).toEqual(
    revised.additional_kwargs,
  );
});

test("compacted usage includes earlier steps only for the active turn", () => {
  const earlier = { id: "a", type: "ai", content: "before" } as Message;
  const human = { id: "h", type: "human", content: "question" } as Message;
  const first = { id: "first", type: "ai", content: "step" } as Message;
  const final = { id: "final", type: "ai", content: "answer" } as Message;
  const merged = mergeMessages([earlier, human, first], [human, final], []);
  expect(getPendingUsageMessages(merged, new Set())).toEqual([first, final]);
  expect(getPendingUsageMessages(merged, new Set(["message:first"]))).toEqual([
    final,
  ]);
  expect(getPendingUsageMessages(merged, null)).toEqual([]);
});
