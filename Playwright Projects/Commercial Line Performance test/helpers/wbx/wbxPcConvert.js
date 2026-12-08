// WB Express <-> PolicyCenter: "WriteBiz Express submission changed to Standard BOP if any change is performed on Policy Center"
// (Restaurants TC077/TC078, Wholesaler TC073/TC074, ...). PolicyCenter TEST login/search is the same one SFA_SFI_Workflow uses.
// PC Policy Information shows "Portal Workflow Type" (e.g. "WB Express - Wholesaler"); the change made in PC is the Business
// Description (Policy Information), saved with Save Draft (not rated) and then with Quote (rated).
const PC_URL = 'http://test-policycenter.donegalgroup.com/pc/PolicyCenter.do';
const BUSOPS = 'input[name$="AccountInfoInputSet-CommercialInputSet-BusOps"], textarea[name$="AccountInfoInputSet-CommercialInputSet-BusOps"]';

async function pcOpen(context, sub, url) {
  const pc = await context.newPage(); pc.setDefaultTimeout(30000);
  await pc.goto(url || PC_URL, { timeout: 90000 }); // QA PolicyCenter's first load can take >30s
  const user = pc.getByRole('textbox', { name: 'Username' });
  if (await user.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false)) {
    await user.fill('amitmish'); await pc.getByRole('textbox', { name: 'Password' }).fill('gw'); await pc.getByRole('textbox', { name: 'Password' }).press('Enter');
    await pc.waitForTimeout(5000);
  }
  await pc.getByRole('menuitem', { name: 'Policy', exact: true }).click(); await pc.waitForTimeout(2000);
  const box = pc.locator('input[name="TabBar-PolicyTab-PolicyTab_SubmissionNumberSearchItem"]');
  if (!(await box.isVisible().catch(() => false))) await pc.locator('#TabBar-PolicyTab > .gw-action--expand-button > .gw-icon').click();
  await box.fill(sub); await pc.getByLabel('Sub #').getByRole('button', { name: 'gw-search-icon' }).click();
  await pc.waitForTimeout(5000);
  return pc;
}

const pcText = pc => pc.evaluate(() => document.body.innerText).catch(() => '');
async function pcNav(pc, name) { await pc.getByText(name, { exact: true }).filter({ visible: true }).first().click().catch(() => {}); await pc.waitForTimeout(4000); }
async function pcInfo(pc) {
  await pcNav(pc, 'Policy Information');
  const txt = await pcText(pc);
  return {
    status: ((txt.match(/Submission \(([\w -]+)\)/) || [])[1] || '').trim(),
    workflow: ((txt.match(/Portal Workflow Type[ \t]*\n?[ \t]*([^\n]*)/) || [])[1] || '').trim(),
    busOps: await pc.locator(BUSOPS).first().inputValue().catch(() => null),
  };
}

// change Business Description on Policy Information, then Save Draft (rate=false) or Quote (rate=true)
async function pcChange(pc, rate, shot) {
  const r = { before: await pcInfo(pc) };
  const f = pc.locator(BUSOPS).first();
  if (!(await f.isEditable().catch(() => false))) { r.error = 'Business Description not editable in PolicyCenter (' + r.before.status + ')'; return r; }
  r.newValue = (r.before.busOps || 'WBX').replace(/ PC\d+$/, '') + ' PC' + (rate ? 2 : 1);
  await f.fill(r.newValue); await f.press('Tab').catch(() => {}); await pc.waitForTimeout(1500);
  pc.once('dialog', d => d.accept().catch(() => {}));
  // the screen toolbar button (top right), not the left-navigation "Quote" step
  const label = rate ? 'Quote' : 'Save Draft';
  const box = await pc.evaluate(l => { const c = [...document.querySelectorAll('[role=button], .gw-action--inner, button')].filter(e => e.offsetParent && e.innerText.trim() === l).map(e => e.getBoundingClientRect()).filter(b => b.left > 320 && b.top < 200 && b.width > 0); return c[0] ? { x: c[0].left + c[0].width / 2, y: c[0].top + c[0].height / 2 } : null; }, label).catch(() => null);
  // right after editing a field PC swallows the Quote click: save the draft first (that click works), then Quote
  if (rate) {
    const sd = await pc.evaluate(() => { const c = [...document.querySelectorAll('[role=button], .gw-action--inner, button')].filter(e => e.offsetParent && e.innerText.trim() === 'Save Draft').map(e => e.getBoundingClientRect()).filter(b => b.left > 320 && b.top < 200); return c[0] ? { x: c[0].left + c[0].width / 2, y: c[0].top + c[0].height / 2 } : null; }).catch(() => null);
    if (sd) { await pc.mouse.click(sd.x, sd.y); await pc.waitForLoadState('networkidle').catch(() => {}); await pc.waitForTimeout(5000); }
  }
  const quoteBtn = pc.locator('[id$="JobWizardToolbarButtonSet-QuoteTypeToolbarButtonSet-Quote"]').filter({ visible: true }).first();
  if (rate && await quoteBtn.isVisible().catch(() => false)) await quoteBtn.click().catch(e => { r.error = 'PC Quote click failed: ' + e.message.split('\n')[0]; });
  else if (box) await pc.mouse.click(box.x, box.y); else r.error = 'PC toolbar ' + label + ' button not found';
  await pc.waitForLoadState('networkidle').catch(() => {}); await pc.waitForTimeout(rate ? 12000 : 5000);
  let txt = await pcText(pc);
  // PC stops on "Warnings on current page" (e.g. "Service Line Coverage is no longer available") - Quote again goes past them
  // each Quote click gets one step further (save, then warnings, then rate): repeat while the job is still Draft and has no errors
  for (let i = 0; rate && i < 4 && /Submission \(Draft\)/.test(txt) && !/Errors:/.test(txt); i++) {
    if (/Warnings on current page/i.test(txt)) (r.warnings = r.warnings || []).push(...(txt.split('Click a warning to focus on the associated field, if available.')[1] || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 3));
    const q = pc.locator('[id$="JobWizardToolbarButtonSet-QuoteTypeToolbarButtonSet-Quote"]').filter({ visible: true }).first();
    if (await q.isVisible().catch(() => false)) await q.click().catch(() => {}); else if (box) await pc.mouse.click(box.x, box.y);
    await pc.waitForLoadState('networkidle').catch(() => {}); await pc.waitForTimeout(15000); txt = await pcText(pc);
  }
  r.messages = (txt.match(/[^\n]*(error|required|must|invalid|cannot)[^\n]*/gi) || []).filter(s => s.length < 300).slice(0, 8);
  if (shot) await shot(rate ? 'pc-after-quote' : 'pc-after-save');
  r.after = await pcInfo(pc);
  // a quoted job stays locked for the portal: release it the same way the approval flow does
  if (rate) {
    const rel = pc.locator('div[aria-label="Release Lock"], [aria-label="Release Lock"], .gw-label:text-is("Release Lock")').first();
    if (await rel.isVisible().catch(() => false)) { await rel.click().catch(() => {}); await pc.waitForTimeout(2500); const ok = pc.locator('div[role="button"]:has-text("OK"), button:has-text("OK")').first(); if (await ok.isVisible().catch(() => false)) await ok.click().catch(() => {}); r.lockReleased = true; }
  }
  return r;
}

// WriteBiz: Client Summary -> quotes grid row for the submission -> "Open the Quote"
// (WBX page URLs carry no account key: the first time, find the account from the dashboard Quote # search; remember ck)
async function wbOpen(page, t, key, origin, st, sub, name) {
  if (st.csUrl) await page.goto(st.csUrl).catch(() => {});
  else {
    await page.goto(st.dashUrl || (origin + '/crystal.aspx?p=CLdashboard.aspx&bs=c')).catch(() => {});
    await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(5000); await t.dismiss();
    await page.locator('#txtQuoteNumber').fill(sub).catch(() => {}); await page.locator('#btn_Search').click().catch(() => {});
    await page.locator('#tblClients tbody tr a').first().waitFor({ state: 'visible', timeout: 45000 }).catch(() => {}); await page.waitForTimeout(1500); // QA search is slower
    const acct = page.locator('#tblClients tbody tr').first();
    await t.snap(key, name + '-dashboard');
    const link = acct.locator('a').filter({ hasNotText: /Add Quote/i }).first();
    await (await link.isVisible().catch(() => false) ? link : acct.locator('td').first()).click().catch(() => {});
    // QA: the name link can open a preview card instead of Client Summary - try the row's other links / a double-click
    const cands = [acct.locator('td').nth(4).locator('a, i, svg, img, span').first(), acct.locator('td').first(), acct.locator('td').nth(1)];
    for (const c of cands) {
      await page.waitForURL(/ClientSummary/i, { timeout: 8000 }).catch(() => {});
      if (/ClientSummary/i.test(page.url())) break;
      if (await c.isVisible().catch(() => false)) await c.dblclick().catch(() => {});
    }
  }
  await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(4000); await t.dismiss();
  if (!st.csUrl && /ClientSummary/i.test(page.url())) { st.csUrl = page.url(); st.ck = (page.url().match(/[?&]ck=(\d+)/) || [])[1] || null; }
  const row = page.locator('#tblQuotes tbody tr').filter({ hasText: sub }).first();
  await row.waitFor({ state: 'visible', timeout: 45000 }).catch(() => {});
  const r = { rowStatus: (await row.innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200) };
  const open = row.locator('[title="Open the Quote"]').first();
  if (!(await open.isVisible().catch(() => false))) { r.error = 'Open the Quote not found for ' + sub; await t.snap(key, name + '-summary'); return r; }
  await open.click().catch(() => {}); await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(6000); await t.dismiss();
  const s = await t.snap(key, name);
  r.url = (page.url().split('p=')[1] || '').split('&')[0];
  r.wbxHeader = /WriteBiz\s*Express/i.test(s.text || '');
  r.wbx = /BOPLite/i.test(r.url) || r.wbxHeader;
  r.tabs = await page.locator('#ClientNavigation a[title], .nav-tabs a, [role=tab]').filter({ visible: true }).evaluateAll(a => a.map(x => (x.title || x.innerText || '').trim()).filter(Boolean)).catch(() => []);
  r.fields = Object.fromEntries((s.fields || []).filter(f => f.value && typeof f.value === 'string' && f.value !== 'Select:').map(f => [f.id || f.name, f.value]));
  return r;
}

async function pcConvert(page, t, ev, key, { log = console.log, policyCenterUrl } = {}) {
  const e = ev[key]; const r = {};
  const origin = new URL(page.url()).origin;
  r.submission = ((await page.evaluate(() => document.body.innerText).catch(() => '')).match(/\b(30\d{8})\b/) || [])[1];
  r.dashUrl = (e['after-qualification'] || {}).url || '';
  if (!r.submission) { r.error = 'submission/account id not found on Risk Details'; log('WBX PCCONVERT RESULT: ' + JSON.stringify(r)); e.pcConvert = r; return r; }
  r.wbBefore = await wbOpen(page, t, key, origin, r, r.submission, 'wb-before');
  let pc;
  try {
    pc = await pcOpen(page.context(), r.submission, policyCenterUrl);
    const shot = async n => { await pc.screenshot({ path: require('path').join(t.dir, n + '.png'), fullPage: true }).catch(() => {}); };
    r.pcStart = await pcInfo(pc); await shot('pc-start');
    r.save = await pcChange(pc, false, shot);
    await pc.close().catch(() => {}); pc = null; await page.bringToFront().catch(() => {});
    r.wbAfterSave = await wbOpen(page, t, key, origin, r, r.submission, 'wb-after-pc-save');
    pc = await pcOpen(page.context(), r.submission, policyCenterUrl);
    r.quote = await pcChange(pc, true, shot);
    await pc.close().catch(() => {}); pc = null; await page.bringToFront().catch(() => {});
    r.wbAfterQuote = await wbOpen(page, t, key, origin, r, r.submission, 'wb-after-pc-quote');
    // data kept: every WBX Policy Details value still present somewhere on the converted submission's first page
    const before = r.wbBefore.fields || {}, after = r.wbAfterQuote.fields || {};
    const vals = new Set(Object.values(after));
    r.lostValues = Object.entries(before).filter(([k, v]) => !vals.has(v) && !/^(txt|ddl)?(Producer|Agency)/i.test(k)).map(([k, v]) => k + '=' + v).slice(0, 15);
  } catch (err) { r.error = err.message.split('\n')[0]; }
  if (pc) await pc.close().catch(() => {});
  await page.bringToFront().catch(() => {});
  log('WBX PCCONVERT RESULT: ' + JSON.stringify(r, (k, v) => k === 'fields' ? undefined : v));
  e.pcConvert = r; return r;
}


// Read-only PolicyCenter snapshot of a submission (no edits, no lock): Policy Information, Businessowners, Locations,
// Buildings and Classifications text + Portal Workflow Type - used to check WB -> PC sync, the WBX flag and field mapping.
async function pcSnapshot(context, sub, url, shotDir) {
  const r = { submission: sub, screens: {} }; let pc;
  try {
    pc = await pcOpen(context, sub, url); await pc.waitForTimeout(2000);
    for (const name of ['Policy Information', 'Businessowners', 'Locations', 'Buildings and Classifications']) {
      await pcNav(pc, name); r.screens[name] = (await pcText(pc)).slice(0, 20000);
      if (shotDir) await pc.screenshot({ path: require('path').join(shotDir, 'pc-' + name.replace(/\W+/g, '-').toLowerCase() + '.png'), fullPage: true }).catch(() => {});
    }
    const pi = r.screens['Policy Information'] || '';
    r.status = ((pi.match(/Submission \(([\w -]+)\)/) || [])[1] || '').trim();
    r.workflow = ((pi.match(/Portal Workflow Type[ \t]*\n?[ \t]*([^\n]*)/) || [])[1] || '').trim();
  } catch (e) { r.error = e.message.split('\n')[0]; }
  if (pc) await pc.close().catch(() => {});
  return r;
}

module.exports = { pcConvert, pcOpen, pcInfo, pcChange, pcSnapshot };
