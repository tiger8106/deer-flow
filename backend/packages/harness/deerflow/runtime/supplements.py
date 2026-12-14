"""Run-local, ordered user updates. Only the owning gateway event loop mutates this queue."""

from dataclasses import dataclass, field
from html import escape

from langchain_core.messages import HumanMessage

from deerflow.utils.time import now_iso


@dataclass
class RunSupplements:
    closed: bool = False
    seen: set[str] = field(default_factory=set)
    pending: list[HumanMessage] = field(default_factory=list, repr=False)

    def add(self, message_id: str, text: str, files: list[dict]) -> None:
        if message_id in self.seen:
            return
        if self.closed or len(self.seen) >= 32:
            raise ValueError("Run no longer accepts updates")
        context = (
            "<run_supplement>Update to the current task. Reconcile this with the original request and work already completed. "
            "Follow the latest user correction where requirements conflict. Reuse valid results, revise affected steps and "
            "verify the final deliverable. Do not repeat completed side effects.</run_supplement>"
        )
        if files:
            paths = "\n".join(escape(item["path"]) for item in files)
            context += f"\n<uploaded_files>\n{paths}\n</uploaded_files>"
        self.pending.append(
            HumanMessage(
                id=message_id,
                content=f"{context}\n{text}",
                additional_kwargs={"run_supplement": True, "original_user_content": text, "files": files, "timestamp": now_iso()},
            )
        )
        self.seen.add(message_id)

    def drain(self) -> list[HumanMessage]:
        messages, self.pending = self.pending, []
        return messages
