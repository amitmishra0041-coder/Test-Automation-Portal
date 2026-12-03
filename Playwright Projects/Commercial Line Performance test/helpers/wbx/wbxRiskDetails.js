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

async function fillRiskDetails(page, { log = console.log, bpp = '25000' } = {}) {
  const out = {};
  out.territory = await page.locator('#ddlLocationTerritory').inputValue().catch(() => '');
  if (!out.territory && process.env.WBX_FIX_ADDRESS !== '0') {
    // Observed in TEST: some generated addresses (e.g. 687 Main St, Harrisburg 17101) return no territory, leaving
    // "Territory Code is required." with an uneditable field. Re-key a known-good address and verify it.
    const addr = (process.env.WBX_ADDRESS || '845 Main St|Mechanicsburg|17055').split('|');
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
  if (!(await desc.inputValue().catch(() => ''))) {
    const trig = page.locator('#txtClassificationDescriptionValueAutoComplete_displayAll');
    if (await trig.isVisible().catch(() => false)) {
      await trig.click().catch(() => {});
      const rows = page.locator('#txtClassificationDescriptionValueAutoComplete_resultsTable tbody tr');
      await rows.first().waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
      const all = await rows.allInnerTexts().catch(() => []);
      log('WBX classification options: ' + all.map(t => t.replace(/s+/g, ' ').trim()).join(' || ').slice(0, 1500));
      const want = process.env.WBX_CLASS ? all.findIndex(t => t.toLowerCase().includes(process.env.WBX_CLASS.toLowerCase())) : 0;
      const row = rows.nth(Math.max(0, want));
      if (await row.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false)) { await row.click(); await page.waitForTimeout(2500); }
    }
  }
  out.classification = await desc.inputValue().catch(() => '');
  out.classCode = await setSelectFirst(page, 'ddlClasificationCode');
  await page.waitForTimeout(800);
  await setNumber(page, 'txtClassificationSquareFootage_integerWithCommas', '1999');
  await setNumber(page, 'txtClassificationLiabilityExposure_integerWithCommas', '45555');
  await setNumber(page, 'txt_BP7BusnPrsnlPropLimit_integerWithCommas', bpp);
  // any other required, still-empty select on the page (Liability Exposure Base, gasoline sales, ...)
  const others = await page.evaluate(() => [...document.querySelectorAll('select')].filter(s => !s.value && !s.disabled && s.id && s.offsetParent !== null || (!s.value && s.id && s.closest('.bootstrap-select') && s.closest('.bootstrap-select').offsetParent !== null)).map(s => s.id)).catch(() => []);
  for (const id of others) if (!/ddlState|ddlEffectiveDate|ddlLOB|ratingstates/i.test(id)) { const v = await setSelectFirst(page, id); if (v) out[id] = v; }
  // "To the best of my knowledge" - Yes toggle or checkbox
  const yes = page.locator('xpath=//*[contains(normalize-space(.),"To the best of my knowledge")]/following::label[normalize-space(.)="Yes"][1]').first();
  if (await yes.isVisible().catch(() => false)) await yes.click({ force: true }).catch(() => {});
  else { const cb = page.locator('xpath=//*[contains(normalize-space(.),"To the best of my knowledge")]/following::input[@type="checkbox"][1]').first(); if (await cb.isVisible().catch(() => false)) await cb.check({ force: true }).catch(() => {}); }
  log('WBX Risk Details filled: ' + JSON.stringify(out));
  return out;
}

module.exports = { fillRiskDetails, setSelectFirst, setNumber };
