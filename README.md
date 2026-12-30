# Dinosaurs-Will-Die

Account intelligence dashboard: the Multi-Site Opportunity Playbook V7.2. It covers opportunity
setup, sites and map, team, tasks, assessment, closure, document templates, and print or PDF output.

It is a single self-contained page with no backend, database or external calls. This is the blank
template; it contains no customer data.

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

## Your data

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

With Go 1.22 or later:

```bash
go test ./...
go run .
./build.sh   # rebuilds dist/
```

A test pins `index.html` to the published V7.2 SHA256. Update the hash in `main_test.go` when you
change the page on purpose.
