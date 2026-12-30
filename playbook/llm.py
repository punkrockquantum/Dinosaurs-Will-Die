"""One interface for language models. Models get text and return JSON; they are never given tools
that can read files, run commands or change data."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx

from .config import Settings

DEFAULT_CLAUDE = "claude-sonnet-5-6"
SEARCH_LIMIT = 5


class ModelError(Exception):
    pass


@dataclass
class Research:
    items: list[dict[str, Any]]
    # Pages the search really returned, or None when the provider does not report them.
    urls: set[str] | None = field(default=None)


class Provider(Protocol):
    def ask(self, system: str, prompt: str) -> list[dict[str, Any]]: ...
    def research(self, system: str, prompt: str) -> Research: ...


def parse_items(text: str) -> list[dict[str, Any]]:
    """Read the JSON array in a model's answer, with or without a code fence."""
    match = re.search(r"\[\s*(?:\{.*\}\s*)?\]", text, re.DOTALL)
    try:
        value = json.loads(match.group(0)) if match else None
    except json.JSONDecodeError:
        value = None
    if not isinstance(value, list):
        raise ModelError("The model did not return the expected JSON list")
    return [item for item in value if isinstance(item, dict)]


class ClaudeCLI:
    """Uses the Claude command line that is already signed in on this computer."""

    def __init__(self, model: str = ""):
        self.model = model

    @staticmethod
    def _executable() -> str:
        executable = shutil.which("claude")
        if not executable:
            raise ModelError("The claude command is not installed on this computer")
        return executable

    def _run(self, system: str, prompt: str, tools: str, extra: list[str] | None = None) -> str:
        command = [
            self._executable(), "-p", "--output-format", "json", "--no-session-persistence",
            "--system-prompt", system, "--tools", tools,
        ]  # fmt: skip
        command += extra if extra is not None else ["--safe-mode", "--strict-mcp-config"]
        if tools:
            command += ["--allowedTools", tools]
        if self.model:
            command += ["--model", self.model]
        # Playbook secrets are not the CLI's business.
        env = {k: v for k, v in os.environ.items() if not k.startswith(("PLAYBOOK_", "CLARI_"))}
        with tempfile.TemporaryDirectory() as empty:
            try:
                done = subprocess.run(  # noqa: S603 - fixed command, prompt goes through stdin
                    command, input=prompt, capture_output=True, text=True, encoding="utf-8",
                    timeout=300, cwd=empty, env=env, check=False,
                )  # fmt: skip
            except subprocess.TimeoutExpired as error:
                raise ModelError("Claude took longer than five minutes") from error
        try:
            body = json.loads(done.stdout)
        except json.JSONDecodeError as error:
            raise ModelError(f"The claude command failed (exit code {done.returncode})") from error
        if done.returncode or body.get("is_error"):
            raise ModelError("Claude reported an error. Run `claude` once to check you are signed in.")
        return str(body.get("result", ""))

    def ask(self, system: str, prompt: str) -> list[dict[str, Any]]:
        return parse_items(self._run(system, prompt, ""))

    def research(self, system: str, prompt: str) -> Research:
        return Research(parse_items(self._run(system, prompt, "WebSearch")))

    def servers(self) -> list[str]:
        """The MCP servers and connectors already set up in Claude on this computer."""
        with tempfile.TemporaryDirectory() as empty:
            try:
                done = subprocess.run(  # noqa: S603 - fixed command
                    [self._executable(), "mcp", "list"], capture_output=True, text=True, encoding="utf-8",
                    timeout=90, cwd=empty, check=False,
                )  # fmt: skip
            except subprocess.TimeoutExpired as error:
                raise ModelError("Claude took too long to list its connections") from error
        return re.findall(r"^(\S.*?): .+ - .+$", done.stdout, re.MULTILINE)

    def gather(self, system: str, prompt: str, servers: list[str]) -> list[dict[str, Any]]:
        """Lets Claude use only the chosen servers. Its built-in tools, such as files and commands, stay off."""
        known = self.servers()
        if not servers or not set(servers) <= set(known):
            raise ModelError("Choose at least one of the connections set up in Claude on this computer")

        def rule(name: str) -> str:
            return "mcp__" + re.sub(r"[^a-zA-Z0-9_-]", "_", name)

        extra = ["--permission-mode", "dontAsk", "--allowedTools", ",".join(map(rule, servers))]
        if others := [rule(name) for name in known if name not in servers]:
            extra += ["--disallowedTools", ",".join(others)]
        return parse_items(self._run(system, prompt, "", extra))


def _post(client: httpx.Client, url: str, headers: dict[str, str], body: dict[str, Any]) -> dict[str, Any]:
    try:
        response = client.post(url, headers=headers, json=body)
        response.raise_for_status()
        return response.json()
    except httpx.HTTPStatusError as error:
        raise ModelError(f"The model service returned {error.response.status_code}") from error
    except (httpx.HTTPError, ValueError) as error:
        raise ModelError("The model service could not be reached") from error


class ClaudeAPI:
    def __init__(self, key: str, model: str = "", client: httpx.Client | None = None):
        if not key:
            raise ModelError("Set ANTHROPIC_API_KEY to use the Claude API")
        self._headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
        self.model = model or DEFAULT_CLAUDE
        self._client = client or httpx.Client(timeout=300)

    def _send(self, system: str, prompt: str, tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
        messages: list[dict[str, Any]] = [{"role": "user", "content": prompt}]
        blocks: list[dict[str, Any]] = []
        for _ in range(4):
            body: dict[str, Any] = {"model": self.model, "max_tokens": 8000, "system": system, "messages": messages}
            if tools:
                body["tools"] = tools
            reply = _post(self._client, "https://api.anthropic.com/v1/messages", self._headers, body)
            blocks += reply["content"]
            if reply.get("stop_reason") == "max_tokens":
                raise ModelError("The model's answer was cut off; try a shorter date range")
            if reply.get("stop_reason") != "pause_turn":
                return blocks
            messages = [messages[0], {"role": "assistant", "content": blocks}]
        raise ModelError("The search did not finish")

    @staticmethod
    def _text(blocks: list[dict[str, Any]]) -> str:
        return "".join(b.get("text", "") for b in blocks if b.get("type") == "text")

    def ask(self, system: str, prompt: str) -> list[dict[str, Any]]:
        return parse_items(self._text(self._send(system, prompt, [])))

    def research(self, system: str, prompt: str) -> Research:
        tool = {"type": "web_search_20250305", "name": "web_search", "max_uses": SEARCH_LIMIT}
        blocks = self._send(system, prompt, [tool])
        urls: set[str] = set()
        for block in blocks:
            if block.get("type") == "web_search_tool_result" and isinstance(block.get("content"), list):
                urls |= {r["url"] for r in block["content"] if r.get("url")}
        return Research(parse_items(self._text(blocks)), urls)


class OpenAICompatible:
    """Any service with the common chat-completions format: Azure OpenAI, a gateway, or a local model."""

    def __init__(self, url: str, key: str, model: str, client: httpx.Client | None = None):
        local = url.startswith(("http://127.0.0.1", "http://localhost"))
        if not model or not (url.startswith("https://") or local):
            raise ModelError("Set PLAYBOOK_MODEL_URL (https) and PLAYBOOK_MODEL for this provider")
        self._url = url.rstrip("/") + "/chat/completions"
        self._headers = {"Authorization": f"Bearer {key}", "api-key": key} if key else {}
        self.model = model
        self._client = client or httpx.Client(timeout=300)

    def ask(self, system: str, prompt: str) -> list[dict[str, Any]]:
        messages = [{"role": "system", "content": system}, {"role": "user", "content": prompt}]
        body = _post(self._client, self._url, self._headers, {"model": self.model, "messages": messages})
        try:
            return parse_items(body["choices"][0]["message"]["content"] or "")
        except (KeyError, IndexError) as error:
            raise ModelError("The model service sent an unexpected answer") from error

    def research(self, system: str, prompt: str) -> Research:
        raise ModelError("Web research needs the claude-cli or anthropic provider")


def get_provider(settings: Settings) -> Provider | None:
    match settings.provider:
        case "none" | "":
            return None
        case "claude-cli":
            return ClaudeCLI(settings.model)
        case "anthropic":
            return ClaudeAPI(settings.anthropic_key, settings.model)
        case "openai-compatible":
            return OpenAICompatible(settings.model_url, settings.model_key, settings.model)
    raise ModelError("PLAYBOOK_PROVIDER must be none, claude-cli, anthropic or openai-compatible")
