// WB Express Risk Details (CLBOPLiteLocation.aspx): one page holding location, building, classification and
// certification. Same element ids as the standard BOP screens (bopCoverageHelper.js), so the same techniques apply:
// classification grid lookup (_displayAll -> first row), native-setter for dgic integerWithCommas fields,
// bootstrap-select dropdowns driven through their hidden <select> + selectpicker refresh.

async function setSelectFirst(page, id) {
  return page.evaluate(id => {
    const el = document.getElementById(id);
    if (!el || el.value) return el ? el.value : null;
    const opt = [...el.options].find(o => o.value && o.value.trim() && !/select|nothing/i.test(o.text));
    if (!opt) return null;
    el.value = opt.value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    try { if (window.jQuery && jQuery(el).selectpicker) jQuery(el).selectpicker('refresh'); } catch (_) {}
    return opt.text;
  }, id).catch(() => null);
}

async function setNumber(page, id, value) {
  const el = page.locator('#' + id);
  if (!(await el.isVisible().catch(() => false))) return false;
  const cur = (await el.inputValue().catch(() => '')).replace(/\D/g, '');
  if (cur && cur !== '0') return true;
  await el.click({ clickCount: 3 }).catch(() => {});
  await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace');
  for (const ch of String(value)) { await page.keyboard.press(ch); await page.waitForTimeout(40); }
  await page.keyboard.press('Tab');
  await page.waitForTimeout(400);
  return true;
}

let lastClassOptions = [];
async function fillRiskDetails(page, { log = console.log, bpp = '25000', classIndex = 0 } = {}) {
  const out = {};
  out.territory = await page.locator('#ddlLocationTerritory').inputValue().catch(() => '');
  // the fallback address is a PA one - other states need WBX_ADDRESS set to an address in that state
  const st = String(process.env.TEST_STATE || 'PA').toUpperCase();
  const FALLBACK = { PA: '845 Main St|Mechanicsburg|17055', DE: '1 S Main St|Smyrna|19977', WI: '119 Martin Luther King Jr Blvd|Madison|53703', MI: '201 S Division St|Ann Arbor|48104' };
  if (!out.territory && process.env.WBX_FIX_ADDRESS !== '0' && (process.env.WBX_ADDRESS || FALLBACK[st])) {
    // Observed in TEST: some generated addresses (e.g. 687 Main St, Harrisburg 17101) return no territory, leaving
    // "Territory Code is required." with an uneditable field. Re-key a known-good address and verify it.
    const addr = (process.env.WBX_ADDRESS || FALLBACK[st]).split('|');
    log('WBX OBSERVATION: Territory Code empty for the account address - re-keying ' + addr.join(', '));
    await page.locator('#txtAddressStreet1').fill(addr[0]);
    await page.locator('#txtAddressCity').fill(addr[1]);
    await page.locator('#txtAddressZipcode').fill(addr[2]);
    await page.locator('#txtAddressZipcode').press('Tab');
    await page.waitForTimeout(1500);
    const verify = page.locator('#btnVerifyAddress, button:has-text("Verify Address")').first();
    if (await verify.isVisible().catch(() => false)) {
      await verify.click().catch(() => {});
      await page.waitForTimeout(3000);
      const sug = page.locator('#ValidateAddress_SuggestedAddress_dialog_btn_1');
      if (await sug.isVisible().catch(() => false)) { await sug.click(); await page.waitForTimeout(2500); }
      const cont = page.getByRole('button', { name: 'Continue' });
      if (await cont.isVisible().catch(() => false)) { await cont.click().catch(() => {}); await page.waitForTimeout(2000); }
    }
    out.territory = await page.locator('#ddlLocationTerritory').inputValue().catch(() => '');
    out.addressRekeyed = true;
  }
  out.protection = await setSelectFirst(page, 'ddlProtectionClass');
  if (await page.locator('#txtBuildingDescription').isVisible().catch(() => false) && !(await page.locator('#txtBuildingDescription').inputValue().catch(() => '')))
    await page.locator('#txtBuildingDescription').fill('Main building');
  out.construction = await setSelectFirst(page, 'ddlConstructionType');
  await page.waitForTimeout(500);
  const year = page.locator('#txtYearOfConstruction');
  if (await year.isVisible().catch(() => false) && !(await year.inputValue().catch(() => ''))) { await year.fill('2015'); await year.blur(); }
  out.roof = await setSelectFirst(page, 'ddlRoofType');

  // Classification: grid lookup, first row (same as the standard BOP Class Details tab)
  const desc = page.locator('#txtClassificationDescriptionValueAutoComplete_input');
  // After some WriteBiz warnings (e.g. "Service Line Coverage ... removed") the page reloads with the classification
  // cleared; the grid trigger then sometimes opens nothing, so retry it and fall back to typing into the lookup.
  const rows = page.locator('#txtClassificationDescriptionValueAutoComplete_resultsTable tbody tr');
  // classIndex > 0: switch to the n-th option after the preferred one (used when a class cannot be rated)
  let forced = classIndex > 0;
  for (let attempt = 0; attempt < 4 && (forced || !(await desc.inputValue().catch(() => ''))); attempt++) {
    await page.keyboard.press('Escape').catch(() => {});
    // a filled lookup filters the grid down to the current class - clear it so a switch can see every option
    if (forced) { await desc.fill('').catch(() => {}); await page.waitForTimeout(500); }
    if (attempt < 2) {
      const trig = page.locator('#txtClassificationDescriptionValueAutoComplete_displayAll');
      await trig.scrollIntoViewIfNeeded().catch(() => {});
      await trig.click({ force: true }).catch(() => {});
    } else {
      await desc.click({ force: true }).catch(() => {});
      await desc.fill('').catch(() => {});
      const known = lastClassOptions[classIndex % Math.max(1, lastClassOptions.length)] || lastClassOptions[0] || '';
      await desc.pressSequentially((process.env.WBX_CLASS || known.split(/[ ,-]/)[0] || 'a').slice(0, 8), { delay: 120 }).catch(() => {});
    }
    if (!(await rows.first().waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false))) {
      log('WBX classification grid empty (attempt ' + (attempt + 1) + ')');
      // after the "Service Line Coverage ... removed" reload the lookup widget can come back dead - a fresh page load re-initialises it
      if (attempt === 1 && !out.reloadedForClass) { out.reloadedForClass = true; await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {}); await page.waitForTimeout(3000); attempt = -1; }
      continue;
    }
    const all = await rows.allInnerTexts().catch(() => []);
    if (all.length > 1) lastClassOptions = all.map(t => t.replace(/\s+/g, ' ').trim());
    if (attempt === 0) log('WBX classification options: ' + all.map(t => t.replace(/\s+/g, ' ').trim()).join(' || ').slice(0, 1500));
    const pref = process.env.WBX_CLASS ? Math.max(0, all.findIndex(t => t.toLowerCase().includes(process.env.WBX_CLASS.toLowerCase()))) : 0;
    const want = (pref + classIndex) % Math.max(1, all.length);
    await rows.nth(want).click().catch(() => {}); forced = false;
    await page.waitForTimeout(2500);
  }
  out.classReselected = !!(await desc.inputValue().catch(() => ''));
  out.classification = await desc.inputValue().catch(() => '');
  out.classCode = await setSelectFirst(page, 'ddlClasificationCode');
  await page.waitForTimeout(800);
  await setNumber(page, 'txtClassificationSquareFootage_integerWithCommas', '1999');
  await setNumber(page, 'txtClassificationLiabilityExposure_integerWithCommas', '45555');
  await setNumber(page, 'txt_BP7BusnPrsnlPropLimit_integerWithCommas', bpp);
  // any other required, still-empty select on the page (Liability Exposure Base, gasoline sales, ...)
  const others = await page.evaluate(() => [...document.querySelectorAll('select')].filter(s => !s.value && !s.disabled && s.id && s.offsetParent !== null || (!s.value && s.id && s.closest('.bootstrap-select') && s.closest('.bootstrap-select').offsetParent !== null)).map(s => s.id)).catch(() => []);
  for (const id of others) if (!/ddlState|ddlEffectiveDate|ddlLOB|ratingstates/i.test(id)) { const v = await setSelectFirst(page, id); if (v) out[id] = v; }
  // Auto Services: rating demands "Are there any Gasoline sales made at this location?" but the question is never shown.
  // Look for it anywhere in the DOM (hidden included); if an input exists, answer No and record it.
  out.gasoline = await page.evaluate(() => {
    const hits = [...document.querySelectorAll('input, select, textarea, label, span, div')].filter(e => /gasol/i.test((e.id || '') + ' ' + (e.name || '') + ' ' + (e.children.length ? '' : e.textContent || '')));
    const info = hits.slice(0, 12).map(e => e.tagName + '#' + e.id + '[' + (e.name || '') + '] ' + (e.children.length ? '' : (e.textContent || '').trim().slice(0, 60)));
    const inp = hits.find(e => e.tagName === 'SELECT') || hits.find(e => e.type === 'radio' && /no|false/i.test(e.value + e.id));
    let set = null;
    if (inp && inp.tagName === 'SELECT') { const o = [...inp.options].find(o => /^no$|false/i.test(o.text.trim() + '|' + o.value)); if (o) { inp.value = o.value; inp.dispatchEvent(new Event('change', { bubbles: true })); set = o.text; } }
    else if (inp) { inp.checked = true; inp.dispatchEvent(new Event('click', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); set = inp.id; }
    return info.length ? { found: info, set } : null;
  }).catch(e => ({ error: e.message }));
  // "To the best of my knowledge" - Yes toggle or checkbox
  const yes = page.locator('xpath=//*[contains(normalize-space(.),"To the best of my knowledge")]/following::label[normalize-space(.)="Yes"][1]').first();
  if (await yes.isVisible().catch(() => false)) await yes.click({ force: true }).catch(() => {});
  else { const cb = page.locator('xpath=//*[contains(normalize-space(.),"To the best of my knowledge")]/following::input[@type="checkbox"][1]').first(); if (await cb.isVisible().catch(() => false)) await cb.check({ force: true }).catch(() => {}); }
  log('WBX Risk Details filled: ' + JSON.stringify(out));
  return out;
}

module.exports = { fillRiskDetails, setSelectFirst, setNumber };
