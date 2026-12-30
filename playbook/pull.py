"""Pull account context and Playbook form fields directly from Claude Enterprise via the `claude` CLI."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from .extract import GATHER
from .fields import STEPS
from .llm import ClaudeCLI, ModelError

STEP_KEYS: tuple[str, ...] = ("relationship", "opportunity", "sites", "team")
STEP_BY_KEY: dict[str, dict[str, str]] = dict(zip(STEP_KEYS, STEPS, strict=True))


def step_prompt(step: dict[str, str], accounts: list[str]) -> str:
    """Fill in the `{scope}` placeholder for one curated Playbook step."""
    if not accounts:
        scope = "every customer account I work with"
    elif len(accounts) == 1:
        scope = f"the customer account {json.dumps(accounts[0], ensure_ascii=False)}"
    else:
        scope = "these customer accounts: " + json.dumps(accounts, ensure_ascii=False, separators=(",", ":"))
    return step["prompt"].replace("{scope}", scope)


def pull_with_claude(
    cli: ClaudeCLI,
    accounts: list[str],
    servers: list[str],
    step_keys: list[str] | None = None,
    on_progress: Callable[[str], None] | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Run the curated Playbook questions through Claude Enterprise's CLI.

    With account names, runs all chosen steps (default: all four) for each account.
    With no accounts, runs only the relationship step to discover customers.
    Returns `(items, errors)` so a single failed step does not discard the rest.
    """
    selected = [STEP_BY_KEY[k] for k in step_keys] if step_keys else list(STEPS)
    items: list[dict[str, Any]] = []
    errors: list[str] = []

    if not accounts:
        step = STEPS[0]
        if on_progress:
            on_progress("Asking Claude to find your customer accounts...")
        try:
            items.extend(cli.gather(GATHER, step_prompt(step, []), servers))
        except ModelError as error:
            errors.append(f"{step['about']}: {error}")
        return items, errors

    total = len(accounts) * len(selected)
    done = 0
    for account in accounts:
        for step in selected:
            done += 1
            if on_progress:
                on_progress(f"[{done}/{total}] {account}: {step['about']}...")
            try:
                items.extend(cli.gather(GATHER, step_prompt(step, [account]), servers))
            except ModelError as error:
                errors.append(f"{account}, {step['about']}: {error}")
    return items, errors
