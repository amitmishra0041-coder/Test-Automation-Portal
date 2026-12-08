// WB Express Policy Details: add / edit / remove ANI and DBA contacts (TC "add/edit/remove new and existing 'ANI, DBA,
// Premium Finance' contacts"). Each type: Add New -> fill the dialog's empty required fields -> save -> row in its grid;
// edit the row (change the name) -> save -> row shows the new name; delete -> confirm -> row gone.
const KINDS = [
  { kind: 'ANI', add: '#btnAddNewANI', grid: '#tblPolicyDetailsANI', fields: { txtCLANICompanyDetailsName: '$name', txtCLANIAddressStreet1: '845 Main St', txtCLANIAddressCity: 'Mechanicsburg', txtCLANIAddressZipCode: '17055', ddlCLANIAddressState: 'PA', ddlCLANIAddressType: 'Business' } },
  { kind: 'DBA', add: '#btnAddNewDBA', grid: '#tblPolicyDetailsDBA', fields: { txtCLDBAName: '$name', txtCLDBAStreet: '845 Main St', txtCLDBACity: 'Mechanicsburg', txtCLDBAZipCode: '17055', ddlCLDBAInsured: '*', ddlCLDBAState: 'PA' } },
];

async function openModal(page) {
  const m = page.locator('.modal, [role=dialog]').filter({ visible: true }).filter({ has: page.locator('input, select') }).last();
  await m.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  return m;
}

// fill every visible, empty field in the dialog; name-like text fields get `name`
async function fillModal(page, m, name) {
  return m.evaluate((root, name) => {
    const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const filled = [];
    for (const el of root.querySelectorAll('input[type=text], input:not([type]), input[type=tel], input[type=email], textarea')) {
      if (!vis(el) || el.value || el.disabled || el.readOnly) continue;
      const k = (el.id + ' ' + el.name + ' ' + (el.placeholder || '')).toLowerCase();
      const v = /zip|postal/.test(k) ? '17055' : /phone|tel/.test(k) ? '7175550100' : /mail/.test(k) ? 'wbx@example.com' : /city/.test(k) ? 'Mechanicsburg' : /addr|street/.test(k) ? '845 Main St' : /fein|tax|ssn/.test(k) ? '' : name;
      if (!v) continue;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('blur', { bubbles: true }));
      filled.push(el.id || el.name);
    }
    for (const s of root.querySelectorAll('select')) {
      if (s.value || s.disabled) continue;
      if (!vis(s) && !(s.closest('.bootstrap-select') && vis(s.closest('.bootstrap-select')))) continue;
      const o = [...s.options].find(o => o.value && o.value.trim() && !/select|nothing/i.test(o.text)); if (!o) continue;
      s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); try { jQuery(s).selectpicker('refresh'); } catch (_) {}
      filled.push(s.id + '=' + o.text);
    }
    return filled;
  }, name).catch(e => ['error ' + e.message]);
}

async function fillFields(page, fields, name) {
  const done = [];
  for (const [id, v0] of Object.entries(fields)) {
    const el = page.locator('#' + id); if (!(await el.count().catch(() => 0))) continue;
    const v = v0 === '$name' ? name : v0;
    if ((await el.evaluate(e => e.tagName).catch(() => '')) === 'SELECT') {
      const ok = await el.evaluate((e, v) => { const o = v === '*' ? [...e.options].find(o => o.value && o.value.trim()) : [...e.options].find(o => o.value === v || o.text.trim() === v); if (!o) return false; e.value = o.value; e.dispatchEvent(new Event('change', { bubbles: true })); try { jQuery(e).selectpicker('refresh'); } catch (_) {} return o.text; }, v).catch(() => false);
      done.push(id + '=' + ok);
    } else { await el.fill(v).catch(() => {}); await el.press('Tab').catch(() => {}); done.push(id); }
  }
  return done;
}

async function save(page, m, t, key, tag) {
  // the dialog's own Save (id <Dialog>_dialog_btn_0), else any visible Save in a dialog
  let b = page.locator('[id$=_dialog_btn_0]').filter({ visible: true }).filter({ hasText: /Save/i }).last();
  if (!(await b.count().catch(() => 0))) b = page.locator('.modal button, [role=dialog] button').filter({ visible: true }).filter({ hasText: /^\s*Save\s*$/i }).last();
  const bid = await b.getAttribute('id').catch(() => null);
  await b.click({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(2500);
  if (t) await t.snap(key, tag + '-after-save');
  // address verification after Save: take the suggestion, else accept as entered
  for (const sel of ['#ValidateAddress_SuggestedAddress_dialog_btn_1', 'button:has-text("Use Suggested")', 'button:has-text("Accept As-Is")']) { const v = page.locator(sel).filter({ visible: true }).first(); if (await v.isVisible().catch(() => false)) { await v.click().catch(() => {}); await page.waitForTimeout(2500); break; } }
  await page.waitForTimeout(1500);
  const still = await m.isVisible().catch(() => false);
  const msg = still ? (await m.innerText().catch(() => '')).match(/[^\n]*(required|invalid|must)[^\n]*/gi) : null;
  return { closed: !still, msg: msg ? msg.slice(0, 4).join(' | ') : null, button: bid };
}

async function gridText(page, sel) { return (await page.locator(sel).innerText().catch(() => '')).replace(/\s+/g, ' '); }

async function contacts(page, t, ev, key, { log = console.log } = {}) {
  const out = {};
  // Prior Carrier is required on Policy Details - an empty one can make the dialog save fail silently
  const prior = page.locator('#ddlPriorCarrier');
  if (await prior.isVisible().catch(() => false) && !(await prior.inputValue().catch(() => ''))) { const v = await prior.evaluate(el => (Array.from(el.options).find(o => o.value && o.value.trim()) || {}).value).catch(() => null); if (v) await prior.selectOption(v).catch(() => {}); await page.waitForTimeout(1500); }
  await t.snap(key, 'contacts-before');
  for (const k of KINDS) {
    const r = out[k.kind] = { steps: [] };
    try {
      if (!(await page.locator(k.add).isVisible().catch(() => false))) { r.error = k.add + ' not shown'; continue; }
      const name = 'WBX ' + k.kind + ' ' + Date.now().toString().slice(-5);
      await page.locator(k.add).click(); let m = await openModal(page);
      await page.waitForTimeout(1500);
      r.fieldsFilled = await fillFields(page, k.fields, name);
      await t.snap(key, k.kind.toLowerCase() + '-add-dialog');
      let s = await save(page, m, t, key, k.kind.toLowerCase());
      if (!s.closed) { await page.waitForTimeout(1500); s = await save(page, m); }
      r.saveMsg = s.msg; r.saveButton = s.button;
      r.added = (await gridText(page, k.grid)).includes(name); r.steps.push('add ' + (r.added ? 'ok' : 'failed' + (s.msg ? ' (' + s.msg + ')' : '')));
      if (!s.closed) { await page.keyboard.press('Escape').catch(() => {}); await m.locator('button').filter({ hasText: /Cancel|Close/i }).first().click().catch(() => {}); }
      await t.snap(key, k.kind.toLowerCase() + '-added');
      if (!r.added) continue;
      // edit: pencil / Edit in the row
      const row = page.locator(k.grid + ' tbody tr').filter({ hasText: name }).first();
      const edit = row.locator('[title*="Edit" i], a:has-text("Edit"), button:has-text("Edit"), .fa-pencil, .fa-edit, .glyphicon-pencil').first();
      if (await edit.isVisible().catch(() => false)) {
        await edit.click(); m = await openModal(page); await page.waitForTimeout(1500);
        const name2 = name + ' Ed';
        const nameInput = m.locator('input[type=text]').filter({ visible: true }).filter({ hasNot: page.locator('[readonly]') });
        let changed = false;
        for (let i = 0; i < await nameInput.count(); i++) { const inp = nameInput.nth(i); if ((await inp.inputValue().catch(() => '')) === name) { await inp.fill(name2); await inp.press('Tab'); changed = true; break; } }
        await save(page, m);
        r.edited = changed && (await gridText(page, k.grid)).includes(name2); r.steps.push('edit ' + (r.edited ? 'ok' : changed ? 'failed' : 'name field not found'));
        await t.snap(key, k.kind.toLowerCase() + '-edited');
      } else r.steps.push('edit action not found');
      // delete
      const row2 = page.locator(k.grid + ' tbody tr').filter({ hasText: 'WBX ' + k.kind }).first();
      const del = row2.locator('[title*="Delete" i], [title*="Remove" i], a:has-text("Delete"), button:has-text("Delete"), a:has-text("Remove"), .fa-trash, .fa-trash-o, .glyphicon-trash').first();
      if (await del.isVisible().catch(() => false)) {
        await del.click(); await page.waitForTimeout(1500);
        const yes = page.locator('.modal, [role=dialog]').filter({ visible: true }).getByRole('button', { name: /^(Yes|OK|Delete|Remove|Confirm)\b/i }).first();
        if (await yes.isVisible().catch(() => false)) { await yes.click(); await page.waitForTimeout(2500); }
        r.removed = !(await gridText(page, k.grid)).includes('WBX ' + k.kind); r.steps.push('delete ' + (r.removed ? 'ok' : 'failed'));
        await t.snap(key, k.kind.toLowerCase() + '-removed');
      } else r.steps.push('delete action not found');
    } catch (e) { r.error = e.message.split('\n')[0]; }
  }
  // Premium Finance: Yes/No toggle on Policy Details; turning it on should show the Premium Finance contact section
  const pfBefore = (await page.locator('body').innerText().catch(() => '')).match(/Premium Financ[^\n]*/gi) || [];
  const tog = page.locator('xpath=//*[normalize-space(.)="Premium Finance"]/following::*[self::label or self::button or self::input or self::div][contains(@class,"toggle") or @type="checkbox" or normalize-space(.)="No"][1]').first();
  if (await tog.isVisible().catch(() => false)) { await tog.click({ force: true }).catch(() => {}); await page.waitForTimeout(3000); }
  await t.snap(key, 'premium-finance-on');
  const pfAfter = (await page.locator('body').innerText().catch(() => '')).match(/Premium Financ[^\n]*/gi) || [];
  const pf = out.premiumFinance = { toggle: await tog.isVisible().catch(() => false), dialog: await page.locator('#txtCLPFName').isVisible().catch(() => false), steps: [] };
  if (pf.dialog) {
    let pfName = 'WBX PF ' + Date.now().toString().slice(-5);
    await page.locator('#rdoCLPFAddTypeNew').check({ force: true }).catch(() => {});
    pf.fieldsFilled = await fillFields(page, { txtCLPFName: '$name', txtCLPFStreet: '845 Main St', txtCLPFCity: 'Mechanicsburg', ddlCLPFState: 'PA', txtCLPFZipCode: '17055' }, pfName);
    const s = await save(page, page.locator('#ajp_CLPremiumFinance'), t, key, 'premium-finance');
    pf.added = (await page.locator('body').innerText().catch(() => '')).toUpperCase().includes(pfName.toUpperCase()); pf.steps.push('add ' + (pf.added ? 'ok' : 'failed' + (s.msg ? ' (' + s.msg + ')' : '')));
    await t.snap(key, 'premium-finance-added');
    // edit: the Premium Finance contact's pencil / Edit next to its name -> change the name -> save -> new name shown
    if (pf.added) {
      const holder = page.locator('tr, .row, .card, div').filter({ hasText: new RegExp(pfName, 'i') }).filter({ has: page.locator('[title*="Edit" i], .fa-pencil, .fa-edit, .fa-pencil-square-o, a:has-text("Edit"), button:has-text("Edit")') }).last();
      const edit = holder.locator('[title*="Edit" i], .fa-pencil, .fa-edit, .fa-pencil-square-o, a:has-text("Edit"), button:has-text("Edit")').first();
      if (await edit.isVisible().catch(() => false)) {
        await edit.click().catch(() => {}); await page.waitForTimeout(2000);
        const nm = page.locator('#txtCLPFName');
        if (await nm.isVisible().catch(() => false)) {
          const pfName2 = pfName + ' Ed'; await nm.fill(pfName2); await nm.press('Tab');
          // click the Premium Finance Contact dialog's own Save (the add path's container locator does not reach it on edit)
          const pfDlg = page.locator('.modal.show, [role=dialog]').filter({ visible: true }).filter({ hasText: /Premium Finance Contact/i }).last();
          await pfDlg.getByRole('button', { name: /Save/i }).first().click().catch(() => {}); await page.waitForTimeout(3000);
          for (const sel of ['#ValidateAddress_SuggestedAddress_dialog_btn_1', 'button:has-text("Use Suggested")', 'button:has-text("Accept As-Is")']) { const v = page.locator(sel).filter({ visible: true }).first(); if (await v.isVisible().catch(() => false)) { await v.click().catch(() => {}); await page.waitForTimeout(2500); break; } }
          if (await pfDlg.isVisible().catch(() => false)) { await pfDlg.getByRole('button', { name: /Cancel/i }).first().click().catch(() => {}); await page.waitForTimeout(1500); }
          pf.edited = (await page.locator('body').innerText().catch(() => '')).toUpperCase().includes(pfName2.toUpperCase());
          pf.steps.push('edit ' + (pf.edited ? 'ok' : 'failed')); if (pf.edited) pfName = pfName2;
        } else pf.steps.push('edit dialog did not open');
        await t.snap(key, 'premium-finance-edited');
      } else pf.steps.push('edit action not found');
    }
    // remove: turn Premium Finance back off - the contact should go
    if (pf.added) {
      await tog.click({ force: true }).catch(() => {}); await page.waitForTimeout(2500);
      const yes = page.locator('.modal, [role=dialog]').filter({ visible: true }).getByRole('button', { name: /^(Yes|OK|Confirm)\b/i }).first();
      if (await yes.isVisible().catch(() => false)) { await yes.click(); await page.waitForTimeout(2500); }
      pf.removed = !(await page.locator('body').innerText().catch(() => '')).toUpperCase().includes(pfName.toUpperCase()); pf.steps.push('remove (Premium Finance off) ' + (pf.removed ? 'ok' : 'failed'));
      await t.snap(key, 'premium-finance-removed');
    }
  }
  out.addExisting = { ANI: await page.locator('#btnAddExistingANI').isEnabled().catch(() => null), DBA: await page.locator('#btnAddExistingDBA').isEnabled().catch(() => null) };
  log('WBX CONTACTS RESULT: ' + JSON.stringify(out));
  ev[key].contacts = out;
  return out;
}

module.exports = { contacts };
