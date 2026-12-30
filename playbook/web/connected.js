/* Account intelligence panel. Added around the unchanged Playbook page by playbook/site.py.
   All text from data goes in through textContent, never as HTML. */
(function () {
  'use strict';

  // ---- Shared logic (the score formula matches playbook/scoring.py; tests compare them) ----

  const WEIGHTS = { engagement: 25, sentiment: 20, stakeholders: 20, commercial: 15, risk: 10, delivery: 10 };
  const PARTS = {
    engagement: 'Engagement', sentiment: 'Sentiment', stakeholders: 'Stakeholders',
    commercial: 'Commercial', risk: 'Risk position', delivery: 'Action delivery',
  };
  const days = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  const limit = (x) => Math.max(0, Math.min(100, x));
  const clamp = (x) => Math.floor(limit(x) + 0.5);
  const total = (list) => list.reduce((a, b) => a + b, 0);

  function score(record, today) {
    const recent = (kind, max) => record.facts.filter((f) =>
      (!kind || f.kind === kind) && f.observed_on && days(f.observed_on, today) >= 0 && days(f.observed_on, today) <= max);
    const parts = Object.fromEntries(Object.keys(WEIGHTS).map((k) => [k, null]));
    const meetings = recent('interaction', 100000);
    if (meetings.length) {
      const latest = Math.min(...meetings.map((f) => days(f.observed_on, today)));
      parts.engagement = clamp((limit((100 * (120 - latest)) / 106) + Math.min(100, 20 * recent('interaction', 90).length)) / 2);
    }
    const moods = recent(null, 180).map((f) => f.sentiment).filter((x) => x !== null && x !== undefined);
    if (moods.length) parts.sentiment = clamp((total(moods) / moods.length + 1) * 50);
    const people = record.facts.filter((f) => f.kind === 'person');
    if (people.length) parts.stakeholders = clamp(15 * people.length + 20 * people.filter((f) => f.senior).length);
    const deals = recent('opportunity', 180);
    if (deals.length) parts.commercial = clamp(40 + 20 * deals.length);
    const risks = record.facts.filter((f) => f.kind === 'risk');
    if (risks.length) parts.risk = clamp(100 - total(risks.map((f) => ({ High: 60, Medium: 40, Low: 20 })[f.severity || 'Medium'])));
    const done = record.actions.filter((a) => a.status === 'Done').length;
    const late = record.actions.filter((a) => a.status !== 'Done' && a.due && a.due < today).length;
    if (done + late) parts.delivery = clamp((100 * done) / (done + late));
    const known = Object.entries(parts).filter(([, v]) => v !== null);
    const coverage = total(known.map(([k]) => WEIGHTS[k]));
    if (coverage < 50) return { value: null, coverage, band: 'Not enough data', parts };
    const value = clamp(total(known.map(([k, v]) => WEIGHTS[k] * v)) / coverage);
    const band = value >= 75 ? 'Strong' : value >= 55 ? 'Healthy' : value >= 35 ? 'Needs attention' : 'At risk';
    return { value, coverage, band, parts };
  }

  /** Returns a new record with a super-user's decision applied. The input is not changed. */
  function decide(record, proposal, decision, who, when, reason) {
    const next = structuredClone(record);
    if (next.audit.some((a) => a.proposal === proposal.id)) return next;
    const today = when.slice(0, 10);
    const before = score(next, today).value;
    const p = structuredClone(proposal.payload);
    const entry = {
      proposal: proposal.id, decision, type: proposal.type, by: who, at: when, reason: reason || '',
      title: p.title || (proposal.type === 'playbook' ? 'Playbook update' : 'Action update'),
      fingerprint: proposal.fingerprint || '', submitted_by: proposal.author || '',
    };
    if (decision === 'approved') {
      if (proposal.type === 'fact') {
        const old = p.kind === 'interaction' ? -1 : next.facts.findIndex((f) => f.kind === p.kind && f.key === p.key);
        if (old >= 0) { entry.replaced = next.facts[old].value; next.facts.splice(old, 1); }
        next.facts.push(p);
      } else if (proposal.type === 'action') {
        next.actions.push({ ...p, baseline_score: before });
      } else if (proposal.type === 'action_update') {
        const action = next.actions.find((a) => a.id === p.id);
        if (!action) throw Error('That action no longer exists');
        entry.title = action.title;
        for (const k of ['status', 'owner', 'due', 'outcome']) if (k in p) action[k] = p[k];
        if (action.status === 'Done') { action.done_on = today; action.result_score = score(next, today).value; }
        else { action.done_on = null; action.result_score = null; }
      } else if (proposal.type === 'playbook') {
        next.playbook = p;
      } else throw Error('Unknown kind of update');
      next.history.push({ date: today, score: score(next, today).value, reason: entry.title });
    }
    next.audit.push(entry);
    return next;
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { score, decide }; return; }

  // ---- Storage ----

  class StoreError extends Error { constructor(message, status) { super(message); this.status = status; } }
  const explain = (status) => ({
    401: 'Your sign-in has expired. Reload the page to sign in again.',
    403: 'You do not have permission to do that.',
    404: 'That item no longer exists.',
    409: 'Someone else changed this first. Reload and try again.',
    412: 'Someone else changed this first. Reload and try again.',
    413: 'The file is larger than 10 MB.',
  })[status] || `The request failed (error ${status}).`;

  function demoStore() {
    const call = async (url, options) => {
      const response = await fetch(url, options);
      if (!response.ok) throw new StoreError(explain(response.status), response.status);
      return response;
    };
    const file = (path) => 'api/files/' + path;
    return {
      demo: true,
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

  function sharePointStore(config) {
    const GRAPH = 'https://graph.microsoft.com/v1.0';
    const scopes = ['User.Read', 'Sites.Selected'];
    let app, base;
    const token = async () => {
      try { return (await app.acquireTokenSilent({ scopes, account: app.getActiveAccount() })).accessToken; }
      catch (e) {
        if (e instanceof msal.InteractionRequiredAuthError) { await app.acquireTokenRedirect({ scopes }); return new Promise(() => {}); }
        throw e;
      }
    };
    const call = async (path, options = {}) => {
      const response = await fetch(path.startsWith(GRAPH) ? path : GRAPH + path, {
        ...options, headers: { ...options.headers, Authorization: 'Bearer ' + (await token()) },
      });
      if (!response.ok) throw new StoreError(explain(response.status), response.status);
      return response;
    };
    const json = async (path) => (await call(path)).json();
    const all = async (path) => {
      const rows = [];
      for (let next = path; next;) { const page = await json(next); rows.push(...page.value); next = page['@odata.nextLink']; }
      return rows;
    };
    const author = (raw) => ((raw.lastModifiedBy || {}).user || {}).email || ((raw.lastModifiedBy || {}).user || {}).displayName || 'unknown';
    const connect = async () => {
      const site = await json(`/sites/${config.siteHost}:${encodeURI(config.sitePath)}`);
      const drive = (await all(`/sites/${site.id}/drives?$select=id,name`)).find((d) => d.name === config.library);
      if (!drive) throw Error(`The SharePoint library "${config.library}" was not found.`);
      base = `/drives/${drive.id}/root:/`;
    };
    return {
      demo: false,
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
        const account = (back && back.account) || app.getActiveAccount() || app.getAllAccounts()[0];
        if (!account) return null;
        app.setActiveAccount(account);
        await connect();
        // The role only decides which buttons show. SharePoint permissions are what stop a write.
        const roles = (account.idTokenClaims || {}).roles || [];
        return { name: account.username.toLowerCase(), role: roles.includes('SuperUser') ? 'SuperUser' : roles.includes('Contributor') ? 'Contributor' : 'Viewer' };
      },
      signIn: async () => { await app.loginRedirect({ scopes }); return new Promise(() => {}); },
      signOut: () => app.logoutRedirect(),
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

  // ---- Screen helpers ----

  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'on') for (const [name, fn] of Object.entries(v)) node.addEventListener(name, fn);
      else if (k in node && k !== 'list') node[k] = v;
      else node.setAttribute(k, v);
    }
    node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  };
  const button = (text, run, kind = 'secondary', props = {}) => {
    const node = el('button', { type: 'button', className: `btn small ${kind}`, ...props }, text);
    node.addEventListener('click', async () => {
      node.disabled = true;
      try { await run(); } catch (e) { toast(e.message); } finally { node.disabled = !!props.disabled; }
    });
    return node;
  };
  const link = (url, text) => (/^https:\/\//.test(url || '') ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text) : null);
  const muted = (text) => el('p', { className: 'ci-muted' }, text);
  const card = (title, ...body) => el('section', { className: 'ci-card' }, title && el('h3', {}, title), ...body);
  const today = () => new Date().toISOString().slice(0, 10);
  const nice = (iso) => (iso ? new Date(iso.length === 10 ? iso + 'T12:00:00Z' : iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'not dated');
  const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const SYSTEMS = { outlook: 'Outlook', teams: 'Teams', calendar: 'Calendar', excel: 'Excel', clari: 'Clari', web: 'Public web', manual: 'Entered by hand' };
  const JOBS = { office365: 'Office 365 update', clari: 'Clari update', excel: 'Excel import', research: 'Company research', actions: 'Action suggestions', plan_pptx: 'PowerPoint plan', plan_docx: 'Word plan' };
  function toast(text) {
    document.querySelector('.ci-toast')?.remove();
    const node = el('div', { className: 'ci-toast', role: 'status' }, text);
    document.body.append(node);
    setTimeout(() => node.remove(), 6000);
  }

  // ---- State ----

  let store, me;
  const state = { view: 'playbook', slug: null, records: new Map(), proposals: [], jobs: [], error: '' };
  let main, bar, timer, watching = false;
  const canEdit = () => me.role !== 'Viewer';
  const isSuper = () => me.role === 'SuperUser';
  const pendingFor = (slug) => state.proposals.filter((p) => p.account === slug);

  async function readAll(folder) {
    const items = await store.list(folder);
    const read = await Promise.all(items.filter((i) => i.path.endsWith('.json')).map(async (i) => {
      try { return { path: i.path, ...(await store.read(i.path)) }; } catch (e) { if (e.status === 404) return null; throw e; }
    }));
    return read.filter(Boolean);
  }

  async function refresh() {
    try {
      const [records, proposals, jobs] = await Promise.all(['approved', 'proposals', 'requests'].map(readAll));
      state.records = new Map(records.map((r) => [r.data.account.slug, r]));
      state.proposals = proposals.map((p) => ({ ...p.data, path: p.path, etag: p.etag, author: p.author }))
        .sort((a, b) => (a.submitted_at < b.submitted_at ? 1 : -1));
      state.jobs = jobs.map((j) => j.data).sort((a, b) => (a.submitted_at < b.submitted_at ? 1 : -1));
      state.error = '';
    } catch (e) { state.error = e.message; }
    draw();
    watch();
  }

  /** While a job is running, check for its result without redrawing under someone who is typing. */
  function watch() {
    clearTimeout(timer);
    const busy = state.jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (watching && !busy) toast(`${JOBS[state.jobs[0].type]}: ${state.jobs[0].message}`);
    watching = busy;
    if (busy) timer = setTimeout(() => (main.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) ? watch() : refresh()), store.demo ? 900 : 8000);
  }

  async function ask(type, slug, upload = '') {
    const id = newId();
    await store.write(`requests/${id}.json`, JSON.stringify({ id, account: slug, type, upload, status: 'queued', message: '', result: '', submitted_at: new Date().toISOString(), started_at: '' }));
    toast(`${JOBS[type]} started`);
    watching = true;
    await refresh();
  }

  async function propose(slug, type, payload) {
    const id = newId();
    await store.write(`proposals/${slug}--${id}.json`, JSON.stringify({ id, account: slug, type, payload, flags: [], advice: 'review', fingerprint: '', submitted_at: new Date().toISOString() }));
    toast('Sent for approval');
    await refresh();
  }

  async function settle(proposal, decision, reason) {
    const latest = await store.read(proposal.path);
    if (latest.etag !== proposal.etag) { await refresh(); throw Error('This item changed after you opened it. Please review it again.'); }
    const path = `approved/${proposal.account}.json`;
    const current = await store.read(path);
    const next = decide(current.data, proposal, decision, me.name, new Date().toISOString(), reason);
    await store.write(path, JSON.stringify(next, null, 1), current.etag);
    await store.remove(proposal.path);
  }

  // ---- Playbook link ----

  function openInPlaybook(record) {
    if (!confirm(`Open ${record.account.name} in the Playbook? This replaces what is on the Playbook tabs now.`)) return;
    const next = record.playbook ? validate(structuredClone(record.playbook)) : fresh();
    next.op.customer ||= record.account.name;
    const add = (list, key, value, row) => { if (!list.some((x) => (x[key] || '').toLowerCase() === value.toLowerCase())) list.push({ id: uid(), ...row }); };
    for (const f of record.facts) {
      const from = `${SYSTEMS[f.source.system]}, ${nice(f.observed_on)}`;
      if (f.kind === 'person') add(next.people, 'name', f.title, { name: f.title, team: 'Customer', role: f.value, region: '', responsibility: '', email: '', engagement: 'Not Identified', notes: from });
      if (f.kind === 'risk') add(next.risks, 'title', f.title, { title: f.title, category: '', site: '', impact: f.severity || 'Medium', likelihood: '', mitigation: f.value, owner: f.owner || '', status: 'Open', due: f.due || '' });
    }
    for (const a of record.actions) add(next.tasks, 'title', a.title, { title: a.title, description: a.why, phase: PHASES[0], site: '', region: '', owner: a.owner, team: '', priority: a.priority, status: a.status === 'Done' ? 'Completed' : a.status, due: a.due || '', dependencies: '', deliverable: '', comments: a.outcome, evidence: '' });
    D = validate(next);
    siteEdit = -1;
    show('playbook');
    go('overview');
    toast(`${record.account.name} opened in the Playbook`);
  }

  // ---- Views ----

  function scoreBlock(result) {
    return el('div', {},
      el('div', { className: `ci-score ci-${result.band.split(' ')[0]}` }, result.value === null ? 'TBD' : String(result.value)),
      el('b', {}, result.band), muted(`Based on ${result.coverage}% of the inputs`));
  }

  function dashboard() {
    const list = [...state.records.values()].map((r) => r.data).map((r) => ({ r, s: score(r, today()) }))
      .sort((a, b) => (a.s.value ?? 101) - (b.s.value ?? 101));
    const open = list.flatMap(({ r }) => r.actions).filter((a) => a.status !== 'Done');
    return [
      el('div', { className: 'ci-row ci-split' },
        el('div', {}, el('h2', {}, 'Account dashboard'), muted('Approved information only. Accounts needing the most attention come first.')),
        isSuper() && button('Add account', addAccount, '')),
      el('div', { className: 'ci-grid' }, list.map(({ r, s }) => {
        const next = r.actions.filter((a) => a.status !== 'Done').sort((a, b) => ((a.due || '9') < (b.due || '9') ? -1 : 1))[0];
        const waiting = pendingFor(r.account.slug).length;
        return card(r.account.name, scoreBlock(s),
          el('p', {}, next ? `Next: ${next.title}${next.due ? `, due ${nice(next.due)}` : ''}` : 'No open actions'),
          next && next.due && next.due < today() && el('p', {}, el('span', { className: 'badge red' }, 'Overdue')),
          waiting ? muted(`${waiting} updates waiting for approval`) : null,
          button('Open account', () => { state.slug = r.account.slug; show('account'); }));
      })),
      list.length ? muted(`${list.length} accounts, ${open.length} open actions, ${open.filter((a) => a.due && a.due < today()).length} overdue`)
        : card('No accounts yet', muted(isSuper() ? 'Add an account to start.' : 'A super-user needs to add the first account.')),
    ];
  }

  async function addAccount() {
    const field = (label, name, hint) => el('label', {}, label, el('input', { name, placeholder: hint, maxLength: 300 }));
    const form = el('form', { className: 'ci-grid' }, field('Account name', 'name', 'Contoso'), field('Other names, separated by commas', 'aliases', ''),
      field('Website or email domains', 'domains', 'contoso.com'), field('Clari opportunity IDs', 'clari', ''),
      el('div', { className: 'ci-row' }, el('button', { className: 'btn small' }, 'Save account'), button('Cancel', () => draw())));
    const split = (name) => form.elements[name].value.split(',').map((x) => x.trim()).filter(Boolean);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = form.elements.name.value.trim();
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '');
      if (!slug) { toast('Enter an account name'); return; }
      try {
        await store.write(`approved/${slug}.json`, JSON.stringify({ account: { slug, name, aliases: split('aliases'), domains: split('domains'), clari_opportunities: split('clari') }, facts: [], actions: [], playbook: null, history: [], audit: [] }, null, 1));
        toast(`${name} added`);
        await refresh();
      } catch (e) { toast(e.status === 409 ? 'An account with that name already exists' : e.message); }
    });
    main.prepend(card('Add account', form));
    form.elements.name.focus();
  }

  const factLine = (f) => el('div', { className: 'ci-item' }, el('b', {}, f.title), ' ',
    f.severity && el('span', { className: `badge ${f.severity === 'High' ? 'red' : ''}` }, f.severity), f.senior && el('span', { className: 'badge blue' }, 'Senior'),
    el('p', {}, f.value), f.due && muted(`Due ${nice(f.due)}`), f.excerpt && muted(`“${f.excerpt}”`),
    el('p', { className: 'ci-muted' }, `${SYSTEMS[f.source.system]}: ${f.source.label}, ${nice(f.observed_on)} `, link(f.source.url, 'Open original')));

  function actionLine(a, slug) {
    const moved = a.status === 'Done' && a.baseline_score !== null && a.result_score !== null ? a.result_score - a.baseline_score : null;
    const status = el('select', { ariaLabel: `Status of ${a.title}` }, ['Not Started', 'In Progress', 'Done'].map((s) => el('option', { value: s, selected: s === a.status }, s)));
    const owner = el('input', { value: a.owner || '', placeholder: 'Owner', ariaLabel: `Owner of ${a.title}`, maxLength: 120 });
    const outcome = el('input', { value: a.outcome || '', placeholder: 'Outcome', ariaLabel: `Outcome of ${a.title}`, maxLength: 400 });
    return el('div', { className: 'ci-item' }, el('b', {}, a.title), ' ', el('span', { className: `badge ${a.priority === 'High' ? 'red' : ''}` }, a.priority),
      a.status !== 'Done' && a.due && a.due < today() ? el('span', { className: 'badge red' }, 'Overdue') : null,
      el('p', {}, a.why), muted(`${a.status}${a.due ? `, due ${nice(a.due)}` : ''}${a.owner ? `, owned by ${a.owner}` : ''}`),
      moved !== null && muted(`The relationship score moved ${moved >= 0 ? '+' : ''}${moved} between starting and finishing this action. Other things may have contributed.`),
      canEdit() && el('div', { className: 'ci-row' }, status, owner, outcome,
        button('Send progress update', () => propose(slug, 'action_update', { id: a.id, title: a.title, status: status.value, owner: owner.value.trim(), outcome: outcome.value.trim() }))));
  }

  function account() {
    const entry = state.records.get(state.slug);
    if (!entry) return [card('Account not found', button('Back to dashboard', () => show('dashboard')))];
    const r = entry.data, slug = state.slug, s = score(r, today());
    const picker = el('input', { type: 'file', accept: '.xlsx', hidden: true, on: { change: async () => {
      const file = picker.files[0];
      if (!file) return;
      try {
        if (file.size > 10485760) throw Error('The file is larger than 10 MB.');
        const path = `uploads/${newId()}.xlsx`;
        await store.write(path, file);
        await ask('excel', slug, path);
      } catch (e) { toast(e.message); }
    } } });
    const groups = [['person', 'Stakeholders'], ['opportunity', 'Opportunities'], ['commitment', 'Commitments'], ['risk', 'Risks'], ['interaction', 'Recent contact'], ['news', 'Company news'], ['metric', 'Metrics'], ['profile', 'Company profile']]
      .map(([kind, title]) => [title, r.facts.filter((f) => f.kind === kind).sort((a, b) => ((a.observed_on || '') < (b.observed_on || '') ? 1 : -1))]).filter(([, f]) => f.length);
    const jobs = state.jobs.filter((j) => j.account === slug).slice(0, 6);
    const waiting = pendingFor(slug).length;
    return [
      el('div', { className: 'ci-row ci-split' }, el('div', {}, el('h2', {}, r.account.name), muted(waiting ? `${waiting} updates waiting for approval` : 'Nothing waiting for approval')),
        el('div', { className: 'ci-row' }, button('Open in Playbook', () => openInPlaybook(r), ''),
          canEdit() && button('Share current Playbook', async () => {
            if ((D.op.customer || '').trim().toLowerCase() !== r.account.name.toLowerCase()) throw Error(`The Playbook tabs are not about ${r.account.name}. Open this account in the Playbook first.`);
            await propose(slug, 'playbook', structuredClone(D));
          }))),
      canEdit() && card('Update this account', muted('New information waits for a super-user before it appears here.'),
        el('div', { className: 'ci-row' }, button('Research the company', () => ask('research', slug), ''), button('Update from my Office 365', () => ask('office365', slug)),
          button('Update from Clari', () => ask('clari', slug)), button('Import Excel report', () => picker.click()), picker, button('Suggest actions', () => ask('actions', slug)))),
      canEdit() && card('Account plan', muted('Uses approved information only.'), el('div', { className: 'ci-row' },
        button('Create PowerPoint', () => ask('plan_pptx', slug)), button('Create Word document', () => ask('plan_docx', slug)))),
      jobs.length ? card('Recent activity', jobs.map((j) => el('div', { className: 'ci-item' }, el('b', {}, JOBS[j.type]), ' ',
        el('span', { className: `badge ${j.status === 'failed' ? 'red' : j.status === 'done' ? 'green' : 'blue'}` }, { queued: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed' }[j.status]),
        el('p', {}, j.message || (store.demo ? 'Working on it.' : 'Waiting for the Playbook worker on your computer.')), j.result && button('Download', () => store.open(j.result))))) : null,
      el('div', { className: 'ci-grid' },
        card('Relationship score', scoreBlock(s), Object.entries(PARTS).map(([k, name]) => el('div', { className: 'ci-meter' }, el('span', {}, name),
          el('span', { className: 'ci-track' }, el('i', { style: `width:${s.parts[k] || 0}%` })), el('span', {}, s.parts[k] === null ? 'No data' : String(s.parts[k]))))),
        card('Score history', r.history.length ? r.history.slice(-8).reverse().map((h) => el('div', { className: 'ci-item' }, el('b', {}, h.score === null ? 'TBD' : String(h.score)), ` ${h.reason}`, muted(nice(h.date)))) : muted('The history starts with the first approved update.'))),
      el('div', { style: 'height:16px' }),
      card('Actions', r.actions.length ? r.actions.map((a) => actionLine(a, slug)) : muted('No approved actions yet. Use Suggest actions to get recommendations.')),
      groups.length ? groups.map(([title, facts]) => card(title, facts.map(factLine))) : card('No information yet', muted('Start with company research, Office 365 or an Excel report.')),
      r.audit.length ? card('Approval history', r.audit.slice(-10).reverse().map((a) => el('div', { className: 'ci-item' }, el('b', {}, a.title), ` ${a.decision} by ${a.by}`, muted(`${nice(a.at)}${a.reason ? `. ${a.reason}` : ''}${a.replaced ? `. Replaced “${a.replaced}”` : ''}`)))) : null,
    ];
  }

  function describe(p) {
    const x = p.payload;
    if (p.type === 'fact') return factLine(x);
    if (p.type === 'action') return el('div', { className: 'ci-item' }, el('b', {}, x.title), el('p', {}, x.why), muted(`${x.priority} priority${x.due ? `, due ${nice(x.due)}` : ''}`));
    if (p.type === 'action_update') return el('div', { className: 'ci-item' }, el('b', {}, x.title || 'Action'), el('p', {}, `Status: ${x.status}. Owner: ${x.owner || 'none'}. Outcome: ${x.outcome || 'none'}.`));
    return el('div', { className: 'ci-item' }, el('b', {}, 'Shared Playbook'), el('p', {}, `${(x.sites || []).length} sites, ${(x.tasks || []).length} tasks, ${(x.risks || []).length} risks, ${(x.people || []).length} people. Replaces the shared Playbook for this account.`));
  }

  function approvals() {
    const head = el('div', { className: 'ci-row ci-split' }, el('div', {}, el('h2', {}, 'Approvals'), muted(isSuper() ? 'Nothing below is on the dashboard until you approve it.' : 'A super-user reviews these before they reach the dashboard.')));
    if (!state.proposals.length) return [head, card('All caught up', muted('No updates are waiting.'))];
    const clean = state.proposals.filter((p) => p.type === 'fact' && p.advice === 'approve');
    if (isSuper() && clean.length > 1) head.append(button(`Approve ${clean.length} that passed every check`, async () => {
      if (!confirm(`Approve these ${clean.length} items?\n\n${clean.map((p) => '• ' + p.payload.title).join('\n')}`)) return;
      try { for (const p of clean) await settle(p, 'approved', ''); } finally { await refresh(); }
      toast(`${clean.length} items approved`);
    }));
    return [head, ...state.proposals.map((p) => {
      const reason = el('input', { placeholder: 'Reason, if rejecting', ariaLabel: `Reason for rejecting ${p.payload.title || 'this item'}`, maxLength: 300 });
      const finish = async (decision) => {
        if (decision === 'rejected' && !reason.value.trim()) { reason.focus(); throw Error('Add a short reason for rejecting it'); }
        await settle(p, decision, reason.value.trim());
        toast(decision === 'approved' ? 'Approved and added to the dashboard' : 'Rejected');
        await refresh();
      };
      const advice = { approve: ['green', 'Passed the checks'], review: ['blue', 'Needs a closer look'], reject: ['red', 'Likely wrong'] }[p.advice];
      return card(null, el('div', { className: 'ci-row' }, el('b', {}, state.records.get(p.account)?.data.account.name || p.account), el('span', { className: `badge ${advice[0]}` }, advice[1])),
        describe(p), p.flags.map((f) => el('div', { className: `ci-flag ${f.level}` }, f.message)), muted(`Submitted by ${p.author}, ${nice(p.submitted_at)}`),
        isSuper() && el('div', { className: 'ci-row' }, button('Approve', () => finish('approved'), ''), reason, button('Reject', () => finish('rejected'))));
    })];
  }

  function draw() {
    bar.replaceChildren(
      ...[['playbook', 'Playbook'], ['dashboard', 'Account dashboard'], ['approvals', 'Approvals']].map(([view, name]) => {
        const tab = el('button', { type: 'button', className: 'ci-tab', on: { click: () => show(view) } }, name, view === 'approvals' && state.proposals.length ? el('span', { className: 'ci-count' }, String(state.proposals.length)) : null);
        if (state.view === view || (view === 'dashboard' && state.view === 'account')) tab.setAttribute('aria-current', 'page');
        return tab;
      }),
      el('span', { className: 'ci-space' }), store.demo ? el('span', { className: 'badge' }, 'Demo, sample data') : '',
      el('span', { className: 'ci-muted' }, `${me.name} (${me.role === 'SuperUser' ? 'super-user' : me.role.toLowerCase()})`), button('Sign out', () => store.signOut()));
    if (state.view === 'playbook') return;
    const body = state.error ? [card('The dashboard could not load', el('p', { className: 'ci-error' }, state.error), button('Try again', refresh))] : { dashboard, account, approvals }[state.view]();
    main.replaceChildren(...body.flat(3).filter(Boolean));
  }

  function show(view) {
    state.view = view;
    const ours = view !== 'playbook';
    main.classList.toggle('ci-hide', !ours);
    document.querySelectorAll('body>header,body>nav,body>main:not(#ci-app),#nbaPanel,[data-act="nbaToggle"]').forEach((n) => n.classList.toggle('ci-hide', ours));
    draw();
    if (ours) window.scrollTo(0, 0);
  }

  function enter(user) {
    me = user;
    document.querySelector('.ci-login')?.remove();
    document.body.classList.remove('ci-locked');
    bar = el('div', { className: 'ci-bar', role: 'navigation', ariaLabel: 'Workspace' });
    main = el('main', { id: 'ci-app' }, muted('Loading accounts...'));
    document.body.prepend(bar, main);
    show('dashboard');
    main.replaceChildren(muted('Loading accounts...'));
    refresh();
  }

  function login(message = '') {
    const role = store && store.demo && el('select', {}, el('option', { value: 'superuser' }, 'Super-user: reviews and approves'), el('option', { value: 'contributor' }, 'Contributor: adds information'), el('option', { value: 'viewer' }, 'Viewer: reads only'));
    const error = el('p', { className: 'ci-error', role: 'alert' }, message);
    const go = el('button', { type: 'button', className: 'btn' }, role ? 'Enter the demo' : 'Sign in with Microsoft');
    go.addEventListener('click', async () => {
      go.disabled = true;
      try { enter(await store.signIn(role ? role.value : undefined)); } catch (e) { error.textContent = e.message; go.disabled = false; }
    });
    document.querySelector('.ci-login')?.remove();
    document.body.append(el('div', { className: 'ci-login', role: 'dialog', ariaLabel: 'Sign in' }, el('div', {}, el('h1', {}, 'Multi-Site Opportunity Playbook'),
      el('p', { className: 'ci-muted' }, role ? 'Demo mode uses sample data and a pretend sign-in. Nothing leaves this computer.' : 'Use your work account. Your organisation decides who has access.'),
      role && el('label', {}, 'Try it as', role), store && go, message && error, !message && error)));
    if (store) go.focus();
  }

  document.body.classList.add('ci-locked');
  (async () => {
    try {
      const response = await fetch('connected/config.json', { cache: 'no-store' });
      if (!response.ok) throw Error('The site settings are missing.');
      const config = await response.json();
      store = config.mode === 'demo' ? demoStore() : sharePointStore(config);
      const user = await store.start();
      if (user) enter(user); else login();
    } catch (e) { login(e.message || 'Sign-in could not start. Reload to try again.'); }
  })();
})();
