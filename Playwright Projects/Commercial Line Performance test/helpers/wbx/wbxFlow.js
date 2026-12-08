// WB Express scenario steps (ABP-1814/1817/1820/1823/1824). Built on the existing flows:
//   account creation  -> accountCreationHelper.createAccountAndQualify (naics + qualify hook)
//   product lines     -> same BOP checkbox handling as Create_BOP.test.js
//   risk details      -> wbxRiskDetails (same element ids/techniques as bopCoverageHelper)
// Every screen is captured (wbxSnapshot) into ev.<scenario>.<screen> so the case checks (wbxChecks) can judge it.
const { createAccountAndQualify } = require('../../accountCreationHelper');
const { answerAll, readQuestions } = require('./wbxQuestions');
const { snapshot } = require('./wbxSnapshot');
const { fillRiskDetails } = require('./wbxRiskDetails');

function tools(page, dir, ev, log) {
  let n = 0;
  const snap = async (key, name) => { const nm = String(++n).padStart(2, '0') + '-' + name; let d = await snapshot(page, dir, nm);
    // the page can be mid-reload (body null) on slower environments - wait and capture again (max 3 tries)
    for (let i = 0; i < 3 && d && d.error; i++) { await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(3000); d = await snapshot(page, dir, nm); }
    d.file = require('path').join(dir, String(n).padStart(2, '0') + '-' + name.replace(/[^\w.-]+/g, '_') + '.png'); ev[key] = ev[key] || {}; ev[key][name] = d; return d; };
  const attention = [];
  const dismiss = async () => {
    for (let i = 0; i < 6; i++) {
      const m = page.locator('#dgic-status-message');
      if (await m.isVisible().catch(() => false)) { await m.locator('button').first().click({ force: true }).catch(() => {}); await page.waitForTimeout(400); continue; }
      const head = page.getByRole('heading', { name: 'Attention' }).filter({ visible: true }).first();
      if (await head.isVisible().catch(() => false)) {
        const txt = (await head.evaluate(h => (h.closest('.modal') || h.parentElement.parentElement).innerText).catch(() => '')).replace(/\s+/g, ' ').replace(/^Attention\s*/, '').replace(/\s*Close$/, '').trim();
        attention.push(txt); log('WBX ATTENTION: ' + txt.slice(0, 300));
        // "An error has occurred ... Agency Automation Support": its Close button sends the user to the dashboard
        // (WriteBiz defect). Hide it instead so the flow can retry on the same page.
        if (/An error has occurred/i.test(txt)) {
          await head.evaluate(h => { const m = h.closest('.modal'); if (m) { m.classList.remove('show'); m.style.display = 'none'; } document.querySelectorAll('.modal-backdrop').forEach(b => b.remove()); document.body.classList.remove('modal-open'); }).catch(() => {});
          await page.waitForTimeout(500); continue;
        }
        // click the Close button of THIS dialog (a page-wide "Close" hit other elements and left the dialog up)
        const closed = await head.evaluate(h => { const m = h.closest('.modal') || h.closest('[role=dialog]'); if (!m) return false; const b = [...m.querySelectorAll('button, a.btn')].find(x => /Close|OK/i.test(x.innerText || x.title || '')); if (b) { b.click(); return true; } return false; }).catch(() => false);
        if (!closed) await page.keyboard.press('Escape').catch(() => {});
        await head.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(800); continue;
      }
      return;
    }
  };
  const clickBtn = async name => {
    const b = page.getByRole('button', { name }).filter({ visible: true }).first();
    if (!(await b.isVisible().catch(() => false))) return false;
    await dismiss();
    await b.click({ timeout: 10000 }).catch(async () => b.click({ force: true }).catch(() => {}));
    await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(2500);
    return true;
  };
  return { snap, dismiss, clickBtn, attention, dir };
}

// Account creation + account qualification. answers override the group defaults; bopOrCpp: 'BOP' | 'CPP' | 'N/A'.
async function createAccount(page, t, ev, key, { writeBizUrl, state, naics, answers, bopOrCpp = 'BOP', log }) {
  ev[key] = ev[key] || {};
  // the account helper presses optional buttons (address "Accept As-Is", "Add Later", ...) through this
  const clickIfExists = async name => {
    const b = page.getByRole('button', { name });
    if (!(await b.waitFor({ state: 'visible', timeout: 1500 }).then(() => true).catch(() => false))) { log('"' + name + '" not present, skipping'); return; }
    await b.click({ timeout: 3000 }).catch(() => {}); log('"' + name + '" clicked');
  };
  await createAccountAndQualify(page, { clickIfExists,
    writeBizUrl, testState: state, naics, trackMilestone: m => log('MILESTONE ' + m),
    qualify: async (p, { safeNextClick }) => {
      await p.locator('select[id*="IfCpLiabAndOrBusinessInterruptionCovWillBeRequested"]').first().selectOption(bopOrCpp === 'N/A' ? 'NA' : bopOrCpp).catch(async () => {
        const sel = p.locator('select[id*="IfCpLiabAndOrBusinessInterruptionCovWillBeRequested"]').first();
        const v = await sel.evaluate((el, want) => (Array.from(el.options).find(o => o.text.trim() === want) || {}).value, bopOrCpp).catch(() => null);
        if (v) await sel.selectOption(v).catch(() => {});
      });
      await p.waitForTimeout(1500);
      ev[key].acctQuestionsInitial = await readQuestions(p);
      const qs = await answerAll(p, [['BOP or CPP', bopOrCpp], ...answers], { log });
      ev[key].acctQuestions = qs;
      await t.snap(key, 'account-qualification');
      await safeNextClick(p);
      await p.waitForTimeout(3500);
    },
  });
  await t.dismiss();
  const d = await t.snap(key, 'after-qualification');
  ev[key].declined = /We appreciate your business, but at this time/i.test(d.text || '');
  ev[key].productLines = /Product Lines Selection/i.test(d.text || '');
  ev[key].bopToggleDisabled = await page.locator('#chk_businessowners').isDisabled().catch(() => null);
  return ev[key];
}

async function selectBopAndFinish(page, t, ev, key, { answers, log, also = [], tag = '' }) {
  const bop = page.locator('#chk_businessowners, label[for="chk_businessowners"]').first();
  await bop.waitFor({ state: 'visible', timeout: 20000 });
  await page.locator('#dgic-status-message').waitFor({ state: 'hidden', timeout: 120000 }).catch(() => {});
  for (let i = 0; i < 3 && !(await page.locator('#chk_businessowners').isChecked().catch(() => false)); i++) { await bop.click({ force: true }).catch(() => {}); await page.waitForTimeout(600); }
  // extra product lines (multi-submission cases): tick each also-checkbox the same way as BOP
  for (const id of also) { const lb = page.locator('#' + id + ', label[for="' + id + '"]').first(); for (let i = 0; i < 3 && !(await page.locator('#' + id).isChecked().catch(() => false)); i++) { await lb.click({ force: true }).catch(() => {}); await page.waitForTimeout(600); } }
  if (tag) await t.snap(key, tag + 'product-lines');
  await t.clickBtn('Next');
  await t.dismiss();
  // Commercial Auto (multi-submission cases) asks Policy Type on Product Eligibility
  const pt = page.locator('#ddlPolicyType'); if (await pt.count().catch(() => 0) && !(await pt.inputValue().catch(() => ''))) await pt.selectOption({ label: 'Business Auto Coverage Form' }).then(() => page.evaluate(() => { try { jQuery('#ddlPolicyType').selectpicker('refresh'); } catch (_) {} })).catch(() => {});
  if (also.length) { await page.getByText(/quoting a monoline auto policy/i).first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => {}); await page.locator('#dgic-status-message').waitFor({ state: 'hidden', timeout: 60000 }).catch(() => {}); await page.waitForTimeout(1500); }
  ev[key].eligibilityQuestions = await answerAll(page, [['Property or General Liability losses', 'No'], ['Commercial Auto losses', 'No'], ...answers], { log });
  await t.snap(key, tag + 'product-eligibility');
  await t.clickBtn('Finish');
  // Commercial Auto: "Please confirm your selection: Business Auto Coverage Form" Yes/No
  const yes = page.locator('[id^=confirm_][id$=_dialog_btn_0]').filter({ visible: true }).first();
  if (await yes.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false)) { await yes.click().catch(() => {}); await page.waitForTimeout(2000); if (await page.getByRole('button', { name: 'Finish' }).filter({ visible: true }).count().catch(() => 0)) await t.clickBtn('Finish'); }
  // the other line's questions (Commercial Auto) only render after the first Finish fails validation: answer them, Finish again
  for (let i = 0; i < 2 && also.length; i++) {
    await page.waitForTimeout(2500);
    const fin = page.getByRole('button', { name: 'Finish' }).filter({ visible: true });
    if (!(await fin.count().catch(() => 0)) || !(await page.getByText(/ is required\./).filter({ visible: true }).first().isVisible().catch(() => false))) break;
    await answerAll(page, [['Property or General Liability losses', 'No'], ['Commercial Auto losses', 'No'], ...answers], { log });
    await t.clickBtn('Finish');
    if (await yes.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false)) { await yes.click().catch(() => {}); await page.waitForTimeout(2000); }
  }
  await page.waitForTimeout(6000);
  await t.dismiss();
  const d = await t.snap(key, tag + 'landing');
  ev[key].landingPage = (d.url || '').split('p=')[1]?.split('&')[0] || d.url;
  ev[key].wbx = /CLBOPLite/i.test(d.url || '');
  return ev[key];
}

async function toRiskDetails(page, t, key) {
  const prior = page.locator('#ddlPriorCarrier');
  await prior.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
  if (await prior.isVisible().catch(() => false) && !(await prior.inputValue().catch(() => ''))) {
    const v = await prior.evaluate(el => (Array.from(el.options).find(o => o.value && o.value.trim()) || {}).value);
    if (v) await prior.selectOption(v);
  }
  // QA is slower than TEST and can show a warning pop-up (e.g. "Service Line Coverage ... removed") that swallows a click:
  // keep pressing Next (max 5) until Risk Details (CLBOPLiteLocation) loads, waiting for each page change.
  for (let i = 0; i < 5 && !/CLBOPLiteLocation/i.test(page.url()); i++) {
    const before = page.url();
    await t.clickBtn('Next'); await t.dismiss();
    await page.waitForURL(u => String(u) !== before, { timeout: 30000 }).catch(() => {});
    await page.waitForLoadState('domcontentloaded').catch(() => {}); await t.dismiss();
  }
  return /CLBOPLiteLocation/i.test(page.url());
}

const pageName = page => (page.url().split('p=')[1] || '').split('&')[0];

// From Policy Details to the Review page; captures Policy Details, Businessowners, Risk Details, Review, Forms, Documents.
async function walkToQuote(page, t, ev, key, { log }) {
  const e = ev[key];
  const prior = page.locator('#ddlPriorCarrier');
  await t.snap(key, 'policy-details');
  if (await prior.isVisible().catch(() => false) && !(await prior.inputValue().catch(() => ''))) {
    const v = await prior.evaluate(el => (Array.from(el.options).find(o => o.value && o.value.trim()) || {}).value);
    if (v) await prior.selectOption(v);
  }
  await t.clickBtn('Next'); await t.dismiss();
  // QA renders the coverage-term dropdowns after the page loads - wait for them before reading the defaults
  await page.waitForFunction(() => document.querySelectorAll('select').length >= 6 && [...document.querySelectorAll('select')].some(x => /1,000,000/.test(x.options[x.selectedIndex] ? x.options[x.selectedIndex].text : '')), null, { timeout: 30000 }).catch(() => {});
  await t.snap(key, 'businessowners');
  await t.clickBtn('Next'); await t.dismiss();
  await t.snap(key, 'risk-details');
  for (let i = 0; i < 4 && /CLBOPLiteLocation/i.test(page.url()); i++) {
    e.risk = await fillRiskDetails(page, { log });
    if (i === 0) await t.snap(key, 'risk-details-filled');
    await t.clickBtn('Rate Quote');
    await page.waitForTimeout(6000);
    if (/LOBReview/i.test(page.url())) break;
    await t.dismiss();
  }
  e.quoted = /LOBReview/i.test(page.url());
  if (!e.quoted) { e.blocker = t.attention.slice(-2).join(' / ') || 'Rate Quote did not reach the Review page'; await t.snap(key, 'quote-blocked'); return e; }
  await page.waitForTimeout(3000);
  await t.snap(key, 'review');            // captured before any error dialog is closed
  await t.dismiss();
  await t.snap(key, 'review-summary');
  e.quoteNumber = ((ev[key]['review-summary'].text || '').match(/\b(30\d{8})\b/) || [])[1] || null;
  for (const tab of ['Forms', 'Documents']) {
    const link = page.locator(`a:has-text("${tab}"), li:has-text("${tab}") a`).filter({ visible: true }).first();
    if (await link.isVisible().catch(() => false)) { await link.click().catch(() => {}); await page.waitForTimeout(4000); await t.dismiss(); await t.snap(key, tab.toLowerCase()); }
  }
  return e;
}

// Risk Details popups: "Add New Location" / "Add New Building" -> capture the popup, Cancel (stay), and optionally OK.
async function probePopup(page, t, ev, key, buttonId, label, { ok = false } = {}) {
  const btn = page.locator('#' + buttonId + ', button:has-text("' + label + '")').filter({ visible: true }).first();
  if (!(await btn.isVisible().catch(() => false))) return (ev[key][label] = { shown: false });
  const before = await require('./wbxPageChecks').captureValues(page);
  await btn.click().catch(() => {}); await page.waitForTimeout(2000);
  const modal = page.locator('.modal.show, [role=dialog]').filter({ visible: true }).last();
  const text = (await modal.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  await t.snap(key, label.replace(/\s+/g, '-') + '-popup');
  const res = { shown: true, text };
  await modal.getByRole('button', { name: /Cancel/i }).first().click().catch(() => {});
  await page.waitForTimeout(2000);
  res.stayedOnRisk = /CLBOPLiteLocation/i.test(page.url());
  // data retained after Cancel: every value present before must still be there
  const afterCancel = await require('./wbxPageChecks').captureValues(page);
  res.retained = { before: Object.keys(before).length, changed: Object.keys(before).filter(k => afterCancel[k] !== before[k]).map(k => `${k}: "${before[k]}" -> "${afterCancel[k] || ''}"`) };
  if (ok) {
    await btn.click().catch(() => {}); await page.waitForTimeout(2000);
    await page.locator('.modal.show, [role=dialog]').filter({ visible: true }).last().getByRole('button', { name: /^OK$|Ok|Continue|Yes/ }).first().click().catch(() => {});
    await page.waitForTimeout(8000); await t.dismiss();
    const d = await t.snap(key, label.replace(/\s+/g, '-') + '-after-ok');
    // values carried into the standard BOP submission: look for the Risk Details values anywhere on the standard pages
    // compare real entries only: skip dates, short codes (territory 716, the BPP probe's 500) and "1: <address>" picker labels
    const vals = [...new Set(Object.values(before).filter(v => v.length > 3 && !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(v) && !/^\d+:\s/.test(v) && !/^[\d,]{1,4}$/.test(v)))];
    let hay = Object.values(await require('./wbxPageChecks').captureValues(page)).join(' | ') + ' ' + await page.locator('body').innerText().catch(() => '');
    for (const tab of ['Locations', 'Buildings', 'Location', 'Building']) {
      const l = page.locator('a').filter({ hasText: new RegExp('^\\s*' + tab + '\\s*$') }).filter({ visible: true }).first();
      if (await l.isVisible().catch(() => false)) { await l.click().catch(() => {}); await page.waitForTimeout(5000); await t.dismiss(); hay += ' ' + Object.values(await require('./wbxPageChecks').captureValues(page)).join(' | ') + ' ' + await page.locator('body').innerText().catch(() => ''); await t.snap(key, label.replace(/\s+/g, '-') + '-standard-' + tab); break; }
    }
    const H = hay.toLowerCase().replace(/\s+/g, ' '); res.carried = { checked: vals.length, missing: vals.filter(v => !H.includes(v.toLowerCase().replace(/\s+/g, ' '))).slice(0, 15) };
    res.afterOkPage = pageName(page); res.convertedToStandard = !/CLBOPLite/i.test(page.url()) && /CLBOP/i.test(page.url()); res.afterOkHeadings = (d.headings || []).slice(0, 8);
  }
  ev[key][label] = res;
  return res;
}

module.exports = { toRiskDetails, tools, createAccount, selectBopAndFinish, walkToQuote, probePopup, pageName };
