/* Rules and calculations with no screen or network code, so tests can run them without a browser. */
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

  const sameRecord = (a, b) => a.section === b.section && a.record.trim().toLowerCase() === b.record.trim().toLowerCase();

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
        // Values approved before this Playbook was opened are already in it, or were changed on purpose.
        next.fields = (next.fields || []).filter((f) => f.approved_at > (p.openedAt || '')).map((f) => (p.openedAt ? f : { ...f, blank_only: true }));
      } else if (proposal.type === 'fields') {
        const { marks, ...entered } = p;
        next.fields = (next.fields || []).map((f) => (sameRecord(f, p) ? { ...f, values: Object.fromEntries(Object.entries(f.values).filter(([k]) => !(k in p.values))) } : f))
          .filter((f) => Object.keys(f.values).length);
        next.fields.push({ ...entered, approved_at: when });
      } else if (proposal.type === 'link') {
        next.links = (next.links || []).filter((l) => l.id !== p.id);
        if (!p.removed) next.links.push(p);
      } else throw Error('Unknown kind of update');
      next.history.push({ date: today, score: score(next, today).value, reason: entry.title });
    }
    if (proposal.type === 'fields') entry.marks = p.marks;
    next.audit.push(entry);
    return next;
  }

  const FRESH_DAYS = { person: 365, opportunity: 60, risk: 60, interaction: 120, commitment: 180, metric: 90, profile: 730, news: 180 };
  const TRUST = { clari: 4, manual: 3, excel: 3, calendar: 3, outlook: 2, teams: 2, web: 1, copilot: 1, assistant: 1 };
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
  const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const digest = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
    .map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
  /** The same marks as models.py and worker.py, so the browser and the worker recognise each other's items. */
  const factMark = (f) => digest([f.kind, f.key, (f.value || '').trim().toLowerCase(), f.source.url || f.source.label].join('|'));
  /** Assistants word the same thing differently each time, so their items are recognised by subject and date. */
  const contextMark = (f) => digest(['context', f.kind, f.key, f.observed_on || ''].join('|'));
  const actionMark = (a) => digest(`action|${a.title.toLowerCase()}`);
  // Microsoft reads a plus sign in a search as a plus sign, not as a space.
  const query = (values) => new URLSearchParams(values).toString().replace(/\+/g, '%20');

  function factsByKeyword(messages, makeId = newId) {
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
    if (['copilot', 'assistant'].includes(fact.source.system)) {
      if (fact.source.url) add('assistant_source', 'info', 'Found by an AI assistant. Open the link before approving.');
      else add('assistant_source', 'warn', 'Found by an AI assistant, which gave no link to check.');
    }
    return flags;
  }

  function advise(flags) {
    const levels = new Set(flags.map((f) => f.level));
    return levels.has('block') ? 'reject' : levels.has('warn') ? 'review' : 'approve';
  }

  function ruleActions(record, todayStr, makeId = newId) {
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

  async function pullOffice365Graph(account, graphAll, todayStr, lookbackDays = 90, makeId = newId) {
    const since = addDays(todayStr, -lookbackDays);
    const term = account.name.replace(/["\\]/g, ' ').trim();
    const messages = [];
    const facts = [];
    const notes = [];
    const parts = [
      ['Outlook', async () => {
        const q = query({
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
          const q = query({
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
        const q = query({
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
    return { messages, facts, notes };
  }

  // ---- Model answers (the instructions come from extract.py and actions.py at build time) ----

  const squash = (text) => String(text || '').replace(/[^\p{L}\p{N}_]+/gu, ' ').toLowerCase().trim();
  const isoDate = (value) => {
    const day = String(value ?? '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().startsWith(day) ? day : null;
  };

  /** Builds a fact from a model's answer, or returns null if any field is not usable. */
  function makeFact(raw, source, observed) {
    const key = String(raw.key || '').toLowerCase().split(/\s+/).filter(Boolean).join(' ');
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const mood = raw.sentiment ?? null, severity = raw.severity ?? null;
    if (!(raw.kind in FRESH_DAYS) || !key || key.length > 120 || !title || title.length > 200) return null;
    if (mood !== null && !(typeof mood === 'number' && mood >= -1 && mood <= 1)) return null;
    if (severity !== null && !['High', 'Medium', 'Low'].includes(severity)) return null;
    if (raw.due && !isoDate(raw.due)) return null;
    return {
      id: newId(), kind: raw.kind, key, title, value: String(raw.value || '').slice(0, 500), excerpt: shortExcerpt(raw.excerpt),
      sentiment: mood, severity, senior: raw.senior === true, due: isoDate(raw.due), owner: '', observed_on: observed, source,
    };
  }

  function parseItems(text) {
    const found = String(text).match(/\[\s*(?:\{[\s\S]*\}\s*)?\]/);
    let value = null;
    try { value = found && JSON.parse(found[0]); } catch { /* reported below */ }
    if (!Array.isArray(value)) throw Error('The model did not return the expected list');
    return value.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
  }

  /** `ask(system, prompt)` returns the model's list. Anything the message does not support is dropped. */
  async function factsFromMessages(ask, system, account, messages) {
    const facts = [];
    let dropped = 0;
    for (let start = 0; start < messages.length; start += 8) {
      const batch = messages.slice(start, start + 8);
      const data = batch.map((m, n) => ({ id: String(n + 1), date: m.sent_on, text: m.text }));
      for (const raw of await ask(system, `Account: ${JSON.stringify(account.name)}\nMessages:\n${JSON.stringify(data)}`)) {
        const message = batch[Number(raw.message) - 1];
        const excerpt = squash(raw.excerpt);
        const supported = message && excerpt.length >= 8 && squash(message.text).includes(excerpt);
        const fact = supported && makeFact(raw, message.source, message.sent_on);
        if (fact) facts.push(fact); else dropped += 1;
      }
    }
    return { facts, dropped };
  }

  function factsFromResearch(items, urls) {
    const facts = [];
    for (const raw of items) {
      const url = String(raw.url || '');
      if (!url.startsWith('https://') || (urls && !urls.has(url))) continue;
      const fact = makeFact(raw, { system: 'web', label: String(raw.source || 'Web').slice(0, 300), url }, isoDate(raw.published));
      if (fact) facts.push(fact);
    }
    return { facts, dropped: items.length - facts.length };
  }

  /** The same prompt as context_prompt in extract.py. `known` stops an assistant renaming what is already recorded. */
  function contextPrompt(template, names, known = []) {
    const scope = !names.length ? 'every customer account I work with'
      : names.length === 1 ? `the customer account ${JSON.stringify(names[0])}` : `these customer accounts: ${JSON.stringify(names)}`;
    return template.replace('{scope}', () => scope)
      + (known.length ? `\nAlready recorded, so use the same kind and key if you mention it again: ${JSON.stringify(known.slice(0, 60))}` : '');
  }

  /** Copilot marks up names and adds footnote numbers, which are not part of the answer. */
  const answerItems = (text) => parseItems(String(text).replace(/<\/?[A-Z][A-Za-z]*>/g, '').replace(/\[\^\d+\^\]/g, ''));

  function sourceOf(raw, system, name, citations) {
    const title = String(raw.source || '').trim();
    let url = (String(raw.url || '').match(/https:\/\/[^\s)>\]"]+/) || [''])[0];
    if (citations) {
      const same = (c) => c.url === url || (squash(title).length >= 4 && squash(c.name) === squash(title));
      url = (citations.find(same) || { url: '' }).url;
    }
    return { system, label: (title ? `${name}, from ${title}` : name).slice(0, 300), url };
  }

  /** Turns an assistant's answer into facts by account. When the assistant reports its citations
      ([{ name, url }]), only a link found there is kept, so a made-up link never looks like evidence. */
  function contextFacts(items, system, name, citations = null) {
    const facts = [];
    for (const raw of items) {
      const fact = makeFact(raw, sourceOf(raw, system, name, citations), isoDate(raw.date));
      if (fact) facts.push({ account: String(raw.account || '').trim().slice(0, 200), fact: { ...fact, owner: typeof raw.owner === 'string' ? raw.owner.trim().slice(0, 120) : '' } });
    }
    return { facts, dropped: items.length - facts.length };
  }

  // ---- Filling in the Playbook form (the allowed fields come from fields.py at build time) ----

  const NOTHING = /^(unknown|n\/?a|tbd|tbc|none|null|-+|not (stated|specified|found|mentioned|known|available|provided))\.?$/i;
  /** The value as the form stores it, or null if the form would not accept it. */
  function fieldValue(raw, kind) {
    if (raw === null || raw === undefined || typeof raw === 'object') return null;
    const text = String(raw).trim();
    if (!text || NOTHING.test(text)) return null;
    if (Array.isArray(kind)) return kind.find((k) => k.toLowerCase() === text.toLowerCase()) || null;
    if (kind === 'number') return /^\d[\d,]*(\.\d+)?$/.test(text) ? String(Number(text.replace(/,/g, ''))) : null;
    if (kind === 'date') return isoDate(text);
    if (kind === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? text.slice(0, 200) : null;
    return text.slice(0, 1000);
  }

  /** Turns an assistant's answer into Playbook values, one entry for each record. Anything the form does not have is dropped. */
  function contextFields(items, schema, system, name, citations = null) {
    const fields = [];
    let dropped = 0;
    for (const raw of items) {
      const section = Object.hasOwn(schema, raw.section) && schema[raw.section];
      const given = String(raw.record || '').trim().slice(0, 200);
      const record = !section ? '' : Array.isArray(section.record) ? section.record.find((r) => r.toLowerCase() === given.toLowerCase()) : section.record ? given : '';
      const values = {};
      if (section && (record || !section.record)) {
        for (const [key, [, kind]] of Object.entries(section.fields)) {
          const value = fieldValue((raw.fields || {})[key], kind);
          if (value !== null) values[key] = value;
        }
      }
      if (!Object.keys(values).length) { dropped += 1; continue; }
      fields.push({ account: String(raw.account || '').trim().slice(0, 200), entry: {
        title: record ? `${section.title}: ${record}` : section.title, section: raw.section, record, values, observed_on: isoDate(raw.date), source: sourceOf(raw, system, name, citations),
      } });
    }
    return { fields, dropped };
  }

  const LISTS = { requirement: ['requirements', 'name'], commercial: ['commercial', 'name'], milestone: ['milestones', 'name'], site: ['sites', 'code'], person: ['people', 'name'], task: ['tasks', 'title'], decision: ['decisions', 'title'] };
  /** The row of a Playbook that an entry is about, or undefined. */
  function findRow(playbook, { section, record, values = {} }) {
    if (section === 'opportunity') return playbook.op;
    if (section === 'discovery') return playbook.intake;
    const [list, key] = LISTS[section], same = (x, y) => fold(x).trim().toLowerCase() === fold(y).trim().toLowerCase();
    const rows = playbook[list] || [], exact = rows.find((r) => same(r[key], record));
    if (exact || section !== 'site') return exact;
    // A site may be known by its code in one place and its city in another. Two sites in one city stay apart.
    const near = rows.filter((r) => (r.city && (same(r.city, record) || (same(record, values.city) && same(r.city, values.city)))) || (r.name && same(r.name, record)));
    return near.length === 1 ? near[0] : undefined;
  }

  /** What the account has now for one value: the approved entry, or else the shared Playbook. */
  function currentValue(record, entry, key) {
    const approved = (record.fields || []).find((f) => sameRecord(f, entry) && key in f.values);
    if (approved) return { value: approved.values[key], observed_on: approved.observed_on };
    const row = record.playbook && findRow(record.playbook, entry);
    return row && row[key] !== undefined && row[key] !== '' ? { value: String(row[key]), observed_on: null } : null;
  }

  // An assistant words text differently each time, so a value already decided on is recognised by its place and date.
  const fieldMark = (entry, key) => [entry.section, entry.record.trim().toLowerCase(), key, entry.observed_on || ''].join('|');

  /** Leaves only what is new. `known` holds the marks already waiting or decided. Returns null if nothing is left. */
  function newValues(record, entry, known) {
    const values = Object.fromEntries(Object.entries(entry.values).filter(([key, value]) => {
      const now = currentValue(record, entry, key);
      const older = now && now.observed_on && (!entry.observed_on || entry.observed_on < now.observed_on);
      return !known.has(fieldMark(entry, key)) && !older && !(now && now.value.toLowerCase() === value.toLowerCase());
    }));
    return Object.keys(values).length ? { ...entry, values, marks: Object.keys(values).map((k) => fieldMark(entry, k)) } : null;
  }

  function checkFields(entry, record, schema, todayStr) {
    const flags = [];
    const add = (code, level, message) => flags.push({ code, level, message });
    if (!entry.observed_on) add('no_date', 'warn', 'The source gives no date, so its age is unknown.');
    else if (entry.observed_on > todayStr) add('future_date', 'block', `Dated in the future (${entry.observed_on}).`);
    else if (days(entry.observed_on, todayStr) > 365) add('stale', 'warn', `${days(entry.observed_on, todayStr)} days old.`);
    for (const key of Object.keys(entry.values)) {
      const now = currentValue(record, entry, key);
      if (now) add('replaces', 'info', `${schema[entry.section].fields[key][0]}: replaces “${now.value.slice(0, 120)}”.`);
    }
    if (entry.source.url) add('assistant_source', 'info', 'Found by an AI assistant. Open the link before approving.');
    else add('assistant_source', 'warn', 'Found by an AI assistant, which gave no link to check.');
    return flags;
  }

  /** Writes approved entries into a Playbook. `blank` makes an empty row for the lists people can add to. */
  function applyFields(playbook, entries, blank, onlyBlank = false) {
    let filled = 0;
    for (const entry of entries) {
      let row = findRow(playbook, entry);
      if (!row && blank[entry.section]) {
        const [list, key] = LISTS[entry.section];
        row = { ...blank[entry.section](), [key]: entry.record };
        playbook[list].push(row);
      }
      if (!row) continue;
      for (const [key, value] of Object.entries(entry.values)) {
        if ((onlyBlank || entry.blank_only) && row[key]) continue;
        row[key] = value;
        filled += 1;
      }
      if (entry.section === 'site' && row.region) playbook.op.regions = [...new Set([...(playbook.op.regions || []), row.region])];
    }
    return filled;
  }

  function actionsFromModel(items, record, todayStr) {
    const known = new Set(record.facts.map((f) => f.id));
    return items.flatMap((raw) => {
      const evidence = Array.isArray(raw.evidence) ? raw.evidence.filter((e) => known.has(e)) : [];
      const usable = evidence.length && raw.title && String(raw.title).length <= 200 && raw.why && String(raw.why).length <= 600 && ['High', 'Medium', 'Low'].includes(raw.priority);
      return usable ? [{
        id: newId(), title: String(raw.title), why: String(raw.why), priority: raw.priority, owner: '',
        due: typeof raw.due_in_days === 'number' ? addDays(todayStr, Math.min(90, Math.max(1, Math.floor(raw.due_in_days)))) : null,
        status: 'Not Started', outcome: '', evidence, baseline_score: null, result_score: null, done_on: null,
      }] : [];
    }).slice(0, 5);
  }

  // ---- Clari and spreadsheets (the same results as connectors/clari.py and connectors/excel.py) ----

  const plain = (value) => {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value.name || value.label || value.value || '' : value;
    return v === null || v === undefined || typeof v === 'object' ? '' : String(v).split(/\s+/).filter(Boolean).join(' ');
  };

  function clariFacts(rows, todayStr) {
    return rows.map((row) => {
      const fields = Object.fromEntries((row.fields || []).map((f) => [String(f.id || '').split('.').pop().toLowerCase(), f.value]));
      const amount = plain(fields.amount), close = fields.closedate;
      const crm = row.crmScore && 'score' in row.crmScore ? `CRM score ${row.crmScore.score}` : '';
      return {
        id: newId(), kind: 'opportunity', key: `clari ${row.id}`.toLowerCase(), title: (plain(fields.name) || String(row.id)).slice(0, 200),
        value: [plain(fields.stagename || fields.stage), amount && `amount ${amount}`, crm].filter(Boolean).join(' · ').slice(0, 500),
        excerpt: '', sentiment: null, severity: null, senior: false, observed_on: todayStr,
        due: typeof close === 'number' ? isoDate(new Date(close).toISOString()) : isoDate(plain(close)),
        owner: plain(fields.owner).slice(0, 120), source: { system: 'clari', label: `Clari opportunity ${row.id}`, url: '' },
      };
    });
  }

  /** Reads sheets of plain values. Returns [{ account, fact }]; `account` is '' when there is no such column. */
  function sheetFacts(sheets, name, rules) {
    const items = [], notes = [];
    let recognised = false, unclear = 0;
    const senior = new RegExp(rules.senior, 'i');
    for (const sheet of sheets) {
      let columns = null, fallback = 'metric';
      for (const [index, row] of sheet.rows.slice(0, 5000).entries()) {
        const names = [...row].map((c) => plain(c).toLowerCase());
        if (!columns) {
          const found = Object.fromEntries(Object.entries(rules.columns)
            .map(([field, options]) => [field, options.map((o) => names.indexOf(o)).filter((i) => i >= 0)]).filter(([, hits]) => hits.length));
          if (index < 15 && found.title && Object.keys(found).length >= 2) {
            columns = found; recognised = true;
            fallback = names.includes('opportunity') || names.includes('opportunity name') ? 'opportunity' : names.includes('contact name') ? 'person' : names.includes('risk') ? 'risk' : 'metric';
          }
          continue;
        }
        const cell = (field) => plain((columns[field] || []).map((i) => row[i]).find((v) => v !== null && v !== undefined && v !== ''));
        const title = cell('title');
        if (!title) continue;
        const observed = isoDate(cell('date'));
        if (cell('date') && !observed) unclear += 1;
        const kind = rules.types[cell('type').toLowerCase()] || fallback;
        const value = (columns.value || []).map((i) => plain(row[i])).filter(Boolean).join(' · ').slice(0, 500);
        const severity = cell('severity').toLowerCase().replace(/^./, (x) => x.toUpperCase());
        items.push({ account: cell('account'), fact: {
          id: newId(), kind, key: title.toLowerCase().slice(0, 120), title: title.slice(0, 200), value, excerpt: '', sentiment: null,
          severity: ['High', 'Medium', 'Low'].includes(severity) ? severity : null, senior: kind === 'person' && senior.test(value),
          observed_on: observed, due: isoDate(cell('due')), owner: cell('owner').slice(0, 120),
          source: { system: 'excel', label: `${name}, ${sheet.name} row ${index + 1}`.slice(0, 300), url: '' },
        } });
      }
    }
    if (!recognised) throw Error('No header row was found. The file needs a Name or Title column and at least one other known column.');
    if (unclear) notes.push(`${unclear} dates were unclear; use real Excel dates or YYYY-MM-DD`);
    return { items, notes };
  }

  function parseCsv(text) {
    const rows = [[]];
    let cell = '', quoted = false;
    const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    for (let i = 0; i < source.length; i += 1) {
      const c = source[i];
      if (quoted) {
        if (c !== '"') cell += c;
        else if (source[i + 1] === '"') { cell += '"'; i += 1; }
        else quoted = false;
      } else if (c === '"' && !cell) quoted = true;
      else if (c === ',' || c === '\n') { rows.at(-1).push(cell); cell = ''; if (c === '\n') rows.push([]); }
      else cell += c;
    }
    rows.at(-1).push(cell);
    return rows;
  }

  // ---- The view across all accounts ----

  const PLACES = ('Amsterdam,Ashburn,Athens,Atlanta,Austin,Bangkok,Barcelona,Berlin,Bogota,Boston,Brussels,Cape Town,Chennai,Chicago,Copenhagen,Dallas,Denver,Dubai,'
    + 'Dublin,Dusseldorf,Frankfurt,Geneva,Hillsboro,Hong Kong,Houston,Istanbul,Jakarta,Johannesburg,Kuala Lumpur,Lagos,Lisbon,London,Los Angeles,Madrid,Manchester,'
    + 'Marseille,Melbourne,Mexico City,Miami,Milan,Montreal,Mumbai,Munich,Nairobi,New Jersey,New York,Osaka,Oslo,Paris,Phoenix,Portland,Prague,Queretaro,Rome,'
    + 'San Francisco,San Jose,Santa Clara,Santiago,Sao Paulo,Seattle,Seoul,Silicon Valley,Singapore,Stockholm,Sydney,Taipei,Tokyo,Toronto,Vienna,Warsaw,Zurich').split(',');
  const fold = (text) => String(text || '').normalize('NFD').replace(/\p{M}/gu, '');

  function placesOf(record) {
    const live = record.facts.filter((f) => ['opportunity', 'commitment', 'risk'].includes(f.kind)).map((f) => `${f.title} ${f.value}`);
    const cities = ((record.playbook && record.playbook.sites) || []).map((s) => s.city);
    const text = fold([...live, ...cities].join(' \n '));
    return PLACES.filter((p) => new RegExp(`\\b${p}\\b`, 'i').test(text));
  }

  /** Every opportunity in every account, soonest first. */
  function opportunities(records, todayStr) {
    return records.flatMap((r) => r.facts.filter((f) => f.kind === 'opportunity').map((f) => {
      const text = `${f.title} ${f.value}`;
      const mw = [...text.matchAll(/(\d+(?:\.\d+)?)\s*MW\b/gi)].reduce((a, m) => a + Number(m[1]), 0);
      const parts = f.value.split(' · ');
      const money = parts.map((p) => p.match(/^(?:amount )?([\d,]+(?:\.\d+)?)$/i)).filter(Boolean)
        .map((m) => Number(m[1].replace(/,/g, ''))).find((n) => n >= 1000) || 0;
      return { slug: r.account.slug, account: r.account.name, fact: f, mw, money, stale: !!f.observed_on && days(f.observed_on, todayStr) > FRESH_DAYS.opportunity, late: !!f.due && f.due < todayStr };
    })).sort((a, b) => ((a.fact.due || '9') < (b.fact.due || '9') ? -1 : 1));
  }

  /** Links people confirmed, plus links the approved data suggests. A suggestion always says why. */
  function findLinks(records) {
    const names = new Map(records.map((r) => [r.account.slug, r]));
    const confirmed = records.flatMap((r) => (r.links || []).filter((l) => names.has(l.to)).map((l) => ({ ...l, from: r.account.slug, confirmed: true })));
    const linked = new Set(confirmed.flatMap((l) => [`${l.from}|${l.to}`, `${l.to}|${l.from}`]));
    const owners = (r) => new Set([...r.actions.filter((a) => a.status !== 'Done').map((a) => a.owner), ...r.facts.filter((f) => f.kind === 'opportunity').map((f) => f.owner)]
      .map((o) => (o || '').trim()).filter(Boolean));
    const people = (r) => new Set(r.facts.filter((f) => f.kind === 'person').map((f) => f.title.trim()));
    const shared = (a, b) => { const low = new Set([...b].map((x) => x.toLowerCase())); return [...a].filter((x) => low.has(x.toLowerCase())); };
    const mentions = (from, to) => from.facts.find((f) => mentionedIn(to.account, `${f.title} ${f.value} ${f.excerpt || ''}`));
    const suggested = [];
    records.forEach((a, i) => records.slice(i + 1).forEach((b) => {
      if (linked.has(`${a.account.slug}|${b.account.slug}`)) return;
      const why = [];
      const place = shared(placesOf(a), placesOf(b));
      if (place.length) why.push(`Both have work in ${place.slice(0, 3).join(', ')}`);
      const team = shared(owners(a), owners(b));
      if (team.length) why.push(`${team.slice(0, 3).join(', ')} has open work on both`);
      const person = shared(people(a), people(b));
      if (person.length) why.push(`${person.slice(0, 3).join(', ')} is a contact at both`);
      for (const [x, y] of [[a, b], [b, a]]) { const f = mentions(x, y); if (f) why.push(`“${f.title}” on ${x.account.name} mentions ${y.account.name}`); }
      if (why.length) suggested.push({ from: a.account.slug, to: b.account.slug, kind: 'Related to', why, confirmed: false });
    }));
    return [...confirmed, ...suggested];
  }

  /** What could go wrong for an account because of one it depends on. */
  function linkWarning(link, records, todayStr) {
    if (!link.confirmed || link.kind !== 'Depends on') return '';
    const other = records.find((r) => r.account.slug === link.to);
    const risk = other.facts.find((f) => f.kind === 'risk' && f.severity === 'High');
    if (risk) return `${other.account.name} has an open high risk: ${risk.title}`;
    const late = other.actions.find((a) => a.status !== 'Done' && a.due && a.due < todayStr);
    return late ? `${other.account.name} has an overdue action: ${late.title}` : '';
  }

  const api = {
    score, decide, mentionedIn, factsByKeyword, checkFact, advise, ruleActions, pullOffice365Graph, factMark,
    actionMark, contextMark, contextPrompt, contextFacts, contextFields, newValues, checkFields, applyFields, answerItems, factsFromMessages, factsFromResearch, actionsFromModel, parseItems, clariFacts, sheetFacts,
    parseCsv, opportunities, findLinks, linkWarning, placesOf, newId, addDays, isoDate, days, PARTS, FRESH_DAYS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else window.PlaybookLogic = api;
})();
