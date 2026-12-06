// WB Express Risk Details: coverage with schedule items (TC "if coverage has schedule items when added, the coverage card
// will display the schedule items grid with the message 'No Schedule Items found' and an 'Add New Schedule Item' button").
// On TEST the schedule coverage is Protective Safeguards: its coverage dialog (CLBOPLiteLocationCoveragesDialog) holds the
// "Scheduled Items" grid #tblBOPCoveragesSchedule, the "Add Scheduled Item" button #btnBOPCoveragesAddScheduleItem and
// Edit / Remove icons per row. Restaurants come with a P-9 item already scheduled.
const covDialog = page => page.locator('body'); // the grid is unique on the page; its dialog wrapper is not always a .modal
const topDialog = page => page.locator('.modal, [role=dialog]').filter({ visible: true }).last();
const rowCount = d => d.locator('#tblBOPCoveragesSchedule tbody tr').filter({ hasNot: d.page().getByText(/No Schedule Items found|No Results/i) }).count().catch(() => 0);

async function fillEmpty(page, d) {
  await d.evaluate(m => { for (const s of m.querySelectorAll('select')) { if (s.value || s.disabled) continue; const o = [...s.options].find(o => o.value && o.value.trim() && !/select|nothing/i.test(o.text)); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); try { jQuery(s).selectpicker('refresh'); } catch (_) {} } } }).catch(() => {});
  await page.waitForTimeout(1000);
  const inputs = d.locator('input[type=text], input:not([type]), textarea').filter({ visible: true });
  const n = await inputs.count().catch(() => 0); let filled = 0;
  for (let i = 0; i < n; i++) {
    const inp = inputs.nth(i);
    if ((await inp.inputValue().catch(() => 'x')) || !(await inp.isEditable().catch(() => false))) continue;
    await inp.click().catch(() => {}); await inp.pressSequentially('WBX schedule item', { delay: 30 }).catch(() => {}); await inp.press('Tab').catch(() => {}); filled++;
  }
  return filled;
}

async function confirmDialog(page, answer) {
  const d = topDialog(page); const text = (await d.innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200);
  await d.getByRole('button', { name: new RegExp('^\\s*' + answer + '\\b', 'i') }).first().click().catch(() => {});
  await page.waitForTimeout(2500);
  return text;
}

async function scheduleItems(page, t, ev, key, { log = console.log } = {}) {
  const r = {};
  const add = page.locator('[title="Add Coverage"][coverageid*="ProtectiveSafeguard" i]').filter({ visible: true }).first();
  if (!(await add.isVisible().catch(() => false))) { r.error = 'Protective Safeguards add button not shown'; log('WBX SCHEDULE RESULT: ' + JSON.stringify(r)); ev[key].schedule = r; return r; }
  await add.scrollIntoViewIfNeeded().catch(() => {}); await add.click().catch(() => {}); await page.waitForTimeout(3500);
  await page.getByText(/Loading coverage terms/i).waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {});
  await page.locator('#tblBOPCoveragesSchedule').waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
  let d = covDialog(page);
  if (!(await page.locator('#tblBOPCoveragesSchedule').isVisible().catch(() => false))) { r.error = 'Protective Safeguards dialog has no schedule grid'; await t.snap(key, 'schedule-none'); log('WBX SCHEDULE RESULT: ' + JSON.stringify(r)); ev[key].schedule = r; return r; }
  r.coverage = 'Protective Safeguards';
  r.rowsBefore = await rowCount(d);
  r.noItemsMsg = await d.getByText(/No Schedule Items found/i).isVisible().catch(() => false);
  r.addLabel = ((await page.locator('#btnBOPCoveragesAddScheduleItem').innerText().catch(() => '')) || '').trim();
  await t.snap(key, 'schedule-grid');
  // add an item: fill whatever the item form shows, then the dialog's Save
  const ITEM_SAVE = '#CBCLBOPLiteLocationAddlCoveragesScheduleItem_dialog_btn_0', ITEM_REMOVE = '#CBCLBOPLiteLocationAddlCoveragesScheduleItem_dialog_btn_1';
  // "Remove Scheduled Item" on a new item: nothing saved
  await page.locator('#btnBOPCoveragesAddScheduleItem').click().catch(() => {}); await page.waitForTimeout(3000);
  r.itemRemoveButton = await page.locator(ITEM_REMOVE).isVisible().catch(() => false);
  if (r.itemRemoveButton) { await page.locator(ITEM_REMOVE).click().catch(() => {}); await page.waitForTimeout(2500); r.removeItemNotSaved = (await rowCount(covDialog(page))) === r.rowsBefore; }
  // add an item and Save
  if (!(await page.locator(ITEM_SAVE).isVisible().catch(() => false))) { await page.locator('#btnBOPCoveragesAddScheduleItem').click().catch(() => {}); await page.waitForTimeout(3000); }
  const item = topDialog(page);
  r.itemFields = await fillEmpty(page, item);
  await t.snap(key, 'schedule-item-popup');
  await page.locator(ITEM_SAVE).click().catch(() => {}); await page.waitForTimeout(4000);
  r.itemDialogClosed = !(await page.locator(ITEM_SAVE).isVisible().catch(() => false));
  d = covDialog(page);
  r.rowsAfterAdd = await rowCount(d); r.added = r.rowsAfterAdd > r.rowsBefore;
  await t.snap(key, 'schedule-item-saved');
  // remove rows down to one, then the last one: "Removing this item will remove this coverage. Continue?" No / Yes
  for (let i = 0; i < 4 && (await rowCount(d)) > 1; i++) {
    await d.locator('#tblBOPCoveragesSchedule tbody tr').last().locator('[title^="Remove"]').click().catch(() => {}); await page.waitForTimeout(1500);
    if ((await topDialog(page).innerText().catch(() => '')).match(/Continue\?|Are you sure/i)) await confirmDialog(page, 'Yes');
  }
  r.rowsBeforeLast = await rowCount(d);
  const lastRemove = d.locator('#tblBOPCoveragesSchedule tbody tr').first().locator('[title^="Remove"]');
  r.deleteIcon = await lastRemove.isVisible().catch(() => false);
  if (r.deleteIcon && r.rowsBeforeLast === 1) {
    // the remove message may be a native confirm(): record it and answer No first, Yes the second time
    let nativeAnswer = 'No';
    const onDialog = async dlg => { r.removeMsgNative = dlg.message(); r.removeMsg = dlg.message(); if (nativeAnswer === 'Yes') await dlg.accept().catch(() => {}); else await dlg.dismiss().catch(() => {}); };
    page.on('dialog', onDialog);
    await lastRemove.click().catch(() => {}); await page.waitForTimeout(1500);
    if (!r.removeMsgNative) r.removeMsg = await confirmDialog(page, 'No');
    nativeAnswer = 'Yes';
    r.noKeeps = (await rowCount(covDialog(page))) === 1;
    await covDialog(page).locator('#tblBOPCoveragesSchedule tbody tr').first().locator('[title^="Remove"]').click().catch(() => {}); await page.waitForTimeout(1500);
    if (!r.removeMsgNative) await confirmDialog(page, 'Yes');
    await page.waitForTimeout(2500); page.off('dialog', onDialog); await t.dismiss();
    r.yesRemovesCoverage = await page.locator('[title="Add Coverage"][coverageid*="ProtectiveSafeguard" i]').filter({ visible: true }).count().catch(() => 0) > 0;
    await t.snap(key, 'schedule-coverage-removed');
  }
  log('WBX SCHEDULE RESULT: ' + JSON.stringify(r));
  ev[key].schedule = r;
  return r;
}

module.exports = { scheduleItems };
