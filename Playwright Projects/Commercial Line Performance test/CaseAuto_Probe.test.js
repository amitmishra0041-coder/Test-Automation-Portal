// Case Automation live probe: build a WB Express submission up to the rule's stage with the existing WBX flow, then run
// the rule's probe(). Started only by helpers/caseAuto/tryRule.js (check) and by approved rules inside WBX_Cases runs.
// Env: CASEAUTO_STORY, CASEAUTO_TC, CASEAUTO_OUT, WBX_GROUP, TEST_ENV, TEST_STATE.
const { test } = require('@playwright/test');
const fs = require('fs'); const path = require('path');
const { getEnvUrls } = require('./helpers/envConfig');
const { GROUPS } = require('./helpers/wbx/wbxGroups');
const rules = require('./helpers/caseAuto/rules');
const store = require('./helpers/caseAuto/store');
const { runStage } = require('./helpers/caseAuto/stage');

test('Case Automation probe', async ({ page }) => {
  test.setTimeout(40 * 60 * 1000);
  const story = process.env.CASEAUTO_STORY, tc = process.env.CASEAUTO_TC, outDir = process.env.CASEAUTO_OUT;
  const rule = rules.load('pending', story, tc) || rules.load('approved', story, tc);
  if (!rule || !rule.stage) throw new Error('No rule with a stage for ' + story + ' TC' + tc);
  const m = store.meta(story) || {};
  let g = GROUPS[process.env.WBX_GROUP || m.group];
  const gf = path.join(store.CODE.pending, store.safe(story), 'group.js'); if (!g && fs.existsSync(gf)) g = require(gf);
  const { writeBizUrl, policyCenterUrl } = getEnvUrls(process.env.TEST_ENV || 'test');
  const ev = {}; const log = s => console.log(s);
  const key = 'caseauto_TC' + tc;
  try { await runStage(page, { ev, key, outDir, group: g, stage: rule.stage, writeBizUrl, policyCenterUrl, log, probe: rule.probe }); }
  catch (e) { ev[key] = ev[key] || {}; ev[key].error = e.message.split('\n')[0]; console.log('CASEAUTO probe error: ' + ev[key].error); }
  fs.mkdirSync(outDir, { recursive: true });
  const slim = JSON.parse(JSON.stringify(ev, (k, v) => (k === 'text' || k === 'fields' || k === 'tables') ? undefined : v));
  fs.writeFileSync(path.join(outDir, 'evidence.json'), JSON.stringify(slim, null, 1));
  console.log('CASEAUTO done ' + JSON.stringify(slim[key] || {}).slice(0, 1500));
});
