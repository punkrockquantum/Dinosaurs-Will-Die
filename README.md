# Dinosaurs-Will-Die

Account intelligence dashboard built around the **Multi-Site Opportunity Playbook V7.2**. It covers
opportunity setup, sites and map, pursuit team, tasks, global assessment, closure, document
templates, and print/PDF output — extended with a Python intelligence and operations engine.

Ultimately, this is a commercial tool that assimilates data from multiple enterprise sources and
runs agents across an account team to identify opportunities for strengthening partnerships and
commercial outcomes. As AI evolves, so does the complexity of infrastructure; this tool provides
the business intelligence and operational strength to outpace the market.

The repository contains only the blank template and made-up sample data.

## Two ways to use it

- **Offline:** `index.html` (or the standalone executable in `dist/`) is a single self-contained
  page with no external calls.
- **Connected:** the same HTML UI wrapped with Microsoft single sign-on, a shared account dashboard
  backed by SharePoint, automated data pulls, sense checks, super-user approvals, a relationship
  heat score, recommended actions, and PowerPoint/Word account plan generation.

## Connected capabilities

- **Sign-in & roles:** Microsoft Entra ID single sign-on with Viewer, Contributor, and Super-user
  roles enforced by SharePoint folder permissions.
- **Data connectors:** per-user Office 365 (Outlook mail, Teams chats, calendar, OneDrive/SharePoint
  Excel files), Clari opportunities, Excel report uploads, and a plug-in entry point for adding
  more sources.
- **One-click company research:** searches public web sources for recent news, leadership changes,
  expansion, and risks, and queues cited findings for review.
- **AI models:** supports the Claude CLI (`claude-cli`), the Claude API (`anthropic`), or any
  OpenAI-compatible endpoint (`openai-compatible`). Web research requires `claude-cli` or
  `anthropic`.
- **Sense checks & super-user approval:** every incoming item is checked for date freshness,
  source strength, account relevance, and conflicts with approved data. Only extracted facts, a
  short excerpt (up to 300 characters), the date, and a link to the original are stored. Nothing
  reaches the dashboard until a super-user approves it.
- **Relationship heat score & actions:** calculates a transparent 0–100 relationship score,
  generates evidence-backed recommended actions, and tracks score movement as actions are
  completed.
- **Account plans:** generates PowerPoint (`.pptx`) and Word (`.docx`) account planning documents
  from approved data only.

## Install

Use the install page: **https://punkrockquantum.github.io/Dinosaurs-Will-Die/**

Click **Open in browser** to use it with nothing to install; see [Browser workspace](#browser-workspace).
To run the local app on your computer, download the installer for Windows, Mac or Linux and open it. It installs
[uv](https://docs.astral.sh/uv/) if it is missing, then the Playbook, a shortcut, and start it with
sample data. No administrator rights are needed. The installers are not code-signed, so Windows may
warn first, and a Mac needs **System Settings > Privacy & Security > Open Anyway** the first time.

To update, install again. To remove it, run `uv tool uninstall account-playbook` and delete the
shortcut.

## Browser workspace

**https://punkrockquantum.github.io/Dinosaurs-Will-Die/demo/** runs entirely in your browser. Choose
**Start my workspace** for your own accounts, or **Explore sample data**.

- **Overview** shows every account, all open opportunities, and a map of how accounts depend on each
  other. Links you confirm are solid; links suggested from shared places, owners, contacts or
  mentions are dashed; links to an account with an open high risk are red.
- **Pull from Copilot** asks Copilot from inside the dashboard and brings the answers back. It asks four
  ready-made questions about each account: the relationship, the opportunity, the sites and requirements,
  and the team and actions. If you have no accounts yet, it finds the customers you work with.
  - **Filling in the Playbook:** approved answers fill the matching fields on the Playbook tabs. Statuses
    that record a check, an approval or a customer's acceptance are never filled in for you.
  - **Before the first pull,** IT must approve the page once
    ([setup guide](docs/SETUP.md#one-click-copilot)). The page gives you the request to send them.
- **Claude Enterprise CLI (`playbook pull`):** pulls the same four curated Playbook questions directly
  through your signed-in `claude` CLI and its connected MCP tools, without needing Microsoft/Copilot
  approval. Results are queued for **Approvals** in the dashboard (run `playbook helper` to load them
  into the browser, or pass `--out -` for JSON):
  ```bash
  playbook pull --list-servers
  playbook pull "Acme Labs" --server "claude.ai Microsoft 365"
  ```
- **Connections** is where you connect sources:

  | Source | What you need |
  | --- | --- |
  | Outlook, Teams chats and calendar | Two IDs from IT, who register the app once ([setup guide](docs/SETUP.md#browser-workspace-only)) |
  | Clari | A Clari API key, and the opportunity IDs under **Edit details** on each account |
  | Copilot | IT approval, once ([setup guide](docs/SETUP.md#one-click-copilot)) |
  | AI model (web research, message reading, suggested actions) | A Claude or OpenAI API key |
  | Other systems, through MCP | A Claude or OpenAI key, the MCP server's address, and the tools it may use |
  | Claude Enterprise sign-in, a company AI service, scripts | The [Playbook Helper](docs/SETUP.md#playbook-helper), which is included in the installer |
  | Spreadsheets | An `.xlsx` or `.csv` file; one with an `Account` column adds all your accounts |

- **Refresh:** Microsoft 365 and Clari are read every five minutes while the page is open and visible.
  Spreadsheets update only when you import them again.
- **Approval:** anything pulled in waits under **Approvals** before it reaches the dashboard.
  Copilot and AI searches run only when you click.
- **Without an AI model,** messages are only searched for key phrases. With one, the text of messages
  that mention an account is sent to that service, so check that your company allows this.
- **Storage:** accounts are saved unencrypted in that browser, on that computer, and are lost if you
  clear browsing data. Use **Download a backup**, or add a SharePoint site for confidential or team
  data. API keys are never saved; enter them again after a reload.
- PowerPoint and Word plans still need the installed version or a shared worker.

## Quick start: connected demo from this repository

Requires [uv](https://docs.astral.sh/uv/). No Microsoft, Clari, or AI accounts are needed — the
demo runs locally with sample data and a simulated sign-in.

```bash
uv run playbook demo
```

Open `http://127.0.0.1:47331` and pick a role (`Super-user`, `Contributor`, or `Viewer`). Open an
account, run **Research the company**, **Update from my Office 365**, or **Suggest actions**, then
review the queued items under **Approvals**. Delete `.account-playbook/demo` in
your home folder to reset the demo.

To test with a real model in demo mode, set `PLAYBOOK_PROVIDER` to `claude-cli` (uses your local
signed-in `claude` CLI) or `anthropic` (with `ANTHROPIC_API_KEY`).

## Quick start: offline executable

Download the build for your platform from [`dist/`](dist):

| Platform | File |
| --- | --- |
| Windows (x64) | `multi-site-playbook-windows-x64.exe` |
| macOS (Apple silicon) | `multi-site-playbook-macos-apple-silicon.tar.gz` |
| macOS (Intel) | `multi-site-playbook-macos-intel.tar.gz` |
| Linux (x64) | `multi-site-playbook-linux-x64.tar.gz` |

Unpack `.tar.gz` archives, then run the executable. The Playbook opens in your browser on
`127.0.0.1:47321` (`-port` changes it, `-no-browser` skips opening a browser). Keep the terminal
window open while working and close it to quit.

The executables are not code-signed, so Windows SmartScreen or macOS Gatekeeper may warn on first
launch. Checksums are in `dist/SHA256SUMS.txt`. You can also open `index.html` directly in Edge or
Chrome.

## Connecting to Microsoft 365, Clari, and hosting

See [docs/SETUP.md](docs/SETUP.md) for the full setup guide covering Entra ID app registration,
SharePoint library permissions, publishing the static page (GitHub Pages or an internal web
server), and running the worker.

CLI commands:

```bash
uv run playbook demo         # local demo with sample data
uv run playbook worker       # run queued jobs for your signed-in account (--shared for team jobs)
uv run playbook build-site   # build the static hosted page into site/
uv run playbook check-model  # verify the configured AI model connection
uv run playbook helper       # connect this computer's Claude sign-in and tools to the browser workspace
uv run playbook mcp          # MCP server that lets an assistant send findings
uv run playbook prompt       # print the canned prompt for any assistant
uv run playbook add FILE     # send in an assistant's answer ("-" reads standard input)
```

## Reference

### Relationship heat score

A weighted average out of 100:

| Component | Weight |
| --- | --- |
| Engagement | 25% |
| Sentiment | 20% |
| Stakeholders | 20% |
| Commercial momentum | 15% |
| Risk position | 10% |
| Action delivery | 10% |

Components without data are excluded, and no score is shown until at least 50% of the weight is
covered. The formula is a starting point; update `playbook/scoring.py` and
`playbook/web/logic.js` together (a test fails if they diverge).

### Excel reports

The importer scans the first 15 rows for a header row containing a name/title column and at least
one other known column (such as `Account Name`, `Stage`, `Amount`, `Role`, `Severity`, `Owner`,
`Close Date`, or `Last Modified`). Rows for other accounts are skipped. See
`playbook/connectors/excel.py` for all recognised column names.

### Adding a data source

Implement a class with `pull(account, context)` returning facts or messages (see
`playbook/connectors/base.py`), register it under `playbook.connectors` in `pyproject.toml`, add
its name to `Request.type` in `playbook/models.py`, and add a trigger button in
`playbook/web/connected.js`.

## Data and security notes

- **Offline mode:** **Save Draft** stores data in your browser's local storage for that origin;
  drafts saved from `index.html` opened as a file do not carry over to the executable (use **Export
  JSON** / **Import** to move them).
- **Browser workspace:** account data stays in your browser unless you add a SharePoint site.
- **Connected mode:** account data stays in your SharePoint library behind Microsoft sign-in. See
  [docs/SETUP.md](docs/SETUP.md) for privacy and permission details.
- **Public repository:** do not commit exported customer JSON or API keys.

## Repository layout & development

- `index.html` — standalone Playbook V7.2 UI (unchanged)
- `source-archive/` — original Markdown source parts and `reconstruct.py`
- `main.go`, `main_test.go`, `build.sh`, `dist/` — offline Go launcher and cross-platform builds
- `playbook/` — Python library, connectors, worker, document generator, and connected UI panel
- `tests/` — Python and browser-parity test suite
- `docs/SETUP.md` — Microsoft 365, SharePoint, and hosting guide
- `installer/` — install page, Windows and Mac/Linux installers, and `build.py`, which assembles them
- `.github/workflows/pages.yml` — tests the installers on Windows, macOS and Linux, then publishes

Run the Python checks:

```bash
uv run pytest
uv run ruff check .
```

Run the Go tests and rebuild `dist/` (Go 1.22+):

```bash
go test ./...
go run .
./build.sh
```

A Go test pins `index.html` to the published V7.2 SHA256. Update the hash in `main_test.go` only
when changing `index.html` intentionally.

## License

Apache 2.0 — see [LICENSE](LICENSE).
