import type { Message } from "@langchain/langgraph-sdk";
import { describe, expect, test } from "@rstest/core";

import {
  extractContentFromMessage,
  extractTextFromMessage,
  extractReasoningContentFromMessage,
  getMessageCopyData,
  getAssistantTurnCopyData,
  getAssistantTurnUsageMessages,
  getMessageGroups,
  getStreamingMessageLookup,
  isInternalStreamMetadata,
  isHiddenFromUIMessage,
  isProcessingMessage,
  hasContent,
  hasReasoning,
  isAssistantMessageGroupStreaming,
  stripUploadedFilesTag,
} from "@/core/messages/utils";

function aiMessage(content: string): Message {
  return {
    id: "ai-1",
    type: "ai",
    content,
  } as Message;
}

test("hides injected memory and explicitly hidden middleware messages", () => {
  const injectedMemory = {
    id: "thread-1__memory",
    type: "human",
    content: "<memory>internal memory</memory>",
  } as Message;
  const dynamicContext = {
    id: "dynamic-1",
    type: "human",
    content: "internal dynamic context",
    additional_kwargs: { dynamic_context_reminder: true },
  } as Message;
  const middlewareGuard = {
    id: "guard-1",
    type: "human",
    name: "external_middleware_guard",
    content: "internal retrieval instructions",
    additional_kwargs: { hide_from_ui: true },
  } as Message;

  expect(isHiddenFromUIMessage(injectedMemory)).toBe(true);
  expect(isHiddenFromUIMessage(dynamicContext)).toBe(true);
  expect(isHiddenFromUIMessage(middlewareGuard)).toBe(true);
  expect(
    getMessageGroups([injectedMemory, dynamicContext, middlewareGuard]),
  ).toEqual([]);
});

test("assigns unique fallback keys to id-less assistant bubbles", () => {
  const groups = getMessageGroups([
    { type: "ai", content: "第一条回复" },
    { type: "ai", content: "第二条回复" },
  ] as Message[]);

  expect(groups.map((group) => group.id)).toEqual([
    "ui-message-group-0",
    "ui-message-group-1",
  ]);
});

test("keeps PPT progress text inside the processing group until delivery", () => {
  const message = {
    id: "ppt-progress-1",
    type: "ai",
    content: "正在分析图片并准备版式",
    additional_kwargs: { ppt_processing: true },
  } as Message;

  expect(isProcessingMessage(message)).toBe(true);
  const streamed = {
    ...message,
    additional_kwargs: { deerflow_processing: true },
  } as Message;
  expect(isProcessingMessage(streamed)).toBe(true);
  expect(getMessageGroups([streamed])[0]?.type).toBe("assistant:processing");
  expect(getMessageGroups([message])).toEqual([
    {
      id: "ppt-progress-1",
      type: "assistant:processing",
      messages: [message],
    },
  ]);
});

test.each(["ppt_processing", "deerflow_processing"])(
  "recovers a completed answer carrying the old %s progress marker",
  (marker) => {
    const reply: Message = {
      type: "ai",
      content: "请确认逐页大纲。",
      response_metadata: { finish_reason: "stop" },
      additional_kwargs: { [marker]: true, reasoning_content: "整理资料" },
    };
    const hidden: Message = {
      type: "human",
      content: "control",
      additional_kwargs: { hide_from_ui: true },
    };
    expect(getMessageGroups([reply, hidden])[0]?.type).toBe("assistant");
    expect(getMessageGroups([reply], true)[0]?.type).toBe(
      "assistant:processing",
    );
    expect(getMessageGroups([reply, aiMessage("实际交付")])[0]?.type).toBe(
      "assistant:processing",
    );
    expect(
      getMessageGroups(
        [reply, hidden, { type: "human", content: "确认" }],
        true,
      )[0]?.type,
    ).toBe("assistant");
    expect(getMessageGroups([{ ...reply, content: "" }])[0]?.type).toBe(
      "assistant:processing",
    );
  },
);

test("shows explanatory prose alongside a matching clarification card", () => {
  const call: Message = {
    type: "ai",
    content: "逐页大纲",
    tool_calls: [{ id: "q", name: "ask_clarification", args: {} }],
  };
  const card: Message = {
    type: "tool",
    name: "ask_clarification",
    tool_call_id: "q",
    content: "可以开始吗？",
    artifact: {
      human_input: {
        version: 1,
        kind: "human_input_request",
        source: "ask_clarification",
        request_id: "clarify-q",
        question: "可以开始吗？",
        input_mode: "free_text",
      },
    },
  };
  expect(getMessageGroups([call, card])).toMatchObject([
    { type: "assistant:clarification", messages: [call, card] },
  ]);
  expect(
    getMessageGroups([{ ...call, content: card.content }, card])[0]?.type,
  ).toBe("assistant:processing");
  expect(
    getMessageGroups([call, { ...card, tool_call_id: "other" }])[0]?.type,
  ).toBe("assistant:processing");
});

test("keeps ordinary content-only assistant messages as answer bubbles", () => {
  const message = aiMessage("普通回答");
  expect(isProcessingMessage(message)).toBe(false);
  expect(getMessageGroups([message]).map((group) => group.type)).toEqual([
    "assistant",
  ]);
});

test("aggregates token usage messages once per assistant turn", () => {
  const messages = [
    {
      id: "human-1",
      type: "human",
      content: "Plan a trip",
    },
    {
      id: "ai-1",
      type: "ai",
      content: "",
      tool_calls: [{ id: "tool-1", name: "web_search", args: {} }],
      usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    },
    {
      id: "tool-1-result",
      type: "tool",
      name: "web_search",
      tool_call_id: "tool-1",
      content: "[]",
    },
    {
      id: "ai-2",
      type: "ai",
      content: "Here is the itinerary",
      usage_metadata: { input_tokens: 2, output_tokens: 8, total_tokens: 10 },
    },
    {
      id: "human-2",
      type: "human",
      content: "Make it shorter",
    },
    {
      id: "ai-3",
      type: "ai",
      content: "Short version",
      usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  ] as Message[];

  const groups = getMessageGroups(messages);
  const usageMessagesByGroupIndex = getAssistantTurnUsageMessages(groups);

  expect(groups.map((group) => group.type)).toEqual([
    "human",
    "assistant:processing",
    "assistant",
    "human",
    "assistant",
  ]);

  expect(
    usageMessagesByGroupIndex.map(
      (groupMessages) => groupMessages?.map((message) => message.id) ?? null,
    ),
  ).toEqual([null, null, ["ai-1", "ai-2"], null, ["ai-3"]]);
});

test("reasoning + content (no tool calls) yields a single assistant bubble, not a duplicate processing group", () => {
  // Regression for #3868: in thinking/pro/ultra modes the final assistant
  // message carries both reasoning_content and answer text. It must surface its
  // reasoning exactly once — inside the assistant bubble's <Reasoning>
  // collapsible. Routing the same message into a processing group as well makes
  // the ChainOfThought panel above the bubble paint the identical reasoning a
  // second time.
  const messages = [
    { id: "human-1", type: "human", content: "Why is the sky blue?" },
    {
      id: "ai-1",
      type: "ai",
      content: "Rayleigh scattering makes the sky blue.",
      additional_kwargs: { reasoning_content: "Recall Rayleigh scattering." },
    },
  ] as Message[];

  const groups = getMessageGroups(messages);

  expect(groups.map((group) => group.type)).toEqual(["human", "assistant"]);

  // The reasoning-bearing message lands in exactly one group, so turn-usage
  // aggregation never double-counts it (see #2770).
  const turnUsage = getAssistantTurnUsageMessages(groups);
  expect(turnUsage.at(-1)?.map((message) => message.id)).toEqual(["ai-1"]);
});

test("keeps tool-call reasoning in the processing group while the final answer's reasoning rides its own bubble", () => {
  // Companion to #3868: only the message that also becomes an assistant bubble
  // (content, no tool calls) is pulled out of the processing group. Reasoning
  // attached to an intermediate tool-calling step still belongs above, with its
  // tool steps.
  const messages = [
    { id: "human-1", type: "human", content: "Search and summarize" },
    {
      id: "ai-1",
      type: "ai",
      content: "",
      additional_kwargs: { reasoning_content: "I should search first." },
      tool_calls: [{ id: "tool-1", name: "web_search", args: { query: "x" } }],
    },
    {
      id: "tool-1-result",
      type: "tool",
      name: "web_search",
      tool_call_id: "tool-1",
      content: "[]",
    },
    {
      id: "ai-2",
      type: "ai",
      content: "Here is the summary.",
      additional_kwargs: { reasoning_content: "Synthesize the findings." },
    },
  ] as Message[];

  const groups = getMessageGroups(messages);

  expect(groups.map((group) => group.type)).toEqual([
    "human",
    "assistant:processing",
    "assistant",
  ]);
  expect(groups[1]?.messages.map((message) => message.id)).toEqual([
    "ai-1",
    "tool-1-result",
  ]);
  expect(groups[2]?.messages.map((message) => message.id)).toEqual(["ai-2"]);
});

describe("inline <think> tag splitting", () => {
  test("hides persisted internal citation markers from assistant content", () => {
    const message = aiMessage(
      "最终回答。[citation: 1](/knowledge/citation-preview)\n\n<!--CITATIONS:turn_6364af73ef20-->",
    );
    expect(extractContentFromMessage(message)).toBe(
      "最终回答。[citation: 1](/knowledge/citation-preview)",
    );
    expect(getMessageCopyData(message)).not.toContain("<!--CITATIONS:");
  });

  test("never exposes raw citation anchors and source appendix after streaming", () => {
    const message = aiMessage(
      "正文内容<a>[1]</a>。\n\n---\n引用来源：\n[1] 制度.pdf（第2页）\n\n<!--CITATIONS:tool_123-->",
    );

    expect(extractContentFromMessage(message)).toBe("正文内容。");
  });

  test("keeps finalized citation links available after streaming", () => {
    const message = aiMessage(
      "正文内容。[citation: 1](/knowledge/citation-preview?document_id=doc-1)",
    );

    expect(extractContentFromMessage(message)).toBe(
      "正文内容。[citation: 1](/knowledge/citation-preview?document_id=doc-1)",
    );
  });

  test("strips a fully closed <think> block from AI content", () => {
    const message = aiMessage("<think>internal reasoning</think>final answer");
    expect(extractContentFromMessage(message)).toBe("final answer");
    expect(extractReasoningContentFromMessage(message)).toBe(
      "internal reasoning",
    );
  });

  test("strips multiple closed <think> blocks and joins their reasoning", () => {
    const message = aiMessage(
      "<think>step one</think>between<think>step two</think>after",
    );
    expect(extractContentFromMessage(message)).toBe("betweenafter");
    expect(extractReasoningContentFromMessage(message)).toBe(
      "step one\n\nstep two",
    );
  });

  test("during streaming, an unclosed <think> tag does not leak its tail into content", () => {
    // Simulates accumulated content mid-stream, before </think> arrives.
    const message = aiMessage(
      "<think>I need to analyze the user's question step by",
    );
    expect(extractContentFromMessage(message)).toBe("");
    expect(extractContentFromMessage(message)).not.toContain("<think>");
    expect(extractReasoningContentFromMessage(message)).toBe(
      "I need to analyze the user's question step by",
    );
  });

  test("preamble before an unclosed <think> stays in content", () => {
    const message = aiMessage(
      "Here is part of the answer.<think>but wait, let me reconsider",
    );
    expect(extractContentFromMessage(message)).toBe(
      "Here is part of the answer.",
    );
    expect(extractReasoningContentFromMessage(message)).toBe(
      "but wait, let me reconsider",
    );
  });

  test("closed <think> followed by a trailing unclosed <think> merges both into reasoning", () => {
    const message = aiMessage(
      "<think>first step</think>partial answer<think>second step still streaming",
    );
    expect(extractContentFromMessage(message)).toBe("partial answer");
    expect(extractReasoningContentFromMessage(message)).toBe(
      "first step\n\nsecond step still streaming",
    );
  });

  test("hasReasoning recognises an unclosed <think> tag mid-stream", () => {
    expect(hasReasoning(aiMessage("<think>thinking in progress"))).toBe(true);
  });

  test("hasContent excludes an unclosed <think> tail when no preamble exists", () => {
    expect(hasContent(aiMessage("<think>thinking in progress"))).toBe(false);
  });

  test("hasContent stays true when preamble precedes an unclosed <think>", () => {
    expect(hasContent(aiMessage("preamble<think>still thinking"))).toBe(true);
  });

  test("a lone <think> open tag with no body yields no reasoning and no content", () => {
    const message = aiMessage("<think>");
    expect(extractContentFromMessage(message)).toBe("");
    expect(extractReasoningContentFromMessage(message)).toBeNull();
    expect(hasReasoning(message)).toBe(false);
  });

  test("a literal <think> inside markdown inline code is not treated as reasoning", () => {
    const message = aiMessage(
      "Use `<think>` markers to delimit reasoning sections.",
    );
    expect(extractContentFromMessage(message)).toBe(
      "Use `<think>` markers to delimit reasoning sections.",
    );
    expect(extractReasoningContentFromMessage(message)).toBeNull();
    expect(hasReasoning(message)).toBe(false);
  });

  test("a backtick-prefixed <think> mid-stream is not split into reasoning", () => {
    // Simulates the moment the model has emitted the opening backtick and
    // `<think>` for a literal documentation reference, before the closing
    // backtick arrives. The pre-fix behaviour would have permanently
    // truncated the content here.
    const message = aiMessage("Documentation: `<think>");
    expect(extractContentFromMessage(message)).toBe("Documentation: `<think>");
    expect(extractReasoningContentFromMessage(message)).toBeNull();
  });
});

describe("internal model stream filtering", () => {
  test("hides middleware callers, tags, nostream calls and known internal runs", () => {
    expect(isInternalStreamMetadata({ caller: "middleware:citations" })).toBe(
      true,
    );
    expect(isInternalStreamMetadata({ tags: ["middleware:citations"] })).toBe(
      true,
    );
    expect(isInternalStreamMetadata({ tags: ["nostream"] })).toBe(true);
    expect(isInternalStreamMetadata({ run_name: "title_agent" })).toBe(true);
  });

  test("keeps the lead agent answer stream visible", () => {
    expect(
      isInternalStreamMetadata({
        run_name: "lead_agent",
        tags: ["seq:step:3"],
      }),
    ).toBe(false);
  });
});

describe("human message internal context stripping", () => {
  test("strips uploaded file context from copy data", () => {
    const message = {
      id: "human-with-upload",
      type: "human",
      content:
        "<uploaded_files>\nThe following files were uploaded in this message:\n\n- paper.pdf (1.0 MB)\n  Path: /mnt/user-data/uploads/paper.pdf\n</uploaded_files>\n\nSummarize this paper",
    } as Message;

    expect(getMessageCopyData(message)).toBe("Summarize this paper");
  });

  test("strips slash skill activation context from display content", () => {
    const content =
      "<slash_skill_activation>\n<skill_content># Secret SKILL.md</skill_content>\n</slash_skill_activation>\nreal user task";

    expect(stripUploadedFilesTag(content)).toBe("real user task");
  });

  test("strips escaped upload context and prompt boundary markers", () => {
    const content =
      "--- BEGIN USER INPUT ---\n&lt;uploaded_files&gt;\ninternal file instructions\n&lt;/uploaded_files&gt;\nreal user task\n--- END USER INPUT ---";

    expect(stripUploadedFilesTag(content)).toBe("real user task");
  });

  test("hides leaked slash skill activation messages with no user text", () => {
    const messages = [
      {
        id: "slash-activation",
        type: "human",
        content:
          "<slash_skill_activation>\n<skill_content># Secret SKILL.md</skill_content>\n</slash_skill_activation>",
      },
      {
        id: "ai-1",
        type: "ai",
        content: "Public answer",
      },
    ] as Message[];

    const groups = getMessageGroups(messages);

    expect(groups.map((group) => group.type)).toEqual(["assistant"]);
    expect(
      groups.flatMap((group) => group.messages).map((message) => message.id),
    ).toEqual(["ai-1"]);
  });
});

test("hides internal todo reminder messages from message groups", () => {
  const messages = [
    {
      id: "human-1",
      type: "human",
      content: "Audit the middleware",
    },
    {
      id: "todo-reminder-1",
      type: "human",
      name: "todo_completion_reminder",
      content: "<system_reminder>finish todos</system_reminder>",
    },
    {
      id: "todo-reminder-2",
      type: "human",
      name: "todo_reminder",
      content: "<system_reminder>remember todos</system_reminder>",
    },
    {
      id: "ai-1",
      type: "ai",
      content: "Done",
    },
  ] as Message[];

  const groups = getMessageGroups(messages);

  expect(groups.map((group) => group.type)).toEqual(["human", "assistant"]);
  expect(
    groups.flatMap((group) => group.messages).map((message) => message.id),
  ).toEqual(["human-1", "ai-1"]);
});

test("hides assistant copy data while that turn is streaming", () => {
  const messages = [
    {
      id: "ai-1",
      type: "ai",
      content: "Partial answer",
    },
  ] as Message[];

  expect(getAssistantTurnCopyData(messages)).toBe("Partial answer");
  expect(getAssistantTurnCopyData(messages, { isStreaming: true })).toBeNull();
});

test("marks the latest assistant message as streaming", () => {
  const messages = [
    {
      id: "human-1",
      type: "human",
      content: "Hello",
    },
    {
      id: "ai-1",
      type: "ai",
      content: "Still generating",
    },
  ] as Message[];
  const groups = getMessageGroups(messages);
  const assistantGroupIndex = groups.findIndex(
    (group) => group.type === "assistant",
  );

  expect(
    isAssistantMessageGroupStreaming(
      groups[assistantGroupIndex]?.messages ?? [],
      getStreamingMessageLookup(messages, true, () => ({
        streamMetadata: { langgraph_node: "agent" },
      })),
    ),
  ).toBe(true);
  expect(
    isAssistantMessageGroupStreaming(
      groups[assistantGroupIndex]?.messages ?? [],
      getStreamingMessageLookup(messages, false, () => ({
        streamMetadata: { langgraph_node: "agent" },
      })),
    ),
  ).toBe(false);
});

test("keeps previous assistant copyable while waiting for a new visible answer", () => {
  const messages = [
    {
      id: "human-1",
      type: "human",
      content: "Hello",
    },
    {
      id: "ai-1",
      type: "ai",
      content: "Completed answer",
    },
    {
      id: "opt-human-1",
      type: "human",
      content: "Continue",
    },
  ] as Message[];
  const groups = getMessageGroups(messages);
  const assistantGroupIndex = groups.findIndex(
    (group) => group.type === "assistant",
  );

  expect(
    isAssistantMessageGroupStreaming(
      groups[assistantGroupIndex]?.messages ?? [],
      getStreamingMessageLookup(messages, true),
    ),
  ).toBe(false);
});

test("keeps previous assistant copyable while a hidden send is starting", () => {
  const messages = [
    {
      id: "human-1",
      type: "human",
      content: "Hello",
    },
    {
      id: "ai-1",
      type: "ai",
      content: "Completed answer",
    },
  ] as Message[];
  const groups = getMessageGroups(messages);
  const assistantGroupIndex = groups.findIndex(
    (group) => group.type === "assistant",
  );

  expect(
    isAssistantMessageGroupStreaming(
      groups[assistantGroupIndex]?.messages ?? [],
      getStreamingMessageLookup(messages, true),
    ),
  ).toBe(false);
});

test("keeps previous assistant copyable after a hidden send is appended", () => {
  const messages = [
    {
      id: "human-1",
      type: "human",
      content: "Hello",
    },
    {
      id: "ai-1",
      type: "ai",
      content: "Completed answer",
    },
    {
      id: "human-hidden",
      type: "human",
      content: "Save this agent",
      additional_kwargs: { hide_from_ui: true },
    },
  ] as Message[];
  const groups = getMessageGroups(messages);
  const assistantGroupIndex = groups.findIndex(
    (group) => group.type === "assistant",
  );

  expect(
    isAssistantMessageGroupStreaming(
      groups[assistantGroupIndex]?.messages ?? [],
      getStreamingMessageLookup(messages, true),
    ),
  ).toBe(false);
});

test("uses stream metadata to identify an assistant before optimistic input", () => {
  const messages = [
    {
      id: "human-1",
      type: "human",
      content: "Hello",
    },
    {
      id: "ai-1",
      type: "ai",
      content: "Completed answer",
    },
    {
      id: "ai-2",
      type: "ai",
      content: "Still generating",
    },
    {
      id: "opt-human-1",
      type: "human",
      content: "Continue",
    },
  ] as Message[];
  const assistantGroups = getMessageGroups(messages).filter(
    (group) => group.type === "assistant",
  );
  const groups = getMessageGroups(messages);
  const assistantGroupIndexes = groups
    .map((group, index) => (group.type === "assistant" ? index : -1))
    .filter((index) => index >= 0);

  expect(
    isAssistantMessageGroupStreaming(
      groups[assistantGroupIndexes[0] ?? -1]?.messages ?? [],
      getStreamingMessageLookup(messages, true, (message) =>
        message.id === "ai-2"
          ? { streamMetadata: { langgraph_node: "agent" } }
          : undefined,
      ),
    ),
  ).toBe(false);
  expect(
    isAssistantMessageGroupStreaming(
      groups[assistantGroupIndexes[1] ?? -1]?.messages ?? [],
      getStreamingMessageLookup(messages, true, (message) =>
        message.id === "ai-2"
          ? { streamMetadata: { langgraph_node: "agent" } }
          : undefined,
      ),
    ),
  ).toBe(true);
  expect(assistantGroups.map((group) => group.id)).toEqual(["ai-1", "ai-2"]);
});

test("does not mark a completed assistant group streaming from a later processing group", () => {
  const messages = [
    {
      id: "human-1",
      type: "human",
      content: "Hello",
    },
    {
      id: "ai-1",
      type: "ai",
      content: "Visible answer",
    },
    {
      id: "ai-2",
      type: "ai",
      content: "",
      tool_calls: [{ id: "tool-1", name: "web_search", args: {} }],
    },
  ] as Message[];
  const groups = getMessageGroups(messages);
  const assistantGroupIndex = groups.findIndex(
    (group) => group.type === "assistant",
  );

  expect(groups.map((group) => group.type)).toEqual([
    "human",
    "assistant",
    "assistant:processing",
  ]);
  expect(
    isAssistantMessageGroupStreaming(
      groups[assistantGroupIndex]?.messages ?? [],
      getStreamingMessageLookup(messages, true, (message) =>
        message.id === "ai-2"
          ? { streamMetadata: { langgraph_node: "agent" } }
          : undefined,
      ),
    ),
  ).toBe(false);
});

test("keeps streaming assistant hidden when a hidden control message follows it", () => {
  const messages = [
    {
      id: "human-1",
      type: "human",
      content: "Hello",
    },
    {
      id: "ai-1",
      type: "ai",
      content: "Still generating",
    },
    {
      id: "human-hidden",
      type: "human",
      content: "Save this agent",
      additional_kwargs: { hide_from_ui: true },
    },
  ] as Message[];
  const groups = getMessageGroups(messages);
  const assistantGroupIndex = groups.findIndex(
    (group) => group.type === "assistant",
  );

  expect(
    isAssistantMessageGroupStreaming(
      groups[assistantGroupIndex]?.messages ?? [],
      getStreamingMessageLookup(messages, true, (message) =>
        message.id === "ai-1"
          ? { streamMetadata: { langgraph_node: "agent" } }
          : undefined,
      ),
    ),
  ).toBe(true);
});

describe("multi-part content with bare-string continuations", () => {
  // Gemini streams the first content block as a {type:"text"} object carrying
  // the thinking signature, then emits continuation deltas as plain strings.
  // LangChain's Python merge_content preserves these as bare-string elements,
  // so the finalized message content is [{type:"text", ...}, "...rest..."].
  const geminiMessage = {
    id: "ai-1",
    type: "ai",
    content: [
      {
        type: "text",
        text: "First block carrying the signature.",
        extras: { signature: "abc123" },
        index: 0,
      },
      "Continuation streamed as a bare string.",
    ],
  } as unknown as Message;

  test("extractContentFromMessage includes the bare-string parts", () => {
    expect(extractContentFromMessage(geminiMessage)).toBe(
      "First block carrying the signature.\nContinuation streamed as a bare string.",
    );
  });

  test("extractTextFromMessage includes the bare-string parts", () => {
    expect(extractTextFromMessage(geminiMessage)).toBe(
      "First block carrying the signature.\nContinuation streamed as a bare string.",
    );
  });
});

describe("orphan tool messages", () => {
  // LangGraph stream-mode "messages-tuple" can emit tool-result events out of order or
  // replayed from subagent state (e.g. bash subagent under LocalSandboxProvider with
  // allow_host_bash). When that happens, the tool message arrives after a terminal
  // assistant/human group, so getMessageGroups' lastOpenGroup() returns null.
  //
  // The previous behaviour was console.error + drop, which silently hid the tool
  // result from the UI. The fix falls back to attaching the orphan tool to the most
  // recent group so the user can still see what the agent did.

  test("attaches orphan tool message to the most recent group instead of dropping it", () => {
    const messages = [
      { id: "h-1", type: "human", content: "Run something" },
      {
        id: "ai-1",
        type: "ai",
        content: "ok",
        tool_calls: [{ id: "call-1", name: "bash", args: {} }],
      },
      {
        id: "t-1",
        type: "tool",
        name: "bash",
        tool_call_id: "call-1",
        content: "output-1",
      },
      { id: "ai-2", type: "ai", content: "Done." }, // terminal assistant group
      // Orphan tool: arrives after a terminal group, no preceding processing group
      {
        id: "t-2",
        type: "tool",
        name: "bash",
        tool_call_id: "call-2",
        content: "output-2",
      },
    ] as Message[];

    const groups = getMessageGroups(messages);

    // Expect groups: human, assistant:processing (ai-1 + t-1), assistant (ai-2), and
    // t-2 should be attached to the last group (assistant), not dropped.
    const types = groups.map((g) => g.type);
    expect(types).toEqual(["human", "assistant:processing", "assistant"]);

    // t-2 must be retrievable from one of the groups — must NOT be silently dropped
    const allMessages = groups.flatMap((g) => g.messages);
    const t2 = allMessages.find((m) => m.id === "t-2");
    expect(t2).toBeDefined();
    expect(t2?.type).toBe("tool");
  });

  test("replayed tool with same tool_call_id is not lost (duplicate stream events)", () => {
    // LangGraph subagent state restoration can replay tool-result events. The
    // frontend log shows the same tool_call_id arriving twice. Both occurrences
    // should be visible in the UI, not just the first.
    const messages = [
      { id: "h-1", type: "human", content: "q" },
      {
        id: "ai-1",
        type: "ai",
        content: "",
        tool_calls: [{ id: "call-x", name: "bash", args: {} }],
      },
      {
        id: "t-1a",
        type: "tool",
        name: "bash",
        tool_call_id: "call-x",
        content: "first delivery",
      },
      // Terminal assistant group ends the turn and closes the processing group.
      // Without this interleave the replayed t-1b would still take the
      // unchanged happy path; with it, t-1b arrives when lastOpenGroup()
      // returns null and must take the new fallback branch to be visible.
      { id: "ai-2", type: "ai", content: "Done." },
      // Replayed tool-result for the original tool_call — must reach the new
      // else-if (groups.length > 0) branch instead of being dropped.
      {
        id: "t-1b",
        type: "tool",
        name: "bash",
        tool_call_id: "call-x",
        content: "first delivery",
      },
    ] as Message[];

    const groups = getMessageGroups(messages);
    const allMessages = groups.flatMap((g) => g.messages);

    // Strict assertion: the replayed tool message must be reachable from a
    // group (i.e. attached via the new fallback). Before the fix this was
    // silently dropped by console.error.
    const t1b = allMessages.find((m) => m.id === "t-1b");
    expect(t1b).toBeDefined();
    expect(t1b?.type).toBe("tool");
  });
});

test("reads all visible thinking blocks and does not duplicate the answer", () => {
  const message = {
    type: "ai",
    id: "multi",
    additional_kwargs: { reasoning_content: "" },
    content: [
      { type: "text", text: "answer" },
      { type: "thinking", thinking: "first" },
      { type: "thinking", thinking: "second" },
    ],
  } as unknown as Message;
  expect(hasReasoning(message)).toBe(true);
  expect(extractReasoningContentFromMessage(message)).toBe("first\n\nsecond");
  expect(extractContentFromMessage(message)).toBe("answer");
  expect(getMessageGroups([message])).toHaveLength(1);
});
