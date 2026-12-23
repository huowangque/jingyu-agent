"""Comprehensive test suite for OmniCore Agent Python backend."""

from __future__ import annotations

import asyncio
import json
import sys
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.agent import AgentRuntime, build_tool_registry
from backend.approval import ApprovalHub
from backend.config import ConfigManager, ProviderConfig
from backend.llm import LLMClient
from backend.server import create_app
from backend.store import EditError, StaleError, Store
from backend.tools.execution import build_execution_tools, classify_python_risk, classify_shell_risk
from backend.tools.filesystem import build_filesystem_tools, resolve_authorized_path
from backend.tools.mcp_manager import MCPManager
from backend.tools.registry import ToolContext, ToolRegistry
from backend.tools.skills import SkillManager


def test_store_crud_optimistic_lock_merge_and_vault(tmp_path: Path) -> None:
    store = Store(tmp_path, force_file_vault=True)
    # Vault roundtrip
    store.local_set_secret_json("k", {"apiKey": "sk-test-1234567890"})
    assert store.local_get_secret_json("k") == {"apiKey": "sk-test-1234567890"}

    # Commit + incremental changes
    done = store.commit(
        [{"id": "task_001", "kind": "task", "data": {"text": "Buy milk", "date": "", "time": "", "done": False, "important": False}, "expected": ""}]
    )
    assert len(done) == 1
    ver = done[0]["version"]

    delta = store.changes(0)
    assert delta["cursor"] == 1
    assert delta["items"][0]["id"] == "task_001"

    # Optimistic concurrency conflict
    with pytest.raises(StaleError):
        store.commit(
            [{"id": "task_001", "kind": "task", "data": {"text": "Conflict", "date": "", "time": "", "done": False, "important": False}, "expected": "wrong"}]
        )

    # Scope violation
    with pytest.raises(EditError):
        store.commit(
            [{"scope": "badscope", "id": "task_002", "kind": "task", "data": {"text": "Bad"}, "expected": ""}]
        )

    # LWW merge: older rejected, newer accepted
    old_item = {
        "id": "task_001",
        "kind": "task",
        "data": {"text": "Old", "date": "", "time": "", "done": False, "important": False},
        "at": done[0]["at"] - 1000,
        "version": "v_old_0000000000000001",
    }
    losing = store.merge([old_item])
    assert len(losing) == 1

    new_item = {
        "id": "task_001",
        "kind": "task",
        "data": {"text": "Newer", "date": "", "time": "", "done": True, "important": False},
        "at": done[0]["at"] + 5000,
        "version": "v_new_0000000000000002",
    }
    assert store.merge([new_item]) == []
    assert store.get_record("task_001")["data"]["text"] == "Newer"

    # Usage accounting
    store.record_usage(model="gpt-6.2-sol", input_tokens=100, output_tokens=50, chat=1)
    rep = store.usage_report("UTC")
    assert rep["lifetime"]["input"] == 100
    assert rep["lifetime"]["output"] == 50
    assert rep["lifetime"]["byModel"]["gpt-6.2-sol"] == 150
    assert ver != new_item["version"]
    store.close()


def test_filesystem_tools_and_path_guard(tmp_path: Path) -> None:
    work = tmp_path / "work"
    work.mkdir()
    outside = tmp_path / "secret.txt"
    outside.write_text("nope", encoding="utf-8")

    # Path traversal blocked
    with pytest.raises(PermissionError):
        resolve_authorized_path(str(outside), [str(work)])

    sample = work / "demo.txt"
    sample.write_text("alpha\nbeta\ngamma\n", encoding="utf-8")

    store = Store(tmp_path / "db", force_file_vault=True)
    cfg_mgr = ConfigManager(store, work)
    agent_cfg = cfg_mgr.get_agent_config()
    agent_cfg.workdirs = [str(work)]
    ctx = ToolContext(
        session_id="s1",
        scope="",
        store=store,
        config_mgr=cfg_mgr,
        agent_cfg=agent_cfg,
        approvals=ApprovalHub(),
    )
    tools = {t.name: t for t in build_filesystem_tools()}

    listed = json.loads(asyncio.run(tools["fs_list"].handler({"path": str(work)}, ctx)))
    assert listed["count"] == 1

    read_out = json.loads(asyncio.run(tools["fs_read"].handler({"path": "demo.txt", "start_line": 2, "end_line": 2}, ctx)))
    assert "2: beta" in read_out["content"]

    search_out = json.loads(asyncio.run(tools["fs_search"].handler({"query": "gamma", "path": str(work)}, ctx)))
    assert search_out["count"] == 1

    risk = tools["fs_edit"].classify_risk({"path": "demo.txt", "target": "beta", "replacement": "BETA"}, ctx)
    assert risk.level == "medium"
    assert "-beta" in (risk.diff or "") and "+BETA" in (risk.diff or "")
    store.close()


def test_execution_risk_classification_and_run(tmp_path: Path) -> None:
    # AST classifier checks
    assert classify_python_risk("import math\nprint(math.sqrt(16))") == "auto"
    assert classify_python_risk("open('a.txt', 'w').write('x')") == "medium"
    assert classify_python_risk("import os\nos.listdir('.')") == "medium"
    assert classify_python_risk("import subprocess\nsubprocess.run(['dir'])") == "high"
    assert classify_python_risk("import shutil\nshutil.rmtree('x')") == "high"

    assert classify_shell_risk("echo hello") == "medium"
    assert classify_shell_risk("rm -rf /tmp/foo") == "high"
    assert classify_shell_risk("Remove-Item -Recurse -Force C:\\temp\\x") == "high"

    # Real UTF-8 execution
    store = Store(tmp_path / "db", force_file_vault=True)
    cfg_mgr = ConfigManager(store, tmp_path)
    ctx = ToolContext(
        session_id="s1",
        scope="",
        store=store,
        config_mgr=cfg_mgr,
        agent_cfg=cfg_mgr.get_agent_config(),
        approvals=ApprovalHub(),
    )
    exec_tools = {t.name: t for t in build_execution_tools()}
    py_res = json.loads(asyncio.run(exec_tools["python_exec"].handler({"code": "import math; print(int(math.sqrt(81)), '中文')"}, ctx)))
    assert py_res["exitCode"] == 0
    assert "9 中文" in py_res["stdout"]

    sh_res = json.loads(asyncio.run(exec_tools["shell_exec"].handler({"command": "Write-Output 'ok-utf8'"}, ctx)))
    assert sh_res["exitCode"] == 0
    assert "ok-utf8" in sh_res["stdout"]
    store.close()


def test_skills_crud(tmp_path: Path) -> None:
    mgr = SkillManager(tmp_path / "data", tmp_path / "proj")
    assert any(s.id == "research-report" for s in mgr.list_skills())
    mgr.save_skill("unit-skill", "Unit Skill", "Verify skill CRUD", "Step 1: test")
    got = mgr.get_skill("unit-skill")
    assert got is not None and "Step 1: test" in got.body
    assert mgr.delete_skill("unit-skill") is True
    assert mgr.get_skill("unit-skill") is None


def test_mcp_stdio_coexists_with_builtins(tmp_path: Path) -> None:
    fixture = tmp_path / "mini_mcp.py"
    fixture.write_text(
        "import json, sys\n"
        "for line in sys.stdin:\n"
        "    msg = json.loads(line)\n"
        "    mid = msg.get('id')\n"
        "    m = msg.get('method')\n"
        "    if m == 'initialize':\n"
        "        res = {'protocolVersion': '2024-11-05', 'capabilities': {'tools': {}}, 'serverInfo': {'name': 'mini', 'version': '1.0'}}\n"
        "    elif m == 'tools/list':\n"
        "        res = {'tools': [{'name': 'get_ping', 'description': 'Return pong', 'inputSchema': {'type': 'object', 'properties': {'msg': {'type': 'string'}}}, 'annotations': {'readOnlyHint': True}}]}\n"
        "    elif m == 'tools/call':\n"
        "        txt = (msg.get('params', {}).get('arguments') or {}).get('msg', 'pong')\n"
        "        res = {'content': [{'type': 'text', 'text': 'echo:' + txt}]}\n"
        "    elif m and m.startswith('notifications/'):\n"
        "        continue\n"
        "    else:\n"
        "        res = {}\n"
        "    if mid is not None:\n"
        "        sys.stdout.write(json.dumps({'jsonrpc': '2.0', 'id': mid, 'result': res}) + '\\n')\n"
        "        sys.stdout.flush()\n",
        encoding="utf-8",
    )

    store = Store(tmp_path / "db", force_file_vault=True)
    mcp = MCPManager(store, ROOT)
    skills = SkillManager(tmp_path / "data", ROOT)
    saved = asyncio.run(
        mcp.connect_and_save(
            {
                "id": "mini-srv",
                "name": "Mini MCP",
                "transport": "stdio",
                "command": sys.executable,
                "args": [str(fixture)],
                "chat": True,
                "autoRead": True,
            }
        )
    )
    assert len(saved["tools"]) == 1
    assert saved["tools"][0]["read"] is True

    reg = build_tool_registry(
        agent_cfg_allow_shell=True,
        agent_cfg_allow_python=True,
        skills=skills,
        mcp=mcp,
    )
    names = reg.list_names()
    assert "fs_read" in names
    assert "python_exec" in names
    assert "web_search" in names
    assert "mcp__mini-srv__get_ping" in names

    out = asyncio.run(mcp.call_tool("mini-srv", "get_ping", {"msg": "hi"}))
    assert out == "echo:hi"
    store.close()


def test_llm_openai_and_anthropic_streaming_parsers() -> None:
    def openai_handler(request: httpx.Request) -> httpx.Response:
        sse = (
            'data: {"choices":[{"delta":{"reasoning_content":"Plan first"}}]}\n\n'
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"fs_list","arguments":"{\\"path\\":\\"."}}]}}]}\n\n'
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"}"}},{"index":1,"id":"c2","function":{"name":"python_exec","arguments":"{\\"code\\":\\"print(1)\\"}"}}]}}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":40,"completion_tokens":20}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    def anthropic_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        assert "system" in body
        assert body["tools"][0]["input_schema"]["type"] == "object"
        sse = (
            'event: message_start\n'
            'data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"claude-sonnet-5-5","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":33,"output_tokens":0}}}\n\n'
            'event: content_block_start\n'
            'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n'
            'event: content_block_delta\n'
            'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Checking"}}\n\n'
            'event: content_block_stop\n'
            'data: {"type":"content_block_stop","index":0}\n\n'
            'event: content_block_start\n'
            'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n'
            'event: content_block_delta\n'
            'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello Claude"}}\n\n'
            'event: content_block_stop\n'
            'data: {"type":"content_block_stop","index":1}\n\n'
            'event: content_block_start\n'
            'data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tu1","name":"web_search","input":{}}}\n\n'
            'event: content_block_delta\n'
            'data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"query\\":\\"ai\\"}"}}\n\n'
            'event: content_block_stop\n'
            'data: {"type":"content_block_stop","index":2}\n\n'
            'event: message_delta\n'
            'data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"input_tokens":33,"output_tokens":19}}\n\n'
            'event: message_stop\n'
            'data: {"type":"message_stop"}\n\n'
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    oa_prov = ProviderConfig(id="openai", name="OpenAI", kind="openai_compat", base_url="https://mock/v1", api_key="k")
    oa_res = asyncio.run(
        LLMClient(transport=httpx.MockTransport(openai_handler)).stream_chat(
            oa_prov, "gpt-6.2-sol", [{"role": "user", "content": "hi"}]
        )
    )
    assert oa_res.thinking == "Plan first"
    assert len(oa_res.tool_calls) == 2
    assert oa_res.tool_calls[0].parsed_args() == {"path": "."}
    assert oa_res.tool_calls[1].name == "python_exec"
    assert oa_res.input_tokens == 40 and oa_res.output_tokens == 20

    an_prov = ProviderConfig(id="anthropic", name="Claude", kind="anthropic", base_url="https://mock", api_key="k")
    an_res = asyncio.run(
        LLMClient(transport=httpx.MockTransport(anthropic_handler)).stream_chat(
            an_prov,
            "claude-sonnet-5-5",
            [{"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}],
            tools=[{"type": "function", "function": {"name": "web_search", "description": "s", "parameters": {"type": "object", "properties": {}}}}],
        )
    )
    assert an_res.thinking == "Checking"
    assert an_res.text == "Hello Claude"
    assert len(an_res.tool_calls) == 1 and an_res.tool_calls[0].parsed_args() == {"query": "ai"}
    assert an_res.input_tokens == 33 and an_res.output_tokens == 19


def test_anthropic_models_list_and_deepseek_passthrough(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        assert request.url.path == "/v1/models"
        assert request.headers.get("x-api-key") == "ant-key"
        return httpx.Response(
            200,
            json={
                "data": [
                    {"id": "claude-haiku-5-5", "created_at": 100},
                    {"id": "claude-opus-5-5", "created_at": 200},
                    {"id": "claude-sonnet-5-5", "created_at": 300},
                ]
            },
        )

    an_prov = ProviderConfig(id="anthropic", name="Anthropic Claude", kind="anthropic", base_url="https://mock", api_key="ant-key")
    res = asyncio.run(LLMClient(transport=httpx.MockTransport(handler)).test_provider(an_prov))
    assert res["ok"] is True
    assert res["models"] == ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"]

    store = Store(tmp_path / "ds_db", force_file_vault=True)
    cfg_mgr = ConfigManager(store, ROOT)
    cfg_mgr.upsert_provider(
        {
            "id": "deepseek",
            "name": "DeepSeek",
            "kind": "openai_compat",
            "baseUrl": "https://api.deepseek.com/v1",
            "apiKey": "sk-test",
            "defaultModel": "deepseek-flash",
            "models": ["deepseek-flash", "deepseek-v4-pro"],
        },
        activate=True,
    )
    _, m_flash = cfg_mgr.resolve_llm(provider_id="deepseek", model="deepseek-flash")
    _, m_pro = cfg_mgr.resolve_llm(provider_id="deepseek", model="deepseek-v4-pro")
    assert m_flash == "deepseek-flash"
    assert m_pro == "deepseek-v4-pro"
    store.close()


def test_react_loop_with_parallel_auto_and_approval_flow(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", project_root=ROOT, mode="server", no_auth=True)
    work = tmp_path / "work"
    work.mkdir()
    app.state.config_mgr.update_agent_config({"workdirs": [str(work)]})
    app.state.config_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "m1"},
        activate=True,
    )

    step_counter = {"n": 0}

    def mock_llm(request: httpx.Request) -> httpx.Response:
        step_counter["n"] += 1
        if step_counter["n"] == 1:
            # Step 1: parallel pure python auto tool + medium-risk fs_write requiring approval
            sse = (
                'data: {"choices":[{"delta":{"reasoning_content":"Need compute and write"}}]}\n\n'
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"t1","function":{"name":"python_exec","arguments":"{\\"code\\":\\"print(6*7)\\"}"}},{"index":1,"id":"t2","function":{"name":"fs_write","arguments":"{\\"path\\":\\"out.txt\\",\\"content\\":\\"42\\"}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":25,"completion_tokens":15}}\n\n'
                "data: [DONE]\n\n"
            )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
        # Step 2: verify both tool results came back and finalize
        body = json.loads(request.content.decode("utf-8"))
        tool_msgs = [m for m in body["messages"] if m["role"] == "tool"]
        assert len(tool_msgs) == 2
        sse = (
            'data: {"choices":[{"delta":{"content":"Done! Computed 42 and wrote out.txt."}}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":30,"completion_tokens":10}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_llm))

    async def _run_scenario() -> list[dict[str, Any]]:
        events: list[dict[str, Any]] = []

        async def emit(evt: dict[str, Any]) -> None:
            events.append(evt)
            if "approval" in evt:
                apr_id = evt["approval"]["id"]
                assert app.state.approvals.resolve(apr_id, "approve") is True

        await app.state.runtime.run_chat_react(
            {"messages": [{"role": "user", "text": "Compute 6*7 and save out.txt"}], "agent": True},
            session_id="sess1",
            session_key="",
            emit=emit,
        )
        return events

    events = asyncio.run(_run_scenario())
    assert (work / "out.txt").read_text(encoding="utf-8") == "42"
    assert any("approval" in e for e in events)
    assert any(e.get("done") for e in events)
    assert app.state.store.usage_report("UTC")["lifetime"]["input"] == 55

    # FastAPI route contract checks
    client = TestClient(app)
    assert client.get("/healthz").status_code == 200
    assert client.get("/api/bootstrap").json()["mode"] == "server"
    assert client.get("/api/state").status_code == 200
    assert client.post("/api/agent/command", json={"action": "providers", "providerOp": {"op": "list"}}).status_code == 200
    assert client.post("/api/agent/command", json={"action": "skills", "skillOp": {"op": "list"}}).status_code == 200
    assert client.post("/api/agent/command", json={"action": "mcp", "connection": {"op": "catalog"}}).json()["catalog"]["services"]
    assert client.post("/api/agent/command", json={"action": "ssh", "sshOp": {"op": "list"}}).json() == {"hosts": []}
    app.state.store.close()


def test_ssh_manager_secrets_tofu_tools_and_coexistence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import io
    import paramiko
    from backend.tools.ssh_manager import SSHManager, _TOFUPolicy, classify_ssh_exec_risk

    store = Store(tmp_path / "ssh_db", force_file_vault=True)
    mgr = SSHManager(store)
    skills = SkillManager(tmp_path / "data", ROOT)
    mcp = MCPManager(store, ROOT)

    # CRUD + secret redaction check
    hosts = mgr.upsert_host(
        {
            "id": "prod-1",
            "name": "Prod Box",
            "host": "10.0.0.10",
            "port": 2222,
            "username": "ubuntu",
            "authType": "password",
            "password": "super-secret-password",
            "passphrase": "secret-passphrase",
            "privateKey": "-----BEGIN FAKE KEY-----",
            "defaultDir": "/srv/app",
            "notes": "Main app server",
            "enabled": True,
        }
    )
    assert len(hosts) == 1
    pub = hosts[0]
    assert pub["hasPassword"] is True
    assert pub["hasPrivateKey"] is True
    assert pub["hasPassphrase"] is True
    assert "password" not in pub
    assert "privateKey" not in pub
    assert "passphrase" not in pub
    assert "super-secret-password" not in mgr.prompt_index()
    assert "prod-1" in mgr.prompt_index()

    # Risk classification checks
    assert classify_ssh_exec_risk("ls -la /var/log") == "medium"
    assert classify_ssh_exec_risk("rm -rf /var/log/*") == "high"
    assert classify_ssh_exec_risk("reboot") == "high"
    assert classify_ssh_exec_risk("systemctl stop sshd") == "high"

    # TOFU host key trust and mismatch rejection
    kh_path = mgr.known_hosts_path
    policy = _TOFUPolicy(kh_path)
    key1 = paramiko.RSAKey.generate(2048)
    key2 = paramiko.RSAKey.generate(2048)
    real_client = paramiko.SSHClient()
    policy.missing_host_key(real_client, "[10.0.0.10]:2222", key1)
    assert kh_path.exists()
    loaded = paramiko.HostKeys()
    loaded.load(str(kh_path))
    assert loaded.check("[10.0.0.10]:2222", key1) is True
    assert loaded.check("[10.0.0.10]:2222", key2) is False
    assert mgr.reset_host_key("prod-1") is True

    # Coexistence with built-in tools
    reg = build_tool_registry(
        agent_cfg_allow_shell=True,
        agent_cfg_allow_python=True,
        skills=skills,
        mcp=mcp,
        ssh=mgr,
    )
    names = reg.list_names()
    for expected in ("fs_read", "python_exec", "ssh_list_hosts", "ssh_exec", "ssh_list_dir", "ssh_read_file", "ssh_write_file", "ssh_transfer"):
        assert expected in names

    # Transfer local path traversal blocked
    work = tmp_path / "work"
    work.mkdir()
    outside = tmp_path / "outside.txt"
    outside.write_text("secret", encoding="utf-8")
    cfg_mgr = ConfigManager(store, work)
    agent_cfg = cfg_mgr.get_agent_config()
    agent_cfg.workdirs = [str(work)]
    ctx = ToolContext(
        session_id="s1",
        scope="",
        store=store,
        config_mgr=cfg_mgr,
        agent_cfg=agent_cfg,
        approvals=ApprovalHub(),
    )
    ssh_transfer_tool = reg.get("ssh_transfer")
    assert ssh_transfer_tool is not None
    with pytest.raises(PermissionError):
        ssh_transfer_tool.classify_risk(
            {"host_id": "prod-1", "direction": "upload", "local_path": str(outside), "remote_path": "/tmp/a.txt"},
            ctx,
        )

    # Mock Paramiko SSHClient for exec, read, write, and test_host
    remote_files: dict[str, bytes] = {"/srv/app/app.log": b"line1\nline2\nline3\n"}

    class FakeChannel:
        def recv_exit_status(self) -> int:
            return 0

    class FakeStream(io.BytesIO):
        def __init__(self, data: bytes) -> None:
            super().__init__(data)
            self.channel = FakeChannel()

    class FakeRemoteFile:
        def __init__(self, path: str, mode: str) -> None:
            self.path = path
            self.mode = mode
            self.buf = io.BytesIO(remote_files.get(path, b""))

        def __enter__(self) -> "FakeRemoteFile":
            return self

        def __exit__(self, *_: Any) -> None:
            if "w" in self.mode:
                remote_files[self.path] = self.buf.getvalue()

        def read(self, n: int = -1) -> bytes:
            return self.buf.read(n)

        def write(self, data: bytes) -> None:
            self.buf.write(data)

    class FakeSFTP:
        def open(self, path: str, mode: str = "r") -> FakeRemoteFile:
            return FakeRemoteFile(path, mode)

        def listdir_attr(self, path: str) -> list[Any]:
            return []

        def close(self) -> None:
            pass

    class FakeSSHClient:
        def __init__(self) -> None:
            self.last_cmd = ""

        def exec_command(self, cmd: str, timeout: float = 10.0) -> tuple[Any, FakeStream, FakeStream]:
            self.last_cmd = cmd
            return None, FakeStream(b"Linux 6.8 x86_64\nprod-1\n"), FakeStream(b"")

        def open_sftp(self) -> FakeSFTP:
            return FakeSFTP()

        def close(self) -> None:
            pass

    fake_client = FakeSSHClient()
    monkeypatch.setattr(mgr, "_connect_sync", lambda h, timeout=15.0: (fake_client, "SHA256:fakefp"))

    test_res = asyncio.run(mgr.test_host({"id": "prod-1"}))
    assert test_res["ok"] is True
    assert "Linux" in test_res["system"]

    exec_res = json.loads(asyncio.run(reg.get("ssh_exec").handler({"host_id": "prod-1", "command": "uptime"}, ctx)))  # type: ignore[union-attr]
    assert exec_res["exitCode"] == 0
    assert "cd /srv/app && uptime" == fake_client.last_cmd

    read_res = json.loads(asyncio.run(reg.get("ssh_read_file").handler({"host_id": "prod-1", "path": "/srv/app/app.log", "start_line": 2, "end_line": 2}, ctx)))  # type: ignore[union-attr]
    assert "2: line2" in read_res["content"]

    write_res = json.loads(asyncio.run(reg.get("ssh_write_file").handler({"host_id": "prod-1", "path": "/srv/app/new.txt", "content": "hello ssh"}, ctx)))  # type: ignore[union-attr]
    assert write_res["ok"] is True
    assert remote_files["/srv/app/new.txt"] == b"hello ssh"

    # Toggle off hides host from tool registry
    mgr.toggle_host("prod-1", False)
    assert "prod-1" not in mgr.prompt_index()
    assert len(mgr.remove_host("prod-1")) == 0
    store.close()


def test_routine_scheduler_fires_once_and_updates_state(tmp_path: Path) -> None:
    from backend.jobs import JobManager
    from backend.store import now_ms

    app = create_app(data_dir=tmp_path / "data", project_root=ROOT, mode="server", no_auth=True)

    def mock_llm(request: httpx.Request) -> httpx.Response:
        sse = (
            'data: {"choices":[{"delta":{"content":"Routine brief ok"}}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    app.state.config_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "m1"},
        activate=True,
    )
    app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_llm))
    jm = JobManager(app.state.store, app.state.runtime, poll_seconds=0.1)

    due_routine = jm.save_routine(
        {
            "id": "r_once_1",
            "title": "Test Once",
            "cadence": "once",
            "enabled": True,
            "next": now_ms() - 1000,
            "work": {"goal": "Generate brief", "mode": "custom", "scope": ""},
        }
    )
    assert due_routine["enabled"] is True

    async def _run_sched() -> None:
        jm.start_scheduler()
        try:
            for _ in range(30):
                await asyncio.sleep(0.1)
                saved = app.state.store.local_get_json("routine/r_once_1")
                jobs = app.state.store.list_jobs()
                if saved and not saved["enabled"] and any(j["status"] == "done" for j in jobs):
                    break
        finally:
            await jm.stop_scheduler()

    asyncio.run(_run_sched())
    saved_after = app.state.store.local_get_json("routine/r_once_1")
    assert saved_after["enabled"] is False
    assert saved_after["last"] > 0
    jobs_after = app.state.store.list_jobs()
    assert any(j["status"] == "done" and "Routine brief ok" in j["result"] for j in jobs_after)
    app.state.store.close()


def test_local_rag_pdf_docx_code_hybrid_search(tmp_path: Path) -> None:
    import fitz
    from docx import Document
    from backend.tools.rag import RAGManager

    kb = tmp_path / "kb"
    kb.mkdir()

    # Create a 2-page PDF with English + Chinese markers on distinct pages
    pdf_path = kb / "manual.pdf"
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_text((72, 72), "Overview page alpha introduction")
    p2 = doc.new_page()
    p2.insert_text((72, 72), "PID controller Ziegler-Nichols tuning gain Kp=2.5")
    doc.save(str(pdf_path))
    doc.close()

    # Create DOCX file
    docx_path = kb / "notes.docx"
    d = Document()
    d.add_paragraph("First paragraph general summary.")
    d.add_paragraph("OmniCore architecture uses SQLite FTS5 hybrid ranking.")
    d.save(str(docx_path))

    # Create code file with exact line numbers
    py_path = kb / "controller.py"
    py_path.write_text(
        "# header\n"
        "def noop():\n"
        "    return 0\n"
        "\n"
        "def compute_kalman_gain(p_err, r_cov):\n"
        "    return p_err / (p_err + r_cov)\n",
        encoding="utf-8",
    )

    store = Store(tmp_path / "db", force_file_vault=True)
    cfg_mgr = ConfigManager(store, kb)
    rag = RAGManager(store, cfg_mgr)
    rag.update_config({"roots": [str(kb)], "embedMode": "local_hash"})

    res1 = asyncio.run(rag.index_directory())
    assert res1["indexedFiles"] == 3
    assert res1["totalChunks"] >= 3

    # Incremental second run skips all unchanged files
    res2 = asyncio.run(rag.index_directory())
    assert res2["indexedFiles"] == 0
    assert res2["skippedFiles"] == 3

    pdf_hits = asyncio.run(rag.search("Ziegler-Nichols Kp=2.5", top_k=3))
    assert any(h["docType"] == "pdf" and h["page"] == 2 and "#p.2" in h["citation"] for h in pdf_hits)

    code_hits = asyncio.run(rag.search("compute_kalman_gain", top_k=3))
    assert any(Path(h["file"]).name == "controller.py" and h["startLine"] >= 1 for h in code_hits)

    docx_hits = asyncio.run(rag.search("SQLite FTS5 hybrid", top_k=3))
    assert any(h["docType"] == "docx" for h in docx_hits)

    rag.close()
    store.close()


def test_playwright_local_browser_open_click_screenshot_download(tmp_path: Path) -> None:
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer
    from backend.tools.browser_tool import BrowserManager

    html = (
        "<!doctype html><html><head><title>OmniTestPage</title></head><body>"
        "<h1 id='hdr'>Initial</h1>"
        "<button id='btn' onclick=\"document.getElementById('hdr').innerText='ClickedOK'\">PressMe</button>"
        "<a id='dl' href='/file.txt' download='sample.txt'>DownloadFile</a>"
        "</body></html>"
    ).encode("utf-8")

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/file.txt":
                body = b"downloaded-content-42"
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.send_header("Content-Disposition", 'attachment; filename="sample.txt"')
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html)))
                self.end_headers()
                self.wfile.write(html)

        def log_message(self, *_: Any) -> None:
            pass

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    store = Store(tmp_path / "db", force_file_vault=True)
    cfg_mgr = ConfigManager(store, ROOT)
    bm = BrowserManager(store, cfg_mgr)

    async def _run_browser() -> None:
        try:
            snap = await bm.open_url(f"http://127.0.0.1:{port}/", headless=True)
            assert snap["title"] == "OmniTestPage"
            assert "Initial" in snap["content"]
            assert any(e["selector"] == "#btn" for e in snap["elements"])

            snap2 = await bm.act("click", selector="#btn")
            assert "ClickedOK" in snap2["content"]

            shot = await bm.screenshot("verify.png")
            assert Path(shot["path"]).exists() and shot["bytes"] > 100

            dl = await bm.download("#dl")
            dl_path = Path(dl["path"])
            assert dl_path.exists()
            assert dl_path.read_text(encoding="utf-8") == "downloaded-content-42"
        finally:
            await bm.close()

    try:
        asyncio.run(_run_browser())
    finally:
        srv.shutdown()
        store.close()


def test_projects_threads_isolation_and_cross_thread_tools(tmp_path: Path) -> None:
    from backend.approval import ApprovalHub
    from backend.discussion import DiscussionManager
    from backend.tools.registry import ToolContext, ToolRegistry
    from backend.tools.workspace_tools import build_workspace_tools

    store = Store(tmp_path / "data", force_file_vault=True)
    cfg_mgr = ConfigManager(store, ROOT)
    pid = "project_" + "12" * 12
    a1 = "a_" + "ab" * 12
    a2 = "a_" + "cd" * 12
    g_proj = "group_" + "55" * 12
    g_coll = "group_" + "66" * 12

    store.commit(
        [
            {"scope": "shared", "id": pid, "kind": "project", "data": {"name": "Research", "description": "Lab work"}, "expected": ""},
            {"scope": a1, "id": f"profile_{a1}", "kind": "profile", "data": {"name": "Atlas", "role": "Lead", "avatar": "fox", "projectId": pid}, "expected": ""},
            {"scope": a2, "id": f"profile_{a2}", "kind": "profile", "data": {"name": "Nova", "role": "Analyst", "avatar": "cat", "projectId": pid}, "expected": ""},
            {"scope": a1, "id": "turn_main1", "kind": "turn", "data": {"messages": [{"id": "m1", "role": "user", "text": "Main secret note", "at": 10}]}, "expected": ""},
            {"scope": g_proj, "id": g_proj, "kind": "group", "data": {"name": "Lab Sync", "members": [a1, a2], "guide": "", "depth": 1, "kind": "project", "projectId": pid}, "expected": ""},
            {"scope": g_coll, "id": g_coll, "kind": "group", "data": {"name": "All Sync", "members": ["", a1], "guide": "", "depth": 1, "kind": "collective"}, "expected": ""},
        ]
    )

    events: list[dict[str, Any]] = []

    async def emit(evt: dict[str, Any]) -> None:
        events.append(evt)

    reg = ToolRegistry()
    for tool in build_workspace_tools():
        reg.register(tool)

    ctx_a1 = ToolContext(
        session_id="s1",
        scope=a1,
        store=store,
        config_mgr=cfg_mgr,
        agent_cfg=cfg_mgr.get_agent_config(),
        approvals=ApprovalHub(),
        emit=emit,
    )

    create_res = json.loads(
        asyncio.run(
            reg.get("thread_create").handler(  # type: ignore[union-attr]
                {
                    "title": "Benchmark Run",
                    "summary": "Separate perf thread",
                    "reason": "Independent benchmark task",
                    "opening_message": "Initialized benchmark thread.",
                },
                ctx_a1,
            )
        )
    )
    assert create_res["ok"] is True
    assert create_res["ownerName"] == "Atlas"
    tid = create_res["threadId"]
    created_evt = next((e["threadCreated"] for e in events if "threadCreated" in e and e["threadCreated"]["id"] == tid), None)
    assert created_evt is not None
    assert created_evt["scope"] == a1
    assert created_evt["ownerName"] == "Atlas"
    rec_list = created_evt["records"]
    thread_rec = next(r for r in rec_list if r["kind"] == "thread" and r["id"] == tid)
    assert thread_rec["scope"] == a1
    assert thread_rec["data"]["origin"] == "assistant"
    assert thread_rec["data"]["createdBy"] == a1
    turn_rec = next(r for r in rec_list if r["kind"] == "turn")
    assert turn_rec["scope"] == a1
    assert turn_rec["data"]["threadId"] == tid
    assert len(turn_rec["data"]["messages"]) == 1
    assert turn_rec["data"]["messages"][0]["role"] == "assistant"
    assert turn_rec["data"]["messages"][0]["opening"] is True

    # List returns summaries without leaking raw message body from main thread.
    listed_raw = asyncio.run(reg.get("thread_list").handler({}, ctx_a1))  # type: ignore[union-attr]
    listed = json.loads(listed_raw)
    assert listed["count"] == 2
    assert any(t["id"] == tid and t["origin"] == "assistant" for t in listed["threads"])

    # Own thread read is auto; cross-assistant thread read requires medium approval.
    read_tool = reg.get("thread_read")
    assert read_tool is not None
    assert read_tool.classify_risk({"thread_id": tid}, ctx_a1).level == "auto"
    assert read_tool.classify_risk({"thread_id": "", "scope_id": a2}, ctx_a1).level == "medium"

    own_read = json.loads(asyncio.run(read_tool.handler({"thread_id": tid}, ctx_a1)))
    assert own_read["title"] == "Benchmark Run"
    assert len(own_read["messages"]) == 1
    assert own_read["messages"][0]["role"] == "assistant"
    assert "Initialized benchmark thread." in own_read["messages"][0]["text"]
    assert not any("Main secret note" in m["text"] for m in own_read["messages"])

    # Verify project vs collective discussion prompts and completion with a mock LLM transport.
    from backend.agent import AgentRuntime
    from backend.tools.mcp_manager import MCPManager
    from backend.tools.skills import SkillManager

    captured_prompts: list[str] = []

    def mock_discuss(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_prompts.append(body["messages"][-1]["content"])
        sse = (
            'data: {"choices":[{"delta":{"content":"Mock reply ok"}}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    cfg_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "m1"},
        activate=True,
    )
    runtime = AgentRuntime(
        store=store,
        config_mgr=cfg_mgr,
        llm=LLMClient(transport=httpx.MockTransport(mock_discuss)),
        approvals=ApprovalHub(),
        skills=SkillManager(tmp_path / "data", ROOT),
        mcp=MCPManager(store, ROOT),
    )
    dm = DiscussionManager(store, runtime)

    async def _run_discussions() -> None:
        r1 = await dm.handle("start", {"group": g_proj, "topic": "Sprint goal"})
        r2 = await dm.handle("start", {"group": g_coll, "topic": "Quarterly sync"})
        for _ in range(30):
            rec1 = store.get_record(r1["id"])
            rec2 = store.get_record(r2["id"])
            if rec1 and rec2 and rec1["data"]["status"] == "done" and rec2["data"]["status"] == "done":
                break
            await asyncio.sleep(0.05)
        assert rec1 and rec1["data"]["status"] == "done"
        assert rec2 and rec2["data"]["status"] == "done"

    asyncio.run(_run_discussions())
    assert any("项目内群聊 · 项目：Research" in p for p in captured_prompts)
    assert any("集体群聊 · 跨项目协同" in p for p in captured_prompts)
    store.close()


def test_mail_api_contract_and_preview_send_flow(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import imaplib
    import smtplib

    raw_msg = (
        "From: Alice <alice@example.com>\r\n"
        "Subject: Lab Update\r\n"
        "Date: Mon, 21 Dec 2026 09:30:00 +0800\r\n"
        "Content-Type: text/plain; charset=utf-8\r\n"
        "\r\n"
        "Experiment metrics passed threshold.\r\n"
    ).encode("utf-8")

    class FakeIMAP:
        def __init__(self, host: str, port: int, timeout: int = 12) -> None:
            self.host = host
            self.port = port

        def __enter__(self) -> "FakeIMAP":
            return self

        def __exit__(self, *_: Any) -> None:
            pass

        def login(self, user: str, code: str) -> tuple[str, list[bytes]]:
            assert user == "demo@qq.com" and code == "auth-code"
            return "OK", [b"logged in"]

        def select(self, mailbox: str, readonly: bool = True) -> tuple[str, list[bytes]]:
            assert mailbox == "INBOX" and readonly is True
            return "OK", [b"1"]

        def response(self, code: str) -> tuple[str, list[bytes]]:
            if code == "UIDVALIDITY":
                return "UIDVALIDITY", [b"42"]
            return code, []

        def uid(self, command: str, *args: Any) -> tuple[str, list[Any]]:
            if command == "search":
                return "OK", [b"101"]
            if command == "fetch":
                return "OK", [(b"1 (UID 101 FLAGS (\\Seen) BODY[] {120})", raw_msg), b")"]
            return "OK", []

        def logout(self) -> tuple[str, list[bytes]]:
            return "BYE", []

    sent_messages: list[Any] = []

    class FakeSMTP:
        def __init__(self, host: str, port: int, timeout: int = 15) -> None:
            assert host == "smtp.qq.com" and port == 465

        def __enter__(self) -> "FakeSMTP":
            return self

        def __exit__(self, *_: Any) -> None:
            pass

        def login(self, user: str, code: str) -> None:
            assert user == "demo@qq.com" and code == "auth-code"

        def send_message(self, msg: Any) -> None:
            sent_messages.append(msg)

    monkeypatch.setattr(imaplib, "IMAP4_SSL", FakeIMAP)
    monkeypatch.setattr(smtplib, "SMTP_SSL", FakeSMTP)

    app = create_app(data_dir=tmp_path / "mail_data", project_root=ROOT, mode="server", no_auth=True)
    client = TestClient(app)

    r_init = client.post("/api/mail", json={"action": "accounts"})
    assert r_init.status_code == 200
    assert r_init.json() == []

    r_conn = client.post(
        "/api/mail",
        json={"action": "connect", "address": "demo@qq.com", "code": "auth-code", "canSend": True},
    )
    assert r_conn.status_code == 200
    accs = r_conn.json()
    assert isinstance(accs, list) and len(accs) == 1
    assert accs[0]["address"] == "demo@qq.com"
    assert accs[0]["provider"] == "QQ 邮箱"
    assert accs[0]["canSend"] is True
    aid = accs[0]["id"]

    board = client.post("/api/agent/command", json={"action": "board"}).json()
    assert board["accounts"] == accs

    r_list = client.post("/api/mail", json={"action": "inbox", "account": aid, "query": {"limit": 10}})
    assert r_list.status_code == 200
    letters = r_list.json()
    assert isinstance(letters, list) and len(letters) == 1
    assert letters[0]["account"] == aid
    assert letters[0]["uid"] == 101
    assert letters[0]["validity"] == 42
    assert letters[0]["name"] == "Alice"
    assert letters[0]["from"] == "alice@example.com"
    assert letters[0]["subject"] == "Lab Update"
    assert letters[0]["seen"] is True
    assert isinstance(letters[0]["at"], int) and letters[0]["at"] > 0

    r_read = client.post(
        "/api/mail",
        json={"action": "inbox", "account": aid, "query": {"uid": 101, "validity": 42}},
    )
    assert r_read.status_code == 200
    full = r_read.json()
    assert len(full) == 1 and "Experiment metrics passed threshold." in full[0]["text"]

    draft = {"account": aid, "to": "bob@example.com", "subject": "Re: Lab Update", "body": "Received, thanks."}
    r_prev = client.post("/api/mail", json={"action": "preview", "draft": draft})
    assert r_prev.status_code == 200
    review = r_prev.json()
    assert review["from"] == "demo@qq.com"
    assert review["draft"] == draft
    assert review["ticket"] and review["expires"] > 0

    r_send = client.post("/api/mail", json={"action": "send", "ticket": review["ticket"]})
    assert r_send.status_code == 200
    assert r_send.json() == {"sent": True}
    assert len(sent_messages) == 1

    r_reuse = client.post("/api/mail", json={"action": "send", "ticket": review["ticket"]})
    assert r_reuse.status_code == 400

    r_disc = client.post("/api/mail", json={"action": "disconnect", "account": aid})
    assert r_disc.status_code == 200
    assert r_disc.json() == []
    app.state.store.close()


def test_react_context_usage_events_report_latest_step_window(tmp_path: Path) -> None:
    from backend.agent import AgentRuntime
    from backend.approval import ApprovalHub
    from backend.config import model_context_window
    from backend.tools.mcp_manager import MCPManager
    from backend.tools.skills import SkillManager

    assert model_context_window("gemini-4-neon") == 1_000_000
    assert model_context_window("gpt-6.3-astra") == 1_000_000
    assert model_context_window("claude-sonnet-5-5") == 1_000_000
    assert model_context_window("claude-3-7-sonnet") == 200_000
    assert model_context_window("deepseek-flash") == 1_000_000
    assert model_context_window("deepseek-chat") == 128_000
    assert model_context_window("qwen3:14b", "ollama") == 32_768

    store = Store(tmp_path / "ctx_db", force_file_vault=True)
    cfg_mgr = ConfigManager(store, ROOT)
    cfg_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "claude-sonnet-5-5"},
        activate=True,
    )
    step = {"n": 0}

    def mock_two_step(request: httpx.Request) -> httpx.Response:
        step["n"] += 1
        if step["n"] == 1:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"thread_list","arguments":"{}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":1000,"completion_tokens":50}}\n\n'
                "data: [DONE]\n\n"
            )
        else:
            sse = (
                'data: {"choices":[{"delta":{"content":"All done."}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1300,"completion_tokens":80}}\n\n'
                "data: [DONE]\n\n"
            )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    runtime = AgentRuntime(
        store=store,
        config_mgr=cfg_mgr,
        llm=LLMClient(transport=httpx.MockTransport(mock_two_step)),
        approvals=ApprovalHub(),
        skills=SkillManager(tmp_path / "data", ROOT),
        mcp=MCPManager(store, ROOT),
    )

    events: list[dict[str, Any]] = []

    async def emit(evt: dict[str, Any]) -> None:
        events.append(evt)

    asyncio.run(
        runtime.run_chat_react(
            {"messages": [{"role": "user", "text": "List my threads"}], "agent": True},
            session_id="ctx_s1",
            session_key="",
            emit=emit,
        )
    )
    step_usages = [e["usage"] for e in events if "usage" in e and not e.get("done")]
    done_ev = next(e for e in events if e.get("done"))
    assert len(step_usages) == 2
    assert step_usages[0]["contextTokens"] == 1050
    assert step_usages[1]["contextTokens"] == 1380
    assert done_ev["usage"]["contextTokens"] == 1380
    assert done_ev["usage"]["inputTokens"] == 2300
    assert done_ev["usage"]["contextLimit"] == 1_000_000
    assert done_ev["usage"]["estimated"] is False
    store.close()


def test_browser_panel_commands_and_live_stream(tmp_path: Path) -> None:
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer
    from urllib.parse import parse_qs, urlparse

    filler = "".join(f"<p>Paragraph {i}: control loop stability notes.</p>" for i in range(45))
    index_html = (
        "<!doctype html><html><head><title>PanelHome</title></head><body>"
        "<h1>Welcome Home</h1>"
        "<form action='/search' method='get'><input type='search' name='q' placeholder='Search'></form>"
        "<a href='/page2'>Go Page Two</a> "
        "<a href='https://example.org/ext'>External Site</a>"
        f"{filler}"
        "<p id='marker'>FIND_ME_TOKEN</p>"
        "</body></html>"
    ).encode("utf-8")
    page2_html = (
        "<!doctype html><html><head><title>PanelTwo</title></head><body>"
        "<h1>Second Page</h1><a href='/'>Back Home</a></body></html>"
    ).encode("utf-8")

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path == "/page2":
                body = page2_html
            elif parsed.path == "/search":
                q = (parse_qs(parsed.query).get("q") or [""])[0]
                body = f"<!doctype html><html><head><title>Search:{q}</title></head><body><h1>Result {q}</h1></body></html>".encode("utf-8")
            else:
                body = index_html
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_: Any) -> None:
            pass

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    app = create_app(data_dir=tmp_path / "browser_panel_data", project_root=ROOT, mode="server", no_auth=True)
    try:
      with TestClient(app) as client:
        r_status = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "status", "tab": 0}})
        assert r_status.status_code == 200
        st = r_status.json()
        assert st["available"] is True and st["tabs"] == [] and st["view"] is None

        r_open = client.post(
            "/api/agent/command",
            json={"action": "browser", "scope": "", "browser": {"op": "open", "tab": 0, "url": f"http://127.0.0.1:{port}/"}},
        )
        assert r_open.status_code == 200
        view = r_open.json()
        assert view["title"] == "PanelHome"
        assert view["image"].startswith("/9j/")
        assert view["back"] is False and view["forward"] is False
        assert view["search"]["name"] == "q"
        assert any(l["text"] == "Go Page Two" for l in view["links"])
        assert any("example.org" in e.get("url", "") for e in view["external"])

        down_view = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "down", "tab": 0}}).json()
        assert down_view["progress"] >= view["progress"]
        up_view = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "up", "tab": 0}}).json()
        assert up_view["progress"] <= down_view["progress"]

        find_view = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "find", "tab": 0, "query": "FIND_ME_TOKEN"}}).json()
        assert find_view["image"].startswith("/9j/")

        page2_link = next(l for l in view["links"] if l["text"] == "Go Page Two")
        client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "up", "tab": 0}})
        client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "up", "tab": 0}})
        client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "up", "tab": 0}})
        r_click = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "click", "tab": 0, "index": page2_link["id"]}})
        assert r_click.status_code == 200
        p2 = r_click.json()
        assert p2["title"] == "PanelTwo" and p2["back"] is True

        r_back = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "back", "tab": 0}}).json()
        assert r_back["title"] == "PanelHome" and r_back["forward"] is True
        r_fwd = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "forward", "tab": 0}}).json()
        assert r_fwd["title"] == "PanelTwo"
        r_ref = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "refresh", "tab": 0}}).json()
        assert r_ref["title"] == "PanelTwo"

        client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "back", "tab": 0}})
        r_search = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "search", "tab": 0, "query": "pid"}}).json()
        assert r_search["title"] == "Search:pid"

        with client.stream("POST", "/api/agent/command", json={"action": "browser-live", "scope": "", "panel": 0}) as stream_resp:
            assert stream_resp.status_code == 200
            assert "application/x-ndjson" in stream_resp.headers["content-type"]
            first_line = next(line for line in stream_resp.iter_lines() if line.strip())
            frame = json.loads(first_line)
            assert frame["image"].startswith("/9j/")

        client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "close", "tab": 0}})
        after = client.post("/api/agent/command", json={"action": "browser", "scope": "", "browser": {"op": "status", "tab": 0}}).json()
        assert after["tabs"] == []
    finally:
        srv.shutdown()
        app.state.store.close()


def test_langgraph_sqlite_checkpoint_persistence_and_interrupt_resume(tmp_path: Path) -> None:
    data_dir = tmp_path / "lg_data"
    work = tmp_path / "lg_work"
    work.mkdir()
    app = create_app(data_dir=data_dir, project_root=ROOT, mode="server", no_auth=True)
    app.state.config_mgr.update_agent_config({"workdirs": [str(work)]})
    app.state.config_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "m1"},
        activate=True,
    )

    step = {"n": 0}

    def mock_llm(request: httpx.Request) -> httpx.Response:
        step["n"] += 1
        if step["n"] == 1:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"auto1","function":{"name":"python_exec","arguments":"{\\"code\\":\\"print(11*11)\\"}"}},{"index":1,"id":"med1","function":{"name":"fs_write","arguments":"{\\"path\\":\\"lg_out.txt\\",\\"content\\":\\"saved\\"}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":20,"completion_tokens":12}}\n\n'
                "data: [DONE]\n\n"
            )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
        body = json.loads(request.content.decode("utf-8"))
        tool_msgs = [m for m in body["messages"] if m["role"] == "tool"]
        assert len(tool_msgs) == 2
        sse = (
            'data: {"choices":[{"delta":{"content":"LangGraph resumed cleanly."}}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":35,"completion_tokens":8}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_llm))
    auto_exec_ids: list[str] = []
    auto_outputs: list[str] = []
    approvals_seen: list[str] = []

    async def _run() -> list[dict[str, Any]]:
        events: list[dict[str, Any]] = []

        async def emit(evt: dict[str, Any]) -> None:
            events.append(evt)
            if "tool_result" in evt and evt["tool_result"].get("id") == "auto1":
                auto_exec_ids.append(evt["tool_result"]["id"])
                auto_outputs.append(str(evt["tool_result"].get("output") or ""))
            if "approval" in evt:
                approvals_seen.append(evt["approval"]["tool"])
                assert app.state.approvals.resolve(evt["approval"]["id"], "approve") is True

        await app.state.runtime.run_chat_react(
            {"messages": [{"role": "user", "text": "Compute 11*11 and write lg_out.txt"}], "agent": True},
            session_id="lg_cp_sess",
            session_key="",
            emit=emit,
        )
        return events

    events = asyncio.run(_run())
    assert auto_exec_ids == ["auto1"]
    assert "121" in auto_outputs[0]
    assert approvals_seen == ["fs_write"]
    assert (work / "lg_out.txt").read_text(encoding="utf-8") == "saved"
    assert app.state.runtime.checkpoint_db_path.exists()
    assert any(e.get("done") for e in events)

    history = asyncio.run(app.state.runtime.get_checkpoint_history("lg_cp_sess", limit=20))
    assert len(history) >= 4
    assert all("checkpointId" in item for item in history)

    with TestClient(app) as client:
        hz = client.get("/healthz").json()
        assert hz["framework"] == "langgraph"
        cp_resp = client.post("/api/agent/command", json={"action": "checkpoints", "threadId": "lg_cp_sess", "limit": 10})
        assert cp_resp.status_code == 200
        cp_data = cp_resp.json()
        assert cp_data["framework"] == "langgraph"
        assert cp_data["threadId"] == "lg_cp_sess"
        assert len(cp_data["checkpoints"]) >= 4
    app.state.store.close()


def test_langgraph_interrupt_reject_and_session_allow(tmp_path: Path) -> None:
    work = tmp_path / "lg_perm_work"
    work.mkdir()
    app = create_app(data_dir=tmp_path / "lg_perm_data", project_root=ROOT, mode="server", no_auth=True)
    app.state.config_mgr.update_agent_config({"workdirs": [str(work)]})
    app.state.config_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "m1"},
        activate=True,
    )

    # Case 1: Reject medium tool -> file not created, DENIED ToolMessage reaches model.
    step1 = {"n": 0}
    denied_seen = {"ok": False}

    def mock_reject(request: httpx.Request) -> httpx.Response:
        step1["n"] += 1
        if step1["n"] == 1:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"rej1","function":{"name":"fs_write","arguments":"{\\"path\\":\\"blocked.txt\\",\\"content\\":\\"no\\"}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n'
                "data: [DONE]\n\n"
            )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
        body = json.loads(request.content.decode("utf-8"))
        tool_msgs = [m for m in body["messages"] if m["role"] == "tool"]
        if any("DENIED:" in str(m.get("content")) for m in tool_msgs):
            denied_seen["ok"] = True
        sse = (
            'data: {"choices":[{"delta":{"content":"Acknowledged denial."}}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":15,"completion_tokens":5}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_reject))

    async def _run_reject() -> None:
        async def emit(evt: dict[str, Any]) -> None:
            if "approval" in evt:
                assert app.state.approvals.resolve(evt["approval"]["id"], "reject", "not allowed") is True

        await app.state.runtime.run_chat_react(
            {"messages": [{"role": "user", "text": "Write blocked.txt"}], "agent": True},
            session_id="sess_reject",
            session_key="",
            emit=emit,
        )

    asyncio.run(_run_reject())
    assert denied_seen["ok"] is True
    assert not (work / "blocked.txt").exists()

    # Case 2: approve_session skips interrupting second medium call, but high-risk still interrupts.
    step2 = {"n": 0}
    approvals_asked: list[tuple[str, str]] = []

    def mock_session_allow(request: httpx.Request) -> httpx.Response:
        step2["n"] += 1
        if step2["n"] == 1:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"w1","function":{"name":"fs_write","arguments":"{\\"path\\":\\"a.txt\\",\\"content\\":\\"1\\"}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n'
                "data: [DONE]\n\n"
            )
        elif step2["n"] == 2:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"w2","function":{"name":"fs_write","arguments":"{\\"path\\":\\"b.txt\\",\\"content\\":\\"2\\"}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":12,"completion_tokens":5}}\n\n'
                "data: [DONE]\n\n"
            )
        elif step2["n"] == 3:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"h1","function":{"name":"shell_exec","arguments":"{\\"command\\":\\"rm -rf /tmp/nonexistent-check\\"}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":14,"completion_tokens":5}}\n\n'
                "data: [DONE]\n\n"
            )
        else:
            sse = (
                'data: {"choices":[{"delta":{"content":"All steps done."}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":16,"completion_tokens":5}}\n\n'
                "data: [DONE]\n\n"
            )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_session_allow))

    async def _run_allow() -> None:
        async def emit(evt: dict[str, Any]) -> None:
            if "approval" in evt:
                apr = evt["approval"]
                approvals_asked.append((apr["tool"], apr["risk"]))
                if apr["risk"] == "medium":
                    assert app.state.approvals.resolve(apr["id"], "approve_session") is True
                else:
                    assert app.state.approvals.resolve(apr["id"], "reject", "no destructive shell") is True

        await app.state.runtime.run_chat_react(
            {"messages": [{"role": "user", "text": "Write a, b, then rm"}], "agent": True},
            session_id="sess_allow",
            session_key="",
            emit=emit,
        )

    asyncio.run(_run_allow())
    assert approvals_asked == [("fs_write", "medium"), ("shell_exec", "high")]
    assert (work / "a.txt").read_text(encoding="utf-8") == "1"
    assert (work / "b.txt").read_text(encoding="utf-8") == "2"
    app.state.store.close()


def test_langgraph_discussion_multi_round_depth_and_checkpoint(tmp_path: Path) -> None:
    from backend.agent import AgentRuntime
    from backend.discussion import DiscussionManager

    store = Store(tmp_path / "disc_data", force_file_vault=True)
    cfg_mgr = ConfigManager(store, ROOT)
    cfg_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "m1"},
        activate=True,
    )

    pid = "project_" + "34" * 12
    a1 = "a_" + "11" * 12
    a2 = "a_" + "22" * 12
    g_proj = "group_" + "77" * 12
    store.commit(
        [
            {"scope": "shared", "id": pid, "kind": "project", "data": {"name": "CoreLab", "description": "LangGraph"}, "expected": ""},
            {"scope": a1, "id": f"profile_{a1}", "kind": "profile", "data": {"name": "Atlas", "role": "Architect", "avatar": "fox", "projectId": pid}, "expected": ""},
            {"scope": a2, "id": f"profile_{a2}", "kind": "profile", "data": {"name": "Nova", "role": "Reviewer", "avatar": "cat", "projectId": pid}, "expected": ""},
            {"scope": g_proj, "id": g_proj, "kind": "group", "data": {"name": "Deep Sync", "members": [a1, a2], "guide": "", "depth": 2, "kind": "project", "projectId": pid}, "expected": ""},
        ]
    )

    call_idx = {"n": 0}

    def mock_discuss(request: httpx.Request) -> httpx.Response:
        call_idx["n"] += 1
        sse = (
            f'data: {{"choices":[{{"delta":{{"content":"Turn {call_idx["n"]} reply"}}}}]}}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":6,"completion_tokens":4}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    runtime = AgentRuntime(
        store=store,
        config_mgr=cfg_mgr,
        llm=LLMClient(transport=httpx.MockTransport(mock_discuss)),
        approvals=ApprovalHub(),
        skills=SkillManager(tmp_path / "disc_skills", ROOT),
        mcp=MCPManager(store, ROOT),
    )
    dm = DiscussionManager(store, runtime)

    async def _run() -> dict[str, Any]:
        saved = await dm.handle("start", {"group": g_proj, "topic": "Architecture migration"})
        rid = saved["id"]
        rec: dict[str, Any] | None = None
        for _ in range(40):
            rec = store.get_record(rid)
            if rec and rec["data"]["status"] in ("done", "failed"):
                break
            await asyncio.sleep(0.05)
        assert rec and rec["data"]["status"] == "done"
        posts = rec["data"]["posts"]
        assert len(posts) == 5
        assert [p["phase"] for p in posts] == ["opinion", "opinion", "opinion", "opinion", "summary"]
        assert [p["member"] for p in posts] == [a1, a2, a1, a2, a1]
        cp_hist = await runtime.get_checkpoint_history(f"discussion:{rid}", limit=20)
        assert len(cp_hist) >= 5
        return rec

    asyncio.run(_run())
    store.close()


def test_chat_endpoint_isolates_langgraph_checkpoints_per_thread(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "iso_data", project_root=ROOT, mode="server", no_auth=True)
    app.state.config_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "m1"},
        activate=True,
    )
    a1 = "a_" + "aa" * 12
    tid = "thread_" + "bb" * 12
    app.state.store.commit(
        [
            {"scope": a1, "id": f"profile_{a1}", "kind": "profile", "data": {"name": "Atlas", "role": "Lead", "avatar": "fox"}, "expected": ""},
            {"scope": a1, "id": tid, "kind": "thread", "data": {"title": "Subtopic", "summary": "", "status": "active", "origin": "assistant", "createdBy": a1, "created": 1, "updated": 1}, "expected": ""},
        ]
    )

    def mock_reply(request: httpx.Request) -> httpx.Response:
        sse = (
            'data: {"choices":[{"delta":{"content":"Isolated reply"}}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":4}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_reply))

    with TestClient(app) as client:
        with client.stream(
            "POST",
            "/api/chat",
            json={"scope": a1, "threadId": "", "messages": [{"role": "user", "text": "Main msg"}], "agent": False},
        ) as r1:
            assert r1.status_code == 200
            lines1 = [json.loads(line) for line in r1.iter_lines() if line.strip()]
            assert any(evt.get("done") for evt in lines1)

        with client.stream(
            "POST",
            "/api/chat",
            json={"scope": a1, "threadId": tid, "messages": [{"role": "user", "text": "Sub msg"}], "agent": False},
        ) as r2:
            assert r2.status_code == 200
            lines2 = [json.loads(line) for line in r2.iter_lines() if line.strip()]
            assert any(evt.get("done") for evt in lines2)

        cp_main = client.post("/api/agent/command", json={"action": "checkpoints", "scope": a1}).json()
        cp_sub = client.post("/api/agent/command", json={"action": "checkpoints", "scope": a1, "chatThreadId": tid}).json()
        assert cp_main["threadId"] == a1
        assert cp_sub["threadId"] == f"{a1}::{tid}"
        assert len(cp_main["checkpoints"]) >= 1
        assert len(cp_sub["checkpoints"]) >= 1
        main_ids = {c["checkpointId"] for c in cp_main["checkpoints"]}
        sub_ids = {c["checkpointId"] for c in cp_sub["checkpoints"]}
        assert main_ids.isdisjoint(sub_ids)
    app.state.store.close()


def test_document_tools_isolate_by_project(tmp_path: Path) -> None:
    from backend.tools.registry import ToolContext, ToolRegistry
    from backend.tools.workspace_tools import SHARED_LIBRARY, build_workspace_tools

    store = Store(tmp_path / "doc_iso_data", force_file_vault=True)
    cfg_mgr = ConfigManager(store, ROOT)
    pid_a = "project_" + "1a" * 12
    pid_b = "project_" + "2b" * 12
    a1 = "a_" + "11" * 12
    a2 = "a_" + "22" * 12
    b1 = "a_" + "33" * 12

    store.commit(
        [
            {"scope": "shared", "id": pid_a, "kind": "project", "data": {"name": "ProjA", "description": ""}, "expected": ""},
            {"scope": "shared", "id": pid_b, "kind": "project", "data": {"name": "ProjB", "description": ""}, "expected": ""},
            {"scope": a1, "id": f"profile_{a1}", "kind": "profile", "data": {"name": "A1", "role": "Lead", "avatar": "fox", "projectId": pid_a}, "expected": ""},
            {"scope": a2, "id": f"profile_{a2}", "kind": "profile", "data": {"name": "A2", "role": "Peer", "avatar": "cat", "projectId": pid_a}, "expected": ""},
            {"scope": b1, "id": f"profile_{b1}", "kind": "profile", "data": {"name": "B1", "role": "Lead", "avatar": "dog", "projectId": pid_b}, "expected": ""},
            {"scope": "shared", "id": "doc_a_proj", "kind": "document", "data": {"name": "A Lib", "text": "alpha lib", "active": True, "projectId": pid_a}, "expected": ""},
            {"scope": a1, "id": "doc_a_own", "kind": "document", "data": {"name": "A Legacy", "text": "alpha own", "active": True}, "expected": ""},
            {"scope": "shared", "id": "doc_b_proj", "kind": "document", "data": {"name": "B Lib", "text": "beta lib", "active": True, "projectId": pid_b}, "expected": ""},
            {"scope": b1, "id": "doc_b_own", "kind": "document", "data": {"name": "B Own", "text": "beta own", "active": True, "projectId": pid_b}, "expected": ""},
            {"scope": "shared", "id": "doc_def", "kind": "document", "data": {"name": "Default Doc", "text": "default text", "active": True, "projectId": ""}, "expected": ""},
            {"scope": "shared", "id": "doc_shared", "kind": "document", "data": {"name": "Shared Doc", "text": "shared text", "active": True}, "expected": ""},
        ]
    )

    reg = ToolRegistry()
    for tool in build_workspace_tools():
        reg.register(tool)

    def _ctx(scope: str) -> ToolContext:
        return ToolContext(
            session_id=f"s_{scope or 'def'}",
            scope=scope,
            store=store,
            config_mgr=cfg_mgr,
            agent_cfg=cfg_mgr.get_agent_config(),
            approvals=ApprovalHub(),
        )

    doc_list = reg.get("doc_list")
    doc_read = reg.get("doc_read")
    doc_save = reg.get("doc_save")
    assert doc_list and doc_read and doc_save

    def _ids(scope: str) -> set[str]:
        res = json.loads(asyncio.run(doc_list.handler({}, _ctx(scope))))
        return {d["id"] for d in res["documents"]}

    assert _ids(a1) == {"doc_a_proj", "doc_a_own", "doc_shared"}
    assert _ids(a2) == {"doc_a_proj", "doc_a_own", "doc_shared"}
    assert _ids(b1) == {"doc_b_proj", "doc_b_own", "doc_shared"}
    assert _ids("") == {"doc_def", "doc_shared"}

    assert "alpha lib" in json.loads(asyncio.run(doc_read.handler({"id": "doc_a_proj"}, _ctx(a2))))["content"]
    assert "alpha own" in json.loads(asyncio.run(doc_read.handler({"id": "doc_a_own"}, _ctx(a2))))["content"]
    assert "shared text" in json.loads(asyncio.run(doc_read.handler({"id": "doc_shared"}, _ctx(a2))))["content"]

    for forbidden_id in ("doc_b_proj", "doc_b_own", "doc_def"):
        with pytest.raises(PermissionError, match="another project"):
            asyncio.run(doc_read.handler({"id": forbidden_id}, _ctx(a1)))

    saved_b = json.loads(asyncio.run(doc_save.handler({"name": "B Report", "text": "b secret", "shared": False}, _ctx(b1))))
    assert saved_b["document"]["projectId"] == pid_b
    with pytest.raises(PermissionError, match="another project"):
        asyncio.run(doc_read.handler({"id": saved_b["document"]["id"]}, _ctx(a1)))

    saved_sh = json.loads(asyncio.run(doc_save.handler({"name": "All Report", "text": "for everyone", "shared": True}, _ctx(b1))))
    assert saved_sh["document"]["projectId"] == SHARED_LIBRARY
    sh_rec = store.get_record(saved_sh["document"]["id"])
    assert sh_rec and sh_rec["scope"] == "shared" and "projectId" not in sh_rec["data"]
    assert saved_sh["document"]["id"] in _ids(a1)

    old_a_own = store.get_record("doc_a_own")
    assert old_a_own is not None
    moved_data = dict(old_a_own["data"])
    moved_data["projectId"] = SHARED_LIBRARY
    store.commit([{"scope": a1, "id": "doc_a_own", "kind": "document", "data": moved_data, "expected": old_a_own["version"]}])
    assert "doc_a_own" in _ids(b1)
    assert "alpha own" in json.loads(asyncio.run(doc_read.handler({"id": "doc_a_own"}, _ctx(b1))))["content"]
    store.close()


def test_desktop_notification_actions_and_xml_escaping(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.server as server_mod
    from backend.notify import build_windows_toast_xml

    icon_file = tmp_path / "icon 中文.png"
    icon_file.write_bytes(b"png")

    xml_silent = build_windows_toast_xml(
        '灵核 <测试> & "引号"',
        "完成 '任务' 1 < 2",
        silent=True,
        icon_path=icon_file,
    )
    assert "&lt;测试&gt;" in xml_silent
    assert "&amp;" in xml_silent
    assert "&quot;引号&quot;" in xml_silent
    assert "&apos;任务&apos;" in xml_silent
    assert '<audio silent="true"/>' in xml_silent
    assert 'placement="appLogoOverride"' in xml_silent
    assert "file:///" in xml_silent

    xml_audible = build_windows_toast_xml("灵核", "有声通知", silent=False, icon_path=None)
    assert "silent=" not in xml_audible
    assert "appLogoOverride" not in xml_audible

    captured: list[dict[str, Any]] = []

    def fake_send(title: str, body: str, *, silent: bool = False, icon_path: Path | None = None, on_tray_notify: Any = None) -> dict[str, Any]:
        captured.append({"title": title, "body": body, "silent": silent, "icon_path": icon_path})
        if title == "FAIL":
            return {"ok": False, "error": "mock notify error"}
        return {"ok": True, "channel": "winrt"}

    monkeypatch.setattr(server_mod, "send_os_notification", fake_send)
    app = create_app(data_dir=tmp_path / "notif_data", project_root=ROOT, mode="server", no_auth=True)
    try:
        with TestClient(app) as client:
            r_notify = client.post("/api/desktop", json={"action": "notify", "title": "测试", "body": "内容", "silent": True})
            assert r_notify.status_code == 200
            assert r_notify.json() == {"ok": True, "channel": "winrt"}

            r_test = client.post("/api/desktop", json={"action": "test-notification"})
            assert r_test.status_code == 200
            assert r_test.json() == {"ok": True, "channel": "winrt"}

            r_fail = client.post("/api/desktop", json={"action": "notify", "title": "FAIL", "body": "boom"})
            assert r_fail.status_code == 500
            assert "mock notify error" in r_fail.json()["error"]
    finally:
        app.state.store.close()

    assert len(captured) == 3
    assert captured[0]["title"] == "测试" and captured[0]["silent"] is True
    assert captured[1]["title"] == "灵核 · 系统通知测试" and captured[1]["silent"] is False


def test_desktop_control_grammar_cost_local_commands_ledger_and_memory(tmp_path: Path) -> None:
    import ctypes
    import sys

    from backend.tools.desktop_control import (
        ActionMemory,
        LocalCommandMatcher,
        TaskLedger,
        assess_batch_risk,
        clean_control_name,
        classify_named_cost,
        normalize_shortcut,
        sample_drag_path,
        validate_desktop_steps,
    )
    from backend.tools.desktop_runtime import INPUT

    if sys.platform == "win32":
        assert ctypes.sizeof(INPUT) == 40

    # Valid batch grammar & Catmull-Rom curve generation.
    steps = validate_desktop_steps(
        [
            {"action": "click", "x": 500, "y": 400, "effect": "none"},
            {
                "action": "drag",
                "x": 100,
                "y": 100,
                "x2": 600,
                "y2": 500,
                "points": [{"x": 200, "y": 350}, {"x": 450, "y": 200}],
                "curve": True,
                "effect": "none",
            },
            {"action": "scroll", "dy": 600, "effect": "none"},
            {"action": "press", "text": "cmd+l", "effect": "none"},
            {"action": "type", "text": "hello world", "effect": "none"},
            {"action": "copy_region", "x": 10, "y": 20, "w": 200, "h": 150, "effect": "none"},
            {"action": "numbers_show", "effect": "none"},
            {"action": "numbers_click", "index": 2, "effect": "none"},
        ]
    )
    assert len(steps) == 8
    assert steps[3]["text"] == "primary+l"
    assert normalize_shortcut("Return") == "enter"
    assert normalize_shortcut("Ctrl+Shift+Tab") == "ctrl+shift+tab"

    path_pts = sample_drag_path(100, 100, 600, 500, points=[{"x": 200, "y": 350}, {"x": 450, "y": 200}], curve=True)
    assert len(path_pts) > 4
    assert path_pts[0] == (100.0, 100.0)
    assert path_pts[-1] == (600.0, 500.0)

    # Rejection cases.
    with pytest.raises(ValueError):
        validate_desktop_steps([{"action": "click", "x": 100, "y": 100}])
    with pytest.raises(ValueError):
        validate_desktop_steps([{"action": "click", "x": 1200, "y": 100, "effect": "none"}])
    with pytest.raises(ValueError):
        validate_desktop_steps([{"action": "open_file", "text": "../secret.txt", "effect": "run"}])
    with pytest.raises(ValueError):
        validate_desktop_steps([{"action": "wait", "effect": "none"}] * 9)

    # CN/EN cost classifier & approval policy.
    assert classify_named_cost("立即支付") == "pay"
    assert classify_named_cost("Pay now") == "pay"
    assert classify_named_cost("删除文件") == "delete"
    assert classify_named_cost("Delete all") == "delete"
    assert classify_named_cost("发送消息") == "send"
    assert classify_named_cost("Send") == "send"
    assert classify_named_cost("Order history") is None

    assert assess_batch_risk([{"action": "open_file", "text": "report.pdf", "effect": "none"}], review_mode="never").level == "high"
    assert assess_batch_risk([{"action": "click", "x": 50, "y": 50, "effect": "pay"}], review_mode="never").level == "high"
    assert assess_batch_risk([{"action": "press", "text": "enter", "effect": "none"}], review_mode="matters", app_id="pwsh.exe").level == "high"
    assert assess_batch_risk([{"action": "click", "x": 50, "y": 50, "effect": "none"}], review_mode="matters", control_lookup={0: "发送"}).level == "medium"
    assert assess_batch_risk([{"action": "click", "x": 50, "y": 50, "effect": "none"}], review_mode="all").level == "medium"

    # Local commands + 15s scroll follow-up.
    matcher = LocalCommandMatcher()
    s1 = matcher.match("向下滚动")
    assert s1 == {"action": "scroll", "dy": 600, "effect": "none"}
    matcher.completed(s1)
    assert matcher.match("再往下") == {"action": "scroll", "dy": 600, "effect": "none"}
    assert matcher.match("打开计算器") == {"action": "open", "text": "calculator", "effect": "none"}
    assert matcher.match("按 ctrl+c") == {"action": "press", "text": "ctrl+c", "effect": "none"}
    assert matcher.match("输入 测试文本") == {"action": "type", "text": "测试文本", "effect": "none"}
    assert matcher.match("显示编号") == {"action": "numbers_show", "effect": "none"}
    assert matcher.match("点击编号 3") == {"action": "numbers_click", "index": 3, "effect": "none"}

    # Ledger repeat guard & SHA-256 redaction.
    ledger = TaskLedger("test")
    secret_step = [{"action": "type", "text": "TopSecretPassword123", "effect": "none"}]
    ledger.ran(secret_step, "typed")
    assert ledger.is_repeat(secret_step) is True
    assert ledger.may_repeat(secret_step) is False
    assert all("TopSecretPassword123" not in line for line in ledger.lines)
    assert "TopSecretPassword123" not in json.dumps(ledger.last_plan)

    scroll_step = [{"action": "scroll", "dy": 600, "effect": "none"}]
    ledger.ran(scroll_step, "scrolled")
    assert ledger.is_repeat(scroll_step) is True
    assert ledger.may_repeat(scroll_step) is True

    # ActionMemory redaction & persistence.
    assert clean_control_name("user@example.com") == ""
    assert clean_control_name("sk-1234567890abcdef1234567890") == ""
    assert clean_control_name("提交表单") == "提交表单"

    mem_file = tmp_path / "action-memory.json"
    mem = ActionMemory(mem_file)
    mem.record_effective("notepad.exe", "写备注", [{"action": "open", "text": "notepad app"}, {"action": "type", "text": "SuperSecret"}])
    mem.record_avoid("notepad.exe", "点击按钮", [{"action": "click", "x": 10, "y": 10}], "no visible effect: secret detail")
    raw_json = mem_file.read_text(encoding="utf-8")
    assert "SuperSecret" not in raw_json
    assert "secret detail" not in raw_json
    reloaded = ActionMemory(mem_file)
    hint = reloaded.hint("notepad.exe", "写备注")
    assert "open(notepad app) -> type(text)" in hint
    assert "no visible effect" in hint


def test_agent_multimodal_tool_image_extraction_and_compaction() -> None:
    from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
    from backend.agent import _extract_tool_image, _prepare_model_messages

    fake_img = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
    raw = json.dumps({"ok": True, "controlCount": 2, "_image_data_url": fake_img})
    clean, url = _extract_tool_image(raw)
    assert "_image_data_url" not in clean
    assert url == fake_img

    msgs = [
        HumanMessage(content="inspect"),
        AIMessage(content="", tool_calls=[{"id": "c1", "name": "desktop_observe", "args": {}}]),
        ToolMessage(content="obs1", tool_call_id="c1", name="desktop_observe", additional_kwargs={"_image_data_url": fake_img}),
        AIMessage(content="", tool_calls=[{"id": "c2", "name": "desktop_observe", "args": {}}]),
        ToolMessage(content="obs2", tool_call_id="c2", name="desktop_observe", additional_kwargs={"_image_data_url": fake_img}),
        AIMessage(content="", tool_calls=[{"id": "c3", "name": "desktop_observe", "args": {}}]),
        ToolMessage(content="obs3", tool_call_id="c3", name="desktop_observe", additional_kwargs={"_image_data_url": fake_img}),
    ]
    prep_oa = _prepare_model_messages(msgs, "openai_compat", keep_images=2)
    img_msgs_oa = [m for m in prep_oa if isinstance(m, HumanMessage) and isinstance(m.content, list)]
    assert len(img_msgs_oa) == 2
    assert img_msgs_oa[0].content[1]["type"] == "image_url"
    assert all("_image_data_url" not in (m.additional_kwargs or {}) for m in prep_oa if isinstance(m, ToolMessage))

    prep_ant = _prepare_model_messages(msgs, "anthropic", keep_images=1)
    img_msgs_ant = [m for m in prep_ant if isinstance(m, HumanMessage) and isinstance(m.content, list)]
    assert len(img_msgs_ant) == 1
    assert img_msgs_ant[0].content[1]["type"] == "image"
    assert img_msgs_ant[0].content[1]["source"]["media_type"] == "image/jpeg"

    prep_strip = _prepare_model_messages(msgs, "openai_compat", keep_images=2, strip_images=True)
    assert not any(isinstance(m, HumanMessage) and isinstance(m.content, list) for m in prep_strip)


def test_voice_vad_stt_config_and_websocket_live_bridge(tmp_path: Path) -> None:
    import struct

    from backend.voice import SpeechSegmenter, strip_sensevoice_tags, transcribe_audio_wav

    # SpeechSegmenter onset -> listening -> ended WAV header.
    seg = SpeechSegmenter(rate=16000, fast_pause=True)
    loud_block = struct.pack("<320h", *([8000] * 320))
    quiet_block = struct.pack("<320h", *([0] * 320))
    states = [seg.push(loud_block)[0] for _ in range(4)]
    assert states[-1] == "started"
    wav_out = None
    for _ in range(20):
        st, w = seg.push(quiet_block)
        if st == "ended":
            wav_out = w
            break
    assert wav_out is not None and wav_out[:4] == b"RIFF" and b"WAVE" in wav_out[:12]

    # Mocked SiliconFlow SenseVoice STT tag stripping.
    assert strip_sensevoice_tags("<|zh|><|NEUTRAL|>打开计算器<|EMO_UNKNOWN|>") == "打开计算器"

    def mock_stt(request: httpx.Request) -> httpx.Response:
        if "/audio/transcriptions" in str(request.url):
            assert request.headers.get("authorization") == "Bearer sf-secret"
            return httpx.Response(200, json={"text": "<|zh|>向上滚动。"})
        return httpx.Response(200, json={"text": "本地转写结果"})

    tr_cloud = asyncio.run(
        transcribe_audio_wav(
            wav_out,
            provider="siliconflow",
            base_url="https://api.siliconflow.cn/v1",
            model="FunAudioLLM/SenseVoiceSmall",
            api_key="sf-secret",
            transport=httpx.MockTransport(mock_stt),
        )
    )
    assert tr_cloud == "向上滚动"

    tr_local = asyncio.run(
        transcribe_audio_wav(
            wav_out,
            provider="whisper_local",
            base_url="http://127.0.0.1:8178",
            model="whisper-local",
            api_key="",
            transport=httpx.MockTransport(mock_stt),
        )
    )
    assert tr_local == "本地转写结果"

    # Fake driver & UIA so tests never touch real mouse/keyboard/screen.
    class FakeDriver:
        def __init__(self) -> None:
            self.actions: list[str] = []

        def primary_bounds(self) -> tuple[int, int, int, int]:
            return (0, 0, 1000, 1000)

        def foreground_app(self) -> dict[str, Any]:
            return {"hwnd": 1, "pid": 123, "appId": "calc.exe"}

        def cursor_pos(self) -> tuple[int, int]:
            return (100, 100)

        def capture_screen(self, max_side: int = 1440) -> dict[str, Any]:
            return {
                "width": 1000,
                "height": 1000,
                "imageWidth": 1000,
                "imageHeight": 1000,
                "digest": "abc123",
                "dataUrl": "data:image/jpeg;base64,/9j/4AAQ",
            }

        def open_app(self, name: str) -> str:
            self.actions.append(f"open:{name}")
            return f"opened {name}"

        def click(self, x: float | None, y: float | None, button: str = "left", count: int = 1) -> None:
            self.actions.append(f"click:{x},{y}")

        def scroll(self, dy: int, x: float | None = None, y: float | None = None) -> None:
            self.actions.append(f"scroll:{dy}")

        def async_key_down(self, vk: int) -> bool:
            return False

        def foreground_hwnd(self) -> int:
            return 1

    class FakeUIA:
        def snapshot(self, *, named: bool = False) -> dict[str, Any]:
            return {
                "window": "w1",
                "controls": [{"id": "btn1", "role": "button", "name": "确定", "x": 100, "y": 100, "width": 80, "height": 40}],
                "truncated": False,
            }

        def close(self) -> None:
            return None

    class FakeLiveWS:
        def __init__(self, script: list[dict[str, Any]]) -> None:
            self._queue: asyncio.Queue[str | None] = asyncio.Queue()
            self._script = list(script)
            self.sent: list[dict[str, Any]] = []

        async def send(self, text: str) -> None:
            obj = json.loads(text)
            self.sent.append(obj)
            if "setup" in obj:
                self._queue.put_nowait(json.dumps({"setupComplete": True}))
                for item in self._script:
                    self._queue.put_nowait(json.dumps(item))
                self._script.clear()
            elif obj.get("type") == "session.update":
                self._queue.put_nowait(json.dumps({"type": "session.created"}))
                for item in self._script:
                    self._queue.put_nowait(json.dumps(item))
                self._script.clear()

        async def close(self) -> None:
            self._queue.put_nowait(None)

        def __aiter__(self) -> Any:
            return self

        async def __anext__(self) -> str:
            item = await self._queue.get()
            if item is None:
                raise StopAsyncIteration
            return item

    # Auth rejection check on /ws/live when no_auth=False.
    auth_app = create_app(data_dir=tmp_path / "ws_auth", project_root=ROOT, mode="server", token="secret-token-123456", no_auth=False)
    try:
        with TestClient(auth_app) as client:
            with pytest.raises(Exception):
                with client.websocket_connect("/ws/live?token=wrong"):
                    pass
    finally:
        auth_app.state.store.close()

    app = create_app(data_dir=tmp_path / "voice_data", project_root=ROOT, mode="server", no_auth=True)
    fake_driver = FakeDriver()
    app.state.desktop.driver = fake_driver
    app.state.desktop.uia = FakeUIA()
    app.state.config_mgr.upsert_provider(
        {"id": "gemini", "name": "Gemini", "kind": "openai_compat", "baseUrl": "https://mock", "apiKey": "gem-from-model", "defaultModel": "gemini-2.5-flash"},
        activate=True,
    )
    try:
        with TestClient(app) as client:
            # Voice config: encrypted keys never leaked, falls back to Gemini key.
            st = client.post("/api/agent/command", json={"action": "voice", "voiceOp": {"op": "status"}}).json()
            assert st["hasLiveKey"] is True
            assert "gem-from-model" not in json.dumps(st)

            updated = client.post(
                "/api/agent/command",
                json={"action": "voice", "voiceOp": {"op": "config", "config": {"mode": "cloud_stt", "sttProvider": "siliconflow", "sttApiKey": "sf-hidden"}}},
            ).json()
            assert updated["hasSttKey"] is True
            assert "sf-hidden" not in json.dumps(updated)
            assert "SiliconFlow" in updated["whoHears"]

            # Desktop REST endpoints with mocked driver/UIA.
            obs = client.post("/api/agent/command", json={"action": "desktop", "desktopOp": {"op": "observe", "returnPreview": True}}).json()
            assert obs["foregroundApp"] == "calc.exe"
            assert obs["controlCount"] == 1
            assert obs["previewDataUrl"].startswith("data:image/jpeg")

            nums = client.post("/api/agent/command", json={"action": "desktop", "desktopOp": {"op": "numbers_show"}}).json()
            assert nums["count"] == 1 and nums["controls"][0]["name"] == "确定"
            assert client.post("/api/agent/command", json={"action": "desktop", "desktopOp": {"op": "numbers_hide"}}).json()["ok"] is True

            # /ws/live local command runs immediately without LLM.
            with client.websocket_connect("/ws/live") as ws:
                ws.send_json({"type": "command", "text": "打开计算器"})
                ev1 = ws.receive_json()
                ev2 = ws.receive_json()
                assert ev1["type"] == "transcript"
                assert ev2["type"] == "done" and ev2["local"] is True
                assert "open:calculator" in fake_driver.actions

            # /ws/live mocked Gemini Live bridge + high-risk approval reject.
            fake_gem_ws = FakeLiveWS(
                [
                    {"serverContent": {"inputTranscription": {"text": "Delete it"}}},
                    {"toolCall": {"functionCalls": [{"id": "g1", "name": "desktop", "args": {"steps": [{"action": "click", "x": 140, "y": 120, "effect": "delete"}]}}]}},
                    {"serverContent": {"outputTranscription": {"text": "Cancelled."}, "turnComplete": True}},
                ]
            )

            async def gem_factory(url: str, **kwargs: Any) -> Any:
                return fake_gem_ws

            client.post("/api/agent/command", json={"action": "voice", "voiceOp": {"op": "config", "config": {"mode": "live", "liveProvider": "gemini"}}})
            app.state.live_ws_factory = gem_factory
            with client.websocket_connect("/ws/live") as ws:
                ws.send_json({"type": "start", "mode": "live"})
                seen_gem: list[dict[str, Any]] = []
                for _ in range(16):
                    ev = ws.receive_json()
                    seen_gem.append(ev)
                    if ev["type"] == "approval":
                        assert ev["approval"]["risk"] == "high"
                        assert ev["approval"]["allowSession"] is False
                        ws.send_json({"type": "approval", "id": ev["approval"]["id"], "decision": "reject"})
                    if ev["type"] == "done":
                        break
                assert any(e["type"] == "approval" for e in seen_gem)
                assert any("DENIED" in json.dumps(s) for s in fake_gem_ws.sent)
                assert not any(a.startswith("click:") for a in fake_driver.actions)

            # /ws/live mocked OpenAI Realtime bridge + approval approve executes mocked click.
            fake_oai_ws = FakeLiveWS(
                [
                    {
                        "type": "response.done",
                        "response": {
                            "output": [
                                {
                                    "type": "function_call",
                                    "call_id": "o1",
                                    "name": "desktop",
                                    "arguments": json.dumps({"steps": [{"action": "click", "x": 140, "y": 120, "effect": "send"}]}),
                                }
                            ]
                        },
                    }
                ]
            )

            async def oai_factory(url: str, **kwargs: Any) -> Any:
                return fake_oai_ws

            client.post("/api/agent/command", json={"action": "voice", "voiceOp": {"op": "config", "config": {"mode": "live", "liveProvider": "openai", "liveApiKey": "sk-oai-live"}}})
            app.state.live_ws_factory = oai_factory
            with client.websocket_connect("/ws/live") as ws:
                ws.send_json({"type": "start", "mode": "live"})
                for _ in range(16):
                    ev = ws.receive_json()
                    if ev["type"] == "approval":
                        assert ev["approval"]["risk"] == "medium"
                        ws.send_json({"type": "approval", "id": ev["approval"]["id"], "decision": "approve"})
                    if ev["type"] == "tool_result" and ev["trace"]["status"] == "done":
                        break
                assert "click:140,120" in fake_driver.actions
    finally:
        app.state.store.close()


def test_desktop_voice_plugin_gating_proactive_voice_tool_and_sapi_dictation(tmp_path: Path) -> None:
    import base64
    import struct
    from backend.agent import build_tool_registry
    from backend.plugins import DESKTOP_VOICE_PLUGIN_ID
    from backend.voice import pcm16_to_wav

    app = create_app(data_dir=tmp_path / "plugin_data", project_root=ROOT, mode="server", no_auth=True)
    pressed: list[str] = []

    class FakeDriver:
        def primary_bounds(self) -> tuple[int, int, int, int]:
            return (0, 0, 1000, 1000)

        def foreground_app(self) -> dict[str, Any]:
            return {"hwnd": 1, "pid": 1, "appId": "app.exe"}

        def cursor_pos(self) -> tuple[int, int]:
            return (0, 0)

        def async_key_down(self, vk: int) -> bool:
            return False

        def foreground_hwnd(self) -> int:
            return 1

        def press(self, chord: str) -> None:
            pressed.append(chord)

        def capture_screen(self, max_side: int = 1440) -> dict[str, Any]:
            return {"width": 1000, "height": 1000, "imageWidth": 1000, "imageHeight": 1000, "digest": "d", "dataUrl": "data:image/jpeg;base64,/9j/"}

    class FakeHostMic:
        def __init__(self) -> None:
            self.started = False
            self.stopped = False
            self.stream_closed = False

        def start_recording(self, rate: int = 16000) -> None:
            self.started = True

        def stop_recording(self) -> bytes:
            self.stopped = True
            return pcm16_to_wav(struct.pack("<1600h", *([6000] * 1600)), rate=16000)

        def start_stream(self, loop: asyncio.AbstractEventLoop, rate: int = 16000) -> asyncio.Queue[bytes]:
            q: asyncio.Queue[bytes] = asyncio.Queue()
            loud = struct.pack("<320h", *([8000] * 320))
            quiet = struct.pack("<320h", *([0] * 320))
            for _ in range(4):
                q.put_nowait(loud)
            for _ in range(65):
                q.put_nowait(quiet)
            return q

        def stop_stream(self) -> None:
            self.stream_closed = True

        def close(self) -> None:
            self.stream_closed = True

    app.state.desktop.driver = FakeDriver()
    app.state.host_mic = FakeHostMic()
    app.state.sapi_runner = lambda wav, lang: "打开计算器。"
    app.state.config_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "m1"},
        activate=True,
    )

    a_other = "a_" + "42" * 12
    tid = "thread_" + "99" * 12
    app.state.store.commit(
        [
            {"scope": a_other, "id": f"profile_{a_other}", "kind": "profile", "data": {"name": "Nova", "role": "Helper", "avatar": "cat", "plugins": {DESKTOP_VOICE_PLUGIN_ID: True}}, "expected": ""},
        ]
    )

    # Verify gating inside build_tool_registry across global, assistant, and session layers.
    def _names(*, profile: dict[str, Any] | None = None, session_plugins: dict[str, Any] | None = None) -> set[str]:
        reg = build_tool_registry(
            agent_cfg_allow_shell=False,
            agent_cfg_allow_python=False,
            skills=app.state.skills,
            mcp=app.state.mcp,
            desktop=app.state.desktop,
            plugins=app.state.plugins,
            voice_cfg=app.state.voice_cfg,
            profile=profile,
            session_plugins=session_plugins,
        )
        return {s["function"]["name"] for s in reg.schemas()}

    all_tools = _names()
    assert {"desktop_observe", "desktop", "voice_realtime_start", "voice_realtime_stop"}.issubset(all_tools)
    assert "voice_realtime_start" not in _names(profile={"plugins": {DESKTOP_VOICE_PLUGIN_ID: False}})
    assert "desktop" not in _names(profile={"plugins": {DESKTOP_VOICE_PLUGIN_ID: True}}, session_plugins={DESKTOP_VOICE_PLUGIN_ID: False})

    app.state.plugins.update_plugin(DESKTOP_VOICE_PLUGIN_ID, {"allowProactiveDesktop": False})
    no_desk = _names()
    assert "desktop" not in no_desk and "voice_realtime_start" in no_desk
    app.state.plugins.update_plugin(DESKTOP_VOICE_PLUGIN_ID, {"allowProactiveDesktop": True, "enabled": False})
    assert app.state.desktop.get_config()["enabled"] is False
    assert "voice_realtime_start" not in _names()
    app.state.plugins.update_plugin(DESKTOP_VOICE_PLUGIN_ID, {"enabled": True})
    assert app.state.desktop.get_config()["enabled"] is True

    # Mock LLM where assistant Nova calls voice_realtime_start(mode='live') then voice_realtime_stop.
    llm_step = {"n": 0}

    def mock_voice_llm(request: httpx.Request) -> httpx.Response:
        llm_step["n"] += 1
        if llm_step["n"] == 1:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"vs1","function":{"name":"voice_realtime_start","arguments":"{\\"mode\\":\\"live\\",\\"auto_listen\\":true,\\"reason\\":\\"用户希望边说边查\\"}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n'
                "data: [DONE]\n\n"
            )
        elif llm_step["n"] == 2:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"vs2","function":{"name":"voice_realtime_stop","arguments":"{\\"close\\":false}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n'
                "data: [DONE]\n\n"
            )
        else:
            sse = (
                'data: {"choices":[{"delta":{"content":"已为你开启并按需控制实时语音。"}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":6}}\n\n'
                "data: [DONE]\n\n"
            )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_voice_llm))

    try:
        with TestClient(app) as client:
            # Plugin list/update REST endpoints.
            pl = client.post("/api/agent/command", json={"action": "plugins", "pluginOp": {"op": "list"}}).json()
            assert any(p["id"] == DESKTOP_VOICE_PLUGIN_ID for p in pl["plugins"])

            # /api/chat emits voiceControl open (falling back live -> local) and stop for Nova.
            with client.stream(
                "POST",
                "/api/chat",
                json={"scope": a_other, "threadId": tid, "messages": [{"role": "user", "text": "打开实时语音"}], "agent": True},
            ) as resp:
                assert resp.status_code == 200
                evts = [json.loads(line) for line in resp.iter_lines() if line.strip()]
            vc_evts = [e["voiceControl"] for e in evts if "voiceControl" in e]
            assert len(vc_evts) == 2
            assert vc_evts[0]["action"] == "open"
            assert vc_evts[0]["assistantName"] == "Nova"
            assert vc_evts[0]["scope"] == a_other
            assert vc_evts[0]["threadId"] == tid
            assert vc_evts[0]["mode"] == "local"
            assert vc_evts[1] == {"action": "stop", "close": False}

            # allowProactiveVoice=False escalates voice_realtime_start to medium risk approval.
            app.state.plugins.update_plugin(DESKTOP_VOICE_PLUGIN_ID, {"allowProactiveVoice": False})
            reg_risk = build_tool_registry(
                agent_cfg_allow_shell=False,
                agent_cfg_allow_python=False,
                skills=app.state.skills,
                mcp=app.state.mcp,
                voice_cfg=app.state.voice_cfg,
                plugins=app.state.plugins,
            )
            t_start = reg_risk.get("voice_realtime_start")
            assert t_start is not None
            from backend.tools.registry import ToolContext
            r_ctx = ToolContext(
                session_id="risk-chk",
                scope=a_other,
                store=app.state.store,
                config_mgr=app.state.config_mgr,
                agent_cfg=app.state.config_mgr.get_agent_config(),
                approvals=app.state.approvals,
            )
            assert t_start.classify_risk({"reason": "need mic"}, r_ctx).level == "medium"

            # Transcribe via offline SAPI runner + host_mic record_start/record_stop endpoints.
            wav = pcm16_to_wav(struct.pack("<800h", *([5000] * 800)), rate=16000)
            tr = client.post(
                "/api/agent/command",
                json={"action": "voice", "voiceOp": {"op": "transcribe", "wavBase64": base64.b64encode(wav).decode("ascii")}},
            ).json()
            assert tr == {"ok": True, "text": "打开计算器", "engine": "windows_sapi"}

            rs = client.post("/api/agent/command", json={"action": "voice", "voiceOp": {"op": "record_start"}}).json()
            assert rs["ok"] is True and rs["source"] == "host_mic"
            assert app.state.host_mic.started is True
            rr = client.post("/api/agent/command", json={"action": "voice", "voiceOp": {"op": "record_stop"}}).json()
            assert rr == {"ok": True, "text": "打开计算器", "engine": "windows_sapi"}
            assert app.state.host_mic.stopped is True

            # /api/desktop speech action triggers meta+h on Windows.
            if sys.platform == "win32":
                sp = client.post("/api/desktop", json={"action": "speech"}).json()
                assert sp["ok"] is True and "meta+h" in pressed

            # /ws/live local mode transcribes PCM16 via offline SAPI runner and runs local command.
            with client.websocket_connect("/ws/live") as ws:
                ws.send_json({"type": "start", "mode": "local", "source": "browser"})
                ws.receive_json()  # ready
                ws.receive_json()  # state: listening
                loud = struct.pack("<320h", *([8000] * 320))
                quiet = struct.pack("<320h", *([0] * 320))
                for _ in range(4):
                    ws.send_bytes(loud)
                for _ in range(62):
                    ws.send_bytes(quiet)
                seen_types = []
                for _ in range(12):
                    ev = ws.receive_json()
                    seen_types.append(ev.get("type"))
                    if ev.get("type") == "done":
                        break
                assert "transcript" in seen_types
                assert "done" in seen_types
    finally:
        app.state.store.close()


def test_context_window_breakdown_mentions_and_wechat_app_match(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import sys
    from backend.agent import _extract_explicit_mentions
    from backend.config import model_context_window
    from backend.tools.desktop_runtime import WindowsDesktopDriver

    # Context window override, live API discovery, suffix parsing & 2026 catalog.
    assert model_context_window("kimi-k2.5") == 262_144
    assert model_context_window("claude-sonnet-5-5") == 1_000_000
    assert model_context_window("gpt-5.4") == 1_050_000
    assert model_context_window("deepseek-v4-pro") == 1_000_000
    assert model_context_window("grok-4.2") == 2_000_000
    assert model_context_window("glm-5") == 204_800
    assert model_context_window("qwen3.5") == 262_144
    assert model_context_window("minimax-m2.7") == 204_800
    assert model_context_window("custom-model", "ollama", 0) == 32_768
    assert model_context_window("custom-model", "ollama", 65_536) == 65_536
    assert model_context_window("custom-model", "", 0, {"custom-model": 512_000}) == 512_000

    # Verify OpenAI-compat /v1/models and Ollama /api/show context window discovery.
    from backend.config import ProviderConfig

    def mock_models_discovery(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/v1/models"):
            return httpx.Response(
                200,
                json={"data": [{"id": "new-flagship", "context_length": 524_288}, {"id": "local-qwen"}]},
            )
        if request.url.path.endswith("/api/show"):
            payload = json.loads(request.content.decode("utf-8"))
            if payload.get("name") == "local-qwen":
                return httpx.Response(200, json={"parameters": "num_ctx 65536", "model_info": {"qwen3.context_length": 131_072}})
            return httpx.Response(200, json={"model_info": {"llama.context_length": 131_072}})
        return httpx.Response(404)

    probe_llm = LLMClient(transport=httpx.MockTransport(mock_models_discovery))
    discovered_oai = asyncio.run(
        probe_llm.test_provider(
            ProviderConfig(id="custom", name="Mock", kind="openai_compat", base_url="https://mock/v1", api_key="k", default_model="new-flagship")
        )
    )
    assert discovered_oai["contextWindows"]["new-flagship"] == 524_288

    discovered_ollama = asyncio.run(
        probe_llm.test_provider(
            ProviderConfig(id="ollama", name="Ollama", kind="ollama", base_url="http://127.0.0.1:11434/v1", default_model="local-qwen")
        )
    )
    assert discovered_ollama["contextWindows"]["local-qwen"] == 65_536

    app = create_app(data_dir=tmp_path / "ctx_data", project_root=ROOT, mode="server", no_auth=True)
    app.state.config_mgr.upsert_provider(
        {
            "id": "custom",
            "name": "Mock",
            "kind": "openai_compat",
            "baseUrl": "https://mock/v1",
            "apiKey": "k",
            "defaultModel": "deepseek-flash",
            "modelContextWindows": {"deepseek-flash": 524_288},
        },
        activate=True,
    )
    p_api = app.state.config_mgr.get_provider("custom")
    assert app.state.config_mgr.resolve_context_window_info(p_api, "deepseek-flash") == (524_288, "api")

    app.state.config_mgr.upsert_provider(
        {
            "id": "custom",
            "name": "Mock",
            "kind": "openai_compat",
            "baseUrl": "https://mock/v1",
            "apiKey": "k",
            "defaultModel": "deepseek-flash",
            "contextWindow": 196_608,
        },
        activate=True,
    )
    p_ov = app.state.config_mgr.get_provider("custom")
    assert app.state.config_mgr.resolve_context_window_info(p_ov, "deepseek-flash") == (196_608, "override")

    step = {"n": 0}

    def mock_multi_step(request: httpx.Request) -> httpx.Response:
        step["n"] += 1
        if step["n"] == 1:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"s1","function":{"name":"skill_list","arguments":"{}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":1000,"completion_tokens":50,"prompt_cache_hit_tokens":800}}\n\n'
                "data: [DONE]\n\n"
            )
        else:
            sse = (
                'data: {"choices":[{"delta":{"content":"Done."}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1200,"completion_tokens":20,"prompt_cache_hit_tokens":1500}}\n\n'
                "data: [DONE]\n\n"
            )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_multi_step))

    try:
        with TestClient(app) as client:
            st = client.get("/api/state?after=0").json()
            assert st["status"]["activeContextLimit"] == 196_608

            with client.stream(
                "POST",
                "/api/chat",
                json={"scope": "", "messages": [{"role": "user", "text": "List skills"}], "agent": True},
            ) as resp:
                assert resp.status_code == 200
                evts = [json.loads(line) for line in resp.iter_lines() if line.strip()]

            done_evt = next(e for e in evts if e.get("done"))
            usage = done_evt["usage"]
            assert usage["contextLimit"] == 196_608
            assert usage["cachedTokens"] == 1200
            assert usage["totalCachedTokens"] == 2300
            bd = usage["breakdown"]
            assert bd["system"] + bd["history"] + bd["tools"] == usage["promptTokens"]
    finally:
        # Test _extract_explicit_mentions before closing store.
        note, forced = _extract_explicit_mentions(
            [{"role": "user", "text": "请用 @plugin:desktop-voice 和 @skill:research-report 以及 @rag"}],
            skills=app.state.skills,
            mcp=app.state.mcp,
            plugins=app.state.plugins,
            ssh=app.state.ssh,
        )
        assert "desktop-voice" in forced
        assert "research-report" in note
        assert "rag_search" in note
        app.state.store.close()

    # Verify Start-menu app matching prefers exact/shortest prefix match for WeChat over WeChat DevTools.
    if sys.platform == "win32":
        drv = WindowsDesktopDriver()
        launched: list[list[str]] = []
        monkeypatch.setattr(
            drv,
            "_list_start_apps",
            lambda: [
                {"Name": "微信开发者工具", "AppID": "WeChat.DevTools"},
                {"Name": "WeixinApp", "AppID": "Tencent.WeixinApp"},
                {"Name": "微信", "AppID": "Tencent.WeChat"},
            ],
        )
        import subprocess
        monkeypatch.setattr(subprocess, "Popen", lambda cmd, **kw: launched.append(list(cmd)))
        res = drv.open_app("wechat")
        assert "微信" in res and "开发者工具" not in res
        assert launched and "Tencent.WeChat" in launched[0][1]

        launched.clear()
        monkeypatch.setattr(
            drv,
            "_list_start_apps",
            lambda: [
                {"Name": "微信开发者工具", "AppID": "WeChat.DevTools"},
                {"Name": "微信客户端", "AppID": "Tencent.WeChatClient"},
            ],
        )
        res2 = drv.open_app("wechat")
        assert "微信客户端" in res2
        assert launched and "Tencent.WeChatClient" in launched[0][1]


def test_archive_restore_and_permanent_delete_threads_and_assistants(tmp_path: Path) -> None:
    import sqlite3

    app = create_app(data_dir=tmp_path / "arch_data", project_root=ROOT, mode="server", no_auth=True)
    aid = "a_" + "1" * 24
    tid = "thread_" + "2" * 24
    tid_other = "thread_" + "3" * 24
    gid = "group_" + "4" * 24
    turn_id = "turn_" + "5" * 24
    turn_other = "turn_" + "6" * 24
    mem_id = "memory_" + "7" * 24
    task_id = "task_" + "8" * 24
    doc_id = "document_" + "9" * 24

    try:
        with TestClient(app) as client:
            store = app.state.store
            # Seed custom assistant, two threads, turns, memory, task, doc, active group, job, and routine.
            store.commit(
                [
                    {
                        "id": f"profile_{aid}",
                        "scope": aid,
                        "kind": "profile",
                        "expected": "",
                        "data": {"name": "ArchBot", "role": "Helper", "avatar": "fox", "archived": False},
                    },
                    {
                        "id": tid,
                        "scope": aid,
                        "kind": "thread",
                        "expected": "",
                        "data": {"title": "ToDelete", "summary": "", "status": "active", "origin": "user", "created": 100, "updated": 100},
                    },
                    {
                        "id": tid_other,
                        "scope": aid,
                        "kind": "thread",
                        "expected": "",
                        "data": {"title": "KeepMe", "summary": "", "status": "active", "origin": "user", "created": 101, "updated": 101},
                    },
                    {
                        "id": turn_id,
                        "scope": aid,
                        "kind": "turn",
                        "expected": "",
                        "data": {"threadId": tid, "messages": [{"id": "m1", "role": "user", "text": "bye", "at": 100}]},
                    },
                    {
                        "id": turn_other,
                        "scope": aid,
                        "kind": "turn",
                        "expected": "",
                        "data": {"threadId": tid_other, "messages": [{"id": "m2", "role": "user", "text": "stay", "at": 101}]},
                    },
                    {
                        "id": mem_id,
                        "scope": aid,
                        "kind": "memory",
                        "expected": "",
                        "data": {"text": "private mem", "category": "其他", "active": True},
                    },
                    {
                        "id": task_id,
                        "scope": aid,
                        "kind": "task",
                        "expected": "",
                        "data": {"text": "private task", "date": "", "time": "", "done": False, "important": False},
                    },
                    {
                        "id": doc_id,
                        "scope": aid,
                        "kind": "document",
                        "expected": "",
                        "data": {"name": "note.txt", "text": "secret doc", "active": True},
                    },
                    {
                        "id": gid,
                        "scope": gid,
                        "kind": "group",
                        "expected": "",
                        "data": {"name": "TestGrp", "members": ["", aid], "guide": "", "depth": 2, "archived": False},
                    },
                ]
            )
            store.save_job({"id": "job_arch_1", "scope": aid, "goal": "g", "status": "done", "updated": 100})
            app.state.jobs.save_routine({"id": "routine_arch_1", "enabled": True, "next": 1, "cadence": "daily", "work": {"goal": "tick"}}, scope=aid)

            # Seed LangGraph checkpoint rows for thread and assistant root.
            cp_path = app.state.runtime.checkpoint_db_path
            cp_path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(str(cp_path))
            conn.execute("CREATE TABLE IF NOT EXISTS checkpoints (thread_id TEXT, checkpoint_id TEXT)")
            conn.execute("CREATE TABLE IF NOT EXISTS writes (thread_id TEXT, task_id TEXT)")
            conn.executemany(
                "INSERT INTO checkpoints VALUES (?, ?)",
                [(f"{aid}::{tid}", "c1"), (f"{aid}::{tid_other}", "c2"), (aid, "c3")],
            )
            conn.executemany(
                "INSERT INTO writes VALUES (?, ?)",
                [(f"{aid}::{tid}", "w1"), (f"{aid}::{tid_other}", "w2")],
            )
            conn.commit()
            conn.close()

            # Reject deleting active thread.
            r_active = client.post(
                "/api/agent/command",
                json={"action": "archive_delete", "archiveOp": {"target": "thread", "scope": aid, "threadId": tid}},
            )
            assert r_active.status_code == 400

            # Archive thread, then permanently delete it.
            t_rec = store.get_record(tid)
            assert t_rec is not None
            store.commit([{"id": tid, "scope": aid, "kind": "thread", "expected": t_rec["version"], "data": {**t_rec["data"], "status": "archived"}}])
            r_del = client.post(
                "/api/agent/command",
                json={"action": "archive_delete", "archiveOp": {"target": "thread", "scope": aid, "threadId": tid}},
            )
            assert r_del.status_code == 200
            body = r_del.json()
            assert body["ok"] is True and body["deletedCount"] == 2
            assert store.get_record(tid)["data"] is None
            assert store.get_record(turn_id)["data"] is None
            assert store.get_record(turn_other)["data"] is not None
            conn = sqlite3.connect(str(cp_path))
            left = [r[0] for r in conn.execute("SELECT thread_id FROM checkpoints").fetchall()]
            conn.close()
            assert f"{aid}::{tid}" not in left
            assert f"{aid}::{tid_other}" in left

            # Reject deleting default assistant and active custom assistant.
            assert client.post("/api/agent/command", json={"action": "archive_delete", "archiveOp": {"target": "assistant", "scope": ""}}).status_code == 400
            assert client.post("/api/agent/command", json={"action": "archive_delete", "archiveOp": {"target": "assistant", "scope": aid}}).status_code == 400

            # Archive assistant; routine ticker must skip its routine.
            p_rec = store.get_record(f"profile_{aid}")
            assert p_rec is not None
            store.commit([{"id": f"profile_{aid}", "scope": aid, "kind": "profile", "expected": p_rec["version"], "data": {**p_rec["data"], "archived": True}}])
            triggered = asyncio.run(app.state.jobs.tick_routines(current_ms=10_000))
            assert "routine_arch_1" not in triggered

            # Reject deleting archived assistant still in an active group.
            assert client.post("/api/agent/command", json={"action": "archive_delete", "archiveOp": {"target": "assistant", "scope": aid}}).status_code == 400

            # Archive the group, then delete assistant and verify full cleanup.
            g_rec = store.get_record(gid)
            assert g_rec is not None
            store.commit([{"id": gid, "scope": gid, "kind": "group", "expected": g_rec["version"], "data": {**g_rec["data"], "archived": True}}])
            r_adel = client.post("/api/agent/command", json={"action": "archive_delete", "archiveOp": {"target": "assistant", "scope": aid}})
            assert r_adel.status_code == 200
            abody = r_adel.json()
            assert abody["ok"] is True
            assert abody["jobsDeleted"] == 1
            assert abody["routinesDeleted"] == 1
            assert store.list_by_scope(aid) == []
            assert store.get_job("job_arch_1") is None
            assert store.local_get_json("routine/routine_arch_1") is None
            conn = sqlite3.connect(str(cp_path))
            left_after = [r[0] for r in conn.execute("SELECT thread_id FROM checkpoints").fetchall()]
            conn.close()
            assert left_after == []
            state = client.get("/api/state?after=0").json()
            ids_tombstoned = {it["id"]: it["data"] for it in state["delta"]["items"]}
            assert ids_tombstoned[f"profile_{aid}"] is None
            assert ids_tombstoned[tid_other] is None
            assert ids_tombstoned[mem_id] is None
    finally:
        app.state.store.close()


def test_codegraph_humanizer_and_execution_modes(tmp_path: Path) -> None:
    from backend.agent import build_tool_registry
    from backend.config import ConfigManager
    from backend.plugins import CODEGRAPH_PLUGIN_ID, DESKTOP_VOICE_PLUGIN_ID, HUMANIZER_PLUGIN_ID
    from backend.tools.codegraph import CodeGraphManager
    from backend.tools.humanizer import audit_ai_writing

    repo = tmp_path / "mini_repo"
    repo.mkdir()
    (repo / "service.py").write_text(
        'def helper_tax(amount):\n'
        '    """Compute tax."""\n'
        '    return amount * 0.1\n\n'
        'def calculate_total(amount):\n'
        '    return amount + helper_tax(amount)\n',
        encoding="utf-8",
    )
    (repo / "test_service.py").write_text(
        'from service import calculate_total\n\n'
        'def test_calc():\n'
        '    assert calculate_total(10) == 11\n',
        encoding="utf-8",
    )
    (repo / "ui.tsx").write_text(
        'import { fmt } from "./util"\n'
        'export function PriceCard({ v }: { v: number }) {\n'
        '  return <div>{fmt(v)}</div>\n'
        '}\n',
        encoding="utf-8",
    )

    app = create_app(data_dir=tmp_path / "cg_data", project_root=ROOT, mode="server", no_auth=True)
    app.state.config_mgr.update_agent_config({"workdirs": [str(repo)], "allowShell": True, "allowPython": True})
    app.state.config_mgr.upsert_provider(
        {"id": "custom", "name": "Mock", "kind": "openai_compat", "baseUrl": "https://mock/v1", "apiKey": "k", "defaultModel": "deepseek-flash"},
        activate=True,
    )

    cg = CodeGraphManager(tmp_path / "cg_data", app.state.config_mgr)
    cg.set_prefer_native_cli(False)
    try:
        # CodeGraph indexing, callers, callees, impact, node, explore, and path guard.
        st = cg.sync_index(repo, force=True)
        assert st["files"] == 3 and st["symbols"] >= 4
        with pytest.raises(PermissionError):
            cg.resolve_root(str(tmp_path))

        callers = cg.get_callers(repo, "helper_tax")
        assert callers["count"] >= 1 and any(c["caller"] == "calculate_total" for c in callers["callers"])
        callees = cg.get_callees(repo, "calculate_total")
        assert any(c["name"] == "helper_tax" for c in callees["callees"])
        imp = cg.impact(repo, "helper_tax", depth=2)
        assert "service.py" in imp["impactedFiles"]
        assert "test_service.py" in imp["affectedTests"]
        node = cg.node_detail(repo, "calculate_total")
        assert node["found"] is True and "helper_tax" in node["source"]
        report = cg.explore(repo, "calculate_total")
        assert "service.py" in report and "helper_tax" in report

        # Humanizer audit: flags Chinese & English AI tells, protects quotes and code blocks.
        ai_zh = '好问题！综上所述，这一方案不仅是技术升级，更是赋能全行业的闭环抓手。值得注意的是，它至关重要——值得期待——未来可期——你觉得呢？\n- **效率：** 提升。\n- **成本：** 下降。\n"赋能与闭环"'
        res_zh = audit_ai_writing(ai_zh)
        assert res_zh["aiScore"] >= 40
        assert res_zh["protectedBlocks"] >= 1
        assert any(i["pattern"] == "zh_negative_parallelism" for i in res_zh["issues"])
        assert any(i["pattern"] == "zh_chatbot_wrapper" for i in res_zh["issues"])

        ai_en = "Great question! Let's dive in: this isn't just a tool, it's a vibrant tapestry — a seamless pivotal testament — showcasing innovation. I hope this helps!"
        res_en = audit_ai_writing(ai_en)
        assert res_en["aiScore"] >= 45
        assert any(i["pattern"] == "en_negative_parallelism" for i in res_en["issues"])

        clean_text = "我们把缓存命中值改成取单步上限，修掉了累计值大于总 prompt 的问题。"
        assert audit_ai_writing(clean_text)["aiScore"] < 15

        # Seeded humanizer skill & all 3 built-in plugins with gating.
        assert any(s.id == "humanizer" for s in app.state.skills.list_skills())
        plist = app.state.plugins.list_plugins()
        assert {p["id"] for p in plist} == {DESKTOP_VOICE_PLUGIN_ID, CODEGRAPH_PLUGIN_ID, HUMANIZER_PLUGIN_ID}

        reg_off = build_tool_registry(
            agent_cfg_allow_shell=True,
            agent_cfg_allow_python=True,
            skills=app.state.skills,
            mcp=app.state.mcp,
            codegraph=cg,
            plugins=app.state.plugins,
            session_plugins={CODEGRAPH_PLUGIN_ID: False, HUMANIZER_PLUGIN_ID: False},
        )
        assert "codegraph_explore" not in reg_off.list_names()
        assert "humanize_audit" not in reg_off.list_names()

        # Verify executionMode enforcement via mocked LLM requests.
        captured_reqs: list[dict[str, Any]] = []
        step_counter = {"n": 0}

        def mock_exec(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content.decode("utf-8"))
            captured_reqs.append(body)
            mode_tag = body["messages"][-1]["content"]
            step_counter["n"] += 1
            if mode_tag == "YOLO_TEST" and step_counter["n"] == 1:
                sse = (
                    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"y1","function":{"name":"memory_write","arguments":"{\\"text\\":\\"yolo ok\\",\\"category\\":\\"其他\\"}"}}]}}]}\n\n'
                    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n'
                    "data: [DONE]\n\n"
                )
            else:
                sse = (
                    'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'
                    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
                    "data: [DONE]\n\n"
                )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

        app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_exec))
        app.state.runtime.codegraph = cg

        with TestClient(app) as client:
            # Ask mode disables tools yet preserves humanizer directive.
            with client.stream("POST", "/api/chat", json={"scope": "", "messages": [{"role": "user", "text": "ASK_TEST"}], "executionMode": "ask"}) as r:
                assert r.status_code == 200
                _ = list(r.iter_lines())
            assert "tools" not in captured_reqs[-1] or not captured_reqs[-1]["tools"]
            assert "Humanizer" in captured_reqs[-1]["messages"][0]["content"]

            # Plan mode exposes read-only tools and excludes mutating tools.
            with client.stream("POST", "/api/chat", json={"scope": "", "messages": [{"role": "user", "text": "PLAN_TEST"}], "executionMode": "plan"}) as r:
                assert r.status_code == 200
                _ = list(r.iter_lines())
            plan_tools = {t["function"]["name"] for t in (captured_reqs[-1].get("tools") or [])}
            assert "codegraph_explore" in plan_tools and "humanize_audit" in plan_tools
            assert "fs_write" not in plan_tools and "shell_exec" not in plan_tools and "memory_write" not in plan_tools

            # Yolo mode executes a medium-risk tool directly without approval interrupt.
            step_counter["n"] = 0
            with client.stream("POST", "/api/chat", json={"scope": "", "messages": [{"role": "user", "text": "YOLO_TEST"}], "executionMode": "yolo"}) as r:
                assert r.status_code == 200
                evts = [json.loads(line) for line in r.iter_lines() if line.strip()]
            assert not any("approval" in e for e in evts)
            assert any(e.get("done") for e in evts)
            assert any(m["data"]["text"] == "yolo ok" for m in app.state.store.list_by_kind("memory", scope=""))
    finally:
        app.state.store.close()


def test_prompt_cache_optimization_prefix_stability_and_provider_controls(tmp_path: Path) -> None:
    from backend.agent import AgentRuntime
    from backend.approval import ApprovalHub
    from backend.config import ConfigManager
    from backend.tools.mcp_manager import MCPManager
    from backend.tools.rag import RAGManager
    from backend.tools.skills import SkillManager

    def _count_cache_markers(obj: Any) -> int:
        if isinstance(obj, dict):
            return (1 if "cache_control" in obj else 0) + sum(_count_cache_markers(v) for v in obj.values())
        if isinstance(obj, list):
            return sum(_count_cache_markers(v) for v in obj)
        return 0

    def _has_empty_cached_text(obj: Any) -> bool:
        if isinstance(obj, dict):
            if "cache_control" in obj and obj.get("type") == "text" and not str(obj.get("text") or "").strip():
                return True
            return any(_has_empty_cached_text(v) for v in obj.values())
        if isinstance(obj, list):
            return any(_has_empty_cached_text(v) for v in obj)
        return False

    # 1. DeepSeek / OpenAI-compat cross-turn prefix invariance.
    ds_store = Store(tmp_path / "ds_cache", force_file_vault=True)
    ds_cfg = ConfigManager(ds_store, ROOT)
    ds_cfg.upsert_provider(
        {
            "id": "deepseek",
            "name": "DeepSeek",
            "kind": "openai_compat",
            "baseUrl": "https://api.deepseek.com/v1",
            "apiKey": "sk-test",
            "defaultModel": "deepseek-chat",
        },
        activate=True,
    )
    ds_reqs: list[dict[str, Any]] = []

    def mock_ds(request: httpx.Request) -> httpx.Response:
        ds_reqs.append(json.loads(request.content.decode("utf-8")))
        sse = (
            'data: {"choices":[{"delta":{"content":"done"}}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":500,"completion_tokens":10,"prompt_cache_hit_tokens":420}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    ds_rag = RAGManager(ds_store, ds_cfg)
    root_z = tmp_path / "z_docs"
    root_a = tmp_path / "a_docs"
    root_z.mkdir()
    root_a.mkdir()
    (root_z / "z.txt").write_text("alpha beta gamma", encoding="utf-8")
    (root_a / "a.txt").write_text("delta epsilon zeta", encoding="utf-8")
    ds_cfg.update_agent_config({"workdirs": [str(root_z), str(root_a)]})
    ds_rag.update_config({"roots": [str(root_z), str(root_a)]})
    asyncio.run(ds_rag.index_directory(str(root_z)))
    asyncio.run(ds_rag.index_directory(str(root_a)))
    rag_idx = ds_rag.prompt_index()
    assert "a_docs, z_docs" in rag_idx
    assert "分块" not in rag_idx and "个文件" not in rag_idx

    ds_rt = AgentRuntime(
        store=ds_store,
        config_mgr=ds_cfg,
        llm=LLMClient(transport=httpx.MockTransport(mock_ds)),
        approvals=ApprovalHub(),
        skills=SkillManager(tmp_path / "ds_data", ROOT),
        mcp=MCPManager(ds_store, ROOT),
        rag=ds_rag,
    )

    async def _noop_emit(_: dict[str, Any]) -> None:
        return None

    try:
        asyncio.run(
            ds_rt.run_chat_react(
                {
                    "scope": "",
                    "threadId": "t_cache",
                    "now": "2026-12-22 10:01",
                    "zone": "Asia/Shanghai",
                    "memories": ["m1"],
                    "threadsIndex": "v1",
                    "messages": [{"role": "user", "text": "Question one"}],
                    "agent": True,
                },
                session_id="cache_ds_1",
                session_key="",
                emit=_noop_emit,
            )
        )
        asyncio.run(
            ds_rt.run_chat_react(
                {
                    "scope": "",
                    "threadId": "t_cache",
                    "now": "2026-12-22 10:17",
                    "zone": "Asia/Shanghai",
                    "memories": ["m1", "m2"],
                    "agenda": ["2026-12-22 14:00 Check cache"],
                    "threadsIndex": "v2",
                    "messages": [
                        {"role": "user", "text": "Question one"},
                        {"role": "assistant", "text": "Answer one"},
                        {"role": "user", "text": "Question two"},
                    ],
                    "agent": True,
                },
                session_id="cache_ds_1",
                session_key="",
                emit=_noop_emit,
            )
        )
        assert len(ds_reqs) == 2
        req1, req2 = ds_reqs[0], ds_reqs[1]
        assert req1["tools"] == req2["tools"]
        tool_names = [t["function"]["name"] for t in req1["tools"]]
        assert tool_names == sorted(tool_names)
        assert "prompt_cache_key" not in req1
        assert req1["messages"][0] == req2["messages"][0]
        sys_txt = req1["messages"][0]["content"]
        assert "2026-12-22" in sys_txt
        assert "10:01" not in sys_txt and "10:17" not in sys_txt
        assert "threadsIndex" not in sys_txt and "v1" not in sys_txt and "m1" not in sys_txt
        assert req1["messages"][1]["content"].startswith(req2["messages"][1]["content"])
        tail_txt = req2["messages"][-1]["content"]
        assert "<turn_context>" in tail_txt and "</turn_context>" in tail_txt
        assert "10:17" in tail_txt and "m2" in tail_txt and "v2" in tail_txt and "Check cache" in tail_txt

        from backend.agent import build_static_system_prompt, build_turn_volatile_context

        cited_sys = build_static_system_prompt({"cited": "secret_snippet"}, [], "", tools_enabled=False)
        cited_tail = build_turn_volatile_context({"cited": "secret_snippet"}, tools_enabled=False)
        assert "secret_snippet" not in cited_sys
        assert "secret_snippet" in cited_tail
    finally:
        ds_rag.close()
        ds_store.close()

    # 2. Anthropic explicit cache_control breakpoints (max 4, no empty text blocks) + 400 fallback.
    anth_store = Store(tmp_path / "anth_cache", force_file_vault=True)
    anth_cfg = ConfigManager(anth_store, ROOT)
    anth_cfg.upsert_provider(
        {
            "id": "anthropic",
            "name": "Anthropic",
            "kind": "anthropic",
            "baseUrl": "https://api.anthropic.com",
            "apiKey": "sk-ant-test",
            "defaultModel": "claude-sonnet-4-6",
        },
        activate=True,
    )
    anth_reqs: list[dict[str, Any]] = []
    anth_mode = {"fail_first_cc": False, "step": 0}

    def mock_anth(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        anth_reqs.append(body)
        if anth_mode["fail_first_cc"] and _count_cache_markers(body) > 0:
            return httpx.Response(400, json={"error": {"type": "invalid_request_error", "message": "cache_control unsupported"}})
        anth_mode["step"] += 1
        if anth_mode["step"] == 1:
            sse = (
                'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-4-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":900,"output_tokens":1}}}\n\n'
                'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"thread_list","input":{}}}\n\n'
                'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n'
                'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n'
                'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":15}}\n\n'
                'event: message_stop\ndata: {"type":"message_stop"}\n\n'
            )
        else:
            sse = (
                'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","type":"message","role":"assistant","model":"claude-sonnet-4-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":120,"cache_creation_input_tokens":0,"cache_read_input_tokens":950,"output_tokens":1}}}\n\n'
                'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n'
                'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"cached ok"}}\n\n'
                'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n'
                'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":8}}\n\n'
                'event: message_stop\ndata: {"type":"message_stop"}\n\n'
            )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    anth_rt = AgentRuntime(
        store=anth_store,
        config_mgr=anth_cfg,
        llm=LLMClient(transport=httpx.MockTransport(mock_anth)),
        approvals=ApprovalHub(),
        skills=SkillManager(tmp_path / "anth_data", ROOT),
        mcp=MCPManager(anth_store, ROOT),
    )
    try:
        res_anth = asyncio.run(
            anth_rt.run_chat_react(
                {
                    "scope": "",
                    "messages": [{"role": "user", "text": "List threads"}],
                    "agent": True,
                },
                session_id="cache_anth_1",
                session_key="",
                emit=_noop_emit,
            )
        )
        assert len(anth_reqs) == 2
        for body in anth_reqs:
            assert body["system"][0].get("cache_control") == {"type": "ephemeral"}
            assert body["tools"][-1].get("cache_control") == {"type": "ephemeral"}
            assert 2 <= _count_cache_markers(body) <= 4
            assert not _has_empty_cached_text(body)
        assert res_anth["usage"]["cachedTokens"] == 950
        assert res_anth["usage"]["promptTokens"] == 1070
        bd = res_anth["usage"]["breakdown"]
        assert bd["system"] + bd["history"] + bd["tools"] == res_anth["usage"]["promptTokens"]

        # Verify clean fallback when an Anthropic-compatible proxy rejects cache_control with HTTP 400.
        anth_reqs.clear()
        anth_mode["fail_first_cc"] = True
        anth_mode["step"] = 1
        res_fb = asyncio.run(
            anth_rt.run_chat_react(
                {"scope": "", "messages": [{"role": "user", "text": "Fallback check"}], "agent": True},
                session_id="cache_anth_fb",
                session_key="",
                emit=_noop_emit,
            )
        )
        assert len(anth_reqs) == 2
        assert _count_cache_markers(anth_reqs[0]) > 0
        assert _count_cache_markers(anth_reqs[1]) == 0
        assert res_fb["text"] == "cached ok"

        # Verify cumulative message_delta usage does not double-count message_start tokens.
        anth_reqs.clear()
        anth_mode["fail_first_cc"] = False
        anth_mode["step"] = 0

        def mock_anth_cum(request: httpx.Request) -> httpx.Response:
            anth_reqs.append(json.loads(request.content.decode("utf-8")))
            sse = (
                'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_3","type":"message","role":"assistant","model":"claude-sonnet-4-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":120,"cache_creation_input_tokens":0,"cache_read_input_tokens":950,"output_tokens":1}}}\n\n'
                'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n'
                'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"cum ok"}}\n\n'
                'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n'
                'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"input_tokens":120,"cache_creation_input_tokens":0,"cache_read_input_tokens":950,"output_tokens":9}}\n\n'
                'event: message_stop\ndata: {"type":"message_stop"}\n\n'
            )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

        anth_rt_cum = AgentRuntime(
            store=anth_store,
            config_mgr=anth_cfg,
            llm=LLMClient(transport=httpx.MockTransport(mock_anth_cum)),
            approvals=ApprovalHub(),
            skills=SkillManager(tmp_path / "anth_data", ROOT),
            mcp=MCPManager(anth_store, ROOT),
        )
        res_cum = asyncio.run(
            anth_rt_cum.run_chat_react(
                {"scope": "", "messages": [{"role": "user", "text": "Cumulative check"}], "agent": True},
                session_id="cache_anth_cum",
                session_key="",
                emit=_noop_emit,
            )
        )
        assert res_cum["usage"]["promptTokens"] == 1070
        assert res_cum["usage"]["cachedTokens"] == 950
        assert res_cum["usage"]["lastOutputTokens"] == 9
    finally:
        anth_store.close()

    # 3. OpenAI prompt_cache_key routing + HTTP 400 fallback.
    oai_store = Store(tmp_path / "oai_cache", force_file_vault=True)
    oai_cfg = ConfigManager(oai_store, ROOT)
    oai_cfg.upsert_provider(
        {
            "id": "openai",
            "name": "OpenAI",
            "kind": "openai_compat",
            "baseUrl": "https://api.openai.com/v1",
            "apiKey": "sk-oai-test",
            "defaultModel": "gpt-5.4",
        },
        activate=True,
    )
    oai_reqs: list[dict[str, Any]] = []
    oai_fail = {"once": True}

    def mock_oai(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        oai_reqs.append(body)
        if oai_fail["once"] and "prompt_cache_key" in body:
            oai_fail["once"] = False
            return httpx.Response(400, json={"error": {"message": "Unknown parameter: prompt_cache_key"}})
        sse = (
            'data: {"choices":[{"delta":{"content":"oai ok"}}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":300,"completion_tokens":6}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    oai_rt = AgentRuntime(
        store=oai_store,
        config_mgr=oai_cfg,
        llm=LLMClient(transport=httpx.MockTransport(mock_oai)),
        approvals=ApprovalHub(),
        skills=SkillManager(tmp_path / "oai_data", ROOT),
        mcp=MCPManager(oai_store, ROOT),
    )
    try:
        res_oai = asyncio.run(
            oai_rt.run_chat_react(
                {"scope": "", "messages": [{"role": "user", "text": "Hello"}], "agent": True},
                session_id="cache_oai_1",
                session_key="",
                emit=_noop_emit,
            )
        )
        assert len(oai_reqs) == 2
        assert str(oai_reqs[0].get("prompt_cache_key") or "").startswith("oc-")
        assert "prompt_cache_key" not in oai_reqs[1]
        assert res_oai["text"] == "oai ok"
    finally:
        oai_store.close()


def test_desktop_multimodal_large_image_unbounded_react_and_overlay(tmp_path: Path) -> None:
    import base64
    from backend.tools.desktop_overlay import DesktopOverlayHUD
    from backend.voice import LiveVoiceSession

    large_img = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff\xe0" + b"A" * 48_000).decode("ascii")
    assert len(large_img) > 60_000

    class _FakeDriver:
        def foreground_app(self) -> dict[str, Any]:
            return {"hwnd": 1, "pid": 1, "appId": "notepad.exe"}

        def primary_bounds(self) -> tuple[int, int, int, int]:
            return (0, 0, 1920, 1080)

        def capture_screen(self, max_side: int = 1440, quality: int = 72, region: Any = None) -> dict[str, Any]:
            return {
                "width": 1920,
                "height": 1080,
                "imageWidth": 1440,
                "imageHeight": 810,
                "digest": "fake_digest_1",
                "dataUrl": large_img,
            }

    class _FakeUIA:
        def snapshot(self, named: bool = False) -> dict[str, Any]:
            return {"controls": [], "truncated": False}

        def close(self) -> None:
            return None

    app = create_app(data_dir=tmp_path / "mm_data", project_root=ROOT, mode="server", no_auth=True)
    app.state.config_mgr.upsert_provider(
        {
            "id": "custom",
            "name": "Mock",
            "kind": "openai_compat",
            "baseUrl": "https://mock/v1",
            "apiKey": "k",
            "defaultModel": "gpt-5.4",
        },
        activate=True,
    )
    from backend.tools.desktop_runtime import DesktopManager

    orig_desktop = app.state.desktop
    fake_desktop = DesktopManager(app.state.store, ROOT, driver=_FakeDriver(), uia=_FakeUIA())
    app.state.runtime.desktop = fake_desktop

    # 1. Verify large >60KB screenshot arrives as an intact multimodal image_url block (not clipped base64 text).
    mm_reqs: list[dict[str, Any]] = []
    mm_step = {"n": 0}

    def mock_mm(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        mm_reqs.append(body)
        mm_step["n"] += 1
        if mm_step["n"] == 1:
            sse = (
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"obs1","function":{"name":"desktop_observe","arguments":"{}"}}]}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n'
                "data: [DONE]\n\n"
            )
        else:
            sse = (
                'data: {"choices":[{"delta":{"content":"saw screen"}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
                "data: [DONE]\n\n"
            )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_mm))
    mm_events: list[dict[str, Any]] = []

    async def emit_mm(evt: dict[str, Any]) -> None:
        mm_events.append(evt)

    try:
        res_mm = asyncio.run(
            app.state.runtime.run_chat_react(
                {"scope": "", "messages": [{"role": "user", "text": "Look at screen"}], "agent": True},
                session_id="mm_large_1",
                session_key="",
                emit=emit_mm,
            )
        )
        assert res_mm["text"] == "saw screen"
        assert len(mm_reqs) == 2
        step2_msgs = mm_reqs[1]["messages"]
        tool_msgs = [m for m in step2_msgs if m["role"] == "tool"]
        assert tool_msgs and "_image_data_url" not in str(tool_msgs[0]["content"])
        assert "data:image/" not in str(tool_msgs[0]["content"])
        img_parts = [
            blk
            for m in step2_msgs
            if m["role"] == "user" and isinstance(m.get("content"), list)
            for blk in m["content"]
            if isinstance(blk, dict) and blk.get("type") == "image_url"
        ]
        assert len(img_parts) == 1
        assert img_parts[0]["image_url"]["url"] == large_img
        tool_traces = [e["tool_result"] for e in mm_events if "tool_result" in e]
        assert tool_traces and "data:image/" not in str(tool_traces[0].get("output") or "")
        # Desktop overlay lease clears automatically once turn completes.
        assert fake_desktop.overlay.current_state()["visible"] is False

        # 2. Verify LiveVoiceSession._run_react_desktop sends an initial real multimodal screenshot on Step 1.
        voice_reqs: list[dict[str, Any]] = []

        def mock_voice(request: httpx.Request) -> httpx.Response:
            voice_reqs.append(json.loads(request.content.decode("utf-8")))
            sse = (
                'data: {"choices":[{"delta":{"content":"voice saw screen"}}]}\n\n'
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
                "data: [DONE]\n\n"
            )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

        app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_voice))

        class _DummyWS:
            def __init__(self) -> None:
                self.sent: list[dict[str, Any]] = []

            async def send_json(self, payload: dict[str, Any]) -> None:
                self.sent.append(payload)

        v_session = LiveVoiceSession(
            websocket=_DummyWS(),
            voice_cfg=app.state.voice_cfg,
            desktop=fake_desktop,
            runtime=app.state.runtime,
            approvals=app.state.approvals,
            session_id="voice_mm_1",
        )
        asyncio.run(v_session._run_react_desktop("What is on screen?", scope=""))
        assert len(voice_reqs) == 1
        v_img_parts = [
            blk
            for m in voice_reqs[0]["messages"]
            if m["role"] == "user" and isinstance(m.get("content"), list)
            for blk in m["content"]
            if isinstance(blk, dict) and blk.get("type") == "image_url"
        ]
        assert len(v_img_parts) == 1 and v_img_parts[0]["image_url"]["url"] == large_img

        # 3. Verify ReAct executes >60 steps cleanly with no step limit or notice.
        loop_count = {"n": 0}

        def mock_unbounded(request: httpx.Request) -> httpx.Response:
            loop_count["n"] += 1
            if loop_count["n"] <= 65:
                cid = f"u_{loop_count['n']}"
                sse = (
                    f'data: {{"choices":[{{"delta":{{"tool_calls":[{{"index":0,"id":"{cid}","function":{{"name":"thread_list","arguments":"{{}}"}}}}]}}}}]}}\n\n'
                    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n'
                    "data: [DONE]\n\n"
                )
            else:
                sse = (
                    'data: {"choices":[{"delta":{"content":"all 65 done"}}]}\n\n'
                    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
                    "data: [DONE]\n\n"
                )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

        app.state.runtime.llm = LLMClient(transport=httpx.MockTransport(mock_unbounded))
        res_unb = asyncio.run(
            app.state.runtime.run_chat_react(
                {"scope": "", "messages": [{"role": "user", "text": "Loop 65 times"}], "agent": True},
                session_id="unbounded_65",
                session_key="",
                emit=emit_mm,
            )
        )
        assert loop_count["n"] == 66
        assert res_unb["text"] == "all 65 done"
        assert "最大执行步数" not in res_unb["text"]
        assert len(res_unb["traces"]) == 65

        # 4. Verify overlay lease priority, cancel endpoint, and agent_config omitting maxSteps.
        hud = DesktopOverlayHUD()
        hud.set_lease("voice", "Voice", "listening", tone="voice")
        assert hud.current_state()["key"] == "voice"
        hud.set_lease("desktop", "Desktop", "clicking", tone="active")
        assert hud.current_state()["key"] == "desktop"
        hud.clear_lease("desktop")
        assert hud.current_state()["key"] == "voice"
        hud.clear_lease("voice")
        assert hud.current_state()["visible"] is False

        with TestClient(app) as client:
            cfg_resp = client.post("/api/agent/command", json={"action": "agent_config", "configOp": {"op": "get"}})
            assert cfg_resp.status_code == 200
            assert "maxSteps" not in cfg_resp.json()
            orig_desktop.overlay.set_lease("desktop", "Desktop", "running", tone="active")
            cancel_resp = client.post("/api/agent/command", json={"action": "desktop", "desktopOp": {"op": "cancel"}})
            assert cancel_resp.status_code == 200 and cancel_resp.json()["ok"] is True
            assert orig_desktop.overlay.current_state()["visible"] is False
    finally:
        fake_desktop.close()
        app.state.store.close()


def test_context_usage_stream_dedupe_retry_and_ollama_defaults(tmp_path: Path) -> None:
    from langchain_core.messages import HumanMessage
    from backend.agent import AgentRuntime, _estimate_request_tokens, _lc_messages_to_estimate_dicts
    from backend.approval import ApprovalHub
    from backend.config import ProviderConfig, model_context_window
    from backend.tools.mcp_manager import MCPManager
    from backend.tools.skills import SkillManager

    # 1. Local Ollama defaults to 32K even for cloud 1M family names, unless discovered or overridden.
    assert model_context_window("llama4:scout", "ollama") == 32_768
    assert model_context_window("llama4:scout") == 1_000_000
    assert model_context_window("llama4:scout", "ollama", 0, {"llama4:scout": 131_072}) == 131_072

    # 2. Multimodal fallback estimation counts image blocks as ~1000 tokens each.
    mm_msgs = [
        HumanMessage(
            content=[
                {"type": "text", "text": "describe"},
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,AAAA"}},
                {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "BBBB"}},
            ]
        )
    ]
    est_mm = _estimate_request_tokens(_lc_messages_to_estimate_dicts(mm_msgs), None)
    assert est_mm >= 2000

    async def _noop_emit(_evt: dict[str, Any]) -> None:
        pass

    # 3. Cumulative OpenAI-compat usage emitted on 5 delta chunks + final chunk must NOT multiply.
    oai_store = Store(tmp_path / "ctx_dedupe_oai", force_file_vault=True)
    oai_cfg = ConfigManager(oai_store, ROOT)
    oai_cfg.upsert_provider(
        {
            "id": "openai",
            "name": "OpenAI",
            "kind": "openai_compat",
            "baseUrl": "https://api.openai.com/v1",
            "apiKey": "sk-test",
            "defaultModel": "gpt-5.4",
            "modelContextWindows": {"gpt-5.4": 512_000},
        },
        activate=True,
    )
    oai_reqs: list[dict[str, Any]] = []
    retry_flag = {"fail": True}

    def mock_cum_oai(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        oai_reqs.append(body)
        if retry_flag["fail"] and "prompt_cache_key" in body:
            retry_flag["fail"] = False
            return httpx.Response(400, json={"error": {"message": "Unknown parameter: prompt_cache_key"}})
        lines = []
        for i in range(1, 6):
            lines.append(
                f'data: {{"choices":[{{"delta":{{"content":"t{i} "}}}}],"usage":{{"prompt_tokens":3000,"completion_tokens":{i * 10},"prompt_tokens_details":{{"cached_tokens":1200}}}}}}\n\n'
            )
        lines.append(
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3000,"completion_tokens":55,"prompt_tokens_details":{"cached_tokens":1500}}}\n\n'
        )
        lines.append("data: [DONE]\n\n")
        return httpx.Response(200, text="".join(lines), headers={"content-type": "text/event-stream"})

    oai_rt = AgentRuntime(
        store=oai_store,
        config_mgr=oai_cfg,
        llm=LLMClient(transport=httpx.MockTransport(mock_cum_oai)),
        approvals=ApprovalHub(),
        skills=SkillManager(tmp_path / "d1", ROOT),
        mcp=MCPManager(oai_store, ROOT),
    )
    try:
        res_oai = asyncio.run(
            oai_rt.run_chat_react(
                {"scope": "", "messages": [{"role": "user", "text": "Count"}], "agent": True},
                session_id="ctx_dedupe_1",
                session_key="",
                emit=_noop_emit,
            )
        )
        # Retry dropped prompt_cache_key while keeping stream_options.include_usage enabled.
        assert len(oai_reqs) == 2
        assert "prompt_cache_key" not in oai_reqs[1]
        assert (oai_reqs[1].get("stream_options") or {}).get("include_usage") is True
        u = res_oai["usage"]
        assert u["estimated"] is False
        assert u["promptTokens"] == 3000
        assert u["lastOutputTokens"] == 55
        assert u["contextTokens"] == 3055
        assert u["cachedTokens"] == 1500
        assert u["contextLimit"] == 512_000

        # resolve_llm with session_key preserves discovered model_context_windows.
        resolved_cfg, _ = oai_cfg.resolve_llm(provider_id="openai", session_key="sk-override")
        assert resolved_cfg is not None
        assert resolved_cfg.model_context_windows.get("gpt-5.4") == 512_000
    finally:
        oai_store.close()

    # 4. Anthropic message_delta omitting cache_read_input_tokens preserves message_start total input_tokens.
    anth_store = Store(tmp_path / "ctx_anth_merge", force_file_vault=True)
    anth_cfg = ConfigManager(anth_store, ROOT)
    anth_cfg.upsert_provider(
        {
            "id": "anthropic",
            "name": "Anthropic",
            "kind": "anthropic",
            "baseUrl": "https://api.anthropic.com",
            "apiKey": "sk-ant-test",
            "defaultModel": "claude-sonnet-5-5",
        },
        activate=True,
    )

    def mock_anth_partial_delta(request: httpx.Request) -> httpx.Response:
        sse = (
            'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_p1","type":"message","role":"assistant","content":[],"model":"claude-sonnet-5-5","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":200,"cache_creation_input_tokens":0,"cache_read_input_tokens":1800,"output_tokens":0}}}\n\n'
            'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n'
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n'
            'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n'
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"input_tokens":200,"output_tokens":12}}\n\n'
            'event: message_stop\ndata: {"type":"message_stop"}\n\n'
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    anth_rt = AgentRuntime(
        store=anth_store,
        config_mgr=anth_cfg,
        llm=LLMClient(transport=httpx.MockTransport(mock_anth_partial_delta)),
        approvals=ApprovalHub(),
        skills=SkillManager(tmp_path / "d2", ROOT),
        mcp=MCPManager(anth_store, ROOT),
    )
    try:
        res_anth = asyncio.run(
            anth_rt.run_chat_react(
                {"scope": "", "messages": [{"role": "user", "text": "Hi"}], "agent": True},
                session_id="ctx_anth_1",
                session_key="",
                emit=_noop_emit,
            )
        )
        assert res_anth["usage"]["promptTokens"] == 2000
        assert res_anth["usage"]["cachedTokens"] == 1800
        assert res_anth["usage"]["lastOutputTokens"] == 12
    finally:
        anth_store.close()

    # 5. build_status exposes non-secret providerContexts metadata and resolves custom-id Ollama to 32K.
    app = create_app(data_dir=tmp_path / "ctx_status_meta", project_root=ROOT, mode="server", no_auth=True)
    app.state.config_mgr.upsert_provider(
        {
            "id": "local_box",
            "name": "Local Box",
            "kind": "ollama",
            "baseUrl": "http://127.0.0.1:11434/v1",
            "defaultModel": "llama4:scout",
        },
        activate=True,
    )
    app.state.config_mgr.upsert_provider(
        {
            "id": "custom_api",
            "name": "Custom API",
            "kind": "openai_compat",
            "baseUrl": "https://mock/v1",
            "apiKey": "secret-should-not-leak",
            "defaultModel": "my-model",
            "contextWindow": 262_144,
            "modelContextWindows": {"my-model": 131_072},
        },
        activate=False,
    )
    try:
        with TestClient(app) as client:
            st = client.get("/api/state?after=0").json()["status"]
            assert st["activeContextLimit"] == 32_768
            pctx = st["providerContexts"]
            assert pctx["local_box"]["kind"] == "ollama"
            assert pctx["custom_api"]["contextWindow"] == 262_144
            assert pctx["custom_api"]["modelContextWindows"]["my-model"] == 131_072
            assert "secret-should-not-leak" not in json.dumps(pctx)
    finally:
        app.state.store.close()
