// WB Express (ABP-1814/1817/1820/1823/1824): run one group's scenarios, judge every test case in that group's QA
// workbook (helpers/wbx/wbxCases.json), write a Word result document + a history line (runtime-data/wbx/).
//   WBX_GROUP=SELF_STORAGE TEST_ENV=test TEST_STATE=PA npx playwright test WBX_Cases.test.js --project=chromium
// WBX_SCENARIOS (comma list, default all): main, decline, cpp, other, location, building
process.env.TEST_TYPE = 'WBX';
const { test } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { getEnvUrls } = require('./helpers/envConfig');
const { GROUPS, OTHER_NAICS } = require('./helpers/wbx/wbxGroups');
const CASES = require('./helpers/wbx/wbxCases.json');
const { tools, createAccount, selectBopAndFinish, probePopup, toRiskDetails } = require('./helpers/wbx/wbxFlow');
const { fillRiskDetails } = require('./helpers/wbx/wbxRiskDetails');
const { evaluate } = require('./helpers/wbx/wbxChecks');
const { writeWbxDoc } = require('./helpers/wbx/wbxReport');

const OUT = path.join(__dirname, 'runtime-data', 'wbx');
const ALL = ['main', 'decline', 'cpp', 'other', 'location', 'building'];

test('WB Express cases', async ({ page: basePage }) => {
  test.setTimeout(4 * 60 * 60 * 1000);
  const groupKey = process.env.WBX_GROUP || 'SELF_STORAGE';
  const g = GROUPS[groupKey]; if (!g) throw new Error('Unknown WBX_GROUP ' + groupKey);
  const env = process.env.TEST_ENV || 'test';
  const { writeBizUrl } = getEnvUrls(env);
  const state = (process.env.TEST_STATE || 'PA').toUpperCase();
  const scenarios = (process.env.WBX_SCENARIOS || ALL.join(',')).split(',').map(s => s.trim()).filter(Boolean);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(OUT, `${groupKey}_${env}_${stamp}`);
  const ev = {}; const observations = []; const submissions = [];
  const log = m => console.log(m);
  if (!process.env.WBX_CLASS && g.classPrefer) process.env.WBX_CLASS = g.classPrefer;

  async function scenario(key, fn) {
    if (!scenarios.includes(key)) return;
    // one page for all scenarios (a fresh browser context per scenario left Account Information stuck after Accept As-Is)
    const page = basePage; page.setDefaultTimeout(60000);
    await page.context().clearCookies().catch(() => {});
    const t = tools(page, path.join(dir, key), ev, log);
    console.log(`=== WBX ${groupKey} scenario ${key}`);
    try { await fn(page, t); } catch (e) { ev[key] = ev[key] || {}; ev[key].error = e.message.split('\n')[0]; console.log(`scenario ${key} error: ${ev[key].error}`); await t.snap(key, 'automation-error').catch(() => {}); }
    t.attention.forEach(a => observations.push(`[${key}] WriteBiz message: ${a}`));
    const num = ((ev[key] && Object.values(ev[key]).map(v => v && v.text).filter(Boolean).join(' ')) || '').match(/\b(30\d{8})-\d+:/);
    if (num) submissions.push(`${num[1]} (${key})`);
  }

  await scenario('main', async (page, t) => {
    await createAccount(page, t, ev, 'main', { writeBizUrl, state, naics: g.naics, answers: g.answers, log });
    if (ev.main.declined) { ev.main.blocker = 'Account declined with the group answers'; return; }
    await selectBopAndFinish(page, t, ev, 'main', { answers: g.answers, log });
    if (!ev.main.wbx) { ev.main.blocker = 'No WriteBiz Express submission (landed on ' + ev.main.landingPage + ')'; return; }
    // capture Risk Details popups (Cancel only) during the walk: done right after the first Risk Details snapshot
    await (async () => {
      const prior = page.locator('#ddlPriorCarrier');
      await t.snap('main', 'policy-details');
      if (await prior.isVisible().catch(() => false) && !(await prior.inputValue().catch(() => ''))) { const v = await prior.evaluate(el => (Array.from(el.options).find(o => o.value && o.value.trim()) || {}).value); if (v) await prior.selectOption(v); }
      await t.clickBtn('Next'); await t.dismiss();
      await t.snap('main', 'businessowners');
      await t.clickBtn('Next'); await t.dismiss();
      await t.snap('main', 'risk-details');
      await probePopup(page, t, ev, 'main', 'btnAddNewLocation', 'Add New Location');
      await probePopup(page, t, ev, 'main', 'btnAddNewBuilding', 'Add New Building');
      for (let i = 0; i < 8 && /CLBOPLiteLocation/i.test(page.url()); i++) {
        ev.main.risk = await fillRiskDetails(page, { log });
        if (ev.main.risk.addressRekeyed && i === 0) observations.push('Territory Code was empty for the generated account address (uneditable, "Territory Code is required.") - address re-keyed to continue');
        await t.clickBtn('Rate Quote');
        // wait for the Review page OR a dialog; never close a dialog before checking where we are
        await page.waitForURL(/LOBReview/i, { timeout: 90000 }).catch(() => {});
        if (/LOBReview/i.test(page.url())) break;
        await t.dismiss();
      }
      ev.main.quoted = /LOBReview/i.test(page.url());
      if (ev.main.quoted) { await page.waitForTimeout(4000); await t.snap('main', 'review'); }
      if (!ev.main.quoted) { ev.main.blocker = t.attention.slice(-2).join(' / ') || 'Rate Quote did not reach Review'; await t.snap('main', 'quote-blocked'); return; }
      // WriteBiz defect seen in TEST: the Review page opens with "An error has occurred..." and its Close button sends the
      // user to the dashboard. Hide that dialog (no Close click) so the Review / Forms / Documents checks can still run.
      const hid = await page.evaluate(() => {
        const h = [...document.querySelectorAll('.modal.show, .modal[style*="block"]')].find(m => /An error has occurred/i.test(m.innerText));
        if (!h) return false;
        h.classList.remove('show'); h.style.display = 'none'; document.querySelectorAll('.modal-backdrop').forEach(b => b.remove()); document.body.classList.remove('modal-open');
        return true;
      }).catch(() => false);
      if (hid) observations.push('Review page opened with "An error has occurred. For assistance, please contact our Agency Automation Support" - its Close button returns to the dashboard (the dialog was hidden by the test to continue)');
      await t.dismiss();
      await t.snap('main', 'review-summary');
      ev.main.quoteNumber = ((ev.main['review-summary'].text || '').match(/\b(30\d{8})\b/) || [])[1] || null;
      for (const tab of ['Forms', 'Documents']) {
        const link = page.locator(`a:text-is("${tab}"), a:has-text("${tab}")`).filter({ visible: true }).first();
        if (await link.isVisible().catch(() => false)) { await link.click().catch(() => {}); await page.waitForTimeout(4000); await t.dismiss(); await t.snap('main', tab.toLowerCase()); }
      }
    })();
  });

  await scenario('decline', async (page, t) => {
    ev.decline = { fatalAnswer: 'Fraud, Bribery, Arson = Yes' };
    await createAccount(page, t, ev, 'decline', { writeBizUrl, state, naics: g.naics, answers: [['Fraud, Bribery, Arson', 'Yes'], ...g.answers], log });
    ev.decline.fatalAnswer = 'Fraud, Bribery, Arson = Yes';
  });

  await scenario('cpp', async (page, t) => {
    await createAccount(page, t, ev, 'cpp', { writeBizUrl, state, naics: g.naics, answers: g.answers, bopOrCpp: 'CPP', log });
    if (ev.cpp.productLines && !ev.cpp.bopToggleDisabled) await selectBopAndFinish(page, t, ev, 'cpp', { answers: g.answers, log });
    else ev.cpp.wbx = false;
  });

  await scenario('other', async (page, t) => {
    await createAccount(page, t, ev, 'other', { writeBizUrl, state, naics: OTHER_NAICS, answers: [], log });
    ev.other.naics = OTHER_NAICS;
    if (ev.other.productLines) await selectBopAndFinish(page, t, ev, 'other', { answers: [], log });
  });

  for (const [key, btnId, label] of [['location', 'btnAddNewLocation', 'Add New Location'], ['building', 'btnAddNewBuilding', 'Add New Building']]) {
    await scenario(key, async (page, t) => {
      await createAccount(page, t, ev, key, { writeBizUrl, state, naics: g.naics, answers: g.answers, log });
      await selectBopAndFinish(page, t, ev, key, { answers: g.answers, log });
      if (!ev[key].wbx) return;
      if (!(await toRiskDetails(page, t, key))) throw new Error('Did not reach Risk Details (' + page.url() + ')');
      await probePopup(page, t, ev, key, btnId, label, { ok: true });
    });
  }

  // Judge every case in this group's workbook
  const results = CASES[groupKey].cases.map(c => ({ tc: c.tc, section: c.section, name: c.name, ...evaluate(c, ev, g) }));
  if (ev.main && ev.main.blocker) observations.unshift('Main scenario blocker: ' + ev.main.blocker);
  for (const k of Object.keys(ev)) if (ev[k] && ev[k].error) observations.push(`[${k}] automation error: ${ev[k].error}`);
  const run = { story: g.story, label: g.label, group: groupKey, env, state, executedAt: new Date().toLocaleString('en-US'), submissions: [...new Set(submissions)], observations: [...new Set(observations)], results };
  fs.mkdirSync(OUT, { recursive: true });
  const docName = `WBX_${groupKey}_${env}_${Date.now()}.docx`;
  await writeWbxDoc(run, path.join(OUT, docName));
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ ...run, ev: undefined }, null, 1));
  const counts = {}; results.forEach(r => { counts[r.status] = (counts[r.status] || 0) + 1; });
  fs.appendFileSync(path.join(OUT, 'history.jsonl'), JSON.stringify({ time: new Date().toISOString(), group: groupKey, story: g.story, label: g.label, env, state, counts, blocker: ev.main && ev.main.blocker || null, submissions: run.submissions, doc: docName }) + '\n');
  console.log(`WBX RESULT ${groupKey}: ${JSON.stringify(counts)} doc=${docName}`);
});
