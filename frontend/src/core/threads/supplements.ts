import { fetch as fetchWithAuth } from "@/core/api/fetcher";
import { getBackendBaseURL } from "@/core/config";
import {
  promptInputFilePartToFile,
  uploadFiles,
  type PromptInputFilePart,
} from "@/core/uploads";
import { uuid } from "@/core/utils/uuid";

export function activeRunId(threadId: string): string | null {
  try {
    return window.sessionStorage.getItem(`lg:stream:${threadId}`);
  } catch {
    return null;
  }
}

export async function sendSupplement(
  threadId: string,
  runId: string,
  message: { text: string; files: PromptInputFilePart[] },
): Promise<string> {
  const filenames: string[] = [];
  if (message.files.length) {
    const parts = await Promise.all(
      message.files.map(promptInputFilePartToFile),
    );
    const files = parts.filter((file): file is File => file !== null);
    if (files.length !== parts.length) throw new Error("missing_attachment");
    const upload = await uploadFiles(threadId, files);
    if (!upload.success || upload.files.length !== files.length)
      throw new Error("incomplete_upload");
    filenames.push(...upload.files.map((file) => file.filename));
  }

  // Never redirect a slow upload to a subsequent run or silently start a turn.
  if (activeRunId(threadId) !== runId) throw new Error("run_changed");
  const response = await fetchWithAuth(
    `${getBackendBaseURL()}/api/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/supplements`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message_id: uuid(),
        text: message.text,
        filenames,
      }),
    },
  );
  if (!response.ok) throw new Error(`supplement_${response.status}`);
  const result = (await response.json()) as { id: string };
  return result.id;
}
