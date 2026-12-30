"""Command line: demo, helper, mcp, prompt, add, worker, build-site, check-model."""

from __future__ import annotations

import argparse
import logging
import sys
import time
from pathlib import Path

from .config import Settings
from .graph import PERSONAL_SCOPES, STORE_SCOPES, GraphClient, MicrosoftSignIn
from .llm import get_provider

log = logging.getLogger("playbook")


def _demo(args: argparse.Namespace, settings: Settings) -> None:
    import socket
    import threading
    import webbrowser

    import httpx
    import uvicorn

    from .server import create_app

    url = f"http://127.0.0.1:{args.port}"
    with socket.socket() as probe:
        busy = probe.connect_ex(("127.0.0.1", args.port)) == 0
    if busy:
        try:
            ours = httpx.get(f"{url}/connected/config.json", timeout=3).json() == {"mode": "demo"}
        except (httpx.HTTPError, ValueError):
            ours = False
        if not ours:
            raise SystemExit(f"Another program is using port {args.port}. Close it, or choose another with --port.")
        log.info("The Playbook is already running at %s", url)
        if args.open:
            webbrowser.open(url)
        return
    log.info("The Playbook is running with sample data at %s", url)
    log.info("Keep this window open while you work. Close it, or press Ctrl+C, to quit.")
    if args.open:
        threading.Timer(1.5, webbrowser.open, [url]).start()
    uvicorn.run(create_app(args.data, settings, args.port), host="127.0.0.1", port=args.port, log_level="warning")


def _worker(args: argparse.Namespace, settings: Settings) -> None:
    from .store import SharePointStore
    from .worker import Services, run_pending

    settings.require_sharepoint()
    sign_in = MicrosoftSignIn(settings.tenant_id, settings.client_id)
    graph: GraphClient = sign_in.client(STORE_SCOPES)
    me = graph.get("/me?$select=mail,userPrincipalName")
    user = (me.get("mail") or me["userPrincipalName"]).lower()
    store = SharePointStore(graph, settings.site_host, settings.site_path, settings.library)
    services = Services(settings=settings, graph=lambda: sign_in.client(PERSONAL_SCOPES))
    log.info("Signed in as %s. Waiting for jobs; press Ctrl+C to stop.", user)
    while True:
        try:
            handled = run_pending(store, user, services, shared=args.shared)
            if handled:
                log.info("Finished %s job(s)", handled)
        except Exception as error:
            if args.once:
                raise
            log.warning("Could not check for jobs (%s); trying again", type(error).__name__)
        if args.once:
            return
        time.sleep(args.interval)


def _build(args: argparse.Namespace, settings: Settings) -> None:
    from .site import build_site

    build_site(args.out, settings)
    log.info("Built %s", args.out)


def _check(args: argparse.Namespace, settings: Settings) -> None:
    provider = get_provider(settings)
    if not provider:
        raise SystemExit("PLAYBOOK_PROVIDER is not set, so no model is connected")
    provider.ask("Return only JSON.", 'Return exactly this: [{"ok": true}]')
    log.info("The %s model answered correctly", settings.provider)


def _helper(args: argparse.Namespace, settings: Settings) -> None:
    from . import helper

    helper.run(args.data, settings, args.page, args.open)


def _mcp(args: argparse.Namespace, settings: Settings) -> None:
    from .mcp import serve

    serve(args.data)


def _prompt(args: argparse.Namespace, settings: Settings) -> None:
    from .extract import context_prompt
    from .helper import Inbox

    sys.stdout.write(context_prompt(args.account or Inbox(args.data).accounts()) + "\n")


def _add(args: argparse.Namespace, settings: Settings) -> None:
    from .helper import Inbox
    from .llm import ModelError, parse_items

    text = sys.stdin.read() if str(args.file) == "-" else args.file.read_text("utf-8")
    try:
        kept, problems = Inbox(args.data).add(args.source, parse_items(text))
    except (ModelError, ValueError) as error:
        raise SystemExit(str(error)) from error
    for problem in problems:
        log.warning("Left out %s", problem)
    log.info("%s item(s) sent to your Playbook. They appear under Approvals while the helper is running.", kept)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    parser = argparse.ArgumentParser(prog="playbook")
    commands = parser.add_subparsers(required=True)

    demo = commands.add_parser("demo", help="run the full tool on this computer with sample data")
    demo.add_argument("--port", type=int, default=47331)
    demo.add_argument("--data", type=Path, default=Path.home() / ".account-playbook" / "demo")
    demo.add_argument("--open", action="store_true", help="open the page in your browser")
    demo.set_defaults(run=_demo)

    data = Path.home() / ".account-playbook" / "helper"
    helper = commands.add_parser("helper", help="connect Claude, other models and MCP tools to the browser Playbook")
    helper.add_argument("--page", default="https://punkrockquantum.github.io/Dinosaurs-Will-Die/demo/")
    helper.add_argument("--no-open", dest="open", action="store_false", help="do not open the page")
    helper.set_defaults(run=_helper, data=data)

    commands.add_parser("mcp", help="MCP server, so an AI assistant can send findings").set_defaults(
        run=_mcp, data=data
    )

    prompt = commands.add_parser("prompt", help="print the prompt to give an AI assistant")
    prompt.add_argument("account", nargs="*", help="account names; all your accounts if left out")
    prompt.set_defaults(run=_prompt, data=data)

    add = commands.add_parser("add", help="send an assistant's JSON answer to the browser Playbook")
    add.add_argument("file", type=Path, help="a file, or - to read what is piped in")
    add.add_argument("--source", default="Command line", help="where it came from")
    add.set_defaults(run=_add, data=data)

    worker = commands.add_parser("worker", help="run the jobs you start from the hosted dashboard")
    worker.add_argument("--shared", action="store_true", help="also run other people's non-personal jobs")
    worker.add_argument("--once", action="store_true", help="run waiting jobs, then stop")
    worker.add_argument("--interval", type=int, default=15, help="seconds between checks")
    worker.set_defaults(run=_worker)

    build = commands.add_parser("build-site", help="build the page for GitHub Pages")
    build.add_argument("--out", type=Path, default=Path("site"))
    build.set_defaults(run=_build)

    check = commands.add_parser("check-model", help="test the connection to the AI model")
    check.set_defaults(run=_check)

    args = parser.parse_args()
    args.run(args, Settings())
