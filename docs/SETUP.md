# Connect the Playbook to Microsoft 365

Do this when you are ready to leave demo mode. Steps 1 to 3 need someone who manages Microsoft
Entra ID and SharePoint.

## How it fits together

| Piece | Where it runs | What it holds |
| --- | --- | --- |
| Dashboard page | GitHub Pages, or any internal web server | No account data and no secrets; reads Outlook, Teams chats and calendar directly in the browser |
| Account data | A SharePoint document library | Approved facts, pending updates, plans |
| Worker (optional) | One shared computer or a user's computer | Needed for PowerPoint/Word plans, and on `/app/` also for AI extraction, web research, Clari and Excel |

The page signs people in with Microsoft and reads SharePoint directly as that person. SharePoint
permissions, not the page, decide who can see or change data.

GitHub Pages is public. Anyone with the link can load the empty page and its source, and can see
the tenant, client and site names in its settings. The page asks search engines not to index it,
which is a request and not a lock. To hide the page itself, host the built `site` folder inside
your network instead; nothing else changes.

## Browser workspace only

To let people connect Outlook, Teams chats and calendar in the browser workspace, only this is needed:

1. Create a single-tenant app registration with a **Single-page application** redirect address of
   `https://<owner>.github.io/<repository>/demo/`, including the final slash.
2. Add the delegated permissions `User.Read`, `Mail.Read`, `Chat.Read` and `Calendars.Read`.
3. Give users the **Directory (tenant) ID** and **Application (client) ID**. They enter both under
   **Connections**. Neither is a secret.

Without SharePoint, each person's workspace is saved unencrypted in their own browser. To share it,
follow step 2 below as well, add `Sites.Selected`, and enter the site address under **Connections**.

### One-click Copilot

**Pull from Copilot** works without this section by opening Copilot with the prompt filled in. To let
the page ask Copilot directly:

1. Add these delegated Microsoft Graph permissions to the same app registration, and grant
   administrator consent. Microsoft's Copilot Chat API refuses requests unless all seven are present:
   `Sites.Read.All`, `Mail.Read`, `People.Read.All`, `OnlineMeetingTranscript.Read.All`, `Chat.Read`,
   `ChannelMessage.Read.All`, `ExternalItem.Read.All`.
2. Give each user a Microsoft 365 Copilot licence.
3. Each user clicks **Turn on one-click access** under **Connections**.

Points for your security review:

- These permissions are broad. They are delegated and read-only, so Copilot sees only what that person
  can already open, but the page's sign-in token carries the same reach.
- The API is under Microsoft's `/beta` address. Microsoft can change it and does not support it for
  production use. If Microsoft refuses a request, the page falls back to opening Copilot.
- The page turns off Copilot's web search for these requests, and keeps only links that Copilot cited.

## Playbook Helper

A web page cannot use a Claude Enterprise sign-in, and some organisations' Claude keys are blocked in
browsers. The helper is a small program on the user's computer that bridges the two. The installer adds
a **Playbook Helper** shortcut; `playbook helper` does the same. It opens the browser workspace
already connected. Use Chrome or Edge, and allow the page to reach apps on your device if asked.

It uses the first of these it finds:

1. The model set by `PLAYBOOK_PROVIDER` and the other settings in [step 4](#4-run-the-worker), such as
   a company AI service with `openai-compatible`.
2. The `claude` command, with whichever account is signed in, including Claude Enterprise.
3. `ANTHROPIC_API_KEY`.

With the `claude` command, **Connections** lists the connections already set up in Claude. Tick the ones
it may search. Claude can use every tool on a ticked connection, including any that send or change
things; everything else is blocked.

### Send findings from other tools

Everything sent this way waits under **Approvals**. The page collects it while the helper is running.

**MCP.** For Claude Code, run `claude mcp add -s user playbook -- playbook mcp`. For Claude Desktop and
similar apps, add this to the MCP settings, using the full path to `playbook` if the app cannot find it:

```json
{ "mcpServers": { "playbook": { "command": "playbook", "args": ["mcp"] } } }
```

Then ask, for example, "Use the playbook tools to update my accounts".

**Command line.** Give any assistant the prompt, then send in its answer:

```bash
playbook prompt "Example Company" > prompt.txt
playbook add answer.json --source "My assistant"
```

**API.** With the helper running, on the same computer:

```bash
curl http://127.0.0.1:47341/inbox \
  -H "Authorization: Bearer $(cat ~/.account-playbook/helper/token)" \
  -H "Content-Type: application/json" \
  -d '{"source": "My script", "items": [{"account": "Example Company", "kind": "risk",
       "key": "power-delay", "title": "Power delay", "value": "Utility date moved to June",
       "date": "2026-12-01", "source": "Weekly call", "url": null}]}'
```

The helper answers only programs on that computer that have the token, and web requests only from the
Playbook page. Treat the token like a password. To replace it, close the helper, delete the file, and
open the helper again.

The rest of this guide sets up the shared dashboard at `/app/`.

## 1. Register the app in Entra ID

1. Create a single-tenant app registration.
2. Under **Authentication**, add a **Single-page application** with the exact address of the page,
   including the final slash. On GitHub Pages that is
   `https://<owner>.github.io/<repository>/app/`. Add **Mobile and desktop applications** with `http://localhost` for
   the worker, and allow public client flows.
3. Under **API permissions**, add these *delegated* Microsoft Graph permissions. All are read-only
   except `Sites.Selected`, whose access is set in step 2.

   | Permission | Used for |
   | --- | --- |
   | `User.Read` | Signing in |
   | `Sites.Selected` | The one SharePoint site |
   | `Mail.Read`, `Chat.Read`, `Calendars.Read` | Direct in-browser Outlook, Teams and calendar pulls for the signed-in user |
   | `Files.Read` | Optional, only if using the local worker to read OneDrive/SharePoint Excel files |

4. Under **App roles**, create `Contributor` and `SuperUser` for users and groups, and assign them
   in **Enterprise applications**. Everyone else is a viewer. Set **Assignment required** to Yes.

The app has no client secret. Your tenant may still require an administrator to approve these
permissions.

## 2. Prepare SharePoint

1. Create a private site for the tool and a document library called `Playbook`, with version
   history on.
2. Grant the app **write** on that site only, using the Graph `sites/{id}/permissions` endpoint.
3. Create these folders, stop them inheriting permissions, and set:

   | Folder | Viewers | Contributors | Super-users |
   | --- | --- | --- | --- |
   | `approved` | Read | **Read** | Edit |
   | `proposals` | Read | Edit | Edit |
   | `requests` | Read | Edit | Edit |
   | `uploads` | None | Edit | Edit |
   | `documents` | Read | Edit | Edit |

**The `approved` row is the control that enforces approval.** App roles only decide which buttons
appear. Check it by trying to edit a file in `approved` as a contributor; SharePoint must refuse.

Everyone with read access sees every account. Use a separate site for accounts that need a smaller
audience.

## 3. Publish the page

In the GitHub repository, under **Settings > Secrets and variables > Actions > Variables**, add
`PLAYBOOK_TENANT_ID`, `PLAYBOOK_CLIENT_ID`, `PLAYBOOK_SITE_HOST` (`contoso.sharepoint.com`) and
`PLAYBOOK_SITE_PATH` (`/sites/Accounts`). Set **Pages > Source** to **GitHub Actions**, then run
the **Publish site** workflow. The install page is at the root of the site and the dashboard is
under `/app/`. Without these variables only the install page is published.

To host it elsewhere, set the same names as environment variables, run
`uv run playbook build-site`, and copy the `site` folder to your web server.

## 4. Run the worker

Buttons such as **Update from my Office 365** queue a job. The worker on your computer runs it:

```bash
playbook worker          # if you used the installer
uv run playbook worker   # from a copy of the repository
```

It uses the four settings above plus any of these:

| Variable | Purpose |
| --- | --- |
| `PLAYBOOK_PROVIDER` | `claude-cli`, `anthropic`, `openai-compatible` or `none` |
| `PLAYBOOK_MODEL` | Model name, if not the default |
| `ANTHROPIC_API_KEY` | For `anthropic` |
| `PLAYBOOK_MODEL_URL`, `PLAYBOOK_MODEL_KEY` | For `openai-compatible` |
| `CLARI_API_KEY` | For Clari |
| `PLAYBOOK_LOOKBACK_DAYS` | How far back to read; 90 by default |

Keep keys in your organisation's secret store, not in files. `uv run playbook check-model` tests
the model connection.

A worker only runs its own user's jobs. `--shared` also runs research, Clari, Excel, action and
document jobs for everyone, so one always-on computer can serve the team. Office 365 jobs always
stay with the person who asked.

## What is stored

Messages are read into memory and sent to the model you choose. Copilot reads messages inside Microsoft 365
and returns only its answer. Only the extracted fact, an excerpt
of up to 300 characters, the date and a link to the original are saved. Items marked private,
personal or confidential in Outlook are skipped. Uploaded workbooks are deleted after import.
Get your security team's approval for the model provider before connecting real mailboxes.
