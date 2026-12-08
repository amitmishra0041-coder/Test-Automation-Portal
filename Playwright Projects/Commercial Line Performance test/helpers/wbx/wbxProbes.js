// WB Express interactive probes: each one performs the case's action on the live screen, records what happened into
// ev[key].probes.<name> and snapshots it as evidence. Probes never throw - a failure is recorded as { error }.
const { setNumber } = require('./wbxRiskDetails');

const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
async function safe(ev, key, name, fn) {
  ev[key].probes = ev[key].probes || {};
  try { ev[key].probes[name] = await fn(); } catch (e) { ev[key].probes[name] = { error: e.message.split('\n')[0] }; }
  return ev[key].probes[name];
}
const pageMessages = page => page.evaluate(() => [...document.querySelectorAll('.field-validation-error, .text-danger, .invalid-feedback, .error, .alert, .modal.show .modal-body, .help-block')]
  .filter(e => e.offsetParent !== null).map(e => e.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean)).catch(() => []);

// TC18: "BOP Coverage Level Information" opens the BOP flyer in a new tab
async function flyerLink(page, t, ev, key) {
  return safe(ev, key, 'flyer', async () => {
    const link = page.getByRole('link', { name: /BOP Coverage Level Information/i }).first();
    if (!(await link.isVisible().catch(() => false))) return { shown: false };
    const [pop] = await Promise.all([page.context().waitForEvent('page', { timeout: 20000 }).catch(() => null), link.click().catch(() => {})]);
    if (!pop) return { shown: true, newTab: false, url: page.url() };
    await pop.waitForLoadState('load', { timeout: 30000 }).catch(() => {});
    await pop.waitForTimeout(2500);
    const file = require('path').join(t.dir, 'flyer-tab.png');
    await pop.screenshot({ path: file }).catch(() => {});
    const r = { shown: true, newTab: true, url: pop.url(), title: await pop.title().catch(() => ''), contentType: null, file };
    const resp = await page.request.get(pop.url()).catch(() => null);
    if (resp) r.contentType = resp.headers()['content-type'];
    await pop.close().catch(() => {});
    return r;
  });
}

// TC25: Additional Coverages filter tabs -> Type column of the visible rows per tab
async function filterTabs(page, t, ev, key) {
  return safe(ev, key, 'filterTabs', async () => {
    const out = {};
    for (const tab of ['Additional Coverages', 'Conditions', 'Exclusions', 'Additional Insured Coverages', 'All']) {
      const el = page.locator('a, button, li').filter({ hasText: new RegExp('^\\s*' + tab + '\\s*$') }).filter({ visible: true }).first();
      if (!(await el.isVisible().catch(() => false))) { out[tab] = { shown: false }; continue; }
      await el.click().catch(() => {}); await page.waitForTimeout(1200);
      const rows = await page.evaluate(() => {
        const tb = [...document.querySelectorAll('table')].find(x => /Coverage Name/.test(x.innerText) && x.offsetParent !== null);
        return tb ? [...tb.querySelectorAll('tbody tr')].filter(r => r.offsetParent !== null).map(r => [...r.cells].map(c => c.innerText.trim())) : [];
      });
      out[tab] = { shown: true, types: [...new Set(rows.map(r => r[0]).filter(Boolean))], names: rows.map(r => r[2]).filter(Boolean) };
    }
    await t.snap(key, 'filter-tabs');
    return out;
  });
}

// TC45/46: BPP limit below $1,000 -> validation message and no navigation
async function bppMinimum(page, t, ev, key, name = 'bppMinimum') {
  return safe(ev, key, name, async () => {
    const id = 'txt_BP7BusnPrsnlPropLimit_integerWithCommas';
    const f = page.locator('#' + id);
    if (!(await f.isVisible().catch(() => false))) return { shown: false };
    const before = await f.inputValue().catch(() => '');
    // a WriteBiz dialog (e.g. the Service Line warning) can still cover the field - close it, then click with a short timeout
    await t.dismiss(); await f.scrollIntoViewIfNeeded().catch(() => {});
    const clicked = await f.click({ clickCount: 3, timeout: 10000 }).then(() => true).catch(() => f.click({ clickCount: 3, force: true, timeout: 5000 }).then(() => true).catch(() => false));
    if (!clicked) { await f.fill('500').catch(() => {}); } else {
    await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace');
    for (const ch of '500') { await page.keyboard.press(ch); await page.waitForTimeout(40); } }
    await page.keyboard.press('Tab'); await page.waitForTimeout(1500);
    const onBlur = await pageMessages(page);
    const urlBefore = page.url();
    await t.clickBtn('Rate Quote');
    await page.waitForTimeout(8000);
    const msgs = (await pageMessages(page)).concat(t.attention.slice(-2));
    const stayed = page.url() === urlBefore || /CLBOPLiteLocation/i.test(page.url());
    await t.snap(key, name);
    await t.dismiss();
    const all = norm(onBlur.concat(msgs).join(' | '));
    const r = { shown: true, defaulted: before, entered: '500', message: (all.match(/[^|]*minimum Business Personal Property[^|]*/i) || [''])[0].trim(), allMessages: all.slice(0, 600), stayed, leftTo: stayed ? null : page.url() };
    // restore a valid limit for the rest of the flow
    if (stayed) { await t.dismiss(); await f.click({ clickCount: 3, force: true, timeout: 10000 }).catch(() => {}); await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace'); await setNumber(page, id, '25000'); }
    return r;
  });
}

// TC56: spinner text while quoting (call right before clicking Rate Quote; await the returned promise afterwards)
function watchSpinner(page) {
  return page.waitForFunction(() => {
    const txt = document.body.innerText;
    if (/Validating and Quoting Submission/i.test(txt)) {
      const bar = [...document.querySelectorAll('.progress, .progress-bar, [role=progressbar]')].some(e => e.offsetParent !== null);
      const pct = /\b\d{1,3}\s*%/.test([...document.querySelectorAll('.modal.show, .blockUI, .loading, .spinner')].map(e => e.innerText).join(' '));
      return { seen: true, progressBar: bar, percent: pct };
    }
    return false;
  }, null, { timeout: 90000, polling: 200 }).then(h => h.jsonValue()).catch(() => ({ seen: false }));
}

// TC57/59/60/61/62: review page state
async function reviewState(page, t, ev, key) {
  return safe(ev, key, 'review', async () => {
    const nav = await page.evaluate(() => {
      const a = [...document.querySelectorAll('a, li')].find(x => x.innerText && x.innerText.trim() === 'Rate' && x.offsetParent !== null);
      if (!a) return null;
      const li = a.closest('li') || a; const s = getComputedStyle(a);
      return { cls: (li.className + ' ' + a.className).trim(), href: a.getAttribute && a.getAttribute('href'), disabledAttr: a.hasAttribute && (a.hasAttribute('disabled') || a.getAttribute('aria-disabled') === 'true'), pointer: s.pointerEvents, color: s.color, opacity: s.opacity };
    });
    const text = await page.locator('body').innerText();
    const slider = await page.locator('input[type=range], .slider, [class*=slider], [id*=Slider], [id*=slider]').filter({ visible: true }).count();
    const r = { rateNav: nav, readOnly: /read[- ]only/i.test(text), creditSlider: slider > 0, nextSteps: /Next Steps/.test(text),
      promptPayerNotEligible: /not eligible for the Prompt Payer Discount due to minimum premium guidelines/i.test(text),
      promptPayerLabel: /Premium if Prompt Payer Discount applies/i.test(text), premium: (text.match(/(?:(?:Term|Annual|Total) Premium|Premium if Prompt Payer Discount does not apply)\s*\n?\s*(\$[\d,.]+)/) || [])[1] || null };
    if (r.promptPayerLabel) {
      const lbl = page.getByText(/Premium if Prompt Payer Discount applies/i).first();
      await lbl.hover().catch(() => {}); await page.waitForTimeout(800);
      r.promptPayerTooltip = norm(await page.locator('.tooltip, [role=tooltip], .popover').filter({ visible: true }).first().innerText().catch(() => '')) || await lbl.getAttribute('title').catch(() => null);
      if (!r.promptPayerTooltip) { // the tooltip hangs off the info icon beside the label
        // the ? icon sits inside (or right after) the innermost element holding the label text
        const inner = page.getByText(/Premium if Prompt Payer Discount applies/i).last();
        r.promptPayerHtml = await inner.evaluate(e => (e.parentElement || e).outerHTML.slice(0, 900)).catch(() => null); // evidence for the tooltip markup
        console.log('WBX PROMPT PAYER HTML: ' + String(r.promptPayerHtml || '').replace(/\s+/g, ' '));
        let icon = inner.locator("xpath=(.//i | .//*[contains(@class,'question') or contains(@class,'info') or @data-toggle or @title] | following::i)[1]").first();
        await icon.hover().catch(() => {}); await page.waitForTimeout(900);
        r.promptPayerTooltip = norm(await page.locator('.tooltip, [role=tooltip], .popover').filter({ visible: true }).first().innerText().catch(() => '')) || await icon.evaluate(e => e.getAttribute('data-original-title') || e.getAttribute('title') || e.getAttribute('data-content')).catch(() => null);
      }
      r.secondPremium = (text.match(/Premium if Prompt Payer Discount applies\s*\n?\s*(\$[\d,.]+)/) || [])[1] || null;
    }
    if (r.creditSlider) {
      const s = page.locator('input[type=range]').filter({ visible: true }).first();
      if (!(await s.count())) { // custom slider: drag its handle right (Applied Credits starts at 0)
        const h = page.locator('.slider-handle, .ui-slider-handle, .noUi-handle, [role=slider]').filter({ visible: true }).first();
        const b = await h.boundingBox().catch(() => null);
        if (b) {
          await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2 + 150, b.y + b.height / 2, { steps: 10 }); await page.mouse.up();
          await page.waitForTimeout(8000); await t.dismiss();
          r.premiumAfterSlide = ((await page.locator('body').innerText()).match(/(?:(?:Term|Annual|Total) Premium|Premium if Prompt Payer Discount does not apply)\s*\n?\s*(\$[\d,.]+)/) || [])[1] || null; r.sliderKind = 'handle';
        }
      }
      if (await s.count()) {
        await s.focus().catch(() => {}); for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(8000); await t.dismiss();
        r.premiumAfterSlide = ((await page.locator('body').innerText()).match(/(?:(?:Term|Annual|Total) Premium|Premium if Prompt Payer Discount does not apply)\s*\n?\s*(\$[\d,.]+)/) || [])[1] || null;
      }
    }
    await t.snap(key, 'review-state');
    return r;
  });
}

// TC67/68/69: documents grid actions (call on the Documents tab)
async function documentsActions(page, t, ev, key) {
  return safe(ev, key, 'documents', async () => {
    const grid = page.locator('#tbl_documents');
    const r = { regenerate: await page.getByText(/Regenerate/i).filter({ visible: true }).count() > 0 };
    const btnState = async () => ({ email: await page.getByRole('button', { name: 'Email Selected' }).isEnabled().catch(() => null), download: await page.getByRole('button', { name: 'Download Selected' }).isEnabled().catch(() => null) });
    r.before = await btnState();
    // the row checkbox is styled (input hidden behind a label/span) - tick it through the first cell
    const cb = grid.locator('tbody tr input[type=checkbox]').first();
    const cell = grid.locator('tbody tr').first().locator('td').first();
    if (await cb.count()) { await cb.check({ force: true }).catch(() => cell.click().catch(() => {})); r.checkbox = 'input'; }
    else if (await cell.isVisible().catch(() => false)) { await cell.locator('label, span, i, div').first().click().catch(() => cell.click().catch(() => {})); r.checkbox = 'cell'; }
    if (r.checkbox) { await page.waitForTimeout(800); r.after = await btnState(); await t.snap(key, 'documents-selected'); if (r.checkbox === 'input') await cb.uncheck({ force: true }).catch(() => {}); else await cell.click().catch(() => {}); }
    // view icon -> new tab
    const rows = await grid.locator('tbody tr').count().catch(() => 0);
    r.views = [];
    for (let i = 0; i < rows; i++) {
      const row = grid.locator('tbody tr').nth(i);
      const name = norm(await row.locator('td').nth(1).innerText().catch(() => ''));
      const view = row.locator('td').last().locator('a, button, i, span').filter({ visible: true }).first();
      if (!(await view.isVisible().catch(() => false))) { r.views.push({ name, viewIcon: false }); continue; }
      const [pop] = await Promise.all([page.context().waitForEvent('page', { timeout: 25000 }).catch(() => null), view.click().catch(() => {})]);
      if (pop) { await pop.waitForLoadState('load', { timeout: 30000 }).catch(() => {}); r.views.push({ name, viewIcon: true, newTab: true, url: pop.url().slice(0, 200) }); await pop.close().catch(() => {}); }
      else r.views.push({ name, viewIcon: true, newTab: false });
      await t.dismiss();
    }
    return r;
  });
}

// TC12: Policy Details date validations (call on CLBOPLitePolicyDetails before pressing Next)
async function policyTerm(page, t, ev, key) {
  return safe(ev, key, 'policyTerm', async () => {
    const ids = await page.evaluate(() => [...document.querySelectorAll('input')].filter(i => i.offsetParent !== null && /Effective|Expiration/i.test(i.id + ' ' + i.name)).map(i => ({ id: i.id, value: i.value })));
    const eff = ids.find(x => /Effective/i.test(x.id)), exp = ids.find(x => /Expiration/i.test(x.id));
    if (!eff) return { shown: false, ids };
    const fmt = d => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
    const setDate = async (id, v) => { const f = page.locator('#' + id); await f.click({ clickCount: 3 }).catch(() => {}); await f.fill(v).catch(() => {}); await f.press('Tab').catch(() => {}); await page.waitForTimeout(2000); await t.dismiss(); };
    const r = { originalEffective: eff.value, originalExpiration: exp && exp.value };
    const start = new Date(); const plus = n => { const d = new Date(start); d.setDate(d.getDate() + n); return d; };
    // 1) effective date changed -> expiration auto = +1 year
    await setDate(eff.id, fmt(plus(10)));
    r.expirationAfterEffChange = exp ? await page.locator('#' + exp.id).inputValue().catch(() => '') : null;
    const want = plus(10); want.setFullYear(want.getFullYear() + 1); r.expectedExpiration = fmt(want);
    // 2) more than 90 days in advance
    await setDate(eff.id, fmt(plus(120))); r.msgOver90 = norm((await pageMessages(page)).join(' | ')).slice(0, 400);
    await t.snap(key, 'policy-term-over-90');
    // 3) term under 30 days / over 2 years
    await setDate(eff.id, fmt(plus(5)));
    if (exp) {
      const short = plus(20); await setDate(exp.id, fmt(short)); r.msgUnder30 = norm((await pageMessages(page)).join(' | ')).slice(0, 400);
      await t.snap(key, 'policy-term-under-30');
      const long = plus(5); long.setFullYear(long.getFullYear() + 3); await setDate(exp.id, fmt(long)); r.msgOver2y = norm((await pageMessages(page)).join(' | ')).slice(0, 400);
      await t.snap(key, 'policy-term-over-2y');
    }
    // restore
    await setDate(eff.id, eff.value); if (exp) await setDate(exp.id, exp.value);
    return r;
  });
}

// TC30/31: editing the address shows Verify Address; a no-hit address shows the validation message and blocks
async function addressVerify(page, t, ev, key) {
  return safe(ev, key, 'address', async () => {
    const street = page.locator('#txtAddressStreet1');
    if (!(await street.isVisible().catch(() => false))) return { shown: false };
    const orig = await street.inputValue();
    const verifyBtn = page.locator('#btnVerifyAddress, button:has-text("Verify Address")').filter({ visible: true }).first();
    const r = { verifyBefore: await verifyBtn.isVisible().catch(() => false) };
    await street.fill('99999 Zzqx Nowhere Rd'); await street.press('Tab'); await page.waitForTimeout(1500);
    r.verifyAfterEdit = await verifyBtn.isVisible().catch(() => false);
    await t.snap(key, 'address-edited');
    // try leaving without verifying
    const u = page.url(); await t.clickBtn('Rate Quote'); await page.waitForTimeout(4000);
    r.blockedWithoutVerify = page.url() === u; r.msgWithoutVerify = norm((await pageMessages(page)).concat(t.attention.slice(-1)).join(' | ')).slice(0, 400);
    await t.dismiss();
    if (await verifyBtn.isVisible().catch(() => false)) { await verifyBtn.click().catch(() => {}); await page.waitForTimeout(5000); }
    const txt = norm(await page.locator('body').innerText());
    r.noHitMessage = /supplied address could not be properly validated/i.test(txt);
    r.messages = norm((await pageMessages(page)).join(' | ')).slice(0, 500);
    await t.snap(key, 'address-no-hit');
    await t.dismiss();
    const u2 = page.url(); await t.clickBtn('Rate Quote'); await page.waitForTimeout(4000);
    r.blockedAfterNoHit = page.url() === u2 || /CLBOPLiteLocation/i.test(page.url());
    await t.dismiss();
    await street.fill(orig).catch(() => {});
    return r;
  });
}

// TC48-52: Mortgagee section (needs building coverage)
async function mortgagee(page, t, ev, key) {
  return safe(ev, key, 'mortgagee', async () => {
    // QA: a WriteBiz 'An error has occurred' Attention box can sit over Risk Details and swallow every click - close it first
    const errBox = page.locator('.modal.show').filter({ visible: true }).filter({ hasText: /An error has occurred|unexpected error/i }).first();
    if (await errBox.isVisible().catch(() => false)) { (ev[key].writeBizErrors = ev[key].writeBizErrors || []).push('Risk Details: ' + (await errBox.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160)); await errBox.getByRole('button', { name: /Close|OK/i }).first().click().catch(() => {}); await page.waitForTimeout(1500); }
    await t.dismiss();
    // the Mortgagee section appears once Building coverage is added (same icon the standard BOP flow uses)
    const addBldg = page.locator('[title="Add Coverage"][coverageid="BP7StructureBuilding"]');
    let buildingAdded = false;
    if (await addBldg.isVisible().catch(() => false)) { await addBldg.click().catch(() => {}); await page.waitForTimeout(4000); await t.dismiss(); buildingAdded = true; }
    // Adding Building opens an "Edit Building" modal: Valuation + Percentage Owner Occupied are required, then Save.
    const bmodal = page.locator('.modal.show').filter({ hasText: /Edit Building/ }).first();
    let buildingSaved = null;
    if (await bmodal.isVisible({ timeout: 5000 }).catch(() => false)) {
      const mlim = bmodal.locator('input[type=text], input:not([type])').filter({ visible: true });
      const n = await mlim.count();
      for (let i = 0; i < n; i++) { const el = mlim.nth(i); const lbl = await el.evaluate(e => (e.closest('.row, .form-group, div') || e.parentElement).innerText).catch(() => ''); if (/^\s*Limit/i.test(lbl) && !(await el.inputValue().catch(() => '')).replace(/\D/g, '')) { await el.click({ clickCount: 3 }).catch(() => {}); await page.keyboard.type('250000', { delay: 40 }); await page.keyboard.press('Tab'); } }
      await bmodal.evaluate(m => { for (const s of m.querySelectorAll('select')) { if (s.value) continue; const o = [...s.options].find(o => o.value && o.value.trim() && !/select|nothing/i.test(o.text)); if (o) { s.value = o.value; try { if (window.jQuery) { window.jQuery(s).val(o.value).trigger('change'); if (window.jQuery(s).selectpicker) window.jQuery(s).selectpicker('refresh'); } } catch (e) {} s.dispatchEvent(new Event('change', { bubbles: true })); try { jQuery(s).selectpicker('refresh'); } catch (_) {} } } }).catch(() => {});
      await page.waitForTimeout(800);
      await t.snap(key, 'edit-building-filled');
      await bmodal.getByRole('button', { name: /Save/ }).click().catch(() => {});
      await page.waitForTimeout(5000); await t.dismiss();
      buildingSaved = !(await bmodal.isVisible().catch(() => false));
    }
    const lim = page.locator('input[id*="BldgLimit"], input[id*="BuildingLimit"], input[id*="BP7BuildingLimit"]').filter({ visible: true }).first();
    if (!buildingSaved && await lim.isVisible().catch(() => false)) { await lim.click({ clickCount: 3 }).catch(() => {}); await page.keyboard.type('250000', { delay: 40 }); await page.keyboard.press('Tab'); await page.waitForTimeout(2500); }
    const txt = await page.locator('body').innerText();
    const r = { buildingAdded, buildingSaved, section: /Mortgagee (Summary|Name)|^Mortgagees?\s*$/im.test(txt), addNew: await page.locator('#btnMortgagee').filter({ visible: true }).count() > 0, addExisting: await page.getByRole('button', { name: /Add Existing/ }).filter({ visible: true }).count() > 0 };
    r.columns = await page.evaluate(() => { const tb = [...document.querySelectorAll('table')].find(x => /Mortgagee/i.test(x.innerText) || /Mortgagee/i.test(x.id)); return tb ? [...tb.querySelectorAll('th')].map(th => th.innerText.trim()) : null; });
    await t.snap(key, 'mortgagee-section');
    if (!r.addNew) return r;
    await page.locator('#btnMortgagee').filter({ visible: true }).first().click();
    await page.waitForTimeout(2500);
    const modal = page.locator('.modal.show').filter({ visible: true }).filter({ hasText: /Mortgagee/ }).last();
    const mtext = norm(await modal.innerText().catch(() => ''));
    r.popup = { shown: !!mtext, hasLocation: /\bLocation\b/.test(mtext), hasBuilding: /\bBuilding\b/.test(mtext), text: mtext.slice(0, 500) };
    await t.snap(key, 'mortgagee-add-new');
    // fill the visible required inputs with test values
    const inputs = modal.locator('input[type=text]:visible, input:not([type]):visible');
    const n = await inputs.count();
    for (let i = 0; i < n; i++) {
      const el = inputs.nth(i); const id = (await el.getAttribute('id')) || '';
      if (await el.inputValue().catch(() => '')) continue;
      const v = /zip/i.test(id) ? '17055' : /city/i.test(id) ? 'Mechanicsburg' : /loan/i.test(id) ? 'LN12345' : /street|address/i.test(id) ? '845 Main St' : /phone/i.test(id) ? '7175551234' : 'WBX Test Bank';
      await el.fill(v).catch(() => {});
    }
    const sels = await modal.locator('select').evaluateAll(ss => ss.filter(s => !s.value).map(s => s.id)).catch(() => []);
    for (const id of sels) await page.evaluate(id => { const s = document.getElementById(id); const o = [...s.options].find(o => o.value); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); } }, id).catch(() => {});
    await modal.getByRole('button', { name: /Save|OK|Add/ }).first().click().catch(() => {});
    await page.waitForTimeout(4000);
    const verify = page.locator('#ValidateAddress_SuggestedAddress_dialog_btn_1'); if (await verify.isVisible().catch(() => false)) { await verify.click(); await page.waitForTimeout(2500); }
    await t.dismiss();
    r.afterAdd = await page.evaluate(() => { const tb = [...document.querySelectorAll('table')].find(x => /Mortgagee/i.test(x.innerText) || /Mortgagee/i.test(x.id)); return tb ? [...tb.querySelectorAll('tbody tr')].map(tr => tr.innerText.replace(/\s+/g, ' ').trim()) : null; });
    r.popupStillOpen = await page.locator('.modal.show').filter({ visible: true }).count() > 0;
    if (r.popupStillOpen) { r.popupMessages = norm((await pageMessages(page)).join(' | ')).slice(0, 400); await modal.getByRole('button', { name: /Cancel|Close/ }).first().click().catch(() => {}); await t.dismiss(); }
    await t.snap(key, 'mortgagee-added');
    const row = page.locator('table tbody tr').filter({ hasText: 'WBX Test Bank' }).first();
    if (await row.isVisible().catch(() => false)) {
      r.rowIcons = await row.evaluate(tr => [...tr.querySelectorAll('a, button, i')].map(e => (e.title || e.getAttribute('aria-label') || e.className || e.innerText || '').toString().slice(0, 40)));
      const edit = row.locator('a, button, i').filter({ hasText: /Edit/i }).or(row.locator('[title*=Edit i], .fa-edit, .fa-pencil, .glyphicon-pencil')).first();
      if (await edit.isVisible().catch(() => false)) {
        await edit.click().catch(() => {}); await page.waitForTimeout(2500);
        const em = norm(await page.locator('.modal.show').last().innerText().catch(() => ''));
        r.editPopup = { hasLocation: /\bLocation\b/.test(em), hasBuilding: /\bBuilding\b/.test(em) };
        await t.snap(key, 'mortgagee-edit');
        await page.locator('.modal.show').last().getByRole('button', { name: /Cancel|Close/ }).first().click().catch(() => {}); await page.waitForTimeout(1500);
      }
      const del = row.locator('[title*=Delete i], [title*=Remove i], .fa-trash, .fa-times, .glyphicon-trash').first();
      if (await del.isVisible().catch(() => false)) {
        await del.click().catch(() => {}); await page.waitForTimeout(1500);
        await page.locator('.modal.show').last().getByRole('button', { name: /Yes|OK|Delete|Confirm/ }).first().click().catch(() => {});
        await page.waitForTimeout(3000);
        r.deleted = !(await page.locator('table tbody tr').filter({ hasText: 'WBX Test Bank' }).first().isVisible().catch(() => false));
      }
    }
    // Add Existing
    const ex = page.getByRole('button', { name: /Add Existing/ }).filter({ visible: true }).first();
    if (await ex.isVisible().catch(() => false)) {
      await ex.click().catch(() => {}); await page.waitForTimeout(2500);
      const xm = norm(await page.locator('.modal.show').last().innerText().catch(() => ''));
      const err = /unexpected error|An error has occurred/i.test(xm);
      r.addExistingPopup = { shown: !!xm && !err, error: err ? xm.slice(0, 200) : null, hasLocation: /\bLocation\b/.test(xm), hasBuilding: /\bBuilding\b/.test(xm), text: xm.slice(0, 300) };
      await t.snap(key, 'mortgagee-add-existing');
      // a real picker: select the first existing contact (radio / checkbox / row) and confirm, then look for it in the grid
      if (!err && xm) {
        const m = page.locator('.modal.show').last();
        const pickName = (await m.locator('tbody tr').first().innerText().catch(() => '')).split(/\t|\n/)[0].trim();
        const pick = m.locator('input[type=radio], input[type=checkbox]').first();
        if (await pick.isVisible().catch(() => false)) await pick.check({ force: true }).catch(() => {}); else await m.locator('tbody tr').first().click().catch(() => {});
        const ok = m.getByRole('button', { name: /^(Add|Select|Save|OK)$/i }).first();
        if (await ok.isVisible().catch(() => false)) { await ok.click().catch(() => {}); await page.waitForTimeout(3000); }
        r.addExistingPicked = pickName || null;
        r.addExistingAdded = !!pickName && await page.locator('#tblMortgageeOptions tbody tr').filter({ hasText: pickName }).first().isVisible().catch(() => false);
        await t.snap(key, 'mortgagee-add-existing-picked');
      }
      await page.locator('.modal.show').last().getByRole('button', { name: /Cancel|Close/ }).first().click().catch(() => {});
      await page.waitForTimeout(1500);
    }
    return r;
  });
}


// TC19/36/42/44/47 coverage cards: collapse/expand a selected card, add an unselected coverage (+), then remove it again.
async function coverageCards(page, t, ev, key) {
  return safe(ev, key, 'cards', async () => {
    const r = {};
    // collapse / expand: the first selected card (has a visible body) - click its header twice
    // the Business Personal Property card is expanded by default in every group; its body holds the BPP limit input
    const hdr = page.getByText(/^\s*Business Personal Property\s*$/).filter({ visible: true }).first();
    const name = (await hdr.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const bodyVisible = () => page.locator('#txt_BP7BusnPrsnlPropLimit_integerWithCommas').isVisible().catch(() => null);
    const v0 = await bodyVisible(); let target = hdr; await target.click().catch(() => {}); await page.waitForTimeout(1200);
    let v1 = await bodyVisible(); await t.snap(key, 'card-collapse-click');
    // the label span may not carry the toggle - fall back to its header row
    if (v1 === v0) { target = hdr.locator("xpath=.."); await target.click().catch(() => {}); await page.waitForTimeout(1200); v1 = await bodyVisible(); }
    await target.click().catch(() => {}); await page.waitForTimeout(1200);
    const v2 = await bodyVisible();
    r.collapse = { card: name.slice(0, 60), before: v0, afterClick: v1, afterSecond: v2, works: v0 !== null && v0 !== v1 && v2 === v0 };
    // the required BPP card never collapses - try the other cards' own collapse toggles (Bootstrap data-toggle / chevron headers)
    if (!r.collapse.works) {
      const toggles = page.locator('[data-toggle="collapse"], [data-bs-toggle="collapse"], .card-header:has(.fa-chevron-down), .card-header:has(.fa-chevron-up), .card-header:has(.fa-angle-down)').filter({ visible: true });
      const n = Math.min(await toggles.count().catch(() => 0), 6);
      for (let i = 0; i < n && !r.collapse.works; i++) {
        const tg = toggles.nth(i);
        const sel = await tg.evaluate(e => { const s = e.getAttribute('data-target') || e.getAttribute('data-bs-target') || e.getAttribute('href') || ''; if (/^#[\w-]+$/.test(s)) return s; const card = e.closest('.card'); const b = card && card.querySelector('.collapse, .card-body'); if (b) { if (!b.id) b.id = 'wbxCardBody' + Math.random().toString(36).slice(2, 8); return '#' + b.id; } return null; }).catch(() => null);
        if (!sel) continue;
        const vis = () => page.locator(sel).first().isVisible().catch(() => null);
        const label = (await tg.innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 60);
        const a0 = await vis(); await tg.click().catch(() => {}); await page.waitForTimeout(1200);
        const a1 = await vis(); if (a0 !== a1) await t.snap(key, 'card-collapse-click');
        await tg.click().catch(() => {}); await page.waitForTimeout(1200); const a2 = await vis();
        if (a0 !== null && a0 !== a1 && a2 === a0) r.collapse = { card: label, before: a0, afterClick: a1, afterSecond: a2, works: true };
      }
    }
    // add: first "+" Add Coverage icon that is not Building (Building opens the Edit Building popup)
    const add = page.locator('[title="Add Coverage"]:not([coverageid="BP7StructureBuilding"])').filter({ visible: true }).first();
    if (await add.isVisible().catch(() => false)) {
      const cov = await add.getAttribute('coverageid').catch(() => null);
      const label = await add.evaluate(e => ((e.closest('.card, .panel') || e.parentElement).querySelector('.card-header, .panel-heading, span, a') || {}).innerText || '').catch(() => '');
      await add.click().catch(() => {}); await page.waitForTimeout(4000);
      // the coverage-term dialog is the one holding the Save / Remove Coverage buttons (a bare .modal.show matched an empty shell)
      const modal = page.locator('.modal, [role=dialog]').filter({ has: page.getByRole('button', { name: /Remove Coverage/i }) }).filter({ visible: true }).last();
      await page.getByText(/Loading coverage terms/i).waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(1000);
      const inModal = await modal.isVisible().catch(() => false);
      // schedule-item / term popup: fill empty selects + numbers, then Save
      if (inModal) {
        await modal.evaluate(m => { for (const s of m.querySelectorAll('select')) { if (s.value) continue; const o = [...s.options].find(o => o.value && o.value.trim() && !/select|nothing/i.test(o.text)); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); try { jQuery(s).selectpicker('refresh'); } catch (_) {} } } }).catch(() => {});
        // masked number boxes (Number of Employees) ignore fill(): tag every empty visible input, then click + type like a user
        // choosing a limit makes WriteBiz reload the terms ("Updating terms..." spinner) - wait it out before typing
        await page.waitForTimeout(800); await page.getByText(/Updating terms|Loading coverage terms/i).waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {}); await page.waitForTimeout(800);
        const empties = await modal.evaluate(m => { let n = 0; for (const e of m.querySelectorAll('input')) { if (e.value || e.disabled || e.readOnly || /hidden|checkbox|radio|button|submit/i.test(e.type) || !e.offsetParent) continue; e.setAttribute('data-wbx-empty', String(n++)); } return n; }).catch(() => 0);
        for (let k = 0; k < empties; k++) { const inp = modal.locator(`[data-wbx-empty="${k}"]`); await inp.click().catch(() => {}); await inp.fill('').catch(() => {}); await inp.pressSequentially('10', { delay: 80 }).catch(() => {}); await inp.press('Tab').catch(() => {}); }
        r.popupFilled = empties;
        console.log('WBX CARD POPUP filled=' + empties + ' inputs: ' + String(await modal.evaluate(m => [...m.querySelectorAll('input')].map(e => e.outerHTML.slice(0, 220) + ' visible=' + !!e.offsetParent + ' value=' + e.value).join(' || ')).catch(e => e.message)).slice(0, 2500));
        await t.snap(key, 'card-add-popup');
        await modal.getByRole('button', { name: /Save|OK|Add/ }).first().click().catch(() => {}); await page.waitForTimeout(4000);
      }
      await t.dismiss();
      const removeBtn = page.locator(`[title="Remove Coverage"]${cov ? `[coverageid="${cov}"]` : ''}, [title="Delete Coverage"]${cov ? `[coverageid="${cov}"]` : ''}`).filter({ visible: true }).first();
      const added = cov ? await page.locator(`[title="Add Coverage"][coverageid="${cov}"]`).filter({ visible: true }).count() === 0 : null;
      r.add = { coverage: cov, label: String(label).replace(/\s+/g, ' ').trim().slice(0, 60), popup: inModal, added, removeShown: await removeBtn.isVisible().catch(() => false) };
      await t.snap(key, 'card-added');
      // remove again (icon, or the popup's "Remove Coverage" button)
      if (r.add.removeShown) await removeBtn.click().catch(() => {});
      else { const edit = page.locator(`[title="Edit Coverage"]${cov ? `[coverageid="${cov}"]` : ''}`).filter({ visible: true }).first(); if (await edit.isVisible().catch(() => false)) await edit.click().catch(() => {}); await page.waitForTimeout(2500); await page.locator('.modal.show').getByRole('button', { name: /Remove Coverage/ }).first().click().catch(() => {}); }
      await page.waitForTimeout(2500);
      const conf = page.locator('.modal.show').getByRole('button', { name: /^(Yes|OK|Confirm|Remove)$/ }).first(); if (await conf.isVisible().catch(() => false)) { await conf.click().catch(() => {}); await page.waitForTimeout(3000); }
      await t.dismiss();
      r.remove = { removed: cov ? await page.locator(`[title="Add Coverage"][coverageid="${cov}"]`).filter({ visible: true }).count() > 0 : null };
      await t.snap(key, 'card-removed');
    } else r.add = { found: false };
    console.log('WBX CARDS RESULT: ' + JSON.stringify(r));
    return r;
  });
}

module.exports = { coverageCards, flyerLink, filterTabs, bppMinimum, watchSpinner, reviewState, documentsActions, policyTerm, addressVerify, mortgagee, pageMessages };
