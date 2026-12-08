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
const PC = require('./helpers/wbx/wbxPageChecks');
const P = require('./helpers/wbx/wbxProbes');
const { submitPolicyForApproval } = require('./helpers/SFA_SFI_Workflow');

const OUT = path.join(__dirname, 'runtime-data', 'wbx');
const ALL = ['main', 'decline', 'fatal', 'cpp', 'other', 'addquote', 'addquoteother', 'contacts', 'schedule', 'location', 'building', 'buildingcov', 'pcconvert', 'caseauto'];

test('WB Express cases', async ({ page: basePage }) => {
  test.setTimeout(4 * 60 * 60 * 1000);
  const groupKey = process.env.WBX_GROUP || 'SELF_STORAGE';
  const g = GROUPS[groupKey]; if (!g) throw new Error('Unknown WBX_GROUP ' + groupKey);
  const env = process.env.TEST_ENV || 'test';
  const { writeBizUrl, policyCenterUrl } = getEnvUrls(env);
  const state = (process.env.TEST_STATE || 'PA').toUpperCase();
  const scenarios = (process.env.WBX_SCENARIOS || ALL.join(',')).split(',').map(s => s.trim()).filter(Boolean);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(OUT, `${groupKey}_${env}_${stamp}`);
  const ev = {}; const observations = []; const submissions = [];
  const log = m => console.log(m);
  // live progress for the Runner board: one small JSON per group on the team share (and locally), rewritten per scenario
  const PROG_DIRS = [OUT, process.env.WBX_SHARE_DIR || (fs.existsSync('S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit/WB Express') ? 'S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit/WB Express/results' : null)].filter(Boolean);
  const progStart = new Date().toISOString();
  let progStep = '', stepStarted = '';
  const wbxProgress = (step, done = false) => { if (step !== progStep) { progStep = step; stepStarted = new Date().toISOString(); } for (const d of PROG_DIRS) try { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `progress_${groupKey}_${env}_${state}.json`), JSON.stringify({ group: groupKey, env, state, started: progStart, updated: new Date().toISOString(), step, stepStarted, index: scenarios.indexOf(step) + 1, total: scenarios.length, scenarios, done, host: require('os').hostname() })); } catch (e) { /* share offline */ } };
  wbxProgress('starting');
  const beat = setInterval(() => wbxProgress(progStep), 60000); beat.unref && beat.unref();
  if (!process.env.WBX_CLASS && g.classPrefer) process.env.WBX_CLASS = g.classPrefer;
  // Dashboard "Attention" notice (Umbrella submission messages) can cover Create Client - close it whenever it blocks.
  await basePage.addLocatorHandler(basePage.locator('.modal.show').filter({ hasText: /is available for your review|from rating\. Please contact/ }), async m => {
    await m.locator('button, a.btn').filter({ hasText: /Close|OK/i }).first().click({ force: true }).catch(() => basePage.keyboard.press('Escape'));
  }, { noWaitAfter: true }).catch(() => {});
  // Observed on TEST 12/03: the dashboard itself sometimes opens "An error has occurred" right after login, covering
  // Create Client. Closing it there is safe (Close only returns to the dashboard); inside a submission dismiss() handles it.
  await basePage.addLocatorHandler(basePage.locator('.modal.show').filter({ hasText: /An error has occurred/ }), async m => {
    if (!/dashboard|default|home/i.test(basePage.url())) return;
    log('WBX OBSERVATION: "An error has occurred" dialog on the WriteBiz dashboard after login - closed');
    await m.locator('button, a.btn').filter({ hasText: /Close|OK/i }).first().click({ force: true }).catch(() => basePage.keyboard.press('Escape'));
  }, { noWaitAfter: true }).catch(() => {});

  async function scenario(key, fn) {
    if (!scenarios.includes(key)) return;
    // one page for all scenarios (a fresh browser context per scenario left Account Information stuck after Accept As-Is)
    const page = basePage; page.setDefaultTimeout(60000);
    await page.context().clearCookies().catch(() => {});
    const t = tools(page, path.join(dir, key), ev, log);
    console.log(`=== WBX ${groupKey} scenario ${key}`);
    wbxProgress(key);
    try { await fn(page, t); } catch (e) { ev[key] = ev[key] || {}; ev[key].error = e.message.split('\n')[0]; console.log(`scenario ${key} error: ${ev[key].error}`); await t.snap(key, 'automation-error').catch(() => {}); }
    t.attention.forEach(a => observations.push(`[${key}] WriteBiz message: ${a}`));
    const num = ((ev[key] && Object.values(ev[key]).map(v => v && v.text).filter(Boolean).join(' ')) || '').match(/\b(30\d{8})-\d+:/);
    if (num) submissions.push(`${num[1]} (${key})`);
  }

  const mainFn = async (page, t) => {
    await createAccount(page, t, ev, 'main', { writeBizUrl, state, naics: g.naics, answers: g.answers, log });
    if (ev.main.declined) { ev.main.blocker = 'Account declined with the group answers'; return; }
    await selectBopAndFinish(page, t, ev, 'main', { answers: g.answers, log });
    if (!ev.main.wbx) { ev.main.blocker = 'No WriteBiz Express submission (landed on ' + ev.main.landingPage + ')'; return; }
    // capture Risk Details popups (Cancel only) during the walk: done right after the first Risk Details snapshot
    await (async () => {
      const prior = page.locator('#ddlPriorCarrier');
      await t.snap('main', 'policy-details');
      await PC.policyDetails(page, t, ev, 'main');
      if (await prior.isVisible().catch(() => false) && !(await prior.inputValue().catch(() => ''))) { const v = await prior.evaluate(el => (Array.from(el.options).find(o => o.value && o.value.trim()) || {}).value); if (v) await prior.selectOption(v); }
      await t.clickBtn('Next'); await t.dismiss();
      await t.snap('main', 'businessowners');
      await PC.businessowners(page, t, ev, 'main');
      await P.flyerLink(page, t, ev, 'main');
      await P.filterTabs(page, t, ev, 'main');
      await t.clickBtn('Next'); await t.dismiss();
      await t.snap('main', 'risk-details');
      await PC.riskDetails(page, t, ev, 'main');
      await probePopup(page, t, ev, 'main', 'btnAddNewLocation', 'Add New Location');
      await probePopup(page, t, ev, 'main', 'btnAddNewBuilding', 'Add New Building');
      let classIndex = 0, lastErr = '', sameErr = 0, noClass = 0;
      for (let i = 0; i < 4 && /CLBOPLiteLocation/i.test(page.url()); i++) { // capped at 4 rating attempts: more only repeats the same WriteBiz error
        // the same rating error twice -> this classification cannot be rated; record it and try the next class in the group
        const err = (t.attention.slice(-1)[0] || '');
        if (/^Errors /.test(err) && err === lastErr && ++sameErr >= 1 && classIndex < 4) { observations.push(`Classification "${(ev.main.risk || {}).classification}" could not be rated: ${err.slice(0, 300)} - switched to the next classification`); classIndex++; sameErr = 0; }
        lastErr = err;
        ev.main.risk = await fillRiskDetails(page, { log, classIndex: sameErr === 0 && classIndex && err ? classIndex : 0 });
        if (!ev.main.risk.classification && ++noClass >= 2) { observations.push('Classification lookup stayed empty after the Service Line warning reload (grid opens no rows) - main stopped'); break; }
        if (ev.main.risk.addressRekeyed && i === 0) observations.push('Territory Code was empty for the generated account address (uneditable, "Territory Code is required.") - address re-keyed to continue');
        if (i === 0) { await P.bppMinimum(page, t, ev, 'main'); if (/LOBReview/i.test(page.url())) break; }
        const spin = P.watchSpinner(page);
        await t.clickBtn('Rate Quote');
        ev.main.spinner = await Promise.race([spin, page.waitForTimeout(95000).then(() => ({ seen: false }))]);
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
      ev.main.quoteNumber = ((ev.main['review-summary'].text || '').match(/Quote number\s*\n?\s*(30\d{8})/) || (ev.main['review-summary'].text || '').match(/\b(30\d{8})\b/) || [])[1] || null;
      await P.reviewState(page, t, ev, 'main');
      for (const tab of ['Forms', 'Documents']) {
        const link = page.locator(`a:text-is("${tab}"), a:has-text("${tab}")`).filter({ visible: true }).first();
        if (await link.isVisible().catch(() => false)) { await link.click().catch(() => {}); await page.waitForTimeout(4000); await t.dismiss(); await t.snap('main', tab.toLowerCase()); }
        if (tab === 'Documents') await P.documentsActions(page, t, ev, 'main');
      }
      // Review cart -> Submit for Approval -> (PC approval) -> Submit for Issuance -> Bind and Issue (existing BOP flow)
      if (process.env.WBX_ISSUE !== '0' && ev.main.quoteNumber) {
        ev.main.issue = {};
        try {
          const policyNumber = await submitPolicyForApproval(page, ev.main.quoteNumber, { policyCenterUrl, trackMilestone: m => { log('MILESTONE ' + m); (ev.main.issue.milestones = ev.main.issue.milestones || []).push(m); } });
          ev.main.issue.policyNumber = policyNumber || null;
        } catch (e) { ev.main.issue.error = e.message.split('\n')[0]; log('WBX issue error: ' + ev.main.issue.error); }
        await t.snap('main', 'after-issue').catch(() => {});
      }
      // read-only PolicyCenter view, AFTER submit/issue so opening it in PC cannot affect approval: WB -> PC sync, WB Express flag, field mapping
      if (ev.main.quoteNumber && process.env.WBX_PC_SYNC !== '0') {
        ev.main.pc = await require('./helpers/wbx/wbxPcConvert').pcSnapshot(page.context(), ev.main.quoteNumber, policyCenterUrl, t.dir).catch(e => ({ error: e.message }));
        await page.bringToFront().catch(() => {});
        log('WBX PC SNAPSHOT: ' + JSON.stringify({ status: ev.main.pc.status, workflow: ev.main.pc.workflow, error: ev.main.pc.error }));
      }
    })();
  };
  for (let a = 1; a <= 2; a++) {
    await scenario('main', mainFn);
    if (ev.main && (ev.main.quoted || ev.main.declined || (ev.main.wbx === false && !/dashboard/i.test(String(ev.main.landingPage || ''))))) break;
    if (a === 1) { observations.push('Main scenario retried with a new account after: ' + ((ev.main && (ev.main.blocker || ev.main.error)) || 'not quoted')); delete ev.main; }
  }

  await scenario('decline', async (page, t) => {
    ev.decline = { fatalAnswer: 'Fraud, Bribery, Arson = Yes' };
    await createAccount(page, t, ev, 'decline', { writeBizUrl, state, naics: g.naics, answers: [['Fraud, Bribery, Arson', 'Yes'], ...g.answers], log });
    ev.decline.fatalAnswer = 'Fraud, Bribery, Arson = Yes';
    // TC2: after a decline the Client Summary must not offer "Add New Quote"
    { const b = page.getByRole('button', { name: /Add New Quote/i }).filter({ visible: true }); const n = await b.count().catch(() => 0); ev.decline.addNewQuoteShown = n; ev.decline.addNewQuoteEnabled = n ? await b.first().isEnabled().catch(() => null) : false; }
    ev.decline.addNewQuotePage = page.url();
  });

  // TC2 "verify the fatal response for all the mentioned account questions": one account per group question, that
  // question flipped to its fatal answer (Yes<->No), every other answer non-fatal. Each must decline.
  await scenario('fatal', async (page, t) => {
    ev.fatal = { tried: [] };
    const flips = g.answers.filter(([q, a]) => /^(Yes|No)$/i.test(a) && g.groupQuestions.includes(q));
    for (const [q, a] of flips) {
      const fatal = /^yes$/i.test(a) ? 'No' : 'Yes'; const k = 'fatal_' + q.replace(/\W+/g, '_').slice(0, 30);
      ev[k] = {};
      try {
        await page.context().clearCookies().catch(() => {});
        await createAccount(page, t, ev, k, { writeBizUrl, state, naics: g.naics, answers: [[q, fatal], ...g.answers.filter(x => x[0] !== q)], log });
        ev.fatal.tried.push({ question: q, answer: fatal, declined: !!ev[k].declined, page: ev[k].landingPage || null });
      } catch (e) { ev.fatal.tried.push({ question: q, answer: fatal, error: e.message.split(String.fromCharCode(10))[0] }); }
      delete ev[k];
    }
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

  // Multi-submission / Add Quote paths (TC "lands on Client/Account Summary if multiple submissions" + "Add Quote to Account"
  // tooltip): BOP + Commercial Auto at account creation, again from Client Summary "Add New Quote", then the WB landing-page
  // grid "Add Quote" button (tooltip, opens Product Lines, BOP only -> WBX Policy Details).
  await scenario('addquote', async (page, t) => {
    await createAccount(page, t, ev, 'addquote', { writeBizUrl, state, naics: g.naics, answers: g.answers, log });
    const e = ev.addquote; if (!e.productLines) return;
    const dashUrl = (e['after-qualification'] || {}).url || '';
    await selectBopAndFinish(page, t, ev, 'addquote', { answers: g.answers, log, also: ['chk_commercialauto'], tag: 'multi-' });
    e.multiCreate = { landing: e.landingPage, summary: /ClientSummary/i.test(page.url()), wbx: e.wbx };
    const ck = (page.url().match(/[?&]ck=(\d+)/) || [])[1]; e.ck = ck;
    const origin = new URL(page.url()).origin;
    if (!/ClientSummary/i.test(page.url()) && ck) { await page.goto(origin + '/crystal.aspx?p=CLClientSummary.aspx&ck=' + ck).catch(() => {}); await page.waitForTimeout(4000); }
    const cs = await t.snap('addquote', 'client-summary');
    e.accountName = ((cs.headings || []).find(h => h && !/Client Summary|Notifications|Producer|Submissions|Policies|Quotes/i.test(h)) || '').trim();
    e.accountNumber = ((cs.text || '').match(/Account\s*(?:Number|#|No\.?)\s*:?\s*\n?\s*(\d{6,})/i) || [])[1] || null;
    // Client Summary -> Add New Quote (BOP + CA again)
    const anq = page.locator('#btnAddQuote');
    e.csAddQuote = { shown: await anq.isVisible().catch(() => false), enabled: await anq.isEnabled().catch(() => false) };
    if (e.csAddQuote.enabled) {
      await anq.click().catch(() => {}); await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(4000); await t.dismiss();
      const pl = await t.snap('addquote', 'cs-add-quote');
      e.csAddQuote.firstStep = await page.locator('#chk_businessowners').isVisible().catch(() => false) ? 'Product Lines' : (/Agency & Licensing Information/i.test((pl.messages || [])[0] || '') ? 'Agency & Licensing Information' : '?');
      if (e.csAddQuote.firstStep !== 'Product Lines') { // producer step first: pick a producer and go on
        await page.evaluate(() => { const s = [...document.querySelectorAll('select')].find(x => /producer/i.test(x.id + x.name) && !x.value && (x.offsetParent !== null || x.closest('.bootstrap-select'))); if (!s) return; const o = [...s.options].find(o => o.value && o.value.trim()); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); try { jQuery(s).selectpicker('refresh'); } catch (_) {} } });
        await page.waitForTimeout(1000); await t.clickBtn('Next'); await t.dismiss(); await t.snap('addquote', 'cs-add-quote-next');
      }
      e.csAddQuote.productLines = await page.locator('#chk_businessowners').isVisible().catch(() => false);
      if (e.csAddQuote.productLines) { await selectBopAndFinish(page, t, ev, 'addquote', { answers: g.answers, log, also: ['chk_commercialauto'], tag: 'cs-' }); e.csAddQuote.landing = e.landingPage; e.csAddQuote.summary = /ClientSummary/i.test(page.url()); }
    }
    // WB landing page (dashboard) grid -> Add Quote in the Actions column
    await page.goto(dashUrl || (origin + '/crystal.aspx?p=CLdashboard.aspx&bs=c')).catch(() => {}); await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(5000); await t.dismiss();
    if (e.accountNumber && await page.locator('#txtAccountNumber').isVisible().catch(() => false)) { await page.locator('#txtAccountNumber').fill(e.accountNumber); await page.locator('#btn_Search').click().catch(() => {}); await page.waitForTimeout(5000); }
    await t.snap('addquote', 'dashboard');
    const rows = page.locator('tr').filter({ visible: true }).filter({ hasText: e.accountNumber || (e.accountName ? e.accountName.slice(0, 20) : /./) }).filter({ has: page.getByTitle(/Add Quote/i) });
    const row = (await rows.count().catch(() => 0)) ? rows.first() : page.locator('tbody tr').filter({ visible: true }).first();
    const btn = row.locator('[title*="Add Quote" i], [data-original-title*="Add Quote" i], [aria-label*="Add Quote" i], a:has-text("Add Quote"), button:has-text("Add Quote")').first();
    e.gridAddQuote = { found: await btn.isVisible().catch(() => false), rowText: (await row.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200) };
    if (!e.gridAddQuote.found) { e.gridAddQuote.candidates = await row.evaluate(r => [...r.querySelectorAll('a,button,i,span')].map(x => (x.tagName + ' ' + (x.title || x.getAttribute('data-original-title') || x.getAttribute('aria-label') || '') + ' ' + (x.className || '') + ' ' + (x.innerText || '')).trim()).filter(Boolean).slice(0, 30)).catch(() => []); log('WBX ADDQUOTE ROW: ' + JSON.stringify(e.gridAddQuote).slice(0, 1500)); return; }
    await btn.hover().catch(() => {}); await page.waitForTimeout(1200);
    e.gridAddQuote.title = await btn.evaluate(x => x.getAttribute('title') || x.getAttribute('data-original-title') || x.getAttribute('aria-label') || '').catch(() => '');
    e.gridAddQuote.tooltip = (await page.locator('.tooltip, [role=tooltip]').filter({ visible: true }).first().innerText().catch(() => '')).trim();
    await t.snap('addquote', 'grid-add-quote-hover');
    await btn.click().catch(() => {}); await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(4000); await t.dismiss();
    const pl2 = await t.snap('addquote', 'grid-add-quote');
    e.gridAddQuote.firstStep = /Agency & Licensing Information/i.test(((pl2.messages || [])[0] || '')) && !(await page.locator('#chk_businessowners').isVisible().catch(() => false)) ? 'Agency & Licensing Information' : 'Product Lines';
    if (e.gridAddQuote.firstStep !== 'Product Lines') { // wizard opened on the producer step: pick a producer and go on
      await page.evaluate(() => { const s = [...document.querySelectorAll('select')].find(x => /producer/i.test(x.id + x.name) && !x.value && x.offsetParent !== null || /producer/i.test(x.id + x.name) && !x.value && x.closest('.bootstrap-select')); if (!s) return; const o = [...s.options].find(o => o.value && o.value.trim()); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); try { jQuery(s).selectpicker('refresh'); } catch (_) {} } });
      await page.waitForTimeout(1000); await t.clickBtn('Next'); await t.dismiss(); await t.snap('addquote', 'grid-add-quote-next');
    }
    e.gridAddQuote.productLines = await page.locator('#chk_businessowners').isVisible().catch(() => false);
    if (e.gridAddQuote.productLines) { await selectBopAndFinish(page, t, ev, 'addquote', { answers: g.answers, log, tag: 'grid-' }); e.gridAddQuote.landing = e.landingPage; e.gridAddQuote.wbx = e.wbx; }
    // Client Summary -> Add New Quote with BOP only: must open a WriteBiz Express submission
    if (cs.url) {
      await page.goto(cs.url).catch(() => {}); await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(4000); await t.dismiss();
      const anq2 = page.locator('#btnAddQuote');
      e.csBopOnly = { enabled: await anq2.isEnabled().catch(() => false) };
      if (e.csBopOnly.enabled) {
        await anq2.click().catch(() => {}); await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(4000); await t.dismiss();
        if (!(await page.locator('#chk_businessowners').isVisible().catch(() => false))) { // producer step first
          await page.evaluate(() => { const s = [...document.querySelectorAll('select')].find(x => /producer/i.test(x.id + x.name) && !x.value); if (!s) return; const o = [...s.options].find(o => o.value && o.value.trim()); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); } }).catch(() => {});
          await page.waitForTimeout(1000); await t.clickBtn('Next'); await t.dismiss();
        }
        e.csBopOnly.productLines = await page.locator('#chk_businessowners').isVisible().catch(() => false);
        if (e.csBopOnly.productLines) { await selectBopAndFinish(page, t, ev, 'addquote', { answers: g.answers, log, tag: 'csbop-' }); e.csBopOnly.landing = e.landingPage; e.csBopOnly.wbx = e.wbx; }
      }
    }
    log('WBX ADDQUOTE RESULT: ' + JSON.stringify({ multiCreate: e.multiCreate, csAddQuote: e.csAddQuote, gridAddQuote: e.gridAddQuote, csBopOnly: e.csBopOnly }));
  });

  // other NAICS + BOP and Commercial Auto at once: standard BOP submission, lands on Client/Account Summary
  await scenario('addquoteother', async (page, t) => {
    await createAccount(page, t, ev, 'addquoteother', { writeBizUrl, state, naics: OTHER_NAICS, answers: [], log });
    const e = ev.addquoteother; e.naics = OTHER_NAICS; if (!e.productLines) return;
    await selectBopAndFinish(page, t, ev, 'addquoteother', { answers: [], log, also: ['chk_commercialauto'], tag: 'multi-' });
    e.summary = /ClientSummary/i.test(page.url());
    log('WBX ADDQUOTEOTHER RESULT: ' + JSON.stringify({ landing: e.landingPage, summary: e.summary, wbx: e.wbx }));
  });

  // Policy Details contacts: ANI / DBA add, edit, delete (Premium Finance looked for)
  await scenario('contacts', async (page, t) => {
    await createAccount(page, t, ev, 'contacts', { writeBizUrl, state, naics: g.naics, answers: g.answers, log });
    if (!ev.contacts.productLines) return;
    await selectBopAndFinish(page, t, ev, 'contacts', { answers: g.answers, log });
    if (!ev.contacts.wbx) return;
    await require('./helpers/wbx/wbxContacts').contacts(page, t, ev, 'contacts', { log });
  });

  // Risk Details coverage with schedule items: grid, add item, Delete icon, remove message No / Yes
  await scenario('schedule', async (page, t) => {
    await createAccount(page, t, ev, 'schedule', { writeBizUrl, state, naics: g.naics, answers: g.answers, log });
    if (!ev.schedule.productLines) return;
    await selectBopAndFinish(page, t, ev, 'schedule', { answers: g.answers, log });
    if (!ev.schedule.wbx) return;
    if (!(await toRiskDetails(page, t, 'schedule'))) throw new Error('Did not reach Risk Details (' + page.url() + ')');
    await fillRiskDetails(page, { log }).catch(() => {});
    await require('./helpers/wbx/wbxSchedule').scheduleItems(page, t, ev, 'schedule', { log });
  });

  // PolicyCenter change on a WBX submission: Save Draft keeps WBX, Quote converts it to Standard BOP on WriteBiz
  await scenario('pcconvert', async (page, t) => {
    await createAccount(page, t, ev, 'pcconvert', { writeBizUrl, state, naics: g.naics, answers: g.answers, log });
    if (!ev.pcconvert.productLines) return;
    await selectBopAndFinish(page, t, ev, 'pcconvert', { answers: g.answers, log });
    if (!ev.pcconvert.wbx) return;
    if (!(await toRiskDetails(page, t, 'pcconvert'))) throw new Error('Did not reach Risk Details (' + page.url() + ')');
    await fillRiskDetails(page, { log }).catch(() => {});
    await t.snap('pcconvert', 'risk-details');
    // Risk Details has no plain Save: Previous saves the page to PolicyCenter without rating (Rate Quote would quote it)
    await page.locator('#btnPrev_CLBOPLite').click().catch(() => {}); await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(4000); await t.dismiss();
    const cv = await require('./helpers/wbx/wbxPcConvert').pcConvert(page, t, ev, 'pcconvert', { log, policyCenterUrl });
    // converted -> standard BOP: navigate the tabs, quote and issue with the existing standard BOP flow (Create_BOP)
    if (!cv.wbAfterQuote || cv.wbAfterQuote.wbx || cv.wbAfterQuote.error) return;
    const std = cv.standard = { milestones: [] };
    const trackMilestone = (m, s = 'PASSED', d = '') => { std.milestones.push(m + (d ? ' (' + d + ')' : '')); log('MILESTONE ' + m); };
    try {
      const steps = require('./helpers/bopSteps').bopSteps(page);
      const prior = page.locator('#ddlPriorCarrier');
      if (await prior.isVisible().catch(() => false) && !(await prior.inputValue().catch(() => ''))) { const v = await prior.evaluate(el => (Array.from(el.options).find(o => o.value && o.value.trim()) || {}).value); if (v) await prior.selectOption(v); }
      await steps.safeNextClick(); await page.waitForLoadState('domcontentloaded'); await steps.dismissStatusModal();
      await require('./helpers/bopCoverageHelper').runBopCoverageFlow(page, { testState: state, trackMilestone, ...steps });
      await page.locator('#lblQuoteNumValue').waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      std.quoteNumber = ((await page.locator('#lblQuoteNumValue').textContent().catch(() => '')) || '').trim() || cv.submission;
      await t.snap('pcconvert', 'standard-quoted');
      std.policyNumber = await submitPolicyForApproval(page, std.quoteNumber, { policyCenterUrl, trackMilestone });
    } catch (err) { std.error = err.message.split('\n')[0]; await t.snap('pcconvert', 'standard-error').catch(() => {}); }
    log('WBX PCCONVERT STANDARD: ' + JSON.stringify(std));
  });

  // Case Automation: approved checks that need their own live screens (stage + probe), one fresh submission each
  await scenario('caseauto', async (page) => {
    const { runStage } = require('./helpers/caseAuto/stage');
    for (const rule of require('./helpers/caseAuto/rules').list('approved', g.story).filter(r => r.stage)) {
      const key = 'caseauto_TC' + rule.tc;
      try { await page.context().clearCookies().catch(() => {}); await runStage(page, { ev, key, outDir: dir, group: g, stage: rule.stage, writeBizUrl, policyCenterUrl, log, probe: rule.probe }); }
      catch (e) { ev[key] = ev[key] || {}; ev[key].error = e.message.split('\n')[0]; log('caseauto TC' + rule.tc + ' error: ' + ev[key].error); }
    }
  });

  for (const [key, btnId, label] of [['location', 'btnAddNewLocation', 'Add New Location'], ['building', 'btnAddNewBuilding', 'Add New Building']]) {
    await scenario(key, async (page, t) => {
      await createAccount(page, t, ev, key, { writeBizUrl, state, naics: g.naics, answers: g.answers, log });
      await selectBopAndFinish(page, t, ev, key, { answers: g.answers, log });
      if (!ev[key].wbx) return;
      if (key === 'location') await P.policyTerm(page, t, ev, key);
      if (!(await toRiskDetails(page, t, key))) throw new Error('Did not reach Risk Details (' + page.url() + ')');
      await probePopup(page, t, ev, key, btnId, label, { ok: true });
    });
  }

  // Building coverage requested: BPP minimum with building (TC46) and the Mortgagee section (TC48-52)
  await scenario('buildingcov', async (page, t) => {
    const answers = [['Will building coverage be requested', 'Yes'], ...g.answers.filter(a => !/building coverage be requested|BPP coverage limit/i.test(a[0]))];
    await createAccount(page, t, ev, 'buildingcov', { writeBizUrl, state, naics: g.naics, answers, log });
    if (ev.buildingcov.declined) return;
    await selectBopAndFinish(page, t, ev, 'buildingcov', { answers, log });
    if (!ev.buildingcov.wbx) return;
    if (!(await toRiskDetails(page, t, 'buildingcov'))) throw new Error('Did not reach Risk Details (' + page.url() + ')');
    ev.buildingcov.risk = await fillRiskDetails(page, { log });
    await t.snap('buildingcov', 'risk-details');
    // Risk Details sometimes comes back half-empty (BPP limit / square footage) - refill before exercising coverage cards
    if (!(await page.locator('#txt_BP7BusnPrsnlPropLimit_integerWithCommas').inputValue().catch(() => ''))) await fillRiskDetails(page, { log }).catch(() => {});
    await P.coverageCards(page, t, ev, 'buildingcov');
    await P.mortgagee(page, t, ev, 'buildingcov');
    await P.bppMinimum(page, t, ev, 'buildingcov');
    await P.addressVerify(page, t, ev, 'buildingcov');
    // TC54 second path: quote from the left-hand "Rate" tab instead of Rate Quote / Next
    ev.buildingcov.navRate = await (async () => {
      await t.dismiss(); await fillRiskDetails(page, { log }).catch(() => {});
      const nav = page.locator('a, li').filter({ hasText: /^\s*Rate\s*$/ }).filter({ visible: true }).first();
      if (!(await nav.isVisible().catch(() => false))) return { shown: false };
      await nav.click().catch(() => {});
      await page.waitForURL(/LOBReview/i, { timeout: 120000 }).catch(() => {});
      const ok = /LOBReview/i.test(page.url()); if (!ok) await t.dismiss();
      await t.snap('buildingcov', 'nav-rate');
      return { shown: true, quoted: ok, page: page.url().replace(/.*p=([^&]+).*/, '$1'), messages: t.attention.slice(-2) };
    })().catch(e => ({ error: e.message.split(String.fromCharCode(10))[0] }));
  });

  wbxProgress('judging cases and writing the Word document');
  // Judge every case in this group's workbook
  let results = CASES[groupKey].cases.map(c => ({ tc: c.tc, section: c.section, name: c.name, ...evaluate(c, ev, g) }));
  // WBX_MERGE=1 with WBX_SCENARIOS=<subset>: rerun only some scenarios and fold them into the latest FULL run of this
  // group/env/state - cases this subset could not judge keep the full run's verdict + evidence (copied into this run folder).
  if (process.env.WBX_MERGE === '1') {
    const SH = process.env.WBX_SHARE_DIR || 'S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit/WB Express/results';
    const base = (() => { try { return fs.readdirSync(SH).filter(d => d.startsWith(`${groupKey}_${env}_`)).sort().reverse().map(d => { try { return { d, r: JSON.parse(fs.readFileSync(path.join(SH, d, 'results.json'), 'utf8')) }; } catch (e) { return null; } }).find(x => x && x.r.doc && String(x.r.state).toUpperCase() === state && (x.r.scenarios || []).length >= 8); } catch (e) { return null; } })();
    if (!base) log('WBX MERGE: no full run to merge into - writing this subset run as is');
    else {
      // a case takes the NEW verdict only when its evidence comes from a scenario rerun here; everything else (judged on
      // missing evidence) keeps the full run's verdict
      const rerun = scenarios.slice();
      const notJudged = r => !(r.evidence && rerun.some(sc => path.normalize(r.evidence).includes(path.sep + sc + path.sep)));
      const byTc = new Map((base.r.results || []).map(r => [r.tc, r]));
      let kept = 0;
      results = results.map(r => { const b = byTc.get(r.tc); if (b && notJudged(r)) { kept++; return { ...b, evidence: b.evidence ? path.join(dir, b.evidence) : b.evidence }; } return r; });
      for (const sc of base.r.scenarios || []) if (!scenarios.includes(sc)) { try { fs.cpSync(path.join(SH, base.d, sc), path.join(dir, sc), { recursive: true }); } catch (e) { /* no evidence folder */ } scenarios.push(sc); }
      for (const s of base.r.submissions || []) submissions.push(s);
      observations.push(`Merged run: scenarios rerun here were combined with the full run ${base.d}; ${kept} case(s) keep that run's verdict`);
      log(`WBX MERGE: into ${base.d}; ${results.length - kept} case(s) re-judged, ${kept} kept`);
    }
  }
  if (ev.main && ev.main.blocker) observations.unshift('Main scenario blocker: ' + ev.main.blocker);
  for (const k of Object.keys(ev)) if (ev[k] && ev[k].error) observations.push(`[${k}] automation error: ${ev[k].error}`);
  const run = { story: g.story, label: g.label, group: groupKey, env, state, executedAt: new Date().toLocaleString('en-US'), submissions: [...new Set(submissions)], observations: [...new Set(observations)], results };
  fs.mkdirSync(OUT, { recursive: true });
  const docName = `WBX_${groupKey}_${env}_${Date.now()}.docx`;
  await writeWbxDoc(run, path.join(OUT, docName));
  // evidence paths relative to the run folder so the Runner can serve them from any copy (local or the team share)
  for (const r of results) { if (r.evidence) r.evidence = path.relative(dir, r.evidence).split(path.sep).join('/'); }
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ ...run, time: new Date().toISOString(), doc: docName, folder: path.basename(dir), scenarios, ev: undefined }, null, 1));
  const counts = {}; results.forEach(r => { counts[r.status] = (counts[r.status] || 0) + 1; });
  fs.appendFileSync(path.join(OUT, 'history.jsonl'), JSON.stringify({ time: new Date().toISOString(), group: groupKey, story: g.story, label: g.label, env, state, counts, blocker: ev.main && ev.main.blocker || null, submissions: run.submissions, doc: docName }) + '\n');
  // publish to the team share (read by every teammate's Runner): run folder + Word document + history line
  const SHARE = process.env.WBX_SHARE_DIR || (fs.existsSync('S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit/WB Express') ? 'S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit/WB Express/results' : null);
  if (SHARE) try {
    fs.mkdirSync(SHARE, { recursive: true });
    fs.cpSync(dir, path.join(SHARE, path.basename(dir)), { recursive: true });
    fs.copyFileSync(path.join(OUT, docName), path.join(SHARE, docName));
    fs.appendFileSync(path.join(SHARE, 'history.jsonl'), JSON.stringify({ time: new Date().toISOString(), group: groupKey, story: g.story, label: g.label, env, state, counts, blocker: ev.main && ev.main.blocker || null, submissions: run.submissions, doc: docName, folder: path.basename(dir) }) + String.fromCharCode(10));
  } catch (e) { console.log('WBX share copy failed: ' + e.message); }
  clearInterval(beat); wbxProgress('finished', true);
  console.log(`WBX RESULT ${groupKey}: ${JSON.stringify(counts)} doc=${docName}`);
});
