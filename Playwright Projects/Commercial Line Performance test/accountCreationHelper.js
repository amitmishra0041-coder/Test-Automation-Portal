/**
 * accountCreationHelper.js
 * Creates a WB account and completes qualification.
 * Credentials from .env (WB_USER_* / WB_PASS_*) - never hardcoded.
 */

require('dotenv').config();
const { randEmail, randCompany, randAddress, randSSN, random } = require('./helpers/randomData');
const { randCityForState, randZipForState, getStateConfig } = require('./stateConfig');
const { stateToZips, zipToCityState }                  = require('./address-helper/dist/zipData');

const STATE_USERS = {
  DE: { username: process.env.WB_USER_DE, password: process.env.WB_PASS_DE },
  PA: { username: process.env.WB_USER_PA, password: process.env.WB_PASS_PA },
  MI: { username: process.env.WB_USER_MI, password: process.env.WB_PASS_MI },
  WI: { username: process.env.WB_USER_WI, password: process.env.WB_PASS_WI },
};

// Addresses (street name, city, ZIP) that passed WriteBiz Test's Locations step in CA Refresh runs on 10/29/2026.
const CA_PROVEN_ADDRESSES = {
  AZ: { street: 'Orlo Key', city: 'Tucson', zip: '85364' },
  CO: { street: 'Suzanne Garden', city: 'Fort Collins', zip: '80906' },
  DE: { street: 'Main St', city: 'Newark', zip: '19711' },
  IA: { street: 'Cremin Mountains', city: 'Iowa City', zip: '50613' },
  PA: { street: 'Main St', city: 'Carlisle', zip: '17013' },
  // WI 11/09: random WI ZIPs (Brookfield 53005 twice) were refused with "Location 1 must have the Commercial Auto Line (v7)
  // territory code set"; Germantown 53022 passed the Locations step (quotes 3002776403, 3002781064).
  WI: { street: 'Main St', city: 'Germantown', zip: '53022' },
};

function getRandomAddressByState(state) {
  // TEST_ADDRESS="330 Main St|Dover|DE|19904" forces a specific address, e.g. to
  // reproduce an address-dependent rule such as a high-risk (coastal) location.
  if (process.env.TEST_ADDRESS) {
    const [street, city, st, zip] = process.env.TEST_ADDRESS.split('|').map(s => s.trim());
    return { street, city, state: st || state, zip };
  }
  // CA Refresh: the location must get a Commercial Auto territory from its ZIP. For states with no ZIP list the old
  // fallback picked city and ZIP separately (AZ "Tucson 85001", IA "Council Bluffs 50010" on 10/29) and WriteBiz refused
  // Locations -> Next with "Location 1 must have the Commercial Auto Line (v7) territory code set". Use an address that
  // already passed the Locations step on Test, else the state's own matched city/ZIP addresses.
  if (process.env.CA_REFRESH === '1') {
    const proven = CA_PROVEN_ADDRESSES[state];
    if (proven) return { street: Math.floor(random() * 900 + 100) + ' ' + proven.street, city: proven.city, state, zip: proven.zip };
    if (!(stateToZips[state] || []).length) {
      const list = (getStateConfig(state).addresses || []).filter(a => a.city && a.zip);
      if (list.length) { const a = list[Math.floor(random() * list.length)]; return { street: a.street, city: a.city, state, zip: a.zip }; }
    }
  }
  const zips = stateToZips[state];
  if (!zips || zips.length === 0) throw new Error('No zips for state: ' + state);
  const zip = zips[Math.floor(random() * zips.length)];
  const loc = zipToCityState[zip];
  if (!loc) throw new Error('No city/state for zip: ' + zip);
  return { street: Math.floor(random() * 900 + 100) + ' Main St', city: loc.city, state: loc.state, zip };
}

function randPhone717() {
  return '717' + Math.floor(1000000 + random() * 9000000);
}

// Per user direction: on Training, agency 0000988 / producer Linda D.
// Strause is the only confirmed-working pairing (Christina M. Bower fails
// submission creation there - see getAgencyConfig below), and Linda is
// only licensed to write in these states. A state outside this list should
// not attempt to run on Training at all - the test files check this via
// isTrainingUrl()/TRAINING_LICENSED_STATES and skip rather than fail.
const TRAINING_LICENSED_STATES = ['DE', 'IA', 'MD', 'MI', 'NC', 'PA', 'VA'];

function isTrainingUrl(writeBizUrl) {
  return /training/i.test(writeBizUrl || '');
}

function getAgencyConfig(testState, writeBizUrl) {
  if (isTrainingUrl(writeBizUrl)) {
    // Confirmed live: agency 0000988 with producer Christina M. Bower fails
    // submission creation on Training ("Attention: Error(s) occurred. Failed
    // to create CA7CommAuto submission." / "...CommercialPackage
    // submission.") - a producer/agency sync mismatch between WriteBiz and
    // PolicyCenter specific to this environment. Linda D. Strause works, and
    // is used for every state here rather than the qa/test/perf-only
    // Jeffery Reynolds (CO/IL/IN) / Christina Bower (AZ) pairings below,
    // which are unconfirmed on Training - callers must check
    // TRAINING_LICENSED_STATES before reaching this point for states
    // outside Linda's license.
    return { agencyCode: '0000988', producerName: 'LINDA D. STRAUSE' };
  }
  if (['CO', 'IL', 'IN'].includes(testState)) return { agencyCode: '4501307', producerName: 'JEFFERY S. REYNOLDS' };
  if (testState === 'AZ') return { agencyCode: '9000325', producerName: 'CHRISTINA M. BOWER' };
  if (testState === 'MD') return { agencyCode: '0000988', producerName: 'CHRISTOPHER I. MCCULLOUGH' };
  return { agencyCode: '0000988', producerName: 'CHRISTINA M. BOWER' };
}

async function fillLabeledTextbox(page, labelTextOrList, value, sectionText) {
  const labelList = Array.isArray(labelTextOrList) ? labelTextOrList : [labelTextOrList];
  const ctx = sectionText
    ? page.locator('xpath=//*[contains(normalize-space(.), ' + JSON.stringify(sectionText) + ')]')
    : page;

  const direct = {
    'City':          ['#txtLocationCity', 'input[name="txtLocationCity"]', 'input[id*="LocationCity"]'],
    'Zip Code':      ['#txtLocationZip', 'input[name="txtLocationZip"]', 'input[id*="LocationZip"]', 'input[name*="Zip"]'],
    'Phone Number':  ['#txtLocationPhone', 'input[name="txtLocationPhone"]', 'input[id*="LocationPhone"]', '#txtPhone'],
    'Email Address': ['#txtClientInformationEmail', 'input[name="txtClientInformationEmail"]', 'input[id="txtClientInformationEmail"]', 'input[type="email"]'],
    'Business Name': ['#txtBusinessName', 'input[name="txtBusinessName"]', 'input[id*="BusinessName"]'],
    'Street Line 1': ['#txtLocationStreet', 'input[name="txtLocationStreet"]', 'input[id*="LocationStreet"]'],
  };

  for (const lbl of labelList) {
    for (const sel of (direct[lbl] || [])) {
      const el = ctx.locator(sel).first();
      if (await el.count() > 0 && await el.isVisible().catch(() => false)) { await el.clear(); await el.fill(value); return; }
    }
    const ex = ctx.getByRole('textbox', { name: lbl }).first();
    if (await ex.count() > 0) { await ex.fill(value); return; }
    const fb = ctx.locator('xpath=//*[normalize-space(.)=' + JSON.stringify(lbl) + ']/following::input[1]').first();
    if (await fb.count() > 0) { await fb.fill(value); return; }
    const gfb = ctx.locator(
      'xpath=//label[contains(normalize-space(.), ' + JSON.stringify(lbl) + ')]/following::input[1]' +
      ' | //input[contains(@id, ' + JSON.stringify(lbl) + ')]' +
      ' | //input[contains(@placeholder, ' + JSON.stringify(lbl) + ')]'
    ).first();
    if (await gfb.count() > 0) { await gfb.fill(value); return; }
  }
  throw new Error('Cannot find textbox for: ' + JSON.stringify(labelTextOrList));
}

// ── Fast-path modal dismissal ───────────────────────────────────────────────
async function dismissStatusModal(page) {
  const modal = page.locator('#dgic-status-message');
  const isVisible = await modal.isVisible().catch(() => false);
  if (!isVisible) return;

  console.log('Status modal visible - dismissing...');
  const btn = modal.locator('button').first();
  if (await btn.count() > 0) await btn.click({ force: true }).catch(() => {});
  await modal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
}

async function safeNextClick(page) {
  const btn = page.getByRole('button', { name: 'Next' });
  await btn.waitFor({ state: 'visible', timeout: 30000 });
  await dismissStatusModal(page);

  const isDisabled = await btn.evaluate(el => el.disabled || el.classList.contains('disabled')).catch(() => false);
  if (isDisabled) {
    await page.waitForFunction(() => {
      const candidates = Array.from(document.querySelectorAll('button'));
      const nextBtn = candidates.find(b => b.textContent.trim().startsWith('Next') && b.classList.contains('btn-primary'));
      return nextBtn ? !nextBtn.disabled && !nextBtn.classList.contains('disabled') : true;
    }, { timeout: 15000 }).catch(() => {});
    await dismissStatusModal(page);
  }

  await btn.click();
}

// naics: NAICS code to pick (default 811210, the contractor code every LOB flow uses).
// qualify(page, helpers): optional - replaces the default account-qualification answers (WB Express groups answer their own
// questions); called once the qualification screen is showing, before the final Next.
async function createAccountAndQualify(page, { writeBizUrl, testState, clickIfExists, trackMilestone, naics = '811210', qualify = null }) {
  const state = testState;
  console.log('createAccountAndQualify: state=' + state);

  // The state's own login (WB_USER_<state>/WB_PASS_<state>) wins; otherwise the generic WB_USER/WB_PASS that works for
  // every state; the DE login stays as the last resort (old behaviour for states with no entry).
  const own = { username: process.env['WB_USER_' + state], password: process.env['WB_PASS_' + state] };
  const generic = { username: process.env.WB_USER, password: process.env.WB_PASS };
  const creds = (own.username && own.password) ? own : (generic.username && generic.password) ? generic : (STATE_USERS[state] || STATE_USERS.DE);
  if (!creds.username || !creds.password)
    throw new Error('Missing credentials for ' + state + '. Set WB_USER / WB_PASS (one login for all states) or WB_USER_' + state + ' / WB_PASS_' + state + ' in .env or the Settings tab');

  let helperAddress = null;
  try { helperAddress = getRandomAddressByState(state); }
  catch (err) { console.log('Address helper failed: ' + err.message); }

  const mailingStreet = helperAddress ? helperAddress.street : randAddress();
  const mailingCity   = helperAddress ? helperAddress.city   : randCityForState(testState);
  const mailingZip    = helperAddress ? helperAddress.zip    : randZipForState(testState);
  console.log('Address: ' + mailingStreet + ', ' + mailingCity + ', ' + mailingZip);

  // ── Login ────────────────────────────────────────────────────────────────────
  // Confirmed live on Training (writeBizUrl = .../launch-app?app=WB): this is
  // Donegal's public PORTAL login page, not the direct agentlogin.aspx form
  // qa/test/perf use - "Username"/"Password" labels (not "User ID:"/
  // "Password:") and a role=button "Log In" (not #btnLogin). Try both shapes
  // rather than assuming one, so this keeps working unchanged for every
  // other environment.
  await page.goto(writeBizUrl);

  const usernameField = page.getByRole('textbox', { name: 'User ID:' })
    .or(page.getByRole('textbox', { name: 'Username' }));
  const passwordField = page.getByRole('textbox', { name: 'Password:' })
    .or(page.getByRole('textbox', { name: 'Password' }));

  await usernameField.first().waitFor({ state: 'visible', timeout: 30000 });
  await usernameField.first().fill(creds.username);
  await passwordField.first().fill(creds.password);

  const legacyLoginBtn = page.locator('#btnLogin');
  if (await legacyLoginBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await legacyLoginBtn.click({ timeout: 30000 });
  } else {
    await page.getByRole('button', { name: 'Log In' }).click({ timeout: 30000 });
  }

  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await dismissStatusModal(page);

  // The portal page's own copy warns MFA can prompt a 6-digit emailed code
  // for "select users" - not something this automation can satisfy (no
  // inbox access). Detect it explicitly and fail with a clear, actionable
  // message instead of hanging on the next step for 60s with no context.
  const mfaPrompt = page.getByText(/verification code|6-digit code|enter.*code/i).first();
  if (await mfaPrompt.isVisible({ timeout: 5000 }).catch(() => false)) {
    throw new Error('MFA verification code prompt appeared after login - this automation cannot retrieve the emailed code. ' +
      'Ask the environment owner whether this account can be exempted from MFA, or provide a way to read the code.');
  }

  console.log('WB Login successful');
  await trackMilestone('Logged in to WB');

  // ── Create new client ────────────────────────────────────────────────────────
  await page.locator('#btn_CreateClient').click();
  await page.waitForLoadState('domcontentloaded');
  // Shrunk from a blind 2000ms - the waitForFunction() below already polls
  // for the agency input to appear (up to 25s), so this only needs to cover
  // the status modal's typical appearance delay.
  await page.waitForTimeout(600);
  await dismissStatusModal(page);

  await page.waitForFunction(() => {
    const selectors = ['#acg_agency_input','#txtAgency_input','input.dgic-autocomplete-grid','input[data-toggle="dropdown"]','input[placeholder*="Enter Search Text"]','input[placeholder*="Search Text here"]'];
    for (const s of selectors) {
      const el = document.querySelector(s);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const st = window.getComputedStyle(el);
      if (r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden') return true;
    }
    return false;
  }, { timeout: 25000 });

  // ── Agency selection ─────────────────────────────────────────────────────────
  const { agencyCode, producerName } = getAgencyConfig(testState, writeBizUrl);

  const agencySels = ['#acg_agency_input','#txtAgency_input','input.dgic-autocomplete-grid','input[data-toggle="dropdown"]','input[placeholder*="Enter Search Text"]','input[placeholder*="Search Text here"]'];
  let agencyInput = null;
  for (const sel of agencySels) {
    const c = page.locator(sel).first();
    if (await c.count() > 0 && await c.isVisible().catch(() => false)) { agencyInput = c; break; }
  }
  if (!agencyInput) throw new Error('Agency search input not found');

  const searchTextField = page.locator(agencySels.join(', '));
  if (await searchTextField.count() > 0) await searchTextField.first().click();

  await agencyInput.click({ clickCount: 3, timeout: 10000 });
  await agencyInput.fill(agencyCode).catch(() => {});
  await page.waitForTimeout(500);

  let curVal = await agencyInput.inputValue().catch(() => '');
  if (curVal !== agencyCode) {
    await agencyInput.click({ clickCount: 1 });
    await agencyInput.press('Control+A');
    await page.keyboard.type(agencyCode, { delay: 30 });
    await page.waitForTimeout(500);
    curVal = await agencyInput.inputValue().catch(() => '');
    console.log('Agency value after typing: ' + curVal);
  }

  if (curVal !== agencyCode) {
    await agencyInput.click({ clickCount: 1 });
    await page.keyboard.press('Control+A');
    await page.keyboard.type(agencyCode, { delay: 30 });
    await page.waitForTimeout(500);
  }

  const searchTrigger = page.locator('div.input-group-text:has(i.fas.fa-th)').first();
  if (await searchTrigger.count() > 0 && await searchTrigger.isVisible().catch(() => false)) {
    await searchTrigger.click({ force: true });
    await page.waitForTimeout(800);
  }

  await agencyInput.press('ArrowDown').catch(() => {});
  await page.waitForTimeout(600);

  const gridcellOption = page.getByRole('gridcell', { name: agencyCode }).first();
  if (await gridcellOption.count() > 0) {
    await gridcellOption.waitFor({ state: 'visible', timeout: 15000 });
    await gridcellOption.click({ force: true });
  } else {
    const agencyOption = page.locator('.ui-menu.ui-widget:visible, .dropdown-menu.show, .bs-select .dropdown-menu.show, [role="option"]:visible').filter({ hasText: agencyCode }).first();
    await agencyOption.waitFor({ state: 'visible', timeout: 15000 });
    await agencyOption.click({ force: true });
  }

  // ── Producer selection ───────────────────────────────────────────────────────
  await page.waitForTimeout(2000);
  await dismissStatusModal(page);

  let producerItems = page.locator('.ui-menu.ui-widget:visible .ui-menu-item, .ui-menu.ui-widget:visible a');
  if (await producerItems.count() === 0) {
    const producerToggle = page.locator('button[data-id="ddlProducer"]').first();
    await producerToggle.waitFor({ state: 'visible', timeout: 10000 });
    await producerToggle.click({ force: true });
    await page.waitForTimeout(500);
    producerItems = page.locator('div.dropdown.bootstrap-select:has(button[data-id="ddlProducer"]) .dropdown-menu.show .dropdown-item');
  }

  const allProducers = (await producerItems.allTextContents()).map((p) => p.trim());
  console.log('Producers available: ' + JSON.stringify(allProducers));

  // Click one producer in the dropdown (the jQuery-UI menu, or the bootstrap-select toggle when the menu is closed).
  const pickProducer = async (name) => {
    let items = page.locator('.ui-menu.ui-widget:visible .ui-menu-item, .ui-menu.ui-widget:visible a');
    if (await items.count() === 0) {
      const openItems = page.locator('div.dropdown.bootstrap-select:has(button[data-id="ddlProducer"]) .dropdown-menu.show .dropdown-item');
      // the menu may already be open (clicking the toggle again would close it)
      if (await openItems.count() === 0) {
        const toggle = page.locator('button[data-id="ddlProducer"]').first();
        await toggle.waitFor({ state: 'visible', timeout: 10000 });
        await toggle.click({ force: true });
        await page.waitForTimeout(500);
      }
      items = openItems;
    }
    const item = items.filter({ hasText: name }).first();
    await item.waitFor({ state: 'visible', timeout: 15000 });
    await item.click({ force: true });
    const sel = page.locator('#ddlProducer');
    if (await sel.count() > 0) await sel.selectOption({ label: name }).catch(() => {});
    await page.waitForTimeout(1200);
  };
  // The red line under the producer ("Agency/Producer License State(s): MD, PA") lists the states that producer can write.
  const licenseStates = async () => page.evaluate(() => {
    const m = /License State\(s\):\s*([A-Z, ]+)/.exec(document.body.innerText);
    return m ? m[1].split(',').map((x) => x.trim()).filter(Boolean) : null;
  }).catch(() => null);

  // The configured producer first, then every other producer in the dropdown until one is licensed for the state.
  const preferred = allProducers.find((p) => p === producerName) || allProducers.find((p) => p.toUpperCase() === producerName.toUpperCase());
  const order = [preferred, ...allProducers.filter((p) => p !== preferred)].filter(Boolean);
  if (!order.length) throw new Error('Producer "' + producerName + '" not found in dropdown');
  const tried = [];
  let chosenProducer = null;
  for (const name of order) {
    await pickProducer(name);
    const states = await licenseStates();
    tried.push(name + ' [' + (states ? states.join(',') : 'license states not shown') + ']');
    if (!states || states.includes(testState)) { chosenProducer = name; break; } // no line shown = keep the old behaviour
    console.log('Producer ' + name + ' is not licensed for ' + testState + ' (' + states.join(',') + ') - trying the next one');
  }
  if (!chosenProducer) {
    throw new Error('PRODUCER_STATE_UNSUPPORTED: ' + testState + ' - no producer under agency ' + agencyCode + ' is licensed for it. Tried: ' + tried.join('; '));
  }
  if (chosenProducer !== producerName) console.log('Producer used for ' + testState + ': ' + chosenProducer);

  await page.waitForTimeout(500);
  await safeNextClick(page);
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(1000);
  await dismissStatusModal(page);

  // ── Client info ──────────────────────────────────────────────────────────────
  await fillLabeledTextbox(page, ['Business Name','Company/ Individual Name','Company Name'], randCompany(), 'Account Information');
  await page.waitForTimeout(800);
  await fillLabeledTextbox(page, 'Street Line 1', mailingStreet, 'Account Mailing Address');
  await fillLabeledTextbox(page, 'City', mailingCity, 'Account Mailing Address');
  await fillLabeledTextbox(page, 'Zip Code', mailingZip, 'Account Mailing Address');
  await page.waitForTimeout(800);

  // ── State selection ──────────────────────────────────────────────────────────
  let stateSet = false;
  const stateSelect = page.locator('#ddlLocationState, select[name="ddlLocationState"], select[id*="LocationState"], select[name*="LocationState"]');
  if (await stateSelect.count() > 0 && await stateSelect.first().isVisible().catch(() => false)) {
    try { await stateSelect.first().selectOption({ value: testState }); console.log('State selected: ' + testState); stateSet = true; }
    catch (e) { console.log('Native state select failed: ' + e.message); }
  }

  if (!stateSet) {
    const stateCombo = page.getByRole('combobox', { name: 'State' }).first();
    if (await stateCombo.count() > 0 && await stateCombo.isVisible().catch(() => false)) {
      try {
        await stateCombo.click({ force: true });
        await page.waitForTimeout(600);
        const menuOpt = page.locator('.ui-menu.ui-widget:visible .ui-menu-item, .dropdown-menu.show .dropdown-item').filter({ hasText: testState }).first();
        if (await menuOpt.count() > 0) { await menuOpt.click({ force: true }); stateSet = true; }
      } catch (e) { console.log('Combobox state failed: ' + e.message); }
    }
  }

  // The State dropdown only lists the states the selected producer/agency is licensed in; if it will not take the state,
  // the producer does not support it (a producer code for that state has to be supplied) - callers skip the state.
  if (!stateSet) throw new Error('PRODUCER_STATE_UNSUPPORTED: ' + testState + ' - the State dropdown has no ' + testState + ' for producer ' + producerName + ' (agency ' + agencyCode + ')');
  await page.waitForTimeout(800);

  // ── Phone ────────────────────────────────────────────────────────────────────
  const mailingPhone = page.locator('input[name="txtClientInformationPhone"]:visible').first();
  const phoneVal = randPhone717();
  if (await mailingPhone.count() > 0 && await mailingPhone.isVisible().catch(() => false)) {
    await mailingPhone.click({ clickCount: 3 });
    await mailingPhone.press('Control+A');
    await mailingPhone.press('Delete');
    await mailingPhone.fill(phoneVal);
    await mailingPhone.blur();
    const expectedDigits = phoneVal.replace(/\D/g, '');
    let normalized = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      const val = await page.locator('input[name="txtClientInformationPhone"]:visible').first().inputValue().catch(() => '');
      if (val.replace(/\D/g, '') === expectedDigits) { normalized = true; break; }
      await page.waitForTimeout(500);
    }
    if (!normalized) console.log('Phone did not normalize, continuing anyway');
    else console.log('Phone entered: ' + phoneVal);
  } else {
    await fillLabeledTextbox(page, 'Phone Number', phoneVal, 'Account Mailing Address');
  }
  await page.waitForTimeout(1000);

  // ── Email ────────────────────────────────────────────────────────────────────
  const emailSelectors = ['input[name="txtClientInformationEmail"]:visible','#txtClientInformationEmail:visible','input[type="email"]:visible','input[name*="mail"]:visible'];
  let emailField = null;
  for (const sel of emailSelectors) {
    const c = page.locator(sel).first();
    if (await c.count() > 0 && await c.isVisible().catch(() => false)) { emailField = c; break; }
  }
  if (!emailField) emailField = page.getByRole('textbox', { name: 'Email Address' }).first();

  const emailVal = randEmail();
  await emailField.fill(emailVal);
  await emailField.blur();
  const filledEmail = await emailField.inputValue();
  if (filledEmail.trim() !== emailVal) throw new Error('Email not filled correctly; got: ' + filledEmail);
  console.log('Email entered: ' + emailVal);
  await page.waitForTimeout(1000);

  // ── Submit client info ───────────────────────────────────────────────────────
  await safeNextClick(page);

  // Confirmed live on Training (intermittent - not every run): the wizard's
  // client-side email validation can lag behind the fill/blur above, so this
  // Next click lands before it clears and the page shows a "Please enter a
  // valid email address" alert banner and stays on the same step - even
  // though the field already holds a syntactically valid address (verified
  // via inputValue() a few lines up). Nothing downstream detects this: every
  // subsequent clickIfExists() call (Accept As-Is/Use Suggested/etc.) just
  // silently no-ops since the page never advanced, and the run doesn't
  // actually fail until "Business Description" on the NEXT step times out
  // 45s+ later - a confusing, unrelated-looking symptom for what's really a
  // stuck validation banner here. Detect it and retry in place instead.
  for (let attempt = 0; attempt < 3; attempt++) {
    const emailAlert = page.getByRole('alert').filter({ hasText: /valid email address/i }).first();
    const alertVisible = await emailAlert.isVisible({ timeout: 2000 }).catch(() => false);
    if (!alertVisible) break;
    console.log(`Email validation alert blocked Next (attempt ${attempt + 1}) - dismissing and retrying`);
    const closeBtn = emailAlert.getByRole('button', { name: 'Close' }).first();
    if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click().catch(() => {});
    await emailField.click().catch(() => {});
    await emailField.blur().catch(() => {});
    await page.waitForTimeout(1500 + attempt * 1000);
    await safeNextClick(page);
  }

  await page.waitForLoadState('domcontentloaded');
  // Shrunk from 2000ms - clickIfExists()'s own click() call below already
  // auto-waits up to 5000ms for its target to become actionable.
  await page.waitForTimeout(600);
  await dismissStatusModal(page);

  await clickIfExists('Accept As-Is'); await page.waitForTimeout(2000);
  await clickIfExists('Use Suggested'); await page.waitForTimeout(500);
  await clickIfExists('Account not listed'); await page.waitForTimeout(500);
  await clickIfExists('Continue'); await page.waitForTimeout(800);
  await dismissStatusModal(page);
  // CA Refresh CO 11/06 (twice in a row, WriteBiz Test slow - five "Loading" bubbles): after Accept As-Is the "Account
  // Information" form (address, phone, email) was still open with its Next unpressed, so the account-search step ("Account
  // not listed") never came and Business Description timed out. Press that form's Next again and redo the follow-up steps.
  for (let retry = 1; retry <= 3; retry++) {
    if (await page.getByRole('textbox', { name: 'Business Description' }).isVisible().catch(() => false)) break;
    const acctForm = page.locator('.modal.show').filter({ hasText: /Account Mailing Address/i }).last();
    if (!await acctForm.isVisible().catch(() => false)) break;
    console.log(`Account Information form still open after Accept As-Is - pressing its Next again (retry ${retry})`);
    await acctForm.getByRole('button', { name: /^\s*Next/ }).first().click({ timeout: 10000 }).catch((e) => console.log(`  Next: ${e.message.split('\n')[0]}`));
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForTimeout(1500 * retry);
    await dismissStatusModal(page);
    await clickIfExists('Accept As-Is'); await page.waitForTimeout(2000);
    await clickIfExists('Use Suggested'); await page.waitForTimeout(500);
    await clickIfExists('Account not listed'); await page.waitForTimeout(500);
    await clickIfExists('Continue'); await page.waitForTimeout(800);
    await dismissStatusModal(page);
  }

  // ── Business details ─────────────────────────────────────────────────────────
  const businessDescField = page.getByRole('textbox', { name: 'Business Description' });
  const bizDescVisible = await businessDescField.waitFor({ state: 'visible', timeout: 30000 })
    .then(() => true).catch(() => false);
  if (!bizDescVisible) {
    // Confirmed live: this field intermittently times out with no other
    // signal about why - dump what's actually on screen at that point
    // (URL/heading/visible text inputs) instead of guessing, then give it
    // one more window in case the page was just still settling.
    const diag = await page.evaluate(() => ({
      url: location.href,
      heading: (document.querySelector('h1, h2, .gw-title, [role="heading"]')?.textContent || '').trim().slice(0, 200),
      visibleTextboxes: [...document.querySelectorAll('input[type="text"], textarea')]
        .filter(el => el.offsetParent !== null)
        .map(el => el.name || el.id || el.placeholder || '(unnamed)').slice(0, 10),
    })).catch(() => ({}));
    console.log('Business Description field not visible after 30s - page diagnostic: ' + JSON.stringify(diag));
    // 11/07: both logins got WriteBiz's "An unexpected error occurred while processing your request" here - put the box text in
    // the log so the validated batch reports it as WriteBiz trouble, not a tool problem
    const wbErr = await page.locator('.modal.show').filter({ hasText: /unexpected error|error has occ?ur/i }).last().innerText({ timeout: 2000 }).catch(() => '');
    if (wbErr) console.log('WriteBiz error box: ' + wbErr.replace(/\s+/g, ' ').trim().slice(0, 200));
  }
  await businessDescField.waitFor({ state: 'visible', timeout: bizDescVisible ? 1000 : 15000 });
  await businessDescField.fill('test desc');

  const businessEntitySelect = page.locator('#ddlBusinessEntity').first();
  await businessEntitySelect.waitFor({ state: 'visible', timeout: 20000 });
  const firstOpt = businessEntitySelect.locator('option:not([value=""])').first();
  const firstVal = await firstOpt.getAttribute('value');
  if (!firstVal) throw new Error('No Business Entity option found');
  await businessEntitySelect.selectOption(firstVal);
  console.log('Business Entity selected: ' + firstVal);

  await page.locator('#txtYearBusinessStarted').fill('2014');
  await page.getByRole('textbox', { name: 'Federal ID Number' }).fill(randSSN());

  // ── Inspection Contact Information (MI-specific - not present in all states) ──
  const addLaterBtn = page.getByRole('button', { name: 'Add Later' });
  if (await addLaterBtn.count() > 0 && await addLaterBtn.isVisible().catch(() => false)) {
      await addLaterBtn.click();
      console.log('Inspection Contact Information: clicked Add Later');
      await page.waitForTimeout(500);
  }

  // ── NAICS code ───────────────────────────────────────────────────────────────
  const naicsInput = page.locator('#txtNAICSCode_input').first();
  if (await naicsInput.count() > 0 && await naicsInput.isVisible().catch(() => false)) {
    await naicsInput.click({ clickCount: 3 });
    await naicsInput.fill('');
    await page.waitForTimeout(200);
    await naicsInput.type(naics, { delay: 70 });

    // CONFIRMED live 2026-09-15 (NAICS_DEBUG dump): typing the code renders
    // a DataTables grid (#txtNAICSCode_resultsTable, one <tr> per business
    // description filed under this code) inside a Bootstrap dropdown
    // (.dropdown-menu.show) anchored to the input - NOT a jQuery UI
    // autocomplete or role="option" list, so the selectors this used to try
    // first never actually matched this markup and it silently fell through
    // to the gridcell fallback below on every run. That fallback used to be
    // scoped by a hardcoded description filter; removing that filter (to
    // genuinely pick "any" description per user direction) exposed a second
    // bug: the page also has an unrelated grid still in the DOM (#tblClients,
    // an account-search results table from an earlier step), so a bare
    // getByRole('gridcell') can land on ITS first cell instead of a NAICS
    // row. Go straight to the real table now, scoped to its own rows - any
    // one of them is a valid selection for this code, so just take whichever
    // the table shows first.
    const resultsTableRow = page.locator('#txtNAICSCode_resultsTable tbody tr').first();

    try {
      await resultsTableRow.waitFor({ state: 'visible', timeout: 8000 });
      const rowText = await resultsTableRow.innerText().catch(() => '');
      await resultsTableRow.click({ force: true });
      console.log('NAICS description selected: ' + rowText.replace(/\s+/g, ' ').trim());
    } catch (_) {
      // Fallback selectors, scoped the same way (never a bare, page-wide
      // gridcell/option locator), in case the table's own ID ever changes.
      const suggestion = page.locator(
        '.dropdown-menu.show table[role="grid"] tbody tr, .ui-menu.ui-widget .ui-menu-item, .ui-autocomplete .ui-menu-item'
      ).first();
      if (await suggestion.count() > 0 && await suggestion.isVisible().catch(() => false)) {
        await suggestion.click({ force: true });
        console.log('NAICS suggestion clicked via fallback selector');
      } else {
        await naicsInput.press('ArrowDown');
        await page.waitForTimeout(500);
        await naicsInput.press('Enter');
        console.log('NAICS selected via keyboard');
      }
    }

    await page.waitForTimeout(1000);
    let naicsVal = await naicsInput.inputValue().catch(() => '');
    console.log('NAICS field after selection: "' + naicsVal + '"');

    // A committed pick reads "811210 - <description>". Occasionally the row click
    // doesn't take and the field keeps just "811210", which fails later with
    // "NAICS Code is required" (Training BOP 2026-10-19, 1 of 23 runs). Re-pick.
    for (let retry = 1; retry <= 2 && !/\d - \S/.test(naicsVal); retry++) {
      console.log('NAICS selection not committed - retry ' + retry);
      await naicsInput.fill('');
      await page.waitForTimeout(200);
      await naicsInput.type(naics, { delay: 70 });
      const row = page.locator('#txtNAICSCode_resultsTable tbody tr').first();
      if (await row.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false)) {
        await page.waitForTimeout(500);
        await row.click({ force: true });
      }
      await page.waitForTimeout(1000);
      naicsVal = await naicsInput.inputValue().catch(() => '');
      console.log('NAICS field after retry ' + retry + ': "' + naicsVal + '"');
    }
  } else {
    console.log('NAICS input not found or not visible');
  }

  // ── Contact info ─────────────────────────────────────────────────────────────
  await page.locator('#txtContactFirstName').fill('test');
  await page.waitForTimeout(800);
  await page.locator('#txtContactLastName').fill('test');
  await page.waitForTimeout(800);

  const contactPhoneField = page.locator('#txtContactPhoneNumber');
  let contactOk = false;
  for (let i = 0; i < 3; i++) {
    await contactPhoneField.click({ clickCount: 3 });
    await page.keyboard.press('Backspace');
    await contactPhoneField.press('Control+A');
    await contactPhoneField.press('Delete');
    await page.keyboard.type('7175551212');
    await contactPhoneField.blur();
    await page.waitForTimeout(500);
    const digits = ((await contactPhoneField.inputValue()) || '').replace(/\D/g, '');
    if (digits.length === 10) { contactOk = true; console.log('Contact phone filled OK'); break; }
    console.log('Contact phone retry ' + (i + 1) + ': digits=' + digits);
  }
  if (!contactOk) console.log('Contact phone failed after 3 attempts');

  await page.waitForTimeout(800);
  await page.getByRole('textbox', { name: 'Email' }).fill(randEmail());
  await page.waitForTimeout(1000);

  // Final check for Inspection Contact toggle right before Next
  const addLaterBtn2 = page.getByRole('button', { name: 'Add Later' });
  if (await addLaterBtn2.isVisible().catch(() => false)) {
      await addLaterBtn2.click();
      console.log('Inspection Contact Information: clicked Add Later (pre-Next check)');
      await page.waitForTimeout(500);
  }

  await safeNextClick(page);
  await page.waitForLoadState('domcontentloaded');
  // Shrunk from 2000ms - just enough to cover the status modal's appearance delay.
  await page.waitForTimeout(600);
  await dismissStatusModal(page);
  console.log('Account creation completed');

  // ── Qualification ────────────────────────────────────────────────────────────
  await page.waitForLoadState('domcontentloaded');
  // Shrunk from a blind 3000ms - coverageDropdown.waitFor() below already
  // polls for up to 20s, so this only needs to cover the modal appearance delay.
  await page.waitForTimeout(800);
  await dismissStatusModal(page);

  const coverageDropdown = page.locator('#xddl_Question_Form_CLAcctProdEligibility_Ext_0_IfCpLiabAndOrBusinessInterruptionCovWillBeRequested_123_Multiple_Choice_Question');

  const dropdownVisible = await coverageDropdown.waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false);

  if (!dropdownVisible) {
      console.log('Coverage dropdown not visible after 20s - diagnosing page state');
      console.log('Current URL: ' + page.url());

      const addLaterBtn3 = page.getByRole('button', { name: 'Add Later' }).first();
      // Headless (CA Refresh batch 11/05): every field filled, no validation message, the dialog simply still open after Next.
      const detailsOpen = await page.locator('.modal.show').filter({ hasText: 'Account Details' }).first().isVisible().catch(() => false);
      if (detailsOpen || await addLaterBtn3.isVisible().catch(() => false)) {
          console.log('Account Details modal still open - retrying Next');
          if (await addLaterBtn3.isVisible().catch(() => false)) await addLaterBtn3.click().catch(() => {});
          for (let i = 1; i <= 3; i++) {
              await dismissStatusModal(page);
              await safeNextClick(page);
              await page.waitForLoadState('domcontentloaded');
              await page.waitForTimeout(800);
              await dismissStatusModal(page);
              if (await coverageDropdown.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false)) break;
              console.log('Account Details Next retry ' + i + ' - qualification still not shown');
          }
          await coverageDropdown.waitFor({ state: 'visible', timeout: 5000 });
      } else {
          const errorVisible = await page.locator('.alert-danger, .validation-error, .field-error').first().isVisible().catch(() => false);
          if (errorVisible) {
              const errorText = await page.locator('.alert-danger, .validation-error, .field-error').first().innerText().catch(() => '');
              console.log('Validation error found: ' + errorText);
          }
          throw new Error('Coverage dropdown not visible and no recovery path found. URL: ' + page.url());
      }
  }

  if (qualify) {
    await qualify(page, { dismissStatusModal, safeNextClick });
    if (trackMilestone) await trackMilestone('Account Created');
    return;
  }
  await coverageDropdown.selectOption('BOP');

  // ── Q1-Q4: BOP/CPP, Building Coverage, Power Units, Employees ────────────────
  // Each of these triggers conditional WB re-rendering. Wait for networkidle
  // after each one so the next field's visibility check doesn't poll/stall
  // against a still-settling DOM.

  // Q3: Power units - "N/A, no CA will be quoted" (falls back to the first
  // non-empty option if that exact wording isn't present)
  const powerUnitsSelect = page.locator('#xddl_Question_Form_CLAcctProdEligibility_Ext_0_WhatIsTheTotalNumberOfPowerUnits_121_Multiple_Choice_Question').first();
  if (await powerUnitsSelect.count() > 0 && await powerUnitsSelect.isVisible().catch(() => false)) {
    let pwrVal = await powerUnitsSelect.locator('option').filter({ hasText: 'N/A, no CA will be quoted' }).first().getAttribute('value').catch(() => null);
    if (!pwrVal) pwrVal = await powerUnitsSelect.locator('option:not([value=""])').first().getAttribute('value').catch(() => null);
    if (pwrVal) {
      await powerUnitsSelect.selectOption(pwrVal);
      console.log('Power units: ' + pwrVal);
      await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
    }
  }

  // Vehicle type = Yes (conditional field shown when power units selected)
  const vehicleYesLabel = page.locator('#for_xrdo_Question_Form_CLAcctProdEligibility_Ext_0_IsTheVehiclePrivatePassengerOrLightTruck_121_1_Yes').first();
  const vehicleVisible = await vehicleYesLabel.isVisible({ timeout: 3000 }).catch(() => false);
  if (vehicleVisible) {
    await vehicleYesLabel.click({ force: true, timeout: 5000 }).catch(async () => {
      const vehicleYesInput = page.locator('input[name="rdo_Question_Form_CLAcctProdEligibility_Ext_0_IsTheVehiclePrivatePassengerOrLightTruck_121_1"][value$="_Yes"]').first();
      await vehicleYesInput.check().catch(() => {});
    });
    console.log('Vehicle type = Yes');
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  } else {
    console.log('Vehicle type question not shown (no power units / N-A selected)');
  }

  // Q2: Building coverage = Yes
  const buildingYesSel = 'input[name="rdo_Question_Form_CLAcctProdEligibility_Ext_0_WillBuildingCoverageBeRequested_124"][value$="_Yes"]';
  const buildingYes    = page.locator(buildingYesSel).first();
  const buildingLabel  = page.locator('#for_xrdo_Question_Form_CLAcctProdEligibility_Ext_0_WillBuildingCoverageBeRequested_124_Yes').first();

  await buildingLabel.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  let buildingOk = await buildingLabel.click({ force: true, timeout: 5000 })
      .then(() => true)
      .catch(() => false);

  if (!buildingOk) {
    await page.evaluate(function(sel) {
      var el = document.querySelector(sel);
      if (el) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); }
    }, buildingYesSel);
    console.log('Building coverage Yes selected via JS fallback');
  } else {
    console.log('Building coverage Yes selected via label click');
  }

  if (!await buildingYes.isChecked().catch(() => false))
    throw new Error('Unable to select Building Coverage = Yes');

  // Building coverage triggers a conditional re-render (may reveal/hide
  // BPP Coverage Limit row per the onchange handler) - wait for it to settle
  // before touching Employees, which is what was stalling previously
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => {
    const el = document.querySelector(
      '#xddl_Question_Form_CLAcctProdEligibility_Ext_0_WhatIsTheTotalNumberOfEmployeesAcrossAllApplicableLocations_122_Multiple_Choice_Question'
    );
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = window.getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
  }, { timeout: 10000 }).catch(() => {
    console.log('Employees dropdown visibility wait timed out, proceeding anyway');
  });

  // Q4: Employees - "N/A, no WC will be quoted" (falls back to the first
  // non-empty option if that exact wording isn't present)
  const employeesSelect = page.locator('#xddl_Question_Form_CLAcctProdEligibility_Ext_0_WhatIsTheTotalNumberOfEmployeesAcrossAllApplicableLocations_122_Multiple_Choice_Question').first();
  if (await employeesSelect.count() > 0 && await employeesSelect.isVisible().catch(() => false)) {
    let empVal = await employeesSelect.locator('option').filter({ hasText: 'N/A, no WC will be quoted' }).first().getAttribute('value').catch(() => null);
    if (!empVal) empVal = await employeesSelect.locator('option:not([value=""])').first().getAttribute('value').catch(() => null);
    if (empVal) {
      await employeesSelect.selectOption(empVal);
      console.log('Employees: ' + empVal);
      await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
    }
  } else {
    console.log('Employees dropdown not visible - skipping');
  }

  // ── Generic helper for remaining Yes/No questions ─────────────────────────────
  async function clickYesNoByQuestionText(questionSnippet, desiredAnswer) {
    const directLabel = page.locator(
      'xpath=//*[contains(normalize-space(.), ' + JSON.stringify(questionSnippet) + ')]' +
      '/following::label[contains(@class,"btn") and normalize-space(text())=' + JSON.stringify(desiredAnswer) + '][1]'
    ).first();

    if (await directLabel.count() > 0 && await directLabel.isVisible().catch(() => false)) {
      await directLabel.click({ force: true, timeout: 5000 }).catch(() => {});
      console.log('"' + questionSnippet.substring(0, 40) + '..." = ' + desiredAnswer);
      return true;
    }
    console.log('WARNING: could not find Yes/No toggle for: "' + questionSnippet.substring(0, 50) + '"');
    return false;
  }

  // Same text-anchored approach as clickYesNoByQuestionText, for a question
  // answered via a <select> dropdown instead of a Yes/No toggle.
  async function selectDropdownByQuestionText(questionSnippet, optionTextSnippet) {
    const select = page.locator(
      'xpath=//*[contains(normalize-space(.), ' + JSON.stringify(questionSnippet) + ')]/following::select[1]'
    ).first();

    if (!(await select.count() > 0 && await select.isVisible().catch(() => false))) {
      console.log('WARNING: could not find dropdown for: "' + questionSnippet.substring(0, 50) + '"');
      return false;
    }
    const optionValue = await select.locator('option').filter({ hasText: optionTextSnippet }).first().getAttribute('value').catch(() => null);
    if (optionValue === null) {
      console.log('WARNING: option "' + optionTextSnippet + '" not found for: "' + questionSnippet.substring(0, 50) + '"');
      return false;
    }
    await select.selectOption(optionValue);
    console.log('"' + questionSnippet.substring(0, 40) + '..." = ' + optionTextSnippet);
    return true;
  }

  // Q5: active business operation = Yes
  await clickYesNoByQuestionText('active business operation', 'Yes');

  // Q6: Fraud, Bribery, Arson indicted/convicted = No
  await clickYesNoByQuestionText('Fraud, Bribery, Arson', 'No');

  // Q7: bankruptcies, tax or credit liens = No
  await clickYesNoByQuestionText('bankruptcies, tax or credit liens', 'No');

  // Q8: foreign operations or foreign products = No
  await clickYesNoByQuestionText('foreign operations or foreign products', 'No');

  // Q9: always carried insurance coverage = Yes
  await clickYesNoByQuestionText('always carried insurance coverage', 'Yes');

  // Q10: policy declined, cancelled, or non-renewed = No
  await clickYesNoByQuestionText('declined, cancelled, or non-renewed', 'No');

  // Q11: Annual Gross Sales (original working keyboard.type pattern)
  const grossSalesSel = '#txt_Question_Form_CLAcctProdEligibility_Ext_0_AnnualGrossSales_All_008_Integer_Question_integerWithCommas';
  const grossSalesField = page.locator(grossSalesSel).first();
  if (await grossSalesField.count() > 0 && await grossSalesField.isVisible().catch(() => false)) {
    await grossSalesField.click({ clickCount: 3 }).catch(() => {});
    await grossSalesField.press('Control+A').catch(() => {});
    await grossSalesField.press('Delete').catch(() => {});
    await page.keyboard.type('45555', { delay: 30 });
    await grossSalesField.blur().catch(() => {});
    for (let i = 0; i < 10; i++) {
      const cur = await grossSalesField.inputValue().catch(() => '');
      if (cur.replace(/\D/g, '') === '45555') break;
      await page.waitForTimeout(200);
    }
    console.log('Gross sales: ' + await grossSalesField.inputValue().catch(() => ''));
  }
  await page.waitForTimeout(1200);

  // Q12: OccupySquareFeet = No
  const occupyLabel = page.locator('#for_xrdo_Question_Form_CLAcctProdEligibility_Ext_0_OccupySquareFeetOneLocation_All_010_No').first();
  await occupyLabel.click({ force: true, timeout: 10000 });
  console.log('OccupySquareFeet = No');

  // Q12a-g: additional qualification questions (text-anchored - no stable
  // element IDs known for these yet, same reasoning as Q5-Q10 above)
  await clickYesNoByQuestionText('total annual payroll greater than', 'No');
  await clickYesNoByQuestionText('perform any mold remediation', 'No');
  await clickYesNoByQuestionText('work performed over 3 stories', 'No');
  await clickYesNoByQuestionText('trenches at depths greater than', 'No');
  await clickYesNoByQuestionText('yard/open storage', 'No');
  await selectDropdownByQuestionText('percentage of work subcontracted', '0-15');
  await clickYesNoByQuestionText('separate roofing jobs', 'No');

  // Q13: CertifyQuestion = Yes
  const certifyLabel = page.locator('#for_xrdo_Question_Form_CLAcctProdEligibility_Ext_0_CertifyQuestion_101_Ext_Yes').first();
  await certifyLabel.click({ force: true, timeout: 10000 });
  console.log('CertifyQuestion = Yes');
  await dismissStatusModal(page);

  await page.waitForLoadState('domcontentloaded');
  await safeNextClick(page);
  if (trackMilestone) await trackMilestone('Account Created');
  console.log('Account qualification completed');
}

module.exports = { createAccountAndQualify, isTrainingUrl, TRAINING_LICENSED_STATES, getRandomAddressByState };
