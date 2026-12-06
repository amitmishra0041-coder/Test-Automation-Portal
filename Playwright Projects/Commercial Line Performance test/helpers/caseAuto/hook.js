// Case Automation milestone hook for the standard LOB flows (Create_BOP / Create_CA / Create_Package).
// Every `await trackMilestone(name)` in those flows ends here. It is a no-op unless a check is being exercised
// (CASEAUTO_STORY + CASEAUTO_TC set by tryRule.js, or CASEAUTO_RUN_APPROVED=<story> for a full regression run).
// A rule targets a flow with { lob: 'BOP'|'CA'|'PACKAGE', stage: '<milestone name or /regex/>' }; at that milestone its
// probe() runs on the live page and what it records is written to <CASEAUTO_OUT>/evidence.json.
// stopAfter (default true): end the flow right after the probe, so a check does not have to wait for issuance.
const fs = require('fs'); const path = require('path');
const done = new Set();

function rulesFor(lob) {
  const rules = require('./rules');
  const story = process.env.CASEAUTO_STORY, tc = process.env.CASEAUTO_TC;
  if (story && tc) { const r = rules.load('pending', story, tc) || rules.load('approved', story, tc); return r ? [r] : []; }
  if (process.env.CASEAUTO_RUN_APPROVED) return rules.list('approved', process.env.CASEAUTO_RUN_APPROVED);
  return [];
}
const hits = (stage, name) => { if (!stage) return false; const m = String(stage).match(/^\/(.+)\/(\w*)$/); return m ? new RegExp(m[1], m[2] || 'i').test(name) : String(stage).toLowerCase() === String(name).toLowerCase(); };

async function atMilestone(page, name, lob) {
  if (!process.env.CASEAUTO_STORY && !process.env.CASEAUTO_RUN_APPROVED) return;
  const outDir = process.env.CASEAUTO_OUT || path.join(__dirname, '..', '..', 'runtime-data', 'caseauto-runs', 'adhoc');
  let stop = false;
  for (const rule of rulesFor(lob)) {
    if ((rule.lob || '').toUpperCase() !== lob || !hits(rule.stage, name) || done.has(rule.file)) continue;
    done.add(rule.file);
    const key = 'caseauto_TC' + rule.tc; const ev = { [key]: { milestone: name, lob, url: page.url() } };
    const t = require('../wbx/wbxFlow').tools(page, path.join(outDir, key), ev, console.log);
    try { await t.snap(key, 'at-' + name.replace(/\W+/g, '-').toLowerCase().slice(0, 40)); if (rule.probe) await rule.probe({ page, t, ev, key, log: console.log, lob, milestone: name }); }
    catch (e) { ev[key].error = e.message.split('\n')[0]; console.log('CASEAUTO probe error: ' + ev[key].error); await t.snap(key, 'probe-error').catch(() => {}); }
    fs.mkdirSync(outDir, { recursive: true });
    const f = path.join(outDir, 'evidence.json'); let prev = {}; try { prev = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* first */ }
    const slim = JSON.parse(JSON.stringify(ev, (k, v) => (k === 'text' || k === 'fields' || k === 'tables') ? undefined : v));
    fs.writeFileSync(f, JSON.stringify({ ...prev, ...slim }, null, 1));
    console.log('CASEAUTO probe done TC' + rule.tc + ' at "' + name + '": ' + JSON.stringify(slim[key]).slice(0, 800));
    if (rule.stopAfter !== false && process.env.CASEAUTO_TC) stop = true;
  }
  if (stop) throw new Error('CASEAUTO_STOP: probe finished at milestone "' + name + '"');
}

module.exports = { atMilestone };
