/* Account intelligence screens. Added around the unchanged Playbook page by playbook/site.py.
   Rules are in logic.js; storage and account connections are in sources.js.
   All text from data goes in through textContent, never as HTML. */
(function () {
  'use strict';

  const {
    score, decide, factsByKeyword, checkFact, advise, ruleActions, factMark, actionMark, contextMark, contextPrompt, contextFacts, contextFields, newValues, checkFields, applyFields, answerItems, mentionedIn, sheetFacts, opportunities, findLinks, linkWarning, newId, PARTS,
  } = window.PlaybookLogic;
  const Sources = window.PlaybookSources;
  const EVERY = 5 * 60000;

  // ---- Screen helpers ----

  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'on') for (const [name, fn] of Object.entries(v)) node.addEventListener(name, fn);
      else if (k in node && k !== 'list') node[k] = v;
      else node.setAttribute(k, v);
    }
    node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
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
  const SYSTEMS = { outlook: 'Outlook', teams: 'Teams', calendar: 'Calendar', excel: 'Excel', clari: 'Clari', web: 'Public web', manual: 'Entered by hand', copilot: 'Copilot', assistant: 'AI assistant' };
  const JOBS = { office365: 'Office 365 update', clari: 'Clari update', excel: 'Excel import', research: 'Company research', actions: 'Action suggestions', plan_pptx: 'PowerPoint plan', plan_docx: 'Word plan' };
  function toast(text) {
    document.querySelector('.ci-toast')?.remove();
    const node = el('div', { className: 'ci-toast', role: 'status' }, text);
    document.body.append(node);
    setTimeout(() => node.remove(), 6000);
  }

  // ---- State ----

  let config, store, me;
  // What this page can read by itself. Anything missing is run by a worker, if the workspace has one.
  const live = { office365: null, clari: null, ai: null, research: null, copilot: null, helper: null };
  const state = { view: 'playbook', slug: null, records: new Map(), proposals: [], jobs: [], error: '', updated: null, syncing: false, notes: [], microsoft: '', asking: '', setup: null, paste: null, filled: new Set(), strangers: new Map(), servers: [], helperServers: null };
  let main, bar, timer, watching = false, dirty = false, shown = '';

  // Choices for this browser only. Never holds a key or a password.
  const PREFIX = `playbook:${location.pathname}:`;
  const settings = JSON.parse(localStorage.getItem(PREFIX + 'settings') || '{}');
  const saveSettings = (changes) => { Object.assign(settings, changes); localStorage.setItem(PREFIX + 'settings', JSON.stringify(settings)); };
  const microsoftIds = () => settings.microsoft || config.microsoft || null;
  const isLocal = () => settings.mode === 'local' && config.mode === 'browser';
  const autoOn = () => settings.auto ?? isLocal();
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

  /** `quiet` leaves the screen alone when nothing changed or someone is part-way through typing. */
  async function refresh(quiet = false) {
    try {
      const [records, proposals, jobs] = await Promise.all(['approved', 'proposals', 'requests'].map(readAll));
      state.records = new Map(records.map((r) => [r.data.account.slug, r]));
      state.proposals = proposals.map((p) => ({ ...p.data, path: p.path, etag: p.etag, author: p.author }))
        .sort((a, b) => (a.submitted_at < b.submitted_at ? 1 : -1));
      state.jobs = jobs.map((j) => j.data).sort((a, b) => (a.submitted_at < b.submitted_at ? 1 : -1));
      state.error = '';
      state.loaded = new Date();
    } catch (e) { if (quiet) return; state.error = e.message; }
    const now = JSON.stringify([[...state.records.values()].map((r) => r.etag), state.proposals.map((p) => p.etag), state.jobs, state.updated, state.notes, state.syncing]);
    if (!quiet || (now !== shown && !typing())) draw();
    shown = now;
    watch();
  }
  const typing = () => dirty || (main.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName));

  /** While a job is running, check for its result without redrawing under someone who is typing. */
  function watch() {
    clearTimeout(timer);
    const busy = state.jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (watching && !busy) toast(`${JOBS[state.jobs[0].type]}: ${state.jobs[0].message}`);
    watching = busy;
    if (busy) timer = setTimeout(() => (typing() ? watch() : refresh()), store.sample ? 900 : 8000);
  }

  async function ask(type, slug, upload = '') {
    const id = newId();
    await store.write(`requests/${id}.json`, JSON.stringify({ id, account: slug, type, upload, status: 'queued', message: '', result: '', submitted_at: new Date().toISOString(), started_at: '' }));
    toast(`${JOBS[type]} started`);
    watching = true;
    await refresh();
  }

  // ---- Reading sources from this page ----

  const send = (slug, type, payload, extra) => {
    const id = newId();
    return store.write(`proposals/${slug}--${id}.json`, JSON.stringify({ id, account: slug, type, payload, flags: [], advice: 'review', fingerprint: '', submitted_at: new Date().toISOString(), ...extra }));
  };

  /** Everything already approved, rejected or waiting, so nothing is suggested twice. */
  async function knownMarks(record) {
    const waiting = pendingFor(record.account.slug).map((p) => p.fingerprint);
    return new Set([...await Promise.all(record.facts.map(factMark)), ...record.audit.map((a) => a.fingerprint), ...waiting].filter(Boolean));
  }

  async function sendFacts(record, facts, aboutAccount, markOf = factMark) {
    const known = await knownMarks(record);
    let added = 0;
    for (const f of facts) {
      const mark = await markOf(f);
      if (known.has(mark)) continue;
      known.add(mark);
      const flags = checkFact(f, record.account, record, today(), aboutAccount);
      await send(record.account.slug, 'fact', f, { flags, advice: advise(flags), fingerprint: mark });
      added += 1;
    }
    return added;
  }

  /** Sends values for the Playbook form, leaving out what is already there, waiting or decided. */
  async function sendFields(record, entries) {
    const { slug } = record.account, schema = config.rules.fields;
    const known = new Set([...record.audit.flatMap((a) => a.marks || []), ...pendingFor(slug).flatMap((p) => p.payload.marks || [])]);
    let added = 0;
    for (const entry of entries) {
      const fresh = newValues(record, entry, known);
      if (!fresh) continue;
      fresh.marks.forEach((m) => known.add(m));
      const flags = checkFields(fresh, record, schema, today());
      await send(slug, 'fields', fresh, { flags, advice: advise(flags) });
      added += 1;
    }
    return added;
  }

  // A model words the same message differently each time, so messages it has read are not sent to it again.
  const readKey = (slug) => `${PREFIX}read:${settings.mode || 'site'}:${slug}`;
  const readBefore = (slug) => new Set(JSON.parse(localStorage.getItem(readKey(slug)) || '[]'));

  async function pull(type, record, reader) {
    const { account } = record, slug = account.slug;
    if (type === 'actions') {
      const known = await knownMarks(record);
      const titles = new Set(record.actions.map((a) => a.title.toLowerCase()));
      let added = 0;
      for (const a of [...ruleActions(record, today()), ...(live.ai ? await live.ai.actions(record) : [])]) {
        const mark = await actionMark(a);
        if (known.has(mark) || titles.has(a.title.toLowerCase())) continue;
        known.add(mark);
        await send(slug, 'action', a, { fingerprint: mark });
        added += 1;
      }
      return { added, notes: [] };
    }
    const found = type === 'research' ? await live.research.research(account) : await live[type].pull(account, reader);
    const facts = [...found.facts], notes = [...found.notes];
    let read = null;
    if (found.messages && live.ai) {
      read = readBefore(slug);
      const fresh = found.messages.filter((m) => !read.has(m.id));
      const { facts: said, dropped } = await live.ai.extract(account, fresh);
      facts.push(...said);
      if (dropped) notes.push(`Discarded ${dropped} suggestions the messages did not support`);
      fresh.forEach((m) => read.add(m.id));
    } else if (found.messages) facts.push(...factsByKeyword(found.messages));
    const added = await sendFacts(record, facts, type !== 'research');
    if (read) localStorage.setItem(readKey(slug), JSON.stringify([...read].slice(-1000)));
    return { added, notes };
  }

  /** Runs a job here if this page has the source, on the worker if there is one, or explains what to connect. */
  async function run(type, slug) {
    const here = type === 'actions' ? live.ai || !store.worker : live[type];
    if (here) {
      toast(`${JOBS[type]} started`);
      const { added, notes } = await pull(type, state.records.get(slug).data);
      await refresh();
      toast([added ? `${added} new ${added === 1 ? 'item' : 'items'} waiting for approval` : 'Nothing new was found', ...notes].join('. '));
    } else if (type === 'office365' && store.ms) {
      if (confirm('Microsoft will ask you to let this page read your mail, chats and calendar. Continue?')) await store.ms.allow(Sources.MAIL);
    } else if (store.worker) await ask(type, slug);
    else { show('connections'); toast(`Connect ${{ office365: 'Microsoft 365', clari: 'Clari', research: 'an AI model' }[type]} first`); }
  }

  // ---- Asking an assistant to search the user's own work ----

  const items = (n) => `${n} new ${n === 1 ? 'item' : 'items'} waiting for approval`;
  const refusals = () => settings.ignored || [];
  /** What this account already has, so an assistant uses the same names for it. */
  const knownKeys = (slug) => [...state.records.get(slug).data.facts, ...pendingFor(slug).filter((p) => p.type === 'fact').map((p) => p.payload)].map((f) => `${f.kind}: ${f.key}`);
  const sameSubject = (record) => {
    const have = new Set(record.facts.map((f) => `${f.kind}|${f.key}|${f.value.trim().toLowerCase()}`));
    return (f) => have.has(`${f.kind}|${f.key}|${f.value.trim().toLowerCase()}`);
  };

  /** Files an assistant's findings under their accounts. Ones for accounts not in this workspace wait for a decision. */
  async function receive(found, system, name, { slug = '', citations = null, entry = '' } = {}) {
    const facts = contextFacts(found.filter((x) => !x.section), system, name, citations);
    const forms = contextFields(found.filter((x) => x.section), config.rules.fields, system, name, citations);
    const dropped = facts.dropped + forms.dropped;
    const records = [...state.records.values()].map((r) => r.data);
    const owner = (account) => (!account ? slug : (records.find((r) => r.account.slug === slugOf(account)) || records.find((r) => mentionedIn(r.account, account))
      || records.find((r) => r.account.slug === slug && mentionedIn({ name: account }, r.account.name)))?.account.slug);
    const groups = new Map();
    let added = 0, elsewhere = 0;
    for (const { account, fact, entry: form } of [...facts.facts, ...forms.fields]) {
      const to = owner(account);
      if (to) {
        if (!groups.has(to)) groups.set(to, { facts: [], forms: [] });
        (fact ? groups.get(to).facts : groups.get(to).forms).push(fact || form);
      } else if (slugOf(account) && !refusals().includes(slugOf(account))) {
        const s = state.strangers.get(slugOf(account)) || { name: account, facts: [], forms: [], entries: new Set() };
        const key = (f) => `${f.kind}|${f.key}|${f.observed_on}`;
        if (form) s.forms.push(form);
        else if (!s.facts.some((f) => key(f) === key(fact))) s.facts.push(fact);
        if (entry) s.entries.add(entry);
        state.strangers.set(slugOf(account), s);
        elsewhere += 1;
      }
    }
    for (const [to, group] of groups) {
      const record = state.records.get(to).data, known = sameSubject(record);
      added += await sendFacts(record, group.facts.filter((f) => !known(f)), true, contextMark) + await sendFields(record, group.forms);
    }
    return { added, elsewhere, notes: dropped ? [`Left out ${dropped} incomplete ${dropped === 1 ? 'item' : 'items'}`] : [] };
  }

  const outcome = ({ added, elsewhere, notes }) => [added ? items(added) : elsewhere ? '' : 'Nothing new was found', elsewhere ? 'Some items are about accounts you have not added; see the Overview' : '', ...notes].filter(Boolean).join('. ');

  /** Asks every question about one account, then the next. With no accounts yet, asks who the customers are. */
  async function gather(from, slug = '') {
    if (state.asking) throw Error('A search is already running');
    const slugs = slug ? [slug] : [...state.records.keys()];
    const total = { added: 0, elsewhere: 0, notes: [] };
    let refused = null;
    const say = (text) => { state.asking = text; drawBar(); };
    try {
      for (const [n, one] of (slugs.length ? slugs : ['']).entries()) {
        const steps = one ? config.rules.steps : config.rules.steps.slice(0, 1);
        const about = one ? ` about ${nameOf(one)}` : ' for your customers', place = slugs.length > 1 ? `, account ${n + 1} of ${slugs.length}` : '';
        let done = 0;
        const ask = async (step) => {
          const answer = await from.gather(step.prompt, one ? [nameOf(one)] : [], one && step === steps[0] ? knownKeys(one) : [], from.chosen);
          done += 1;
          say(`Asking ${from.name}${about}: ${done} of ${steps.length} answered${place}`);
          return answer;
        };
        say(`Asking ${from.name}${about}${place}...`);
        const answers = [];
        if (from.together) answers.push(...await Promise.allSettled(steps.map(ask)));
        else for (const step of steps) { answers.push(...await Promise.allSettled([ask(step)])); if ([0, 401, 403].includes(answers.at(-1).reason?.status)) break; }
        for (const [i, { value, reason }] of answers.entries()) {
          if (reason) {
            total.notes.push(`${one ? `${nameOf(one)}, ` : ''}${steps[i].about}: ${reason.message}`);
            if ([0, 401, 403].includes(reason.status)) refused = reason;
          } else {
            const result = await receive(value.items, from.system, from.name, { slug: one, citations: value.citations });
            total.added += result.added; total.elsewhere += result.elsewhere; total.notes.push(...result.notes);
            await refresh(true); // So that the next answer is compared with this one.
          }
        }
        if (refused) break;
      }
    } finally { state.asking = ''; drawBar(); }
    state.notes = [...new Set(total.notes)];
    await refresh(typing());
    if (refused && !total.added) throw refused;
    if (total.added && !typing()) show('approvals');
    toast(outcome(total));
  }

  // ---- The Copilot button ----

  const PENDING = PREFIX + 'pull';
  const copilotRoute = () => Sources.COPILOT[(settings.microsoft || {}).copilot || (config.microsoft || {}).copilot] || Sources.COPILOT.workiq;

  /** Asks Copilot from this page. The first time, Microsoft asks the person to sign in, and the pull carries on when they return. */
  async function askCopilot(slug = '') {
    state.setup = null;
    state.paste = null;
    if (live.copilot) {
      try { await gather(live.copilot, slug); } catch (e) {
        if (e.status !== 403) throw e;
        setUp(slug, e.message);
      }
    } else if (microsoftIds() && !state.refused) await signInAndPull(slug);
    else setUp(slug, state.refused);
  }

  function setUp(slug, note = '') {
    state.setup = { slug, note };
    dirty = false;
    draw();
    window.scrollTo(0, 0);
  }

  async function signInAndPull(slug) {
    const { scopes } = copilotRoute();
    let ms = live.ms;
    if (!ms) { ms = Sources.microsoft(microsoftIds()); live.ms = (await ms.start()) ? ms : null; }
    sessionStorage.setItem(PENDING, JSON.stringify({ slug }));
    await (live.ms ? ms.allow(scopes) : ms.signIn(scopes));
  }

  /** Runs after Microsoft sends the person back here. */
  async function resumePull() {
    const pending = JSON.parse(sessionStorage.getItem(PENDING) || 'null');
    sessionStorage.removeItem(PENDING);
    if (!pending) return;
    if (live.copilot) await askCopilot(pending.slug);
    else {
      state.refused = state.microsoftError || 'Microsoft did not give this page permission to ask Copilot.';
      setUp(pending.slug, state.refused);
    }
  }

  const itRequest = () => {
    const page = location.origin + location.pathname;
    return `Please let our account team's Playbook page ask Microsoft 365 Copilot questions on behalf of the signed-in user.

1. In Entra ID, register a single-tenant app.
   Platform: Single-page application. Redirect address: ${page}
   No client secret is needed.
2. Approve ONE of these for the app, with admin consent:

   A. Work IQ (recommended: Microsoft supports it for production, and it needs one permission)
      Delegated permission: WorkIQAgent.Ask, on the Work IQ API.
      Microsoft describes this permission as covering reading and writing. This page only asks questions, and each one tells Copilot not to change anything.
      Work IQ must be turned on for the tenant, with a Copilot Credits billing plan that includes these users. It is charged by use.
      https://learn.microsoft.com/microsoft-365/copilot/extensibility/work-iq/enable-work-iq

   B. Microsoft 365 Copilot Chat API (beta, so not supported by Microsoft for production)
      Delegated Microsoft Graph permissions, all of: ${Sources.COPILOT.graph.scopes.join(', ')}.
      Each user needs a Microsoft 365 Copilot licence. There is no charge by use.

3. Send back the Directory (tenant) ID, the Application (client) ID, and whether you approved A or B.

The page has no server. Copilot's answers go straight to the user's browser, and Copilot sees only what that user can already open.
Setup guide: https://github.com/punkrockquantum/Dinosaurs-Will-Die/blob/main/docs/SETUP.md#one-click-copilot`;
  };
  const copyRequest = () => button('Copy the request for IT', async () => {
    try { await navigator.clipboard.writeText(itRequest()); toast('Copied. Paste it into an email or ticket to IT.'); } catch { throw Error('Your browser did not allow copying. Open the request and copy it from there.'); }
  });
  const requestText = () => el('details', {}, el('summary', {}, 'See the request'), el('pre', { className: 'ci-request' }, itRequest()));

  const idField = (label, value) => el('label', {}, label, el('input', { value: value || '', placeholder: '00000000-0000-0000-0000-000000000000', maxLength: 60, autocomplete: 'off' }));
  const routeField = () => el('label', {}, 'What IT approved', el('select', {}, Object.entries(Sources.COPILOT).map(([value, { name }]) => el('option', { value, selected: Sources.COPILOT[value] === copilotRoute() }, name + (value === 'workiq' ? ' (recommended)' : '')))));
  const typed = (node) => node.querySelector('input,select').value.trim();

  function setupCard() {
    const { slug, note } = state.setup, old = microsoftIds() || {};
    const tenant = idField('Directory (tenant) ID', old.tenantId), client = idField('Application (client) ID', old.clientId), route = routeField();
    return card('Let this page ask Copilot', note && el('p', { className: 'ci-error' }, note),
      el('p', {}, 'Microsoft lets a page ask Copilot only after your IT team approves it once. After that, Pull from Copilot runs here and fills in your accounts.'),
      el('ol', { className: 'ci-steps' }, el('li', {}, 'Send IT the request below.'), el('li', {}, 'Enter the two IDs they send back. They are not passwords.'), el('li', {}, 'Click Connect and pull, and sign in with your work account.')),
      el('div', { className: 'ci-row' }, copyRequest()), requestText(),
      el('div', { className: 'ci-grid' }, tenant, client, route),
      el('div', { className: 'ci-row' }, button('Connect and pull', async () => {
        if (!GUID.test(typed(tenant)) || !GUID.test(typed(client))) throw Error('Enter both IDs exactly as IT gave them');
        const same = typed(tenant) === old.tenantId && typed(client) === old.clientId;
        saveSettings({ microsoft: { ...(same ? old : { library: 'Playbook' }), tenantId: typed(tenant), clientId: typed(client), copilot: typed(route) } });
        if (!same) live.ms = null;
        state.refused = '';
        await signInAndPull(slug);
      }, ''), button('Cancel', () => { state.setup = null; dirty = false; draw(); })),
      el('details', {}, el('summary', {}, 'No approval yet? Copy and paste instead'), muted('This opens Copilot with the question ready. You press Send there, then paste its answer here.'),
        button('Open Copilot', () => { state.setup = null; state.paste = { slug }; openCopilot(); draw(); window.scrollTo(0, 0); })));
  }

  const LINKED = 40;
  /** For one account, every question in one, because each has to be sent by hand. */
  const pastePrompt = () => {
    const { slug } = state.paste, { steps } = config.rules;
    if (!slug) return contextPrompt(steps[0].prompt, [...state.records.keys()].slice(0, LINKED).map(nameOf));
    return steps.map((s, i) => `${steps.length > 1 ? `Part ${i + 1} of ${steps.length}. ` : ''}${contextPrompt(s.prompt, [nameOf(slug)], i ? [] : knownKeys(slug))}`).join('\n\n')
      + '\n\nAnswer every part together, as one single JSON array.';
  };
  function openCopilot() {
    const prompt = pastePrompt();
    // Copied as well, because a long question does not fit in a link and Microsoft can change how its page reads one.
    navigator.clipboard?.writeText(prompt).catch(() => {});
    window.open(Sources.copilotLink(prompt.length < 2500 ? prompt : ''), '_blank', 'noopener');
  }

  async function takeAnswer(text) {
    let found;
    try { found = answerItems(text); } catch { throw Error('That does not look like the full answer. In Copilot, use Copy under the reply, then paste it here.'); }
    const { slug } = state.paste;
    const result = await receive(found, 'copilot', 'Copilot', { slug });
    state.paste = null;
    await refresh();
    toast(outcome(result));
  }

  function pasteCard() {
    const box = el('textarea', { rows: 4, ariaLabel: 'Copilot’s answer', placeholder: 'Or paste the answer here' });
    box.addEventListener('paste', () => setTimeout(() => takeAnswer(box.value).catch((e) => toast(e.message)), 0));
    const many = !state.paste.slug && state.records.size > LINKED;
    return card('Finish in Copilot',
      el('ol', { className: 'ci-steps' }, el('li', {}, 'In the Copilot tab, press Send. If the question is not filled in, paste it first; it has been copied.'), el('li', {}, 'When Copilot has answered, use Copy under its reply.'), el('li', {}, 'Come back here and click Paste the answer.')),
      many && muted(`This covers your first ${LINKED} accounts. Open an account to ask about one of the others.`),
      el('div', { className: 'ci-row' }, button('Paste the answer', async () => {
        let text;
        try { text = await navigator.clipboard.readText(); } catch { box.focus(); throw Error('Your browser did not allow that. Click in the box and paste instead.'); }
        await takeAnswer(text);
      }, ''), button('Open Copilot', openCopilot), button('Cancel', () => { state.paste = null; dirty = false; draw(); })),
      box);
  }

  /** Findings for accounts that are not in this workspace. Adding an account is always a person's decision. */
  function strangersCard() {
    const settle = async (slug, add) => {
      const { name, facts, forms, entries } = state.strangers.get(slug);
      if (add) {
        await store.write(`approved/${slug}.json`, newRecord({ slug, name, aliases: [], domains: [], clari_opportunities: [] }));
        await refresh(true);
        await sendFacts(state.records.get(slug).data, facts, true, contextMark);
        await sendFields(state.records.get(slug).data, forms);
      } else saveSettings({ ignored: [...refusals(), slug] });
      state.strangers.delete(slug);
      for (const id of entries) if (![...state.strangers.values()].some((s) => s.entries.has(id))) await live.helper?.done(id);
    };
    const all = [...state.strangers];
    return card('Accounts found that you have not added', isSuper() ? null : muted('A super-user can add these.'), isSuper() && muted('Add the ones you want, then pull again to fill in their details.'), all.map(([slug, s]) => el('div', { className: 'ci-item ci-row' }, el('b', {}, s.name), muted(plural(s.facts.length + s.forms.length, 'item')), el('span', { className: 'ci-space' }),
      isSuper() && button('Add account', async () => { await settle(slug, true); await refresh(); toast(`${s.name} added. Its items are waiting for approval.`); }), button('Ignore', async () => { await settle(slug, false); draw(); }))),
    isSuper() && all.length > 1 && button(`Add all ${all.length} accounts`, async () => { for (const [slug] of all) await settle(slug, true); await refresh(); toast(`${all.length} accounts added. Their items are waiting for approval.`); }, ''));
  }

  // ---- The Playbook helper on this computer ----

  let sharedNames = '';
  /** Collects what other tools have sent to the helper, and tells it which accounts to look for. */
  async function collect() {
    if (!live.helper || !canEdit() || store.sample) return;
    const names = [...state.records.keys()].map(nameOf);
    if (names.join() !== sharedNames) { await live.helper.accounts(names); sharedNames = names.join(); }
    let added = 0;
    for (const entry of await live.helper.inbox()) {
      const result = await receive(entry.items, 'assistant', entry.from, { entry: entry.id });
      added += result.added;
      if (!result.elsewhere) await live.helper.done(entry.id);
    }
    if (added || state.strangers.size) await refresh(true);
    if (added) toast(items(added));
  }

  async function connectHelper(token) {
    const helper = Sources.helper(token);
    const { model } = await helper.status();
    live.helper = helper;
    sessionStorage.setItem(PREFIX + 'helper', token);
    if (model && !live.ai) { live.ai = helper.model(model); live.research = live.ai; }
    helper.servers().then((names) => { state.helperServers = names; if (!typing()) draw(); }).catch(() => { state.helperServers = []; });
    await collect();
  }
  const dropHelper = () => {
    if (live.ai && !live.ai.remote) { live.ai = null; live.research = null; }
    live.helper = null;
    state.helperServers = null;
    sharedNames = '';
    sessionStorage.removeItem(PREFIX + 'helper');
  };

  /** The connected model, if it also has tools it may search. */
  function searcher() {
    if (!live.ai?.gather) return null;
    const chosen = live.ai.remote ? state.servers : (settings.helperServers || []).filter((n) => (state.helperServers || []).includes(n));
    return chosen.length ? { ...live.ai, chosen } : null;
  }
  const pullButtons = (slug = '') => [button('Pull from Copilot', () => askCopilot(slug), ''), searcher() && button(`Pull from ${searcher().name}`, () => gather(searcher(), slug))];

  /** Reads every connected account system for every customer account. */
  async function syncAll() {
    if (state.syncing || !canEdit() || !(live.office365 || live.clari)) return;
    state.syncing = true;
    state.notes = [];
    let added = 0;
    try {
      await refresh(true);
      const reader = live.office365 && live.ms ? live.ms.reader() : undefined;
      for (const type of ['office365', 'clari']) {
        if (!live[type]) continue;
        for (const slug of [...state.records.keys()]) {
          const record = state.records.get(slug).data;
          if (type === 'clari' && !(record.account.clari_opportunities || []).length) continue;
          try {
            const result = await pull(type, record, reader);
            added += result.added;
            state.notes.push(...result.notes);
          } catch (e) {
            state.notes.push(`${JOBS[type]}: ${e.message}`);
            if (e.status === 401) break;
          }
        }
      }
      state.notes = [...new Set(state.notes)];
      state.updated = new Date();
    } finally { state.syncing = false; }
    await refresh(true);
    if (added) toast(`${added} new ${added === 1 ? 'item' : 'items'} waiting for approval`);
  }

  function startClock() {
    setInterval(() => {
      if (document.hidden || state.syncing) return;
      if (autoOn() && (live.office365 || live.clari) && !store.sample && Date.now() - (state.updated || 0) >= EVERY) syncAll();
      else if (store.shared || isLocal()) refresh(true);
      if (!state.asking) collect().catch(() => {});
    }, 30000);
  }

  /** A super-user's own entry needs no second approval, but is still recorded in the history. */
  async function submit(slug, type, payload) {
    if (!isSuper()) return propose(slug, type, payload);
    const path = `approved/${slug}.json`, current = await store.read(path);
    const mark = type === 'fact' ? await factMark(payload) : '';
    const next = decide(current.data, { id: newId(), type, payload, author: me.name, fingerprint: mark }, 'approved', me.name, new Date().toISOString(), 'Entered by a super-user');
    await store.write(path, JSON.stringify(next, null, 1), current.etag);
    toast('Saved');
    await refresh();
  }

  async function propose(slug, type, payload) {
    await send(slug, type, payload);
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
    if (decision === 'approved' && proposal.type === 'fields') fillPlaybook(proposal);
  }

  // ---- Playbook link ----

  // The same empty rows the Playbook makes for its own Add buttons.
  const BLANK = {
    site: () => ({}),
    person: () => ({ id: uid(), name: '', team: '', role: '', region: '', responsibility: '', email: '', engagement: 'Not Identified', notes: '' }),
    task: () => ({ id: uid(), title: '', description: '', phase: PHASES[0], site: '', region: '', owner: '', team: '', priority: 'Medium', status: 'Not Started', due: '', dependencies: '', deliverable: '', comments: '', evidence: '' }),
    decision: () => ({ id: uid(), title: '', context: '', site: '', owner: '', teams: '', due: '', status: 'Open', outcome: '', evidence: '' }),
  };
  const openInTabs = (name) => (D.op.customer || '').trim().toLowerCase() === name.toLowerCase();

  /** Newly approved values go straight onto the form if this account is open there, without changing anything typed. */
  function fillPlaybook(proposal) {
    const { name } = state.records.get(proposal.account).data.account;
    if (!openInTabs(name)) { state.filled.add(proposal.account); return; }
    applyFields(D, [proposal.payload], BLANK, true);
    render();
  }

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
    applyFields(next, record.fields || [], BLANK);
    next.openedAt = new Date().toISOString();
    D = validate(next);
    siteEdit = -1;
    state.filled.delete(record.account.slug);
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

  const plural = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const openAccount = (slug, name) => el('button', { type: 'button', className: 'ci-link', on: { click: () => { state.slug = slug; show('account'); } } }, name);
  const table = (label, heads, rows) => el('div', { className: 'ci-scroll', tabIndex: 0, role: 'region', ariaLabel: label },
    el('table', { className: 'ci-table' }, el('thead', {}, el('tr', {}, heads.map((h) => el('th', { scope: 'col' }, h)))), el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, c)))))));
  const clock = (d) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

  function freshness() {
    const connected = live.office365 || live.clari;
    if (store.sample) return muted('Sample data. Start your own workspace under Connections to use real accounts.');
    if (state.syncing) return muted('Reading your connected accounts...');
    if (!connected) return muted(store.shared ? `Showing shared data as of ${clock(state.loaded || new Date())}. Checks for changes every 30 seconds.` : live.copilot ? 'Copilot is connected. It is asked only when you click Pull from Copilot.' : 'Nothing is connected yet, so this shows only what you enter or import.');
    return muted(`${state.updated ? `Last read at ${clock(state.updated)}. ` : ''}${autoOn() ? 'Refreshes every 5 minutes while this page is open.' : 'Automatic refresh is off.'}`);
  }

  function linkMap(records, links) {
    const svg = (tag, props, ...children) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(props)) n.setAttribute(k, v); n.append(...children); return n; };
    const nodes = records.filter((r) => links.some((l) => l.from === r.account.slug || l.to === r.account.slug)).slice(0, 24);
    const at = new Map(nodes.map((r, i) => { const a = (2 * Math.PI * i) / nodes.length - Math.PI / 2; return [r.account.slug, [360 + 210 * Math.cos(a), 180 + 125 * Math.sin(a)]]; }));
    return svg('svg', { viewBox: '0 0 720 360', class: 'ci-map', role: 'img', 'aria-label': 'Map of linked accounts. The same links are listed below.' },
      ...links.filter((l) => at.has(l.from) && at.has(l.to)).map((l) => {
        const [x1, y1] = at.get(l.from), [x2, y2] = at.get(l.to);
        return svg('line', { x1, y1, x2, y2, class: linkWarning(l, records, today()) ? 'ci-edge warn' : l.confirmed ? 'ci-edge' : 'ci-edge maybe' });
      }),
      ...nodes.map((r) => {
        const [x, y] = at.get(r.account.slug), s = score(r, today()), name = r.account.name;
        return svg('g', { class: `ci-node ci-${s.band.split(' ')[0]}` }, svg('circle', { cx: x, cy: y, r: 23 }), svg('text', { x, y: y + 5, class: 'ci-num' }, s.value === null ? '?' : String(s.value)),
          svg('text', { x, y: y + 41, class: 'ci-name' }, name.length > 24 ? name.slice(0, 23) + '…' : name));
      }));
  }

  function linkForm(records) {
    const choose = (label, options) => el('label', {}, label, el('select', { name: label }, options.map(([value, text]) => el('option', { value }, text))));
    const names = records.map((r) => [r.account.slug, r.account.name]);
    const from = choose('Account', names), kind = choose('Relationship', ['Depends on', 'Shares capacity with', 'Shares people with', 'Related to'].map((k) => [k, k])), to = choose('Other account', names);
    to.querySelector('select').selectedIndex = 1;
    const note = el('input', { maxLength: 300, placeholder: 'For example, both need the same Frankfurt hall' });
    const value = (node) => node.querySelector('select').value;
    return el('div', { className: 'ci-row ci-form' }, from, kind, to, el('label', { className: 'ci-wide' }, 'Why', note), button('Add link', async () => {
      if (value(from) === value(to)) throw Error('Choose two different accounts');
      await saveLink(value(from), value(to), value(kind), note.value.trim());
    }, ''));
  }
  const nameOf = (slug) => state.records.get(slug)?.data.account.name || slug;
  const saveLink = (from, to, kind, note) => submit(from, 'link', { id: newId(), to, kind, note, title: `${nameOf(from)}: ${kind.toLowerCase()} ${nameOf(to)}` });

  function dashboard() {
    const records = [...state.records.values()].map((r) => r.data);
    const list = records.map((r) => ({ r, s: score(r, today()) })).sort((a, b) => (a.s.value ?? 101) - (b.s.value ?? 101));
    const head = el('div', { className: 'ci-row ci-split' },
      el('div', {}, el('h2', {}, 'Overview'), freshness()),
      el('div', { className: 'ci-row' }, canEdit() && config.rules && pullButtons(), (live.office365 || live.clari) && !store.sample && canEdit() && button('Refresh now', syncAll),
        isSuper() && button('Import accounts', () => pickFile((file) => importAccounts(file))), isSuper() && button('Add account', () => accountForm())));
    const found = state.strangers.size ? strangersCard() : null;
    if (!list.length) return [head, found, card('No accounts yet', muted(isSuper() ? 'Pull from Copilot to find the customers you work with, import a spreadsheet with an Account column, or add an account yourself.' : 'A super-user needs to add the first account.'))];
    const open = records.flatMap((r) => r.actions).filter((a) => a.status !== 'Done');
    const overdue = open.filter((a) => a.due && a.due < today()).length;
    const deals = opportunities(records, today()), links = findLinks(records);
    const mw = deals.reduce((a, d) => a + d.mw, 0), money = deals.reduce((a, d) => a + d.money, 0);
    const tile = (value, label, alarm) => el('div', { className: 'ci-tile' }, el('b', { className: alarm ? 'ci-error' : '' }, value), el('span', {}, label));
    const linksOf = (slug) => links.filter((l) => l.confirmed && (l.from === slug || l.to === slug)).length;
    const attention = list.filter(({ s }) => s.value !== null && s.value < 55).length;
    const order = [...links].sort((a, b) => Boolean(linkWarning(b, records, today())) - Boolean(linkWarning(a, records, today())) || b.confirmed - a.confirmed);
    return [head, found,
      el('div', { className: 'ci-tiles' }, tile(String(list.length), list.length === 1 ? 'account' : 'accounts'), tile(String(attention), 'need attention', attention),
        tile(String(deals.length), deals.length === 1 ? 'opportunity' : 'opportunities'), mw ? tile(`${Number(mw.toFixed(1))} MW`, 'in opportunities') : null,
        money ? tile(money.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 }), 'total value, currencies not converted') : null,
        tile(String(overdue), overdue === 1 ? 'overdue action' : 'overdue actions', overdue), tile(String(state.proposals.length), 'waiting for approval')),
      card('Accounts', table('Accounts', ['Account', 'Relationship', 'Opportunities', 'Linked accounts', 'Next action', 'Waiting'], list.map(({ r, s }) => {
        const next = r.actions.filter((a) => a.status !== 'Done').sort((a, b) => ((a.due || '9') < (b.due || '9') ? -1 : 1))[0];
        return [openAccount(r.account.slug, r.account.name), el('span', { className: `ci-${s.band.split(' ')[0]}` }, el('b', {}, s.value === null ? 'TBD' : String(s.value)), ` ${s.band}`),
          String(deals.filter((d) => d.slug === r.account.slug).length), String(linksOf(r.account.slug)),
          next ? el('span', {}, next.title, next.due ? el('span', { className: next.due < today() ? 'ci-sub ci-error' : 'ci-sub' }, `${next.due < today() ? 'Overdue since' : 'Due'} ${nice(next.due)}`) : null) : 'None',
          String(pendingFor(r.account.slug).length)];
      }))),
      card('Opportunities', deals.length ? table('Opportunities', ['Opportunity', 'Account', 'Details', 'Due', 'Owner', 'Last confirmed'], deals.map((d) => [
        el('b', {}, d.fact.title), openAccount(d.slug, d.account), d.fact.value || 'No details', d.fact.due ? el('span', { className: d.late ? 'ci-error' : '' }, nice(d.fact.due)) : 'Not set', d.fact.owner || 'Not set',
        el('span', {}, nice(d.fact.observed_on), el('span', { className: d.stale ? 'ci-sub ci-error' : 'ci-sub' }, `${SYSTEMS[d.fact.source.system]}${d.stale ? ', may be out of date' : ''}`)),
      ])) : muted('No approved opportunities yet. They come from Clari, spreadsheets, messages or your own entries.')),
      list.length > 1 ? card('Links between accounts', links.length ? [linkMap(records, links),
        muted('Solid lines are confirmed. Dashed lines are suggested from approved data. Red lines need attention. The number is the relationship score.'),
        ...order.slice(0, 40).map((l) => {
          const warning = linkWarning(l, records, today());
          return el('div', { className: 'ci-item' }, openAccount(l.from, nameOf(l.from)), ` ${l.confirmed ? l.kind.toLowerCase() : 'may be linked to'} `, openAccount(l.to, nameOf(l.to)), ' ',
            !l.confirmed && el('span', { className: 'badge' }, 'Suggested'), el('p', {}, l.confirmed ? l.note || 'No reason given' : l.why.join('. ')), warning && el('p', { className: 'ci-flag block' }, warning),
            canEdit() && el('div', { className: 'ci-row' }, l.confirmed ? button('Remove link', () => submit(l.from, 'link', { id: l.id, to: l.to, removed: true, title: `Remove link: ${nameOf(l.from)} and ${nameOf(l.to)}` }))
              : button('Confirm link', () => saveLink(l.from, l.to, l.kind, l.why.join('. ').slice(0, 300)))));
        }), order.length > 40 && muted(`${order.length - 40} more suggested links are not shown.`)] : muted('No links found yet. Add one below, or they are suggested when accounts share a location, an owner or a contact.'),
      canEdit() && linkForm(records)) : null,
    ];
  }

  function pickFile(run) {
    const input = el('input', { type: 'file', accept: '.xlsx,.csv' });
    input.addEventListener('change', async () => { try { if (input.files[0]) await run(input.files[0]); } catch (e) { toast(e.message); } });
    input.click();
  }

  const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '');
  const newRecord = (account) => JSON.stringify({ account, facts: [], actions: [], links: [], playbook: null, history: [], audit: [] }, null, 1);

  /** Creates the accounts named in a spreadsheet, then sends each row for approval under its account. */
  async function importAccounts(file) {
    const { items, notes } = sheetFacts(await Sources.readSheets(file), file.name, config.rules);
    const groups = Map.groupBy(items.filter((i) => slugOf(i.account)), (i) => slugOf(i.account));
    if (!groups.size) throw Error('The file needs an Account column with at least one account name.');
    const fresh = [...groups.keys()].filter((slug) => !state.records.has(slug));
    if (!confirm(`Import ${plural(items.length, 'row')} for ${plural(groups.size, 'account')}?${fresh.length ? ` This adds ${plural(fresh.length, 'new account')}.` : ''}`)) return;
    for (const slug of fresh) await store.write(`approved/${slug}.json`, newRecord({ slug, name: groups.get(slug)[0].account, aliases: [], domains: [], clari_opportunities: [] }));
    await refresh();
    let added = 0;
    for (const [slug, rows] of groups) added += await sendFacts(state.records.get(slug).data, rows.map((r) => r.fact), true);
    await refresh();
    toast([`${plural(added, 'item')} waiting for approval`, ...notes].join('. '));
  }

  function accountForm(entry) {
    const old = entry ? entry.data.account : { name: '', aliases: [], domains: [], clari_opportunities: [] };
    const field = (label, name, hint, value) => el('label', {}, label, el('input', { name, placeholder: hint, maxLength: 1000, value }));
    const form = el('form', { className: 'ci-grid' }, field('Account name', 'name', 'Contoso', old.name), field('Other names, separated by commas', 'aliases', '', old.aliases.join(', ')),
      field('Website or email domains', 'domains', 'contoso.com', old.domains.join(', ')), field('Clari opportunity IDs, separated by commas', 'clari', '', old.clari_opportunities.join(', ')),
      el('div', { className: 'ci-row' }, el('button', { className: 'btn small' }, 'Save account'), button('Cancel', () => draw())));
    const split = (name) => form.elements[name].value.split(',').map((x) => x.trim()).filter(Boolean);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = form.elements.name.value.trim(), slug = entry ? old.slug : slugOf(name);
      if (!slug || !name) { toast('Enter an account name'); return; }
      const details = { slug, name, aliases: split('aliases'), domains: split('domains'), clari_opportunities: split('clari') };
      try {
        if (entry) {
          const next = structuredClone(entry.data);
          next.account = details;
          next.audit.push({ proposal: newId(), decision: 'approved', type: 'account', by: me.name, at: new Date().toISOString(), reason: '', title: 'Account details changed' });
          await store.write(`approved/${slug}.json`, JSON.stringify(next, null, 1), entry.etag);
        } else await store.write(`approved/${slug}.json`, newRecord(details));
        toast(`${name} saved`);
        await refresh();
      } catch (e) { toast(!entry && e.status === 409 ? 'An account with that name already exists' : e.message); }
    });
    main.prepend(card(entry ? 'Account details' : 'Add account', form));
    form.elements.name.focus();
    window.scrollTo(0, 0);
  }

  function factForm(slug) {
    const kinds = { opportunity: 'Opportunity', person: 'Stakeholder', risk: 'Risk', commitment: 'Commitment', interaction: 'Meeting or call' };
    const kind = el('select', {}, Object.entries(kinds).map(([value, text]) => el('option', { value }, text)));
    const severity = el('select', {}, ['High', 'Medium', 'Low'].map((x) => el('option', { value: x, selected: x === 'Medium' }, x)));
    const senior = el('input', { type: 'checkbox' }), title = el('input', { maxLength: 200 }), value = el('input', { maxLength: 500 }), due = el('input', { type: 'date' }), owner = el('input', { maxLength: 120 });
    const only = [[el('label', {}, 'Severity', severity), 'risk'], [el('label', {}, 'Director or above', senior), 'person'], [el('label', {}, 'Due or close date', due), 'opportunity commitment risk'], [el('label', {}, 'Owner', owner), 'opportunity commitment risk']];
    const fit = () => only.forEach(([node, when]) => { node.hidden = !when.split(' ').includes(kind.value); });
    kind.addEventListener('change', fit);
    fit();
    return el('div', { className: 'ci-row ci-form' }, el('label', {}, 'Type', kind), el('label', {}, 'Name', title), el('label', { className: 'ci-wide' }, 'Details, such as stage, MW or role', value), only.map(([n]) => n), button('Save', async () => {
      if (!title.value.trim()) { title.focus(); throw Error('Enter a name'); }
      const has = (i) => !only[i][0].hidden;
      await submit(slug, 'fact', {
        id: newId(), kind: kind.value, key: title.value.trim().toLowerCase().split(/\s+/).join(' ').slice(0, 120), title: title.value.trim(), value: value.value.trim(), excerpt: '', sentiment: null,
        severity: has(0) ? severity.value : null, senior: has(1) && senior.checked, due: (has(2) && due.value) || null, owner: has(3) ? owner.value.trim() : '', observed_on: today(),
        source: { system: 'manual', label: `Entered by ${me.name}`.slice(0, 300), url: '' },
      });
    }, ''));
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

  async function importInto(file, record) {
    // The worker reads its own copy, so an import works the same with or without this page's reader.
    if (store.worker) {
      if (!/\.xlsx$/i.test(file.name)) throw Error('Choose an .xlsx file');
      if (file.size > 10485760) throw Error('The file is larger than 10 MB.');
      const path = `uploads/${newId()}.xlsx`;
      await store.write(path, file);
      return ask('excel', record.account.slug, path);
    }
    const { items, notes } = sheetFacts(await Sources.readSheets(file), file.name, config.rules);
    const ours = items.filter((i) => !i.account || mentionedIn(record.account, i.account));
    if (ours.length < items.length) notes.push(`Skipped ${plural(items.length - ours.length, 'row')} about other accounts`);
    const added = await sendFacts(record, ours.map((i) => i.fact), true);
    await refresh();
    toast([`${plural(added, 'item')} waiting for approval`, ...notes].join('. '));
  }

  function account() {
    const entry = state.records.get(state.slug);
    if (!entry) return [card('Account not found', button('Back to dashboard', () => show('dashboard')))];
    const r = entry.data, slug = state.slug, s = score(r, today());
    const groups = [['person', 'Stakeholders'], ['opportunity', 'Opportunities'], ['commitment', 'Commitments'], ['risk', 'Risks'], ['interaction', 'Recent contact'], ['news', 'Company news'], ['metric', 'Metrics'], ['profile', 'Company profile']]
      .map(([kind, title]) => [title, r.facts.filter((f) => f.kind === kind).sort((a, b) => ((a.observed_on || '') < (b.observed_on || '') ? 1 : -1))]).filter(([, f]) => f.length);
    const jobs = state.jobs.filter((j) => j.account === slug).slice(0, 6);
    const waiting = pendingFor(slug).length;
    return [
      el('div', { className: 'ci-row ci-split' }, el('div', {}, el('h2', {}, r.account.name), muted(waiting ? `${waiting} updates waiting for approval` : 'Nothing waiting for approval')),
        el('div', { className: 'ci-row' }, isSuper() && button('Edit details', () => accountForm(entry)), button('Open in Playbook', () => openInPlaybook(r), ''),
          canEdit() && button('Share current Playbook', async () => {
            if (!openInTabs(r.account.name)) throw Error(`The Playbook tabs are not about ${r.account.name}. Open this account in the Playbook first.`);
            await propose(slug, 'playbook', structuredClone(D));
          }))),
      canEdit() && card('Update this account', muted('New information waits for a super-user before it appears here.'),
        el('div', { className: 'ci-row' }, config.rules && pullButtons(slug), button('Research the company', () => run('research', slug)), button('Update from my Office 365', () => run('office365', slug)),
          button('Update from Clari', () => run('clari', slug)), button('Import spreadsheet', () => pickFile((file) => importInto(file, r))), button('Suggest actions', () => run('actions', slug)))),
      canEdit() && card('Add information yourself', factForm(slug)),
      canEdit() && card('Account plan', store.worker ? [muted('Uses approved information only.'), el('div', { className: 'ci-row' },
        button('Create PowerPoint', () => ask('plan_pptx', slug)), button('Create Word document', () => ask('plan_docx', slug)))] : muted('PowerPoint and Word plans are made by the installed Playbook, or by a shared worker once your data is in SharePoint.')),
      jobs.length ? card('Recent activity', jobs.map((j) => el('div', { className: 'ci-item' }, el('b', {}, JOBS[j.type]), ' ',
        el('span', { className: `badge ${j.status === 'failed' ? 'red' : j.status === 'done' ? 'green' : 'blue'}` }, { queued: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed' }[j.status]),
        el('p', {}, j.message || (store.sample ? 'Working on it.' : 'Waiting for the Playbook worker on your computer.')), j.result && button('Download', () => store.open(j.result))))) : null,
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
    if (p.type === 'fields') return el('div', { className: 'ci-item' }, el('b', {}, x.title), el('dl', { className: 'ci-values' }, Object.entries(x.values).map(([k, v]) => [el('dt', {}, config.rules?.fields[x.section].fields[k][0] || k), el('dd', {}, v)])),
      el('p', { className: 'ci-muted' }, `${SYSTEMS[x.source.system]}: ${x.source.label}, ${nice(x.observed_on)} `, link(x.source.url, 'Open original')));
    if (p.type === 'action_update') return el('div', { className: 'ci-item' }, el('b', {}, x.title || 'Action'), el('p', {}, `Status: ${x.status}. Owner: ${x.owner || 'none'}. Outcome: ${x.outcome || 'none'}.`));
    if (p.type === 'link') return el('div', { className: 'ci-item' }, el('b', {}, x.title), x.note && el('p', {}, x.note));
    return el('div', { className: 'ci-item' }, el('b', {}, 'Shared Playbook'), el('p', {}, `${(x.sites || []).length} sites, ${(x.tasks || []).length} tasks, ${(x.risks || []).length} risks, ${(x.people || []).length} people. Replaces the shared Playbook for this account.`));
  }

  function approvals() {
    const head = el('div', { className: 'ci-row ci-split' }, el('div', {}, el('h2', {}, 'Approvals'), muted(isSuper() ? 'Nothing below is on the dashboard until you approve it.' : 'A super-user reviews these before they reach the dashboard.')));
    const missed = state.notes.length ? card('Not everything came back', state.notes.map((n) => muted(n))) : null;
    const ready = [...state.filled].filter((slug) => state.records.has(slug));
    const filled = ready.length ? card('Ready in the Playbook', muted('Approved values are on the form. Open an account to see them on its tabs.'), el('div', { className: 'ci-row' }, ready.map((slug) => button(`Open ${nameOf(slug)} in the Playbook`, () => openInPlaybook(state.records.get(slug).data), '')))) : null;
    if (!state.proposals.length) return [head, filled, missed, card('All caught up', muted('No updates are waiting.'))];
    const clean = state.proposals.filter((p) => ['fact', 'fields'].includes(p.type) && p.advice === 'approve');
    if (isSuper() && clean.length > 1) head.append(button(`Approve ${clean.length} that passed every check`, async () => {
      if (!confirm(`Approve these ${clean.length} items?\n\n${clean.map((p) => '• ' + p.payload.title).join('\n')}`)) return;
      try { for (const p of clean) await settle(p, 'approved', ''); } finally { await refresh(); }
      toast(`${clean.length} items approved`);
    }));
    return [head, filled, missed, ...state.proposals.map((p) => {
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

  function drawBar() {
    bar.replaceChildren(
      ...[['playbook', 'Playbook'], ['dashboard', 'Overview'], ['approvals', 'Approvals'], ...(config.mode === 'browser' || store.ms ? [['connections', 'Connections']] : [])].map(([view, name]) => {
        const tab = el('button', { type: 'button', className: 'ci-tab', on: { click: () => show(view) } }, name, view === 'approvals' && state.proposals.length ? el('span', { className: 'ci-count' }, String(state.proposals.length)) : null);
        if (state.view === view || (view === 'dashboard' && state.view === 'account')) tab.setAttribute('aria-current', 'page');
        return tab;
      }),
      el('span', { className: 'ci-space' }), state.asking ? el('span', { className: 'ci-busy', role: 'status' }, state.asking) : '', store.sample ? el('span', { className: 'badge' }, 'Sample data') : (live.office365 || live.clari) && autoOn() ? el('span', { className: 'badge green' }, 'Live') : '',
      el('span', { className: 'ci-muted' }, `${me.name} (${me.role === 'SuperUser' ? 'super-user' : me.role.toLowerCase()})`), button(config.mode === 'browser' && !store.shared ? 'Switch workspace' : 'Sign out', leave));
  }

  function draw() {
    drawBar();
    dirty = false;
    if (state.view === 'playbook') return;
    const body = state.error ? [card('The dashboard could not load', el('p', { className: 'ci-error' }, state.error), button('Try again', refresh))] : { dashboard, account, approvals, connections }[state.view]();
    main.replaceChildren(...[state.setup && !state.error && setupCard(), state.paste && !state.error && pasteCard(), ...body].flat(3).filter(Boolean));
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
    main.addEventListener('input', () => { dirty = true; });
    document.body.prepend(bar, main);
    show('dashboard');
    main.replaceChildren(muted('Loading accounts...'));
    startClock();
    return refresh().then(() => (config.mode === 'browser' && !store.sample ? resumePull().catch((e) => toast(e.message)) : null)).then(() => { if (autoOn() && !store.sample) return syncAll(); }).then(() => {
      const token = config.mode === 'browser' && !store.sample && sessionStorage.getItem(PREFIX + 'helper');
      return token && connectHelper(token).then(() => draw());
    }).catch((e) => toast(e.message));
  }

  function gate(message, ...body) {
    document.querySelector('.ci-login')?.remove();
    document.body.append(el('div', { className: 'ci-login', role: 'dialog', ariaLabel: 'Start' }, el('div', {}, el('h1', {}, 'Multi-Site Opportunity Playbook'), ...body.filter(Boolean),
      el('p', { className: 'ci-error', role: 'alert' }, message))));
    document.querySelector('.ci-login button')?.focus();
  }
  const say = (text) => el('p', { className: 'ci-muted' }, text);
  const big = (text, run, kind = '') => {
    const node = el('button', { type: 'button', className: `btn ${kind}` }, text);
    node.addEventListener('click', async () => {
      node.disabled = true;
      try { await run(); } catch (e) { const alert = document.querySelector('.ci-login .ci-error'); if (alert) alert.textContent = e.message; node.disabled = false; }
    });
    return node;
  };
  const roles = () => el('select', {}, el('option', { value: 'superuser' }, 'Super-user: reviews and approves'), el('option', { value: 'contributor' }, 'Contributor: adds information'), el('option', { value: 'viewer' }, 'Viewer: reads only'));

  /** The first screen of the browser version. */
  function welcome(message = '') {
    const role = roles();
    gate(message, say('Connect your own accounts and build a live view. Your data is kept in this browser, or in your SharePoint site if you add one.'),
      big(localStorage.getItem(PREFIX + 'started') ? 'Open my workspace' : 'Start my workspace', () => { saveSettings({ mode: 'local' }); return boot(); }),
      settings.microsoft?.siteHost && big('Open my SharePoint workspace', () => { saveSettings({ mode: 'sharepoint' }); return boot(); }, 'secondary'),
      say('Or look around with made-up accounts first.'), el('label', {}, 'Try it as', role),
      big('Explore sample data', () => { saveSettings({ mode: 'sample' }); sessionStorage.setItem(PREFIX + 'role', role.value); return boot(); }, 'secondary'));
  }

  function login(message = '') {
    const role = store && store.sample && roles();
    gate(message, say(role ? 'Demo mode uses sample data and a pretend sign-in. Nothing leaves this computer.' : 'Use your work account. Your organisation decides who has access.'),
      role && el('label', {}, 'Try it as', role),
      store && big(role ? 'Enter the demo' : 'Sign in with Microsoft', async () => enter(await store.signIn(role ? role.value : undefined))),
      config?.mode === 'browser' && big('Use a different workspace', () => { saveSettings({ mode: '' }); location.reload(); }, 'secondary'));
  }

  async function leave() {
    if (config.mode === 'browser') { saveSettings({ mode: '' }); if (!store.shared) { location.reload(); return; } }
    await store.signOut();
  }

  // ---- Connections ----

  const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const status = (on, text) => el('span', { className: `badge ${on ? 'green' : ''}` }, text || (on ? 'Connected' : 'Not connected'));

  function microsoftCard() {
    if (live.office365) return card('Microsoft 365', el('p', {}, status(true), ` ${state.microsoft}`), muted('Reads your mail, Teams chats and calendar for messages that name your accounts. Items marked private or confidential are skipped.'),
      el('div', { className: 'ci-row' }, button('Refresh now', syncAll), isLocal() && button('Disconnect', () => live.ms.signOut())));
    if (live.ms) return card('Microsoft 365', el('p', {}, status(true, 'Signed in'), ` ${state.microsoft}. Mail, chats and calendar are not connected.`), store.shared && muted('Facts found in your messages go to the shared approval list, where your team can see them.'),
      el('div', { className: 'ci-row' }, button('Connect mail, chats and calendar', () => live.ms.allow(Sources.MAIL), ''), isLocal() && button('Disconnect', () => live.ms.signOut())));
    const old = microsoftIds() || {};
    const input = (label, value, hint) => el('label', {}, label, el('input', { value: value || '', placeholder: hint, maxLength: 300, autocomplete: 'off' }));
    const tenant = input('Directory (tenant) ID', old.tenantId, '00000000-0000-0000-0000-000000000000'), client = input('Application (client) ID', old.clientId, '00000000-0000-0000-0000-000000000000');
    const site = input('SharePoint site address (optional)', old.siteHost && `https://${old.siteHost}${old.sitePath}`, 'https://contoso.sharepoint.com/sites/Accounts');
    const value = (node) => node.querySelector('input').value.trim();
    return card('Microsoft 365', el('p', {}, status(false)), state.microsoftError && el('p', { className: 'ci-error' }, state.microsoftError),
      muted('Microsoft only lets an app read mail after your IT team registers it. Ask them for these two IDs; they are not passwords.'),
      el('div', { className: 'ci-grid' }, tenant, client, site),
      el('details', {}, el('summary', {}, 'What to send IT'), el('p', {}, 'Please register a single-tenant app in Entra ID with:'), el('ul', {},
        el('li', {}, 'Platform: Single-page application. Redirect address: ', el('code', {}, location.origin + location.pathname)),
        el('li', {}, 'Delegated Microsoft Graph permissions: User.Read, Mail.Read, Chat.Read, Calendars.Read'),
        el('li', {}, 'For Pull from Copilot, use the request on the Copilot card above. One app can do both.'),
        el('li', {}, 'Only if we use SharePoint: Sites.Selected, with write access to that one site')), el('a', { href: 'https://github.com/punkrockquantum/Dinosaurs-Will-Die/blob/main/docs/SETUP.md', target: '_blank', rel: 'noopener noreferrer' }, 'Full setup guide')),
      muted('With a SharePoint site, the workspace is shared and kept there. Without one, it stays in this browser. Existing accounts are not copied across.'),
      button('Sign in with Microsoft', async () => {
        if (!GUID.test(value(tenant)) || !GUID.test(value(client))) throw Error('Enter both IDs exactly as IT gave them');
        const microsoft = { tenantId: value(tenant), clientId: value(client), library: 'Playbook', ...(old.copilot ? { copilot: old.copilot } : {}) };
        if (value(site)) {
          const url = URL.canParse(value(site)) && new URL(value(site));
          if (!url || url.protocol !== 'https:' || !url.hostname.endsWith('.sharepoint.com') || !/^\/(sites|teams)\/[^/]+/.test(url.pathname)) throw Error('The SharePoint address should look like https://contoso.sharepoint.com/sites/Accounts');
          Object.assign(microsoft, { siteHost: url.hostname, sitePath: decodeURI(url.pathname.match(/^\/(sites|teams)\/[^/]+/)[0]) });
        }
        saveSettings({ microsoft, mode: microsoft.siteHost ? 'sharepoint' : 'local' });
        if (microsoft.siteHost) { location.reload(); return; }
        const ms = Sources.microsoft(microsoft);
        await ms.start();
        await ms.signIn([...Sources.PROFILE, ...Sources.MAIL]);
      }, ''));
  }

  function copilotCard() {
    const how = [muted('Asks Copilot four questions about each account: the relationship, the opportunity, the sites and requirements, and the team and actions. It searches your email, chats, meetings and files.'),
      muted('Answers wait under Approvals. Once approved, they fill in the dashboard and the Playbook form.')];
    const pull = button('Pull from Copilot', () => askCopilot(), '');
    if (live.copilot) return card('Copilot', el('p', {}, status(true), ` ${copilotRoute().name}`), how, el('div', { className: 'ci-row' }, pull), copilotRoute() === Sources.COPILOT.workiq && muted('Your organisation is charged by use, so each pull has a small cost.'));
    if (microsoftIds()) return card('Copilot', el('p', {}, status(false, 'Ready to sign in')), how, muted('The first pull asks you to sign in to Microsoft, then carries on by itself.'), el('div', { className: 'ci-row' }, pull, button('Change the connection', () => setUp('', state.refused))));
    return card('Copilot', el('p', {}, status(false, 'Needs IT approval once')), how, el('div', { className: 'ci-row' }, button('Connect Copilot', () => setUp(''), ''), copyRequest()), requestText());
  }

  function keyCard() {
    const about = muted('Reads the opportunities whose IDs are set on each account. Set them under Edit details.');
    if (live.clari) return card('Clari', el('p', {}, status(true)), about, button('Disconnect', () => { live.clari = null; draw(); }));
    const key = el('input', { type: 'password', autocomplete: 'off', maxLength: 500 });
    return card('Clari', el('p', {}, status(false)), about, el('div', { className: 'ci-row ci-form' }, el('label', { className: 'ci-wide' }, 'Clari API key', key), button('Connect', async () => {
      if (!key.value.trim()) { key.focus(); throw Error('Enter the key'); }
      live.clari = Sources.clari(key.value.trim());
      if ([...state.records.values()].some((r) => r.data.account.clari_opportunities.length)) syncAll();
      else toast('Connected. Add Clari opportunity IDs to an account to read them.');
      draw();
    }, '')), muted('The key is held only while this page is open. You enter it again after a reload.'));
  }

  function modelCard() {
    const about = muted('Researches companies on the web, finds facts in your messages and suggests actions. This sends the text of matching messages to the AI service, so check your company allows it. Without it, messages are only searched for key phrases.');
    if (live.ai) return card('AI model', el('p', {}, status(true), ` ${live.ai.name}`), about, live.ai.remote && button('Disconnect', () => { live.ai = null; live.research = null; state.servers = []; draw(); }));
    const service = el('select', {}, el('option', { value: 'claude' }, 'Claude (Anthropic)'), el('option', { value: 'openai' }, 'OpenAI'));
    const key = el('input', { type: 'password', autocomplete: 'off', maxLength: 500 }), model = el('input', { maxLength: 100, autocomplete: 'off', placeholder: 'The model name from your OpenAI account' });
    const modelField = el('label', { className: 'ci-wide', hidden: true }, 'Model', model);
    service.addEventListener('change', () => { modelField.hidden = service.value !== 'openai'; });
    return card('AI model', el('p', {}, status(false)), about, el('div', { className: 'ci-row ci-form' }, el('label', {}, 'Service', service), el('label', { className: 'ci-wide' }, 'API key', key), modelField, button('Connect model', async () => {
      if (!key.value.trim()) { key.focus(); throw Error('Enter the key'); }
      if (service.value === 'openai' && !model.value.trim()) { model.focus(); throw Error('Enter the model name'); }
      const ai = service.value === 'openai' ? Sources.openai(key.value.trim(), model.value.trim(), config.rules) : Sources.claude(key.value.trim(), config.rules);
      await ai.test();
      live.ai = ai; live.research = ai;
      draw();
    }, '')), muted('The key is held only while this page is open. A Claude Enterprise sign-in is not an API key; to use yours, open the Playbook helper below.'));
  }

  function toolsCard() {
    if (!live.ai?.remote) return null;
    const field = (label, hint, type = 'text') => el('label', { className: 'ci-wide' }, label, el('input', { type, placeholder: hint, maxLength: 2000, autocomplete: 'off' }));
    const name = field('Name', 'crm'), url = field('MCP server address', 'https://mcp.example.com/mcp'), token = field('Access token, if it needs one', '', 'password'), tools = field('Tools it may use, separated by commas', 'search_accounts, get_opportunity');
    const value = (node) => node.querySelector('input').value.trim();
    return card('MCP tools', muted(`Lets ${live.ai.name} search your other systems through MCP servers on the internet. List only tools that read, because text it finds could try to misuse one that sends or changes things.`),
      state.servers.map((s) => el('div', { className: 'ci-item ci-row' }, el('b', {}, s.name), muted(s.tools.join(', ')), el('span', { className: 'ci-space' }), button('Remove', () => { state.servers = state.servers.filter((x) => x !== s); draw(); }))),
      el('div', { className: 'ci-row ci-form' }, name, url, tools, token, button('Add server', () => {
        const server = { name: value(name), url: value(url), token: value(token), tools: value(tools).split(',').map((x) => x.trim()).filter(Boolean) };
        if (!/^[a-zA-Z][\w-]{0,40}$/.test(server.name) || state.servers.some((s) => s.name === server.name)) throw Error('Give the server a short name of its own, using letters, numbers and dashes');
        if (!URL.canParse(server.url) || new URL(server.url).protocol !== 'https:') throw Error('The address must start with https://');
        if (!server.tools.length || !server.tools.every((t) => /^[\w.-]{1,128}$/.test(t))) throw Error('List the tools it may use, as named by the server');
        state.servers.push(server);
        draw();
      })), state.servers.length ? button(`Pull from ${live.ai.name}`, () => gather(searcher()), '') : null, muted('Servers and tokens are held only while this page is open.'));
  }

  function helperCard() {
    const mcp = JSON.stringify({ mcpServers: { playbook: { command: 'playbook', args: ['mcp'] } } });
    const more = el('details', {}, el('summary', {}, 'Send findings from Claude, scripts or other tools'), el('ul', {},
      el('li', {}, 'MCP, for Claude Desktop and similar apps. Add to its MCP settings: ', el('code', {}, mcp)),
      el('li', {}, 'MCP, for Claude Code: ', el('code', {}, 'claude mcp add -s user playbook -- playbook mcp')),
      el('li', {}, 'Command line: ', el('code', {}, 'playbook prompt'), ' prints the prompt, and ', el('code', {}, 'playbook add answer.json'), ' sends in the answer.'),
      el('li', {}, 'API: ', link('https://github.com/punkrockquantum/Dinosaurs-Will-Die/blob/main/docs/SETUP.md#playbook-helper', 'see the setup guide'))), muted('Then ask, for example, “Use the playbook tools to update my accounts”. What it sends appears under Approvals.'));
    if (!live.helper) return card('Playbook helper', el('p', {}, status(false)),
      muted('A small program on your computer that connects your Claude Enterprise sign-in, your company’s AI service, and other tools to this page.'),
      muted('If you have installed the Playbook, open “Playbook Helper” from your desktop or menu. It opens this page and connects by itself. It works in Chrome and Edge.'),
      link(new URL('../', location.href).href, 'Get the installer'), more);
    const chosen = new Set(settings.helperServers || []);
    const names = state.helperServers;
    return card('Playbook helper', el('p', {}, status(true), live.ai && !live.ai.remote ? ` Using: ${live.ai.name}` : ''),
      live.ai && !live.ai.remote && [el('b', {}, 'What Claude may search'),
        names === null ? muted('Looking for the connections set up in Claude...') : !names.length ? muted('No connections are set up in Claude on this computer. Add them in Claude, such as Microsoft 365, then open the helper again.') : [
          muted('Claude can use every tool on a connection you tick, including any that send or change things. Tick only ones you trust it with.'),
          names.map((n) => { const box = el('input', { type: 'checkbox', checked: chosen.has(n), on: { change: () => { if (box.checked) chosen.add(n); else chosen.delete(n); saveSettings({ helperServers: [...chosen] }); dirty = false; draw(); } } }); return el('label', { className: 'ci-check' }, box, n); })],
        searcher() && el('div', { className: 'ci-row' }, button(`Pull from ${live.ai.name}`, () => gather(searcher()), ''))],
      more, button('Disconnect helper', () => { dropHelper(); draw(); }));
  }

  function connections() {
    const head = el('div', { className: 'ci-row ci-split' }, el('div', {}, el('h2', {}, 'Connections'), freshness()));
    if (store.sample) return [head, card('You are looking at sample data', muted('Real accounts connect to your own workspace, which starts empty and is separate from this one.'), button('Start my workspace', () => { saveSettings({ mode: 'local' }); location.reload(); }, ''))];
    const auto = el('input', { type: 'checkbox', checked: autoOn(), on: { change: () => { saveSettings({ auto: auto.checked }); dirty = false; draw(); } } });
    const save = () => {
      const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify({ playbook: 1, files: store.backup() })], { type: 'application/json' })), download: `playbook-backup-${today()}.json` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    const restore = el('input', { type: 'file', accept: '.json', hidden: true, on: { change: async () => {
      try {
        const { files } = JSON.parse(await restore.files[0].text());
        const okay = files && Object.entries(files).every(([path, body]) => /^(approved|proposals)\/[a-z0-9-]+\.json$/.test(path) && typeof body === 'string' && JSON.parse(body));
        if (!okay) throw Error();
        if (!confirm('Replace everything in this workspace with the backup?')) return;
        store.restore(files);
        await refresh();
        toast('Backup restored');
      } catch { toast('That is not a Playbook backup file'); }
    } } });
    return [head,
      state.notes.length ? card('From the last refresh', state.notes.map((n) => muted(n))) : null,
      el('label', { className: 'ci-check' }, auto, 'Refresh connected accounts every 5 minutes while this page is open'),
      config.rules && copilotCard(),
      microsoftCard(),
      ...(config.mode === 'browser' ? [keyCard(), modelCard(), toolsCard(), helperCard()] : []),
      isLocal() && card('Spreadsheets', muted('Import .xlsx or .csv exports from Salesforce, Clari or your own reports. A file with an Account column can add all your accounts at once.'), button('Import accounts', () => pickFile(importAccounts))),
      isLocal() && card('This workspace', muted('Your accounts are saved in this browser on this computer. They are not encrypted, are not shared, and are lost if you clear your browsing data. Use SharePoint for confidential or team data.'),
        el('div', { className: 'ci-row' }, button('Download a backup', save), button('Restore a backup', () => restore.click()), restore, button('Delete this workspace', () => {
          if (!confirm('Delete every account and update in this workspace from this browser? This cannot be undone.')) return;
          store.clear();
          for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
          location.reload();
        }, 'danger'))),
    ];
  }

  // ---- Start ----

  /** Mail access is separate from sign-in, so check whether it has been given. */
  async function linkMail(ms, account) {
    live.ms = ms;
    state.microsoft = account ? account.toLowerCase() : '';
    try { await ms.token(Sources.MAIL); live.office365 = Sources.office365(ms); } catch { live.office365 = null; }
    if (config.rules) try { await ms.token(copilotRoute().scopes); live.copilot = Sources.copilot(ms, copilotRoute()); } catch { live.copilot = null; }
  }

  async function boot() {
    if (config.mode === 'browser' && settings.mode === 'sample') {
      const role = { superuser: 'SuperUser', contributor: 'Contributor', viewer: 'Viewer' }[sessionStorage.getItem(PREFIX + 'role')];
      if (!role) { welcome(); return; }
      const sample = Sources.sample(config.sample);
      Object.assign(live, { office365: sample.office365, clari: sample.clari, research: sample.research, copilot: sample.copilot });
      store = Sources.browserStore(sessionStorage, PREFIX + 'sample:', sample.records);
      store.sample = true;
      await enter(store.enter({ name: 'you@sample.example', role }));
      return;
    }
    if (isLocal()) {
      store = Sources.browserStore(localStorage, PREFIX + 'local:');
      localStorage.setItem(PREFIX + 'started', '1');
      if (microsoftIds()) {
        try {
          const ms = Sources.microsoft(microsoftIds());
          const account = await ms.start();
          if (account) await linkMail(ms, account.username);
        } catch (e) { state.microsoftError = `Microsoft sign-in did not finish. ${String(e.message || '').slice(0, 300)}`; }
      }
      const first = !Object.keys(localStorage).some((k) => k.startsWith(PREFIX + 'local:approved/'));
      const pulling = sessionStorage.getItem(PENDING);
      const ready = enter(store.enter({ name: state.microsoft || 'you', role: 'SuperUser' }));
      if (!pulling && (state.microsoftError || (first && live.office365))) show('connections');
      await ready;
      return;
    }
    if (config.mode === 'browser' && settings.mode !== 'sharepoint') { welcome(); return; }
    store = config.mode === 'demo' ? Sources.serverStore() : Sources.sharePointStore(config.mode === 'browser' ? settings.microsoft : config);
    const user = await store.start();
    if (!user) { login(); return; }
    if (store.ms) await linkMail(store.ms, user.name);
    await enter(user);
  }

  document.body.classList.add('ci-locked');
  (async () => {
    try {
      const response = await fetch('connected/config.json', { cache: 'no-store' });
      if (!response.ok) throw Error('The site settings are missing.');
      config = await response.json();
      const passed = config.mode === 'browser' && location.hash.match(/^#helper=([\w-]{20,100})$/);
      if (passed) {
        // Sent by the helper when it opens this page. Taken out of the address so it is not kept in the history.
        sessionStorage.setItem(PREFIX + 'helper', passed[1]);
        history.replaceState(null, '', location.pathname);
        if (!settings.mode || settings.mode === 'sample') saveSettings({ mode: 'local' });
      }
      await boot();
    } catch (e) { login(e.message || 'Sign-in could not start. Reload to try again.'); }
  })();
})();
