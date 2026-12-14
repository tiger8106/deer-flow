import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from _router_auth_helpers import _make_stub_user, make_authed_test_app
from fastapi.testclient import TestClient
from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.checkpoint.memory import InMemorySaver

from app.gateway.routers import thread_runs
from app.gateway.services import normalize_input
from deerflow.agents.middlewares.run_supplement_middleware import RunSupplementMiddleware
from deerflow.runtime import RunManager, RunStatus
from deerflow.runtime.events.store.memory import MemoryRunEventStore
from deerflow.runtime.runs.worker import RunContext, run_agent


def test_live_endpoint_owner_order_files_and_retry(monkeypatch, tmp_path):
    user = _make_stub_user()
    app = make_authed_test_app(user_factory=lambda: user)
    app.include_router(thread_runs.router)
    manager = app.state.run_manager = RunManager()
    record = asyncio.run(manager.create("chat", user_id=str(user.id)))
    client = TestClient(app)
    url = f"/api/threads/chat/runs/{record.run_id}/supplements"
    monkeypatch.setattr(thread_runs, "get_uploads_dir", lambda *a, **kw: tmp_path)
    (tmp_path / "a.txt").write_text("source")
    (tmp_path / "b.txt").symlink_to(tmp_path / "a.txt")
    data = {"message_id": str(uuid4()), "text": "More detail"}
    assert client.post(url.replace("/chat/", "/other/"), json=data).status_code == 404
    record.user_id = "other"
    assert client.post(url, json=data).status_code == 404
    record.user_id = str(user.id)
    for name in ("../a.txt", "b.txt", "missing.txt"):
        assert client.post(url, json={**data, "filenames": [name]}).status_code == 422
    assert client.post(url, json={**data, "text": " "}).status_code == 422
    for _ in range(2):
        assert client.post(url, json=data).status_code == 202
    assert client.post(url, json={"message_id": str(uuid4()), "filenames": ["a.txt"]}).status_code == 202
    first, second = record.supplements.drain()
    assert first.additional_kwargs["original_user_content"] == data["text"]
    assert second.additional_kwargs["files"][0]["path"] == "/mnt/user-data/uploads/a.txt"
    assert not record.abort_event.is_set()
    record.abort_event.set()
    assert client.post(url, json=data).status_code == 409
    record.abort_event.clear()
    record.supplements.closed = True
    assert client.post(url, json=data).status_code == 409
    spoof = normalize_input({"messages": [{"role": "user", "content": "New turn", "additional_kwargs": {"run_supplement": True}}]})
    assert "run_supplement" not in spoof["messages"][0].additional_kwargs


@pytest.mark.asyncio
async def test_tool_and_final_stream_updates_use_same_checkpoint_and_journal():
    manager = RunManager()
    record = await manager.create("chat")
    bridge = SimpleNamespace(publish=AsyncMock(), publish_end=AsyncMock(), cleanup=AsyncMock())
    captured = []
    saver = InMemorySaver()
    events = MemoryRunEventStore()

    async def gather() -> str:
        """Gather data."""
        record.supplements.add(f"supplement-{record.run_id}-one", "Add charts", [])
        return "completed research"

    class Model(FakeMessagesListChatModel):
        def bind_tools(self, tools, **kwargs):
            return self

        async def _agenerate(self, messages, **kwargs):
            captured.append(list(messages))
            if len(captured) == 2:
                record.supplements.add(f"supplement-{record.run_id}-two", "Use blue", [])
            return self._generate(messages)

    model = Model(
        responses=[
            AIMessage(content="", tool_calls=[{"name": "gather", "args": {}, "id": "t1"}]),
            AIMessage(content="First design"),
            AIMessage(content="Blue design"),
        ]
    )
    agent = create_agent(model, tools=[gather], middleware=[RunSupplementMiddleware()])
    await run_agent(
        bridge,
        manager,
        record,
        ctx=RunContext(checkpointer=saver, event_store=events),
        agent_factory=lambda config: agent,
        graph_input={"messages": [HumanMessage(content="Design")]},
        config={"configurable": {"thread_id": "chat"}},
        stream_modes=["messages", "values"],
    )
    assert record.status == RunStatus.success, record.error
    assert len(captured) == 3
    assert isinstance(captured[1][-2], ToolMessage)
    assert captured[1][-1].content.endswith("Add charts")
    assert captured[2][-1].content.endswith("Use blue")
    assert [m.content for m in captured[2] if isinstance(m, AIMessage)] == ["", "First design"]
    human = [event["content"] for event in events._events["chat"] if event["event_type"] == "llm.human.input"]
    assert [m["content"].splitlines()[-1] for m in human] == ["Design", "Add charts", "Use blue"]
    assert record.supplements.closed
    bridge.publish_end.assert_awaited_once_with(record.run_id)
