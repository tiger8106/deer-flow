"""Consume updates at lead model boundaries, never between a tool call and its results."""

from typing import override

from langchain.agents import AgentState
from langchain.agents.middleware import AgentMiddleware
from langgraph.runtime import Runtime

from deerflow.runtime.supplements import RunSupplements


class RunSupplementMiddleware(AgentMiddleware):
    @override
    async def abefore_model(self, state: AgentState, runtime: Runtime) -> dict | None:
        queue = (runtime.context or {}).get("__run_supplements")
        if isinstance(queue, RunSupplements) and queue.pending:
            return {"messages": queue.drain()}
        return None
