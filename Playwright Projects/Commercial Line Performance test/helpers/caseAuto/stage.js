// Build a WB Express submission up to a stage with the EXISTING flow (no new navigation), snapshot it, then hand the page to
// a rule's probe. Stages: policy-details | businessowners | risk-details (Risk Details filled with the group's class).
const path = require('path');
const { tools, createAccount, selectBopAndFinish, toRiskDetails } = require('../wbx/wbxFlow');
const { fillRiskDetails } = require('../wbx/wbxRiskDetails');

async function runStage(page, { ev, key, outDir, group, stage, writeBizUrl, policyCenterUrl, log = console.log, probe }) {
  if (!group) throw new Error('No WB Express group config for this story');
  if (group.classPrefer && !process.env.WBX_CLASS) process.env.WBX_CLASS = group.classPrefer;
  const state = (process.env.TEST_STATE || 'PA').toUpperCase();
  const t = tools(page, path.join(outDir, key), ev, log);
  await createAccount(page, t, ev, key, { writeBizUrl, state, naics: group.naics, answers: group.answers || [], log });
  if (!ev[key].productLines) throw new Error('Account did not reach Product Lines' + (ev[key].declined ? ' (declined)' : ''));
  await selectBopAndFinish(page, t, ev, key, { answers: group.answers || [], log });
  if (!ev[key].wbx) throw new Error('No WriteBiz Express submission (landed on ' + ev[key].landingPage + ')');
  await t.snap(key, 'policy-details');
  if (stage === 'businessowners') { await t.clickBtn('Next'); await t.dismiss(); await t.snap(key, 'businessowners'); }
  if (stage === 'risk-details') {
    if (!(await toRiskDetails(page, t, key))) throw new Error('Did not reach Risk Details (' + page.url() + ')');
    ev[key].risk = await fillRiskDetails(page, { log }).catch(e => ({ error: e.message }));
    await t.snap(key, 'risk-details');
  }
  if (probe) await probe({ page, t, ev, key, log, policyCenterUrl, state });
  return ev[key];
}

module.exports = { runStage };
