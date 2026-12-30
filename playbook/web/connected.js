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

  const FRESH_DAYS = { person: 365, opportunity: 60, risk: 60, interaction: 120, commitment: 180, metric: 90, profile: 730, news: 180 };
  const TRUST = { clari: 4, manual: 3, excel: 3, calendar: 3, outlook: 2, teams: 2, web: 1 };
  const KEYWORD_RULES = [
    [/\brenew(al|ing)?\b/i, 'commitment', 'renewal', null],
    [/\b(delay|slip|late|outage|escalat\w+|concern\w*|unhappy|frustrated)\b/i, 'risk', 'delivery concern', -0.6],
    [/\b(expan\w+|additional capacity|new site|more capacity)\b/i, 'opportunity', 'expansion interest', 0.5],
    [/\b(thank you|great work|pleased|impressed|delighted)\b/i, 'interaction', 'positive feedback', 0.8],
  ];
  const addDays = (iso, delta) => new Date(Date.parse(iso + 'T12:00:00Z') + delta * 86400000).toISOString().slice(0, 10);
  const shortExcerpt = (text) => {
    const clean = String(text || '').trim().replace(/\s+/g, ' ');
    return clean.length <= 300 ? clean : clean.slice(0, 297) + '...';
  };
  const plainHtml = (value) => String(value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
  const mentionedIn = (account, text) => {
    const names = [account.name, ...(account.aliases || []), ...(account.domains || [])];
    return names.some((n) => {
      const term = (n || '').trim();
      if (!term) return false;
      const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<!\\w)${esc}(?!\\w)`, 'i').test(text || '');
    });
  };
  const factKey = (f) => `${f.kind}|${f.key}|${(f.value || '').trim().toLowerCase()}|${f.source.url || f.source.label}`;

  function factsByKeyword(messages, makeId = () => Math.random().toString(16).slice(2, 18)) {
    const facts = [];
    for (const msg of messages) {
      for (const sentence of String(msg.text || '').split(/(?<=[.!?])\s+|\n/)) {
        const s = sentence.trim();
        if (!s) continue;
        for (const [pattern, kind, key, sentiment] of KEYWORD_RULES) {
          if (pattern.test(s)) {
            facts.push({
              id: makeId(), kind, key, title: key[0].toUpperCase() + key.slice(1),
              value: s.slice(0, 200), excerpt: shortExcerpt(s), sentiment,
              severity: kind === 'risk' ? 'Medium' : null, senior: false, due: null, owner: '',
              observed_on: msg.sent_on, source: msg.source,
            });
            break;
          }
        }
      }
    }
    return facts;
  }

  function checkFact(fact, account, record, todayStr, aboutAccount = false) {
    const flags = [];
    const add = (code, level, message) => flags.push({ code, level, message });
    if (!fact.observed_on) add('no_date', 'warn', 'The source gives no date, so its age is unknown.');
    else if (fact.observed_on > todayStr) add('future_date', 'block', `Dated in the future (${fact.observed_on}).`);
    else if (days(fact.observed_on, todayStr) > FRESH_DAYS[fact.kind]) {
      const age = days(fact.observed_on, todayStr);
      add('stale', 'warn', `${age} days old; this kind of information usually lasts ${FRESH_DAYS[fact.kind]} days.`);
    }
    const text = `${fact.title} ${fact.value} ${fact.excerpt || ''} ${fact.source.label} ${fact.source.url || ''}`;
    if (!aboutAccount && !mentionedIn(account, text)) add('not_about_account', 'warn', `Nothing in this item mentions ${account.name}.`);
    const current = fact.kind === 'interaction' ? null : record.facts.find((f) => f.kind === fact.kind && f.key === fact.key);
    if (current && current.value.trim().toLowerCase() !== fact.value.trim().toLowerCase()) {
      const older = fact.observed_on && current.observed_on && fact.observed_on < current.observed_on;
      const weaker = TRUST[fact.source.system] < TRUST[current.source.system];
      if (older) add('older_than_approved', 'block', `Older than the approved value "${current.value}".`);
      else if (weaker) add('conflict', 'warn', `Disagrees with "${current.value}" from a stronger source (${current.source.system}).`);
      else add('replaces', 'info', `Replaces the approved value "${current.value}".`);
    }
    if (fact.source.system === 'web') add('public_source', 'info', 'Public web information. Open the link before approving.');
    return flags;
  }

  function advise(flags) {
    const levels = new Set(flags.map((f) => f.level));
    return levels.has('block') ? 'reject' : levels.has('warn') ? 'review' : 'approve';
  }

  function ruleActions(record, todayStr, makeId = () => Math.random().toString(16).slice(2, 18)) {
    const found = [];
    const taken = new Set(record.actions.map((a) => a.title.toLowerCase()));
    const add = (title, why, priority, dueIn, evidence) => {
      if (taken.has(title.toLowerCase())) return;
      taken.add(title.toLowerCase());
      found.push({
        id: makeId(), title: title.slice(0, 200), why: why.slice(0, 600), priority, owner: '',
        due: addDays(todayStr, dueIn), status: 'Not Started', outcome: '', evidence, baseline_score: null, result_score: null, done_on: null,
      });
    };
    const meetings = record.facts.filter((f) => f.kind === 'interaction' && f.observed_on);
    if (meetings.length) {
      const last = meetings.reduce((a, b) => (a.observed_on > b.observed_on ? a : b));
      const gap = days(last.observed_on, todayStr);
      if (gap > 30) add('Book a customer catch-up', `The last recorded contact was ${gap} days ago.`, 'High', 7, [last.id]);
    }
    for (const r of record.facts.filter((f) => f.kind === 'risk' && f.severity === 'High')) {
      add(`Agree a plan for: ${r.title}`, `This is an open high-severity risk. ${r.value}`, 'High', 7, [r.id]);
    }
    for (const item of record.facts.filter((f) => (f.kind === 'commitment' || f.kind === 'opportunity') && f.due)) {
      const d = days(todayStr, item.due);
      if (d >= 0 && d <= 120) {
        add(`Prepare for ${item.title} on ${item.due}`, `It is due in ${d} days. ${item.value}`, d <= 45 ? 'High' : 'Medium', Math.max(1, Math.min(14, d)), [item.id]);
      }
    }
    const people = record.facts.filter((f) => f.kind === 'person');
    if (people.length && !people.some((p) => p.senior)) {
      add('Identify a senior sponsor at the customer', 'None of the approved contacts is a director or above.', 'Medium', 30, people.map((p) => p.id));
    }
    const old = record.facts.filter((f) => ['opportunity', 'risk', 'commitment'].includes(f.kind) && f.observed_on && days(f.observed_on, todayStr) > FRESH_DAYS[f.kind]);
    if (old.length) {
      add('Confirm out-of-date account details', `${old.length} approved items are past their usual lifetime: ${old.slice(0, 4).map((f) => f.title).join(', ')}`, 'Medium', 14, old.map((f) => f.id));
    }
    return found;
  }

  async function pullOffice365Graph(account, graphAll, todayStr, lookbackDays = 90, makeId = () => Math.random().toString(16).slice(2, 18)) {
    const since = addDays(todayStr, -lookbackDays);
    const term = account.name.replace(/["\\]/g, ' ').trim();
    const messages = [];
    const facts = [];
    const notes = [];
    const parts = [
      ['Outlook', async () => {
        const q = new URLSearchParams({
          $search: `"${term}"`, $select: 'id,subject,from,receivedDateTime,uniqueBody,webLink,sensitivity', $top: '25',
        });
        const rows = await graphAll(`/me/messages?${q}`, 40, { Prefer: 'outlook.body-content-type="text"' });
        for (const row of rows) {
          const sent = (row.receivedDateTime || '').slice(0, 10);
          if (!sent || sent < since || ['private', 'personal', 'confidential'].includes(row.sensitivity)) continue;
          const sender = (row.from && row.from.emailAddress) || {};
          const text = `Subject: ${row.subject || ''}\n${(row.uniqueBody && row.uniqueBody.content) || ''}`;
          if (!mentionedIn(account, `${text} ${sender.address || ''}`)) continue;
          const label = `Email from ${sender.name || 'unknown'}: ${row.subject || 'no subject'}`.slice(0, 300);
          const url = /^https:\/\//.test(row.webLink || '') ? row.webLink : '';
          messages.push({ id: row.id, text: text.slice(0, 6000), sent_on: sent, source: { system: 'outlook', label, url } });
        }
      }],
      ['Teams chats', async () => {
        const chats = await graphAll('/me/chats?$top=50', 30);
        for (const chat of chats) {
          const q = new URLSearchParams({
            $top: '50', $orderby: 'lastModifiedDateTime desc', $filter: `lastModifiedDateTime gt ${since}T00:00:00.000Z`,
          });
          const rows = await graphAll(`/chats/${chat.id}/messages?${q}`, 50);
          const about = mentionedIn(account, chat.topic || '');
          for (const row of rows) {
            const text = plainHtml(row.body && row.body.content);
            if (row.messageType !== 'message' || !text) continue;
            if (!about && !mentionedIn(account, text)) continue;
            const sender = (row.from && row.from.user && row.from.user.displayName) || 'unknown';
            const rawUrl = row.webUrl || chat.webUrl || '';
            const url = /^https:\/\//.test(rawUrl) ? rawUrl : '';
            messages.push({ id: row.id, text: text.slice(0, 6000), sent_on: (row.createdDateTime || '').slice(0, 10), source: { system: 'teams', label: `Teams chat, ${sender}`.slice(0, 300), url } });
          }
        }
      }],
      ['Calendar', async () => {
        const q = new URLSearchParams({
          startDateTime: `${since}T00:00:00Z`, endDateTime: `${todayStr}T23:59:59Z`,
          $select: 'id,subject,start,attendees,webLink,sensitivity,isCancelled', $top: '100',
        });
        const rows = await graphAll(`/me/calendarView?${q}`, 500);
        for (const row of rows) {
          const guests = (row.attendees || []).map((a) => a.emailAddress || {});
          const who = guests.map((g) => g.address || '').join(' ');
          if (row.isCancelled || ['private', 'personal', 'confidential'].includes(row.sensitivity)) continue;
          if (!mentionedIn(account, `${row.subject || ''} ${who}`)) continue;
          const day = ((row.start && row.start.dateTime) || '').slice(0, 10);
          if (!day) continue;
          const title = `Meeting: ${row.subject || 'no subject'}`.slice(0, 200);
          const url = /^https:\/\//.test(row.webLink || '') ? row.webLink : '';
          facts.push({
            id: makeId(), kind: 'interaction', key: `meeting ${day} ${title}`.toLowerCase().slice(0, 120),
            title, value: `${guests.length} invited`, excerpt: '', sentiment: null, severity: null,
            senior: false, due: null, owner: '', observed_on: day,
            source: { system: 'calendar', label: 'Outlook calendar', url },
          });
        }
      }],
    ];
    let failed = 0;
    for (const [name, run] of parts) {
      try { await run(); } catch (e) {
        failed += 1;
        const reason = e && (e.status === 401 || e.status === 403) ? 'permission was refused' : `error ${(e && e.status) || 'unknown'}`;
        notes.push(`${name} could not be read: ${reason}`);
      }
    }
    if (failed === parts.length) throw Error('Office 365 could not be read. ' + notes.join('; '));
    return { facts: [...factsByKeyword(messages, makeId), ...facts], notes };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { score, decide, mentionedIn, factsByKeyword, checkFact, advise, ruleActions, pullOffice365Graph };
    return;
  }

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

  function browserDemoStore() {
    const KEY = 'playbook_browser_demo_v1';
    const ROLE_KEY = 'playbook_browser_demo_role_v1';
    const ROLES = { superuser: { name: 'alex@sample.example', role: 'SuperUser' }, contributor: { name: 'sam@sample.example', role: 'Contributor' }, viewer: { name: 'jordan@sample.example', role: 'Viewer' } };
    const src = (system, label) => ({ system, label: `Sample: ${label}`, url: '' });
    const seed = () => {
      const t = today();
      const ago = (n) => addDays(t, -n);
      const mk = (record) => {
        const s = score(record, t).value;
        record.actions[0].baseline_score = s;
        record.history = [{ date: t, score: s, reason: 'Sample data created' }];
        return record;
      };
      const northwind = mk({
        account: { slug: 'northwind-cloud', name: 'Northwind Cloud', aliases: ['Northwind'], domains: ['northwind.example'], clari_opportunities: [] },
        facts: [
          { id: newId(), kind: 'person', key: 'priya raman', title: 'Priya Raman', value: 'VP Infrastructure', senior: true, observed_on: ago(40), excerpt: '', sentiment: null, severity: null, due: null, owner: '', source: src('excel', 'stakeholder report') },
          { id: newId(), kind: 'person', key: 'tom ellis', title: 'Tom Ellis', value: 'Network Architect', senior: false, observed_on: ago(12), excerpt: '', sentiment: null, severity: null, due: null, owner: '', source: src('excel', 'stakeholder report') },
          { id: newId(), kind: 'opportunity', key: 'emea expansion', title: 'EMEA expansion', value: 'Solution design · 2.4 MW across Frankfurt and London', senior: false, observed_on: ago(9), excerpt: '', sentiment: null, severity: null, due: addDays(t, 75), owner: '', source: src('clari', 'opportunity') },
          { id: newId(), kind: 'interaction', key: 'quarterly review', title: 'Quarterly business review', value: 'Roadmap and capacity discussed', senior: false, observed_on: ago(18), excerpt: '', sentiment: 0.6, severity: null, due: null, owner: '', source: src('calendar', 'meeting') },
          { id: newId(), kind: 'risk', key: 'cooling design', title: 'Liquid cooling design not agreed', value: 'Customer has not confirmed rack density above 50 kW', senior: false, observed_on: ago(9), excerpt: '', sentiment: null, severity: 'High', due: null, owner: '', source: src('teams', 'project chat') },
        ],
        actions: [{ id: newId(), title: 'Confirm rack density with the customer', why: 'The cooling design depends on it.', priority: 'High', owner: 'Solutions Engineering', due: addDays(t, 10), status: 'In Progress', outcome: '', evidence: [], baseline_score: null, result_score: null, done_on: null }],
        playbook: null, history: [], audit: [],
      });
      const fabrikam = mk({
        account: { slug: 'fabrikam-ai', name: 'Fabrikam AI', aliases: ['Fabrikam'], domains: ['fabrikam.example'], clari_opportunities: [] },
        facts: [
          { id: newId(), kind: 'person', key: 'lena ortiz', title: 'Lena Ortiz', value: 'Procurement Manager', senior: false, observed_on: ago(150), excerpt: '', sentiment: null, severity: null, due: null, owner: '', source: src('excel', 'stakeholder report') },
          { id: newId(), kind: 'interaction', key: 'site visit', title: 'Site visit', value: 'Customer raised concerns about delivery dates', senior: false, observed_on: ago(82), excerpt: '', sentiment: -0.4, severity: null, due: null, owner: '', source: src('calendar', 'meeting') },
          { id: newId(), kind: 'opportunity', key: 'ashburn cluster', title: 'Ashburn training cluster', value: 'Qualification · 6 MW', senior: false, observed_on: ago(70), excerpt: '', sentiment: null, severity: null, due: null, owner: '', source: src('clari', 'opportunity') },
        ],
        actions: [{ id: newId(), title: 'Send a revised delivery schedule', why: 'Promised at the last site visit.', priority: 'High', owner: 'Account Team', due: ago(20), status: 'Not Started', outcome: '', evidence: [], baseline_score: null, result_score: null, done_on: null }],
        playbook: null, history: [], audit: [],
      });
      const files = {};
      for (const rec of [northwind, fabrikam]) files[`approved/${rec.account.slug}.json`] = { body: JSON.stringify(rec), etag: newId(), author: 'sample' };
      return files;
    };
    let files;
    try { files = JSON.parse(sessionStorage.getItem(KEY) || 'null') || seed(); } catch { files = seed(); }
    const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(files)); } catch {} };
    let user = null;
    try { user = JSON.parse(sessionStorage.getItem(ROLE_KEY) || 'null'); } catch {}
    const writeFile = (path, body, etag) => {
      const existing = files[path];
      if (etag && (!existing || existing.etag !== etag)) throw new StoreError(explain(412), 412);
      if (!etag && existing && path.startsWith('approved/')) throw new StoreError(explain(409), 409);
      files[path] = { body: typeof body === 'string' ? body : '', etag: newId(), author: (user && user.name) || 'demo' };
      save();
    };
    const queueProposals = (record, facts, aboutAccount) => {
      const known = new Set(record.facts.map(factKey));
      for (const [p, entry] of Object.entries(files)) {
        if (!p.startsWith('proposals/')) continue;
        const prop = JSON.parse(entry.body);
        if (prop.account === record.account.slug && prop.type === 'fact') known.add(factKey(prop.payload));
      }
      let added = 0;
      for (const f of facts) {
        const fp = factKey(f);
        if (known.has(fp)) continue;
        known.add(fp);
        const flags = checkFact(f, record.account, record, today(), aboutAccount);
        const id = newId();
        writeFile(`proposals/${record.account.slug}--${id}.json`, JSON.stringify({
          id, account: record.account.slug, type: 'fact', payload: f, flags, advice: advise(flags), fingerprint: fp, submitted_at: new Date().toISOString(),
        }));
        added += 1;
      }
      return added;
    };
    const runDemoJob = (jobPath, job) => {
      const recEntry = files[`approved/${job.account}.json`];
      if (!recEntry) return;
      const record = JSON.parse(recEntry.body);
      const t = today();
      const name = record.account.name;
      if (job.type === 'office365') {
        const msgs = [
          { id: '0', text: `Hi team, ${name} would like to discuss the renewal before the end of next quarter. They are pleased with the support so far.`, sent_on: addDays(t, -3), source: src('outlook', `Email about ${name} renewal`) },
          { id: '1', text: `The ${name} team is concerned about a delay to the Frankfurt cross-connects.`, sent_on: addDays(t, -6), source: src('teams', 'Teams chat, delivery team') },
          { id: '2', text: `${name} asked about additional capacity in Singapore.`, sent_on: addDays(t, -210), source: src('outlook', `Email about ${name} capacity`) },
        ];
        const added = queueProposals(record, factsByKeyword(msgs, newId), true);
        job.status = 'done';
        job.message = added ? `${added} sample items sent for approval. No real mailbox was read.` : 'No new sample items.';
      } else if (job.type === 'clari') {
        const fact = { id: newId(), kind: 'opportunity', key: 'interconnection upgrade', title: 'Interconnection upgrade', value: 'Proposal · amount 480000', excerpt: '', sentiment: null, severity: null, senior: false, due: addDays(t, 60), owner: '', observed_on: t, source: src('clari', 'opportunity') };
        const added = queueProposals(record, [fact], true);
        job.status = 'done';
        job.message = added ? '1 sample opportunity sent for approval. Clari was not contacted.' : 'No new sample items.';
      } else if (job.type === 'research') {
        const items = [
          { id: newId(), kind: 'news', key: 'regional expansion', title: `${name} announces regional expansion`, value: 'Plans two new European regions next year', excerpt: '', sentiment: 0.3, severity: null, senior: false, due: null, owner: '', observed_on: addDays(t, -14), source: src('web', 'press release') },
          { id: newId(), kind: 'news', key: 'old funding round', title: `${name} completes funding round`, value: 'Growth funding for new products', excerpt: '', sentiment: null, severity: null, senior: false, due: null, owner: '', observed_on: addDays(t, -400), source: src('web', 'news article') },
        ];
        const added = queueProposals(record, items, true);
        job.status = 'done';
        job.message = added ? `${added} sample news items sent for approval.` : 'No new sample items.';
      } else if (job.type === 'actions') {
        const suggested = ruleActions(record, t, newId);
        let added = 0;
        for (const a of suggested) {
          const id = newId();
          writeFile(`proposals/${record.account.slug}--${id}.json`, JSON.stringify({
            id, account: record.account.slug, type: 'action', payload: a, flags: [], advice: 'approve', fingerprint: a.title.toLowerCase(), submitted_at: new Date().toISOString(),
          }));
          added += 1;
        }
        job.status = 'done';
        job.message = added ? `${added} suggested actions sent for approval.` : 'No new actions suggested.';
      } else {
        job.status = 'done';
        job.message = 'Excel import and PowerPoint/Word plans need the installed Playbook or a shared worker.';
      }
      files[jobPath] = { body: JSON.stringify(job), etag: newId(), author: (user && user.name) || 'demo' };
      save();
    };
    return {
      demo: true,
      async start() { return user; },
      async signIn(role) {
        user = ROLES[role] || ROLES.superuser;
        try { sessionStorage.setItem(ROLE_KEY, JSON.stringify(user)); } catch {}
        return user;
      },
      async signOut() {
        try { sessionStorage.removeItem(ROLE_KEY); } catch {}
        location.reload();
      },
      async list(folder) {
        const prefix = folder + '/';
        return Object.entries(files).filter(([p]) => p.startsWith(prefix)).map(([path, v]) => ({ path, etag: v.etag, author: v.author }));
      },
      async read(path) {
        const v = files[path];
        if (!v) throw new StoreError(explain(404), 404);
        return { data: JSON.parse(v.body), etag: v.etag, author: v.author };
      },
      async write(path, body, etag) {
        if (!user || user.role === 'Viewer') throw new StoreError(explain(403), 403);
        if (path.startsWith('approved/') && user.role !== 'SuperUser') throw new StoreError(explain(403), 403);
        writeFile(path, body, etag);
        if (path.startsWith('requests/')) runDemoJob(path, JSON.parse(body));
      },
      async remove(path) {
        if (!user || user.role !== 'SuperUser') throw new StoreError(explain(403), 403);
        delete files[path];
        save();
      },
      async open() { toast('Downloads are only available when running the installed Playbook.'); },
    };
  }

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
    const tokenFor = async (wanted) => {
      try { return (await app.acquireTokenSilent({ scopes: wanted, account: app.getActiveAccount() })).accessToken; }
      catch (e) {
        if (e instanceof msal.InteractionRequiredAuthError) {
          if (wanted === scopes) { await app.acquireTokenRedirect({ scopes: wanted }); return new Promise(() => {}); }
          return (await app.acquireTokenPopup({ scopes: wanted, account: app.getActiveAccount() })).accessToken;
        }
        throw e;
      }
    };
    const token = () => tokenFor(scopes);
    const callWith = async (wanted, path, options = {}) => {
      const response = await fetch(path.startsWith(GRAPH) ? path : GRAPH + path, {
        ...options, headers: { ...options.headers, Authorization: 'Bearer ' + (await tokenFor(wanted)) },
      });
      if (!response.ok) throw new StoreError(explain(response.status), response.status);
      return response;
    };
    const call = (path, options = {}) => callWith(scopes, path, options);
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
      async pullOffice365(account) {
        const o365Scopes = ['Mail.Read', 'Chat.Read', 'Calendars.Read'];
        const graphAll = async (path, limit, headers = {}) => {
          const rows = [];
          for (let next = path; next && rows.length < limit;) {
            const page = await (await callWith(o365Scopes, next, { headers })).json();
            rows.push(...(page.value || []));
            next = page['@odata.nextLink'];
          }
          return rows.slice(0, limit);
        };
        return pullOffice365Graph(account, graphAll, today(), 90, newId);
      },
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

  async function pullOffice365InBrowser(record) {
    toast('Reading your Outlook, Teams chats and calendar...');
    const { facts, notes } = await store.pullOffice365(record.account);
    const slug = record.account.slug;
    const known = new Set(record.facts.map(factKey));
    for (const p of pendingFor(slug)) {
      if (p.type === 'fact') known.add(factKey(p.payload));
    }
    let added = 0;
    for (const f of facts) {
      const fp = factKey(f);
      if (known.has(fp)) continue;
      known.add(fp);
      const flags = checkFact(f, record.account, record, today(), true);
      const id = newId();
      await store.write(`proposals/${slug}--${id}.json`, JSON.stringify({
        id, account: slug, type: 'fact', payload: f, flags, advice: advise(flags), fingerprint: fp, submitted_at: new Date().toISOString(),
      }));
      added += 1;
    }
    const extra = notes.length ? ` (${notes.join('; ')})` : '';
    toast(added ? `Office 365: ${added} items sent for approval.${extra}` : `Office 365: no new items found.${extra}`);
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
        el('div', { className: 'ci-row' }, button('Research the company', () => ask('research', slug), ''), button('Update from my Office 365', () => (store.pullOffice365 ? pullOffice365InBrowser(r) : ask('office365', slug))),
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
      store = config.mode === 'browser-demo' ? browserDemoStore() : config.mode === 'demo' ? demoStore() : sharePointStore(config);
      const user = await store.start();
      if (user) enter(user); else login();
    } catch (e) { login(e.message || 'Sign-in could not start. Reload to try again.'); }
  })();
})();
