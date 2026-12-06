// AI-written / approved case checks. A rule file (helpers/caseAuto/{pending,approved}/<STORY>/TC<n>.js) exports:
//   { story, tc, name,
//     stage: null | 'policy-details' | 'businessowners' | 'risk-details',   // where a live probe starts (null = no probe)
//     probe: async ({ page, t, ev, key, log }) => {...},                       // optional: extra clicks, records ev[key].*
//     judge: (ev, group, caseObj) => ({ status: 'PASS'|'PARTIAL'|'FAIL'|'BLOCKED', detail, evidence }) }
// judge() reads the same snapshot evidence WB Express runs save: ev[scenario][snapshotName] = { url, text, fields, buttons,
// links, tables, messages, headings, file } (+ whatever a probe records). Probe evidence lives under ev.caseauto_TC<n>.
const fs = require('fs'); const path = require('path');
const store = require('./store');

function load(kind, story, tc) {
  const f = store.ruleFile(kind, story, tc); if (!fs.existsSync(f)) return null;
  delete require.cache[require.resolve(f)];
  return { ...require(f), file: f };
}
function list(kind, story) {
  const d = path.join(store.CODE[kind], store.safe(story)); let fsx = [];
  try { fsx = fs.readdirSync(d).filter(f => /^TC\d+\.js$/.test(f)); } catch (e) { /* none */ }
  return fsx.map(f => load(kind, story, f.replace(/\D/g, ''))).filter(Boolean);
}
// approved rule for a case of a story (used by the WB Express evaluator before it gives up with NOT_AUTOMATED)
function approvedFor(story, caseObj) { try { return load('approved', story, caseObj.tc); } catch (e) { return null; } }

function judge(rule, ev, g, c) {
  try { const r = rule.judge(ev, g, c); return r && r.status ? r : { status: 'NOT_AUTOMATED', detail: 'check returned nothing' }; }
  catch (e) { return { status: 'FAIL', detail: 'Check error: ' + e.message }; }
}

// rebuild evidence from a saved WB Express results folder (snapshot JSON per scenario)
function evidenceFrom(dir) {
  const ev = {};
  for (const sc of fs.readdirSync(dir).filter(x => fs.statSync(path.join(dir, x)).isDirectory())) {
    ev[sc] = {};
    for (const f of fs.readdirSync(path.join(dir, sc)).filter(f => f.endsWith('.json'))) {
      try { const j = JSON.parse(fs.readFileSync(path.join(dir, sc, f), 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) { j.file = j.file || path.join(dir, sc, f.replace(/\.json$/, '.png')); ev[sc][f.replace(/^\d+-/, '').replace(/\.json$/, '')] = j; } } catch (e) { /* skip */ }
    }
  }
  try { const r = JSON.parse(fs.readFileSync(path.join(dir, 'evidence.json'), 'utf8')); for (const [k, v] of Object.entries(r)) ev[k] = { ...(ev[k] || {}), ...v }; } catch (e) { /* older runs: snapshots only */ }
  return ev;
}

module.exports = { load, list, approvedFor, judge, evidenceFrom };
