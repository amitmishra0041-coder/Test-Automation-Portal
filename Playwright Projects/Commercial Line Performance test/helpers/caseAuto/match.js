// Step 2 (no AI): which uploaded cases the existing automation already covers.
//   covered  - an existing WB Express rule (or an approved AI rule) matches this case's name
//   similar  - wording is close to a case another group/story already automates (an existing rule can be adapted)
//   new      - nothing like it yet: needs new automation
const store = require('./store');
const rules = require('./rules');

const STOP = new Set('the a an and or of to on in is are be for with if when as by from that this it its at user verify should will displayed display page screen button'.split(' '));
const toks = s => new Set(String(s).toLowerCase().replace(/tc\d+_?/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w)));
const jacc = (a, b) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i || 1); };

function library() {
  const { RULES } = require('../wbx/wbxChecks'); const { EXTRA } = require('../wbx/wbxChecksExtra');
  const res = [...RULES, ...EXTRA].map(r => r.re);
  // every catalogued case an existing rule covers, as similarity references
  const refs = [];
  try {
    const CASES = require('../wbx/wbxCases.json');
    for (const [g, v] of Object.entries(CASES)) for (const c of (v.cases || v)) if (res.some(re => re.test(c.name))) refs.push({ ref: `${v.story || g} TC${c.tc}`, name: c.name, t: toks(c.name) });
  } catch (e) { /* no catalog */ }
  return { res, refs };
}

// newest saved WB Express run for a group (its snapshots let the real evaluator say whether a case is judged)
function latestEvidence(groupKey) {
  if (!groupKey) return null;
  const fs = require('fs'), path = require('path'); let best = null;
  for (const base of ['S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit/WB Express/results', path.join(__dirname, '..', '..', 'runtime-data', 'wbx')]) {
    let ds = []; try { ds = fs.readdirSync(base).filter(d => d.startsWith(groupKey + '_') && fs.existsSync(path.join(base, d, 'results.json'))); } catch (e) { continue; }
    ds = ds.filter(d => { try { const r = JSON.parse(fs.readFileSync(path.join(base, d, 'results.json'), 'utf8')); return (r.scenarios || []).length >= 8 || fs.readdirSync(path.join(base, d)).filter(x => !x.includes('.')).length >= 8; } catch (e) { return false; } });
    for (const d of ds) { const t = fs.statSync(path.join(base, d)).mtimeMs; if (!best || t > best.t) best = { t, dir: path.join(base, d) }; }
  }
  if (!best) return null;
  try { const r = JSON.parse(fs.readFileSync(path.join(best.dir, 'results.json'), 'utf8')); const by = {}; for (const x of r.results || []) by[x.tc] = x; return { by, when: r.time || r.executedAt, state: r.state }; } catch (e) { return null; }
}

function matchStory(story) {
  const cs = store.cases(story); const lib = library(); const st = store.state(story); const out = {};
  const m0 = store.meta(story) || {}; const ev = latestEvidence(m0.group);
  for (const c of cs) {
    const prev = st[c.tc] || {};
    let m, v = null;
    if (ev && ev.by[c.tc]) v = ev.by[c.tc]; // the verdict the group's last full run recorded for this case
    if (rules.approvedFor(story, c)) m = { kind: 'covered', by: 'approved AI check' };
    else if (v && v.status !== 'NOT_AUTOMATED') m = { kind: 'covered', by: 'existing WB Express check (last run ' + (ev.state || '') + ': ' + v.status + ')' };
    else if (v && v.status === 'NOT_AUTOMATED' && v.detail && !/No automated check yet/i.test(v.detail)) m = { kind: 'new', by: 'existing check gives up: ' + String(v.detail).slice(0, 160) };
    else if (lib.res.some(re => re.test(c.name))) m = { kind: 'covered', by: 'existing WB Express rule' + (v ? ' (last run: ' + v.status + ')' : '') };
    else {
      const t = toks(c.name); let best = null;
      for (const r of lib.refs) { const s = jacc(t, r.t); if (!best || s > best.s) best = { s, ref: r.ref, name: r.name }; }
      m = best && best.s >= 0.55 ? { kind: 'similar', by: best.ref, score: +best.s.toFixed(2), refName: best.name.slice(0, 160) } : { kind: 'new' };
    }
    // keep workflow status (pending / approved / rejected / agent running) - only the match is recomputed
    out[c.tc] = { ...prev, match: m, status: prev.status && prev.status !== 'unmatched' && !(m.kind === 'covered' && prev.status === 'new') ? prev.status : m.kind };
  }
  store.saveState(story, { ...st, ...out });
  return out;
}

module.exports = { matchStory };
