// Case Automation store: one folder per uploaded story on the team share (falls back to runtime-data locally).
//   <dir>/<STORY>/cases.json   parsed test cases [{ tc, name, section, precondition, steps:[{step,expected}] }]
//   <dir>/<STORY>/meta.json    { story, label, family, group, uploadedBy, uploadedAt, file }
//   <dir>/<STORY>/state.json   per case: { status, match, agent:{...}, review:{...}, history:[] }
// AI-written checks are code and live in the repo: helpers/caseAuto/pending/<STORY>/TC<n>.js until approved, then
// helpers/caseAuto/approved/<STORY>/TC<n>.js (shipped to the team with release:code).
const fs = require('fs'); const path = require('path');
const SHARE = 'S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit/Case Automation';
const LOCAL = path.join(__dirname, '..', '..', 'runtime-data', 'caseauto');
const ROOT = process.env.CASEAUTO_DIR || (fs.existsSync('S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit') ? SHARE : LOCAL);
const CODE = { pending: path.join(__dirname, 'pending'), approved: path.join(__dirname, 'approved') };

const safe = s => String(s || '').trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_').slice(0, 40);
const dirOf = story => path.join(ROOT, safe(story));
const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJ = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(v, null, 1)); fs.renameSync(tmp, f); };

function stories() {
  let ds = []; try { ds = fs.readdirSync(ROOT).filter(d => fs.existsSync(path.join(ROOT, d, 'meta.json'))); } catch (e) { /* none yet */ }
  return ds.map(d => ({ ...readJ(path.join(ROOT, d, 'meta.json'), {}), key: d }));
}
const meta = story => readJ(path.join(dirOf(story), 'meta.json'), null);
const cases = story => readJ(path.join(dirOf(story), 'cases.json'), []);
const state = story => readJ(path.join(dirOf(story), 'state.json'), {});
function saveStory(story, m, cs) { writeJ(path.join(dirOf(story), 'meta.json'), m); writeJ(path.join(dirOf(story), 'cases.json'), cs); }
function saveState(story, st) { writeJ(path.join(dirOf(story), 'state.json'), st); }
// read-modify-write one case's state, keeping a short history
function updateCase(story, tc, patch, event) {
  const st = state(story); const cur = st[tc] || { history: [] };
  const next = { ...cur, ...patch, history: (cur.history || []).concat(event ? [{ at: new Date().toISOString(), ...event }] : []).slice(-30) };
  st[tc] = next; saveState(story, st); return next;
}
const ruleFile = (kind, story, tc) => path.join(CODE[kind], safe(story), 'TC' + String(tc).replace(/\D/g, '') + '.js');

module.exports = { ROOT, CODE, safe, dirOf, stories, meta, cases, state, saveStory, saveState, updateCase, ruleFile, readJ, writeJ };
