# Dinosaurs-Will-Die

Account intelligence dashboard: the Multi-Site Opportunity Playbook V7.2. It covers opportunity
setup, sites and map, team, tasks, assessment, closure, document templates, and print or PDF output.

There are two ways to use it:

- **Offline:** `index.html`, or the executable, is a single self-contained page with no external
  calls.
- **Connected:** the same page plus Microsoft sign-in, a shared account dashboard, data from
  Office 365, Excel, Clari and the web, super-user approval, a relationship score, recommended
  actions, and PowerPoint and Word account plans.

The repository contains only the blank template and made-up sample data.

This tool will be further developed to integrate with various enterprise applications via API. 

Ultimately, this is a commercial tool that can assimilate data from multiple sources and run agents across multiple users from a typical account team. The goal is to identify opportunities for strengthening partnership and commercial opportunities for both partners via an automated intelligence and operations engine.

As AI evolves, so does the complexity of infrastructure and therefore this tool provides business intelligence and operational strength to outpace the market.

## Run it

Download the file for your computer from [`dist/`](dist):

| Computer | File |
| --- | --- |
| Windows | `multi-site-playbook-windows-x64.exe` |
| Mac (Apple silicon) | `multi-site-playbook-macos-apple-silicon.tar.gz` |
| Mac (Intel) | `multi-site-playbook-macos-intel.tar.gz` |
| Linux | `multi-site-playbook-linux-x64.tar.gz` |

Unpack it if it is a `.tar.gz`, then run the program. The Playbook opens in your browser. Keep the
program's window open while you work, and close it to quit.

The executables are not code-signed, so Windows SmartScreen or macOS Gatekeeper may warn on first
launch. `dist/SHA256SUMS.txt` lists checksums. You can also skip the executable and open
`index.html` directly in Edge or Chrome.

## Try the connected version

You need [uv](https://docs.astral.sh/uv/). No accounts or keys are needed: the demo uses sample
data and a pretend sign-in.

```bash
uv run playbook demo
```

Open http://127.0.0.1:47331 and choose a role. Open an account, use **Research the company** or
**Update from my Office 365**, then review the results under **Approvals**. Nothing reaches the
dashboard until a super-user approves it. Delete the `.playbook-data` folder to start again.

To use a real model in the demo, set `PLAYBOOK_PROVIDER` to `claude-cli` (uses the Claude command
you are already signed in to) or `anthropic` (needs `ANTHROPIC_API_KEY`).

To connect real accounts and publish the page, follow [docs/SETUP.md](docs/SETUP.md).

### Relationship score

A weighted average out of 100: engagement 25%, sentiment 20%, stakeholders 20%, commercial 15%,
risk 10% and action delivery 10%. Parts without data are left out, and there is no score until half
the weight is covered. The formula is a starting point; change it in `playbook/scoring.py` and
`playbook/web/connected.js` together. A test fails if the two differ.

### Excel reports

The importer looks for a header row in the first 15 rows with a name or title column and at least
one other known column, such as Account Name, Stage, Amount, Role, Severity, Owner, Close Date or
Last Modified. Rows about other accounts are skipped. The accepted names are listed in
`playbook/connectors/excel.py`.

### Adding a data source

Write a class with `pull(account, context)` that returns facts or messages (see
`playbook/connectors/base.py`) and register it under `playbook.connectors` in `pyproject.toml`. Then
add its name to the request types in `playbook/models.py` and a button in `connected.js`.

## Your data

These points are about the offline version; see [docs/SETUP.md](docs/SETUP.md) for the connected one.


- **Save Draft** stores a copy in this browser on this computer. Use **Export JSON** for backups
  and sharing.
- Drafts belong to the address they were saved from. Drafts saved from `index.html` opened as a
  file do not appear in the executable, or the reverse. Move them with JSON export and import.
- The program accepts connections from this computer only. It uses port 47321; `-port` changes it
  and `-no-browser` stops it opening a browser.
- This repository is public. Do not commit exported customer JSON.

## Development

- `index.html`: the application
- `main.go`: the launcher, which embeds `index.html`
- `source-archive/`: the original Markdown source parts and `reconstruct.py`, which rebuilds
  `index.html` from them

- `playbook/`: the Python library, worker and connected panel
- `tests/`: its tests

```bash
uv run pytest
uv run ruff check .
```

For the executable, with Go 1.22 or later:

```bash
go test ./...
go run .
./build.sh   # rebuilds dist/
```

A test pins `index.html` to the published V7.2 SHA256. Update the hash in `main_test.go` when you
change the page on purpose.
