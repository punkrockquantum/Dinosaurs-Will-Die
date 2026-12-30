/* Where data is kept and where it comes from. No screen code.
   Keys for Clari and AI models stay in this page's memory: they are never saved, and go only to the service they belong to. */
(function () {
  'use strict';

  const { pullOffice365Graph, clariFacts, factsFromMessages, factsFromResearch, actionsFromModel, parseItems, contextPrompt, answerItems, parseCsv, newId, addDays } = window.PlaybookLogic;
  const today = () => new Date().toISOString().slice(0, 10);
  const MAIL = ['Mail.Read', 'Chat.Read', 'Calendars.Read'];
  const PROFILE = ['User.Read'];
  // The two ways Microsoft lets an app ask Copilot. IT chooses one; the page sends the same question to either.
  const WORK_IQ = { name: 'Work IQ', base: 'https://workiq.svc.cloud.microsoft/rest/conversations', scopes: ['api://workiq.svc.cloud.microsoft/WorkIQAgent.Ask'], refused: 'Microsoft refused. IT needs to turn on Work IQ, approve this page for it, and include you in the Copilot Credits plan.' };
  const CHAT_API = { name: 'Copilot Chat API', base: 'https://graph.microsoft.com/beta/copilot/conversations', refused: 'Microsoft refused. IT needs to approve all seven permissions, and you need a Microsoft 365 Copilot licence.', scopes: ['Sites.Read.All', 'Mail.Read', 'People.Read.All', 'OnlineMeetingTranscript.Read.All', 'Chat.Read', 'ChannelMessage.Read.All', 'ExternalItem.Read.All'] };
  const COPILOT = { workiq: WORK_IQ, graph: CHAT_API };

  class StoreError extends Error { constructor(message, status) { super(message); this.status = status; } }
  const explain = (status) => ({
    401: 'Your sign-in has expired. Reload the page to sign in again.',
    403: 'You do not have permission to do that.',
    404: 'That item no longer exists.',
    409: 'Someone else changed this first. Reload and try again.',
    412: 'Someone else changed this first. Reload and try again.',
    413: 'The file is larger than 10 MB.',
    429: 'The service is busy. Try again in a few minutes.',
  })[status] || `The request failed (error ${status}).`;

  // ---- Storage ----

  /** Keeps a workspace in this browser. `seed` fills it the first time. */
  function browserStore(storage, prefix, seed = []) {
    let user = null;
    const get = (path) => { const raw = storage.getItem(prefix + path); return raw ? JSON.parse(raw) : null; };
    const put = (path, body) => {
      try { storage.setItem(prefix + path, JSON.stringify({ body, etag: newId(), author: user ? user.name : 'sample' })); }
      catch { throw new StoreError('This browser has no room left for this workspace.', 507); }
    };
    const paths = () => Object.keys(storage).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
    const may = (path) => {
      if (!user || user.role === 'Viewer' || (path.startsWith('approved/') && user.role !== 'SuperUser')) throw new StoreError(explain(403), 403);
    };
    if (seed.length && !paths().length) for (const r of seed) put(`approved/${r.account.slug}.json`, JSON.stringify(r));
    return {
      worker: false, shared: false,
      enter(who) { user = who; return who; },
      list: async (folder) => paths().filter((p) => p.startsWith(folder + '/')).map((path) => ({ path })),
      async read(path) {
        const v = get(path);
        if (!v) throw new StoreError(explain(404), 404);
        return { data: JSON.parse(v.body), etag: v.etag, author: v.author };
      },
      async write(path, body, etag) {
        may(path);
        const now = get(path);
        if (etag ? !now || now.etag !== etag : now) throw new StoreError(explain(409), 409);
        put(path, body);
      },
      async remove(path) { if (!user || user.role !== 'SuperUser') throw new StoreError(explain(403), 403); storage.removeItem(prefix + path); },
      backup: () => Object.fromEntries(paths().map((p) => [p, get(p).body])),
      restore(files) { this.clear(); for (const [path, body] of Object.entries(files)) put(path, body); },
      clear() { for (const p of paths()) storage.removeItem(prefix + p); },
    };
  }

  /** The local server started by `playbook demo`. */
  function serverStore() {
    const call = async (url, options) => {
      const response = await fetch(url, options);
      if (!response.ok) throw new StoreError(explain(response.status), response.status);
      return response;
    };
    const file = (path) => 'api/files/' + path;
    return {
      worker: true, shared: false, sample: true,
      async start() { try { return await (await call('api/me')).json(); } catch (e) { if (e.status === 401) return null; throw e; } },
      signIn: async (role) => (await call('api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }) })).json(),
      signOut: async () => { await call('api/logout', { method: 'POST' }); location.reload(); },
      list: async (folder) => (await call('api/list/' + folder)).json(),
      async read(path) { const r = await call(file(path)); return { data: await r.json(), etag: r.headers.get('ETag'), author: r.headers.get('X-Author') }; },
      write: (path, body, etag) => call(file(path), { method: 'PUT', headers: etag ? { 'If-Match': etag } : {}, body }),
      remove: (path) => call(file(path), { method: 'DELETE' }),
      open: async (path) => { const a = document.createElement('a'); a.href = file(path); a.download = ''; a.click(); },
    };
  }

  // ---- Microsoft 365 ----

  function microsoft(config) {
    const GRAPH = 'https://graph.microsoft.com/v1.0';
    let app;
    const token = async (scopes) => {
      try { return (await app.acquireTokenSilent({ scopes, account: app.getActiveAccount() })).accessToken; }
      catch (e) {
        if (e instanceof msal.InteractionRequiredAuthError) throw new StoreError('Microsoft needs you to sign in again. Open Connections to reconnect.', 401);
        throw e;
      }
    };
    const call = async (scopes, path, options = {}, retry = true) => {
      const response = await fetch(/^https:\/\/(graph\.microsoft\.com|workiq\.svc\.cloud\.microsoft)\//.test(path) ? path : GRAPH + path, {
        ...options, headers: { ...options.headers, Authorization: 'Bearer ' + (await token(scopes)) },
      });
      const wait = Number(response.headers.get('Retry-After')) || 5;
      if (response.status === 429 && retry && wait <= 30) {
        await new Promise((ok) => { setTimeout(ok, wait * 1000); });
        return call(scopes, path, options, false);
      }
      if (!response.ok) throw new StoreError(explain(response.status), response.status);
      return response;
    };
    return {
      token, call,
      /** Finishes a sign-in that is under way. Returns the signed-in account, or null. */
      async start() {
        await new Promise((ok, bad) => {
          const s = document.createElement('script');
          s.src = 'connected/vendor/msal-browser.min.js'; s.onload = ok;
          s.onerror = () => bad(Error('The sign-in library could not be loaded.')); document.head.append(s);
        });
        app = new msal.PublicClientApplication({
          auth: { clientId: config.clientId, authority: 'https://login.microsoftonline.com/' + config.tenantId, redirectUri: location.origin + location.pathname },
          cache: { cacheLocation: 'sessionStorage' },
        });
        await app.initialize();
        const back = await app.handleRedirectPromise();
        const account = (back && back.account) || app.getActiveAccount() || app.getAllAccounts()[0] || null;
        if (account) app.setActiveAccount(account);
        return account;
      },
      // Both leave the page and come back, so nothing after them runs.
      signIn: async (scopes) => { await app.loginRedirect({ scopes }); return new Promise(() => {}); },
      allow: async (scopes) => { await app.acquireTokenRedirect({ scopes }); return new Promise(() => {}); },
      signOut: () => app.logoutRedirect({ account: app.getActiveAccount() }),
      /** Reads for one refresh. Chats and calendar are the same for every account, so they are fetched once. */
      reader() {
        const seen = new Map();
        return (path, limit, headers = {}) => {
          if (!seen.has(path)) {
            seen.set(path, (async () => {
              const rows = [];
              for (let next = path; next && rows.length < limit;) {
                const page = await (await call(MAIL, next, { headers })).json();
                rows.push(...(page.value || []));
                next = page['@odata.nextLink'];
              }
              return rows.slice(0, limit);
            })());
          }
          return seen.get(path);
        };
      },
    };
  }

  function sharePointStore(config) {
    const scopes = ['User.Read', 'Sites.Selected'];
    const ms = microsoft(config);
    let base;
    const call = (path, options) => ms.call(scopes, path, options);
    const json = async (path) => (await call(path)).json();
    const all = async (path) => {
      const rows = [];
      for (let next = path; next;) { const page = await json(next); rows.push(...page.value); next = page['@odata.nextLink']; }
      return rows;
    };
    const author = (raw) => ((raw.lastModifiedBy || {}).user || {}).email || ((raw.lastModifiedBy || {}).user || {}).displayName || 'unknown';
    return {
      worker: true, shared: true, ms,
      async start() {
        const account = await ms.start();
        if (!account) return null;
        const site = await json(`/sites/${config.siteHost}:${encodeURI(config.sitePath)}`);
        const drive = (await all(`/sites/${site.id}/drives?$select=id,name`)).find((d) => d.name === config.library);
        if (!drive) throw Error(`The SharePoint library "${config.library}" was not found.`);
        base = `/drives/${drive.id}/root:/`;
        // The role only decides which buttons show. SharePoint permissions are what stop a write.
        const roles = (account.idTokenClaims || {}).roles || [];
        return { name: account.username.toLowerCase(), role: roles.includes('SuperUser') ? 'SuperUser' : roles.includes('Contributor') ? 'Contributor' : 'Viewer' };
      },
      signIn: () => ms.signIn(scopes),
      signOut: () => ms.signOut(),
      async list(folder) {
        try {
          const rows = await all(`${base}${folder}:/children?$select=name,eTag,lastModifiedBy&$top=200`);
          return rows.map((r) => ({ path: `${folder}/${r.name}`, etag: r.eTag, author: author(r) }));
        } catch (e) { if (e.status === 404) return []; throw e; }
      },
      async read(path) {
        // The signed download link avoids a redirect that browsers block when a token is attached.
        const raw = await json(base + path);
        const response = await fetch(raw['@microsoft.graph.downloadUrl']);
        if (!response.ok) throw new StoreError(explain(response.status), response.status);
        return { data: await response.json(), etag: raw.eTag, author: author(raw) };
      },
      write: (path, body, etag) => call(`${base}${path}:/content${etag ? '' : '?@microsoft.graph.conflictBehavior=fail'}`, { method: 'PUT', headers: etag ? { 'If-Match': etag } : {}, body }),
      remove: (path) => call(base + path, { method: 'DELETE' }),
      open: async (path) => { const url = (await json(base + path)).webUrl; if (url.startsWith('https://')) location.href = url; },
    };
  }

  const office365 = (ms) => ({ pull: (account, reader) => pullOffice365Graph(account, reader || ms.reader(), today()) });

  // ---- Clari ----

  function clari(key) {
    return {
      async pull(account) {
        const ids = account.clari_opportunities || [];
        if (!ids.length) return { facts: [], notes: ['No Clari opportunity IDs are set for this account'] };
        const response = await fetch('https://api.clari.com/v4/opportunity?' + new URLSearchParams(ids.slice(0, 100).map((id) => ['oppId', id])), { headers: { apikey: key } });
        if (response.status === 401 || response.status === 403) throw new StoreError('Clari did not accept the key.', 401);
        if (!response.ok) throw new StoreError(`Clari returned error ${response.status}`, response.status);
        const facts = clariFacts(await response.json(), today());
        return { facts, notes: facts.length < ids.length ? [`Clari did not return ${ids.length - facts.length} of the requested opportunities`] : [] };
      },
    };
  }

  // ---- Copilot ----

  /** Asks Microsoft 365 Copilot from this page. `route` is one of COPILOT. */
  function copilot(ms, route) {
    const post = async (path, body) => {
      try {
        return await (await ms.call(route.scopes, route.base + path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        })).json();
      } catch (e) {
        if (e.status === 402 || e.status === 403) throw new StoreError(route.refused, 403);
        if (e instanceof TypeError) throw Error('Copilot could not be reached. Check your connection and try again.');
        if (e.status === 502 || e.status === 504) throw new StoreError('Copilot took too long to answer.', e.status);
        throw e;
      }
    };
    return {
      name: 'Copilot', system: 'copilot', together: true,
      async gather(prompt, names, known) {
        const { id } = await post('', {});
        const say = async (text) => {
          const reply = await post(`/${encodeURIComponent(id)}/chat`, {
          message: { text }, locationHint: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }, contextualResources: { webContext: { isWebEnabled: false } },
          });
          if (reply.state === 'disengagedForRai') throw new StoreError('Copilot declined to answer.', 422);
          return reply.messages.at(-1);
        };
        const cited = [];
        const read = (reply) => {
          cited.push(...(reply.attributions || []).filter((a) => /^https:\/\//.test(a.seeMoreWebUrl || '')).map((a) => ({ name: a.providerDisplayName, url: a.seeMoreWebUrl })));
          return answerItems(reply.text);
        };
        const first = await say(contextPrompt(prompt, names, known));
        let items;
        try { items = read(first); } catch {
          try { items = read(await say('Send that again as only a complete JSON array, with at most 20 objects and no other text.')); } catch (e) {
            throw e instanceof StoreError ? e : Error('Copilot did not answer in the format the Playbook needs. Try again.');
          }
        }
        return { items, citations: cited };
      },
    };
  }
  // Microsoft does not document this address. It fills in the prompt but does not press Send.
  const copilotLink = (prompt) => 'https://m365.cloud.microsoft/chat/?auth=2&q=' + encodeURIComponent(prompt);

  // ---- AI models ----

  /** What every model can do. `answer(task, prompt, servers)` returns { items, urls }; `urls` is null if the model does not report them. */
  function assistant(answer) {
    const ask = async (task, prompt) => (await answer(task, prompt)).items;
    return {
      system: 'assistant',
      extract: (account, messages) => factsFromMessages(ask, 'extract', account, messages),
      async research(account) {
        const where = (account.domains || [])[0] ? ` (website ${account.domains[0]})` : '';
        const { items, urls } = await answer('research', `Company: ${JSON.stringify(account.name)}${where}\nToday: ${today()}`);
        const { facts, dropped } = factsFromResearch(items, urls && new Set(urls));
        return { facts, notes: [dropped && `Discarded ${dropped} findings without a page from the search`, !urls && 'The links could not be checked against the search'].filter(Boolean) };
      },
      async actions(record) {
        const facts = record.facts.map(({ excerpt, source, ...rest }) => rest);
        const data = { account: record.account.name, today: today(), facts, existing_actions: record.actions.map((a) => a.title) };
        return actionsFromModel(await ask('advise', JSON.stringify(data)), record, today());
      },
    };
  }

  const check = (name, response) => {
    if (response.status === 401) throw new StoreError(`${name} did not accept the key.`, 401);
    if (response.status === 404) throw new StoreError(`${name} does not have that model.`, 404);
    if (!response.ok) throw new StoreError(`${name} returned error ${response.status}`, response.status);
    return response;
  };
  /** `servers` are remote MCP servers: [{ name, url, token, tools }]. Only the named tools can be used. */
  const withServers = (model, context) => ({ name: model.name, gather: async (prompt, names, known, servers) => ({ items: (await model.answer('gather', contextPrompt(prompt, names, known), servers)).items }), test: model.test, remote: true, ...assistant(model.answer), ...context });

  function claude(key, rules) {
    const headers = { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
    const verify = async (response) => {
      if (response.status === 401 && /CORS/.test(await response.clone().text())) throw new StoreError('Your organisation does not allow Claude to be used from a web page. Use the Playbook helper below instead.', 401);
      return check('Claude', response);
    };
    const answer = async (task, prompt, servers = []) => {
      const tools = task === 'research' ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }]
        : servers.map((s) => ({ type: 'mcp_toolset', mcp_server_name: s.name, default_config: { enabled: false }, configs: Object.fromEntries(s.tools.map((t) => [t, { enabled: true }])) }));
      const first = { role: 'user', content: prompt };
      const blocks = [];
      for (let turn = 0; turn < 6; turn += 1) {
        const response = await verify(await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', ...(servers.length ? { 'anthropic-beta': 'mcp-client-2025-11-20' } : {}) },
          body: JSON.stringify({
            model: rules.model, max_tokens: task === 'gather' ? 16000 : 8000, system: rules[task], messages: blocks.length ? [first, { role: 'assistant', content: blocks }] : [first],
            ...(tools.length ? { tools } : {}), ...(servers.length ? { mcp_servers: servers.map((s) => ({ type: 'url', name: s.name, url: s.url, ...(s.token ? { authorization_token: s.token } : {}) })) } : {}),
          }),
        }));
        const reply = await response.json();
        blocks.push(...reply.content);
        if (reply.stop_reason === 'max_tokens') throw Error('Claude’s answer was cut off.');
        if (reply.stop_reason !== 'pause_turn') {
          return {
            items: parseItems(blocks.filter((b) => b.type === 'text').map((b) => b.text).join('')),
            urls: blocks.filter((b) => b.type === 'web_search_tool_result' && Array.isArray(b.content)).flatMap((b) => b.content.map((r) => r.url)),
          };
        }
      }
      throw Error('The search did not finish.');
    };
    return withServers({ name: 'Claude', answer, test: async () => { await verify(await fetch('https://api.anthropic.com/v1/models?limit=1', { headers })); } });
  }

  function openai(key, model, rules) {
    const headers = { Authorization: `Bearer ${key}` };
    const answer = async (task, prompt, servers = []) => {
      const tools = task === 'research' ? [{ type: 'web_search' }]
        : servers.map((s) => ({ type: 'mcp', server_label: s.name, server_url: s.url, allowed_tools: s.tools, require_approval: 'never', ...(s.token ? { authorization: s.token } : {}) }));
      const reply = await check('OpenAI', await fetch('https://api.openai.com/v1/responses', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, store: false, instructions: rules[task], input: prompt, ...(tools.length ? { tools } : {}), ...(task === 'research' ? { include: ['web_search_call.action.sources'] } : {}) }),
      })).json();
      if (reply.status === 'incomplete') throw Error('The answer from OpenAI was cut off.');
      const parts = (reply.output || []).filter((o) => o.type === 'message').flatMap((o) => o.content || []);
      const cited = parts.flatMap((p) => p.annotations || []).filter((a) => a.type === 'url_citation');
      const seen = (reply.output || []).filter((o) => o.type === 'web_search_call').flatMap((o) => (o.action && o.action.sources) || []);
      return { items: parseItems(parts.map((p) => p.text || '').join('')), urls: [...cited, ...seen].map((x) => x.url) };
    };
    return withServers({ name: 'OpenAI', answer, test: async () => { await check('OpenAI', await fetch('https://api.openai.com/v1/models/' + encodeURIComponent(model), { headers })); } });
  }

  // ---- The Playbook helper on this computer (playbook/helper.py) ----

  function helper(token) {
    const call = async (path, method = 'GET', body = undefined) => {
      let response;
      try {
        response = await fetch('http://127.0.0.1:47341/' + path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
      } catch { throw new StoreError('The Playbook helper is not answering. Check it is open, use Chrome or Edge, and allow this page to reach apps on your device.', 0); }
      const reply = await response.json().catch(() => ({}));
      if (!response.ok) throw new StoreError(typeof reply.detail === 'string' ? reply.detail : `The helper returned error ${response.status}`, response.status);
      return reply;
    };
    const answer = (task, prompt, servers = []) => call('ask', 'POST', { task, prompt, servers });
    return {
      status: () => call('status'), servers: () => call('servers'), accounts: (names) => call('accounts', 'PUT', names),
      inbox: () => call('inbox'), done: (id) => call('inbox/' + id, 'DELETE'),
      model: (name) => withServers({ name, answer }, { remote: false }),
    };
  }

  // ---- Sample data (made in demo.py when the site is built, then moved to today's date) ----

  function sample(data) {
    const shift = Math.round((Date.parse(today()) - Date.parse(data.built)) / 86400000);
    const fresh = (value, name = '') => JSON.parse(JSON.stringify(value).replace(/\d{4}-\d{2}-\d{2}/g, (d) => addDays(d, shift)).replaceAll('{name}', () => JSON.stringify(name).slice(1, -1)));
    const pulled = (facts, name) => fresh(facts, name).map((f) => ({ ...f, id: newId() }));
    return {
      records: fresh(data.records),
      office365: { pull: async ({ name }) => ({ messages: fresh(data.messages, name), facts: [], notes: ['Sample messages; no real mailbox was read'] }) },
      clari: { pull: async ({ name }) => ({ facts: pulled(data.clari, name), notes: ['Sample opportunity; Clari was not contacted'] }) },
      copilot: { name: 'Copilot', system: 'copilot', together: true, gather: async (prompt, [name]) => ({ items: name && prompt.includes('Sections and their fields') ? fresh(data.copilot, name).filter((x) => x.section && prompt.includes(`\n${x.section} (record`)) : name ? fresh(data.copilot, name).filter((x) => x.kind) : [] }) },
      research: { research: async ({ name }) => ({ facts: pulled(data.research, name), notes: ['Sample findings; no search was made'] }) },
    };
  }

  // ---- Spreadsheets ----

  const MAX_UNPACKED = 100 * 1024 * 1024;

  async function unzip(buffer) {
    const view = new DataView(buffer), bytes = new Uint8Array(buffer), names = new TextDecoder();
    let end = buffer.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
    if (end < 0) throw Error('not a zip file');
    const entries = new Map();
    for (let n = view.getUint16(end + 10, true), at = view.getUint32(end + 16, true); n > 0; n -= 1) {
      const length = view.getUint16(at + 28, true);
      entries.set(names.decode(bytes.subarray(at + 46, at + 46 + length)), { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), at: view.getUint32(at + 42, true) });
      at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    let unpacked = 0;
    return async (name) => {
      const entry = entries.get(name);
      if (!entry) return null;
      const start = entry.at + 30 + view.getUint16(entry.at + 26, true) + view.getUint16(entry.at + 28, true);
      let stream = new Blob([bytes.subarray(start, start + entry.size)]).stream();
      if (entry.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
      const parts = [], reader = stream.getReader();
      for (let step = await reader.read(); !step.done; step = await reader.read()) {
        unpacked += step.value.length;
        if (unpacked > MAX_UNPACKED) { await reader.cancel(); throw new StoreError('The workbook is too large when unpacked.', 413); }
        parts.push(step.value);
      }
      return new DOMParser().parseFromString(await new Blob(parts).text(), 'application/xml');
    };
  }

  async function readWorkbook(buffer) {
    const open = await unzip(buffer);
    const tags = (node, name) => (node ? [...node.getElementsByTagNameNS('*', name)] : []);
    const book = await open('xl/workbook.xml');
    if (!book) throw Error('not a workbook');
    const words = tags(await open('xl/sharedStrings.xml'), 'si').map((si) => tags(si, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join(''));
    const styles = await open('xl/styles.xml');
    const custom = new Map(tags(styles, 'numFmt').map((f) => [f.getAttribute('numFmtId'), f.getAttribute('formatCode')]));
    const isDate = (id) => (custom.has(id) ? /[dmy]/i.test(custom.get(id).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) : (id >= 14 && id <= 22) || (id >= 45 && id <= 47));
    const dated = tags(tags(styles, 'cellXfs')[0], 'xf').map((xf) => isDate(xf.getAttribute('numFmtId')));
    const offset = /^(1|true)$/.test(tags(book, 'workbookPr')[0]?.getAttribute('date1904') || '') ? 1462 : 0;
    const links = new Map(tags(await open('xl/_rels/workbook.xml.rels'), 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
    const column = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
    const value = (cell) => {
      const type = cell.getAttribute('t');
      if (type === 'inlineStr') return tags(cell, 't').map((t) => t.textContent).join('');
      const raw = tags(cell, 'v')[0]?.textContent;
      if (raw === undefined || raw === '') return null;
      if (type === 's') return words[Number(raw)];
      if (type && type !== 'n') return raw;
      return dated[Number(cell.getAttribute('s'))] ? new Date(Date.UTC(1899, 11, 30) + (Number(raw) + offset) * 86400000).toISOString().slice(0, 10) : Number(raw);
    };
    const sheets = [];
    for (const sheet of tags(book, 'sheet')) {
      const target = links.get(sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')) || '';
      const page = await open(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
      const rows = [];
      for (const row of tags(page, 'row')) {
        const at = Number(row.getAttribute('r')) - 1 || rows.length;
        if (at >= 5000) break;
        while (rows.length < at) rows.push([]);
        const cells = [];
        tags(row, 'c').forEach((c, i) => { const n = c.getAttribute('r') ? column(c.getAttribute('r')) : i; if (n < 16384) cells[n] = value(c); });
        rows[at] = Array.from(cells, (c) => c ?? null);
      }
      sheets.push({ name: sheet.getAttribute('name'), rows });
    }
    return sheets;
  }

  async function readSheets(file) {
    if (file.size > 10485760) throw new StoreError(explain(413), 413);
    if (/\.csv$/i.test(file.name)) return [{ name: 'CSV', rows: parseCsv(await file.text()) }];
    try { return await readWorkbook(await file.arrayBuffer()); }
    catch (e) { if (e instanceof StoreError) throw e; throw Error('This is not a readable .xlsx or .csv file.'); }
  }

  window.PlaybookSources = { MAIL, PROFILE, COPILOT, StoreError, browserStore, serverStore, sharePointStore, microsoft, office365, clari, copilot, copilotLink, claude, openai, helper, sample, readSheets };
})();
