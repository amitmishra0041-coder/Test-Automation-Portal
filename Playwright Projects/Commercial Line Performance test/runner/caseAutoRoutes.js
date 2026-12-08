// Runner "Case Automation" tab API.
//   everyone with WB access: upload a test-design workbook, see coverage, open a case (check code, verdict, screenshot)
//   admins: start the AI agent on uncovered cases, approve / reject / retry, release approved checks to the team
const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..');
const store = require('../helpers/caseAuto/store');
const { parseWorkbook } = require('../helpers/caseAuto/parse');
const { matchStory } = require('../helpers/caseAuto/match');
const agent = require('../helpers/caseAuto/agent');
const review = require('../helpers/caseAuto/review');

module.exports = function caseAutoRoutes(app, { isAdmin }) {
  const who = req => String(req.authEmail || req.query.email || (req.body && req.body.email) || '').trim().toLowerCase();
  const admin = (req, res) => { if (isAdmin(who(req))) return true; res.status(403).json({ error: 'Admin access only.' }); return false; };
  const wrap = fn => (req, res) => { try { const r = fn(req, res); if (r !== undefined) res.json(r); } catch (e) { res.status(400).json({ error: e.message }); } };
  const groups = () => { try { const { GROUPS } = require('../helpers/wbx/wbxGroups'); return Object.entries(GROUPS).map(([k, g]) => ({ key: k, story: g.story, label: g.label })); } catch (e) { return []; } };

  const summary = key => {
    const st = store.state(key); const c = {};
    for (const v of Object.values(st)) c[v.status || 'new'] = (c[v.status || 'new'] || 0) + 1;
    return c;
  };

  app.get('/api/caseauto/stories', wrap(() => ({ stories: store.stories().map(s => ({ ...s, counts: summary(s.key), total: store.cases(s.key).length })), groups: groups(), agent: agent.status(), dir: store.ROOT })));

  app.get('/api/caseauto/story/:key', wrap(req => {
    const key = store.safe(req.params.key); const m = store.meta(key); if (!m) throw new Error('Unknown story ' + key);
    const st = store.state(key);
    return { meta: m, agent: agent.status(), cases: store.cases(key).map(c => ({ tc: c.tc, name: c.name, section: c.section, steps: c.steps.length, ...(st[c.tc] || { status: 'new' }) })).map(c => { delete c.history; return c; }) };
  }));

  app.get('/api/caseauto/case/:key/:tc', wrap(req => {
    const key = store.safe(req.params.key); const tc = String(req.params.tc).replace(/\D/g, '');
    const c = store.cases(key).find(x => String(x.tc) === tc); if (!c) throw new Error('No TC' + tc);
    const st = store.state(key)[tc] || {};
    const code = kind => { try { return fs.readFileSync(store.ruleFile(kind, key, tc), 'utf8'); } catch (e) { return null; } };
    const res = store.readJ(store.ruleFile('pending', key, tc).replace(/\.js$/, '.result.json'), null) || store.readJ(store.ruleFile('approved', key, tc).replace(/\.js$/, '.result.json'), null);
    let agentLog = null; try { if (st.agent && st.agent.log) agentLog = fs.readFileSync(st.agent.log, 'utf8').slice(-4000); } catch (e) { /* gone */ }
    return { case: c, state: st, pending: code('pending'), approved: code('approved'), result: res, shot: res && res.evidence ? '/api/caseauto/shot?f=' + encodeURIComponent(res.evidence) : null, agentLog };
  }));

  // screenshots referenced by results: only from the WB Express / Case Automation folders
  app.get('/api/caseauto/shot', (req, res) => {
    const f = path.resolve(String(req.query.f || ''));
    const okRoots = ['S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit/WB Express', store.ROOT, path.join(ROOT, 'runtime-data')].map(r => path.resolve(r).toLowerCase());
    if (!/\.png$/i.test(f) || !okRoots.some(r => f.toLowerCase().startsWith(r)) || !fs.existsSync(f)) return res.status(404).end();
    res.sendFile(f);
  });

  app.post('/api/caseauto/upload', wrap(req => {
    const { filename, contentBase64, story, label, group } = req.body || {};
    if (!filename || !contentBase64) throw new Error('Pick a workbook (.xlsx)');
    if (!/\.xlsx?$/i.test(filename)) throw new Error('Only .xlsx / .xls workbooks');
    const cs = parseWorkbook(Buffer.from(contentBase64, 'base64'));
    if (!cs.length) throw new Error('No test cases found - the sheet needs a header row with a test case name column and Step / Expected columns');
    const g = groups().find(x => x.key === group) || groups().find(x => story && x.story === String(story).trim().toUpperCase());
    const key = store.safe(story || (g && g.story) || path.basename(filename).replace(/\.\w+$/, ''));
    const prev = store.meta(key);
    store.saveStory(key, { story: key, label: label || (g && g.label) || (prev && prev.label) || path.basename(filename), family: 'wbx', group: g ? g.key : (prev && prev.group) || null, uploadedBy: who(req), uploadedAt: new Date().toISOString(), file: path.basename(filename) }, cs);
    const m = matchStory(key);
    return { ok: true, story: key, cases: cs.length, counts: summary(key), matched: Object.keys(m).length };
  }));

  app.post('/api/caseauto/match/:key', wrap(req => { const key = store.safe(req.params.key); matchStory(key); return { ok: true, counts: summary(key) }; }));
  app.post('/api/caseauto/group/:key', wrap((req, res) => { if (!admin(req, res)) return; const key = store.safe(req.params.key); const m = store.meta(key); m.group = req.body.group || null; store.saveStory(key, m, store.cases(key)); matchStory(key); return { ok: true }; }));

  app.post('/api/caseauto/automate', wrap((req, res) => {
    if (!admin(req, res)) return;
    const { story, tcs, comment } = req.body || {}; const key = store.safe(story);
    const st = store.state(key);
    const list = (tcs && tcs.length ? tcs : store.cases(key).filter(c => ['new', 'similar', 'agent-failed'].includes((st[c.tc] || {}).status || 'new')).map(c => c.tc)).map(String);
    for (const tc of list) agent.enqueue(key, tc, { by: who(req), comment });
    return { ok: true, queued: list.length, agent: agent.status() };
  }));
  app.post('/api/caseauto/approve', wrap((req, res) => { if (!admin(req, res)) return; const { story, tc } = req.body || {}; return { ok: true, state: review.approve(store.safe(story), tc, who(req)) }; }));
  app.post('/api/caseauto/reject', wrap((req, res) => {
    if (!admin(req, res)) return; const { story, tc, comment, retry } = req.body || {}; const key = store.safe(story);
    const st = review.reject(key, tc, who(req), comment || '');
    if (retry) agent.enqueue(key, tc, { by: who(req), comment });
    return { ok: true, state: st, agent: agent.status() };
  }));
  // Jira defect -> agent reads issue + comments, writes test cases, automates + checks each, emails the results document
  app.post('/api/caseauto/jira', wrap((req, res) => { if (!admin(req, res)) return; const { key, comment } = req.body || {}; return { ok: true, story: String(key || '').trim().toUpperCase(), agent: agent.enqueueJira(key, { by: who(req), comment }) }; }));
  // results document (all cases) e-mailed to the person who uploaded / requested the story
  app.post('/api/caseauto/report', (req, res) => {
    if (!admin(req, res)) return; const key = store.safe((req.body || {}).story);
    const m = store.meta(key); if (!m) return res.status(400).json({ error: 'Unknown story' });
    m.requestedBy = who(req); store.saveStory(key, m, store.cases(key));
    require('../helpers/caseAuto/report').send(key).then(r => res.json({ ok: true, ...r })).catch(e => res.status(400).json({ error: e.message }));
  });
  app.post('/api/caseauto/release', wrap((req, res) => { if (!admin(req, res)) return; return { ok: true, ...review.release(who(req)) }; }));
  app.get('/caseauto.ui.js', (req, res) => res.sendFile(path.join(__dirname, 'caseAuto.ui.js')));
  app.get('/api/caseauto/agent', wrap(() => agent.status()));
};
