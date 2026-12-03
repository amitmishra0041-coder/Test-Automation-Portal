// WB Express exploration: walk one WBX group's submission from account creation to quote, saving a snapshot
// (JSON + screenshot) of every screen to runtime-data/wbx-explore/<group>-<ts>/. Used to build the WBX case checks.
//   WBX_GROUP=WHOLESALER TEST_ENV=qa TEST_STATE=PA npx playwright test WBX_Explore.test.js --project=chromium
process.env.TEST_TYPE = 'WBX';
const { test } = require('@playwright/test');
const path = require('path');
const { getEnvUrls } = require('./helpers/envConfig');
const { createAccountAndQualify } = require('./accountCreationHelper');
const { GROUPS } = require('./helpers/wbx/wbxGroups');
const { answerAll } = require('./helpers/wbx/wbxQuestions');
const { snapshot } = require('./helpers/wbx/wbxSnapshot');
const { fillRiskDetails } = require('./helpers/wbx/wbxRiskDetails');

test('WBX explore', async ({ page }) => {
  test.setTimeout(1800000);
  page.setDefaultTimeout(60000);
  const groupKey = process.env.WBX_GROUP || 'WHOLESALER';
  const g = GROUPS[groupKey];
  const { writeBizUrl } = getEnvUrls(process.env.TEST_ENV || 'qa');
  const state = (process.env.TEST_STATE || 'PA').toUpperCase();
  const dir = path.join(__dirname, 'runtime-data', 'wbx-explore', `${groupKey}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  console.log('WBX explore dir: ' + dir);
  let n = 0;
  const snap = async name => { const d = await snapshot(page, dir, String(++n).padStart(2, '0') + '-' + name); console.log(`SNAP ${n} ${name}: ${(d.headings || []).slice(0, 6).join(' | ')} :: msgs=${JSON.stringify(d.messages || []).slice(0, 300)}`); return d; };
  const dismiss = async () => {
    for (let i = 0; i < 6; i++) {
      const m = page.locator('#dgic-status-message');
      if (await m.isVisible().catch(() => false)) { await m.locator('button').first().click({ force: true }).catch(() => {}); await page.waitForTimeout(400); continue; }
      // "Attention" dialogs (Warnings / Errors) - same detection as bopCoverageHelper: a visible Attention heading + Close
      const head = page.getByRole('heading', { name: 'Attention' }).filter({ visible: true }).first();
      if (await head.isVisible().catch(() => false)) {
        const box = head.locator('xpath=ancestor::*[contains(@class,"modal-content") or contains(@class,"modal")][1]');
        const txt = (await head.evaluate(h => { const m = h.closest('.modal') || h.closest('[role=dialog]') || h.parentElement.parentElement; return m.innerText; }).catch(() => '')).replace(/s+/g, ' ').trim();
        await snap('attention');
        console.log('WBX ATTENTION: ' + txt.slice(0, 400));
        const close = box.getByRole('button', { name: /Close|OK/ }).first();
        if (!(await close.click({ timeout: 4000 }).then(() => true).catch(() => false))) await page.getByRole('button', { name: 'Close' }).filter({ visible: true }).first().click({ force: true }).catch(() => {});
        await page.waitForTimeout(800); continue;
      }
      return;
    }
  };
  const clickBtn = async name => { const b = page.getByRole('button', { name, exact: false }).filter({ visible: true }).first(); if (!(await b.isVisible().catch(() => false))) return false; await dismiss(); await b.click({ timeout: 10000 }).catch(async () => b.click({ force: true }).catch(() => {})); await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(2500); await dismiss(); return true; };
  const clickIfExists = async name => { await clickBtn(name); };

  await createAccountAndQualify(page, {
    writeBizUrl, testState: state, clickIfExists, naics: g.naics,
    trackMilestone: m => console.log('MILESTONE ' + m),
    qualify: async (p, { safeNextClick }) => {
      await snap('account-qualification');
      await p.locator('select[id*="IfCpLiabAndOrBusinessInterruptionCovWillBeRequested"]').first().selectOption('BOP').catch(() => {});
      await p.waitForTimeout(1500);
      await snap('account-qualification-bop');
      const qs = await answerAll(p, g.answers);
      console.log('ACCOUNT QUESTIONS: ' + JSON.stringify(qs.map(q => [q.text.slice(0, 120), q.value])));
      await snap('account-qualification-answered');
      await safeNextClick(p);
      await p.waitForTimeout(3000);
    },
  });
  await dismiss();
  await snap('after-qualification');

  // Product selection
  const bopDisabled = await page.locator('#chk_businessowners').isDisabled({ timeout: 20000 }).catch(() => 'unknown');
  console.log(`BOP TOGGLE DISABLED=${bopDisabled} naics=${g.naics} building=${process.env.WBX_BUILDING || 'No'}`);
  if (process.env.WBX_STOP_AT_PRODUCTS === '1') { await snap('product-lines-probe'); return; }
  const bop = page.locator('#chk_businessowners, label[for="chk_businessowners"]').first();
  if (await bop.waitFor({ state: 'visible', timeout: 20000 }).then(() => true).catch(() => false)) {
    await page.locator('#dgic-status-message').waitFor({ state: 'hidden', timeout: 120000 }).catch(() => {});
    for (let i = 0; i < 3 && !(await page.locator('#chk_businessowners').isChecked().catch(() => false)); i++) { await bop.click({ force: true }).catch(() => {}); await page.waitForTimeout(600); }
    await snap('product-selection');
    await clickBtn('Next');
  }
  await snap('product-eligibility');
  const pe = await answerAll(page, [['Property or General Liability losses', 'No'], ...g.answers]);
  console.log('PRODUCT ELIGIBILITY QUESTIONS: ' + JSON.stringify(pe.map(q => [q.text.slice(0, 120), q.value])));
  await snap('product-eligibility-answered');
  await clickBtn('Finish');
  await page.waitForTimeout(5000);

  // Walk the submission screens: snapshot, fill what blocks Next, move on.
  for (let step = 0; step < 8; step++) {
    await dismiss();
    const d = await snap('screen');
    const txt = d.text || '';
    if (/Quote\s*#|Annual Premium|Review Cart/i.test(txt) && /Summary/i.test(txt) && step > 1) { console.log('Reached review/summary'); break; }
    const prior = page.locator('#ddlPriorCarrier');
    if (await prior.isVisible().catch(() => false) && !(await prior.inputValue().catch(() => ''))) {
      const v = await prior.evaluate(el => (Array.from(el.options).find(o => o.value && o.value.trim()) || {}).value);
      if (v) await prior.selectOption(v);
    }
    // "To the best of my knowledge" checkbox at the end of Risk Details
    const certify = page.locator('xpath=//*[contains(normalize-space(.),"To the best of my knowledge")]/following::input[@type="checkbox"][1]').first();
    if (await certify.isVisible().catch(() => false) && !(await certify.isChecked().catch(() => true))) await certify.check({ force: true }).catch(() => {});
    if (/CLBOPLiteLocation/i.test(page.url())) { await fillRiskDetails(page); await snap('risk-filled'); }
    await answerAll(page, g.answers).catch(() => {});
    const before = page.url() + (d.headings || []).join('|');
    if (!(await clickBtn('Next')) && !(await clickBtn('Continue')) && !(await clickBtn('Rate Quote')) && !(await clickBtn('Rate'))) { console.log('No Next/Continue/Rate button - stopping'); break; }
    await page.waitForTimeout(4000);
    const after = await page.evaluate(() => location.href + [...document.querySelectorAll('h1,h2,h3,h4,h5,.panel-title,.card-header,.section-title,legend')].map(e => e.innerText.trim()).join('|')).catch(() => '');
    if (after === before) { await snap('blocked'); console.log('Screen did not change after Next'); }
  }
  await snap('final');
});
