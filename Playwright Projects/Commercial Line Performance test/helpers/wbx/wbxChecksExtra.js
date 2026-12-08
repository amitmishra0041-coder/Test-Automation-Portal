// Extra WB Express case checks (added 2026-12-06) for cases that were NOT_AUTOMATED but can be judged from the page
// snapshots the scenarios already capture (account qualification, Businessowners, filter tabs, Risk Details) plus the
// quoting-spinner capture. Same shape as wbxChecks RULES: { re, fn(ev, g, caseObj) -> R(status, detail, evidence) }.
const R = (status, detail, evidence) => ({ status, detail, evidence });
const snap = (ev, k, n) => (ev[k] && ev[k][n]) || null;
const shot = (ev, k, n) => (snap(ev, k, n) || {}).file || null;
const fld = (ev, k, n, test) => ((snap(ev, k, n) || {}).fields || []).find(test);
const ro = f => !!(f && (f.disabled || f.readonly));
const SECTIONS = ['Physical Location Address', 'Location Coverages', 'Location Additional Coverages', 'Building Details', 'Building Coverages', 'Building Additional Coverages', 'Classification Details', 'Classification Coverages', 'Classification Additional Coverages'];
const idx = (t, s) => t.search(new RegExp('(^|\\n)\\s*' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(\\n|$)', 'i'));
const sectionNote = t => { const missing = SECTIONS.filter(s => idx(t, s) < 0); return missing.length ? ' Sections not shown as separate headings: ' + missing.join(', ') + ' (see confirmation item).' : ''; };
// type chosen at account level (Restaurant business type question), else the group's business type on Businessowners
const acctType = ev => { const f = fld(ev, 'main', 'account-qualification', x => /RestaurantBusinessType/i.test(x.id)); return f && f.value ? f.value : null; };

const EXTRA = [
  // Schedule-item coverage (Protective Safeguards): grid, add, Delete icon, remove message No / Yes
  { re: /coverage has schedule items when added/i, fn: ev => {
      const s = ev.schedule && ev.schedule.schedule; if (!s) return R('BLOCKED', 'Schedule scenario did not reach Risk Details');
      if (s.error) return R('BLOCKED', 'Schedule items: ' + s.error, shot(ev, 'schedule', 'schedule-none'));
      const bad = [s.added === false && 'saving a new schedule item did not add a row', s.deleteIcon === false && 'no Delete icon on the single schedule item', ...(() => { const msgShown = s.removeMsg != null && /Removing this item will remove this coverage/i.test(s.removeMsg);
        if (s.removeMsg == null) return [];
        if (!msgShown && s.noKeeps === false) return ['deleting the only schedule item removed it at once - no "Removing this item will remove this coverage. Continue?" message (Yes/No)'];
        if (!msgShown) return [s.rowsBefore > 0 ? 'Remove on the only (pre-scheduled) item did nothing and showed no "Removing this item will remove this coverage. Continue?" message' : 'no "Removing this item will remove this coverage. Continue?" message'];
        return [s.noKeeps === false && 'No on the remove message still removed the item', s.yesRemovesCoverage === false && 'Yes on the remove message did not remove the coverage']; })()].filter(Boolean);
      const diffs = [s.addLabel && !/^Add New Schedule Item$/i.test(s.addLabel) && `button reads "${s.addLabel}" (expected "Add New Schedule Item")`, s.rowsBefore > 0 && `grid opens with ${s.rowsBefore} item(s) already scheduled, so "No Schedule Items found" is not shown`].filter(Boolean);
      const done = `${s.coverage}: item added (${s.rowsBefore} -> ${s.rowsAfterAdd} rows), Delete icon on the single item, "${(s.removeMsg || '').slice(0, 70)}" - No kept it, Yes removed the coverage`;
      return R(bad.length ? 'FAIL' : 'PARTIAL', (bad.length ? bad.join('; ') + '. ' : done + '. ') + (diffs.length ? 'Differs from the case wording: ' + diffs.join('; ') + '. ' : '') + (s.itemRemoveButton ? '' : '"Remove Scheduled Item" (cancel a new item) not found. ') + 'PolicyCenter not checked.', shot(ev, 'schedule', 'schedule-item-saved') || shot(ev, 'schedule', 'schedule-grid')); } },
  // Office Condo: Lessors Liability shown (read-only) only with Building coverage and 10% or less owner occupied
  { re: /Liability And Medical Expenses \(Lessors Liability\)” is visible|Liability And Medical Expenses \(Lessors Liability\)" is visible/i, fn: ev => {
      const b = ev.buildingcov || {}; const snapB = b['mortgagee-section'] || b['bppMinimum'] || b['risk-details']; if (!snapB) return R('BLOCKED', 'Building-coverage scenario did not capture Risk Details');
      const poo = (snapB.fields || []).find(f => /pctOwnerOccupied/i.test(f.id)); const withB = /Lessors Liability/i.test(snapB.text || '');
      const m = (ev.main || {})['risk-details']; const noB = m ? /Lessors Liability/i.test(m.text || '') : null;
      const bad = [poo && /10% or less/.test(poo.value) && !withB && 'not shown with Building coverage and 10% or less owner occupied', noB && 'shown without Building coverage'].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PARTIAL', (bad.length ? bad.join('; ') : `Shown with Building coverage and Percentage Owner Occupied "${poo ? poo.value : '?'}"` + (noB === false ? '; not shown without Building coverage' : '')) + '. Not run: switching to "Over 10%" (should hide it), the read-only (no Add/Edit/Delete) check, and PolicyCenter.', shot(ev, 'buildingcov', 'mortgagee-section')); } },

  // Policy Details ANI / DBA / Premium Finance contacts add / edit / remove
  { re: /add\/edit\/remove new and existing 'ANI, DBA, Premium Finance' contacts/i, fn: ev => {
      const c = ev.contacts && ev.contacts.contacts; if (!c) return R('BLOCKED', 'Contacts scenario did not reach WriteBiz Express Policy Details');
      const per = ['ANI', 'DBA'].map(k => { const r = c[k] || {}; return k + ': ' + (r.error ? 'not run (' + r.error + ')' : r.steps.join(', ')); });
      const bad = ['ANI', 'DBA'].filter(k => { const r = c[k] || {}; return r.error || r.added === false || r.edited === false || r.removed === false; });
      const pf = c.premiumFinance || {}; per.push('Premium Finance: ' + (pf.dialog ? pf.steps.join(', ') : 'contact dialog did not open when Premium Finance was turned on'));
      if (pf.dialog && (pf.added === false || pf.edited === false || pf.removed === false)) bad.push('Premium Finance');
      const notes = [pf.added && pf.edited == null && 'Premium Finance contact edit not run','Add Existing ' + (c.addExisting && (c.addExisting.ANI || c.addExisting.DBA) ? 'enabled' : 'disabled (new account has no existing contacts) - not run'), 'PolicyCenter sync not checked'];
      return R(bad.length ? 'FAIL' : 'PARTIAL', per.join('; ') + '. ' + notes.filter(Boolean).join('; ') + '.', shot(ev, 'contacts', 'ani-added') || shot(ev, 'contacts', 'contacts-before')); } },

  // Multi-submission (BOP + Commercial Auto) for the group NAICS: account creation and Client Summary "Add New Quote"
  { re: /submission is created if the eligibility checks are met for .* multiple submissions are created at once/i, fn: ev => {
      const e = ev.addquote; if (!e || !e.multiCreate) return R('BLOCKED', 'Add Quote scenario did not reach Product Lines');
      const cs = e.csAddQuote || {}; const gq = e.gridAddQuote || {};
      const bad = [!e.multiCreate.summary && 'BOP + Commercial Auto at account creation landed on ' + e.multiCreate.landing + ' (expected Client/Account Summary)', cs.productLines && cs.summary === false && 'Client Summary Add New Quote (BOP + Commercial Auto) landed on ' + cs.landing, !cs.enabled && 'Client Summary Add New Quote not available'].filter(Boolean);
      const done = ['account creation (BOP + Commercial Auto) -> Client Summary', cs.summary ? 'Client Summary Add New Quote (BOP + Commercial Auto) -> Client Summary' + (cs.firstStep && cs.firstStep !== 'Product Lines' ? ' (wizard opened on ' + cs.firstStep + ')' : '') : null, gq.landing ? 'WB landing-page Add Quote (BOP only) -> ' + gq.landing : null].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PARTIAL', (bad.length ? bad.join('; ') : 'Verified: ' + done.join('; ')) + '. PolicyCenter WBX flag not checked; WB landing-page Add New Quote with multiple lines not run.', shot(ev, 'addquote', 'multi-landing')); } },
  // Multi-submission for a NAICS outside the group: standard BOP, Client Summary
  { re: /Standard BOP submission is created for NAICS codes other than .* multiple submissions/i, fn: ev => {
      const e = ev.addquoteother; if (!e || e.summary == null) return R('BLOCKED', 'Other-NAICS multi-submission scenario did not reach Product Lines');
      return R(e.summary && !e.wbx ? 'PARTIAL' : 'FAIL', `NAICS ${e.naics} with BOP + Commercial Auto landed on ${e.landingPage}${e.wbx ? ' (WriteBiz Express - expected standard BOP)' : ''}` + (e.summary && !e.wbx ? '. Add New Quote paths and PolicyCenter check not run for this NAICS.' : ' (expected Client/Account Summary)'), shot(ev, 'addquoteother', 'multi-landing')); } },
  // WB landing-page grid Add Quote: tooltip, opens Product Lines, BOP only -> WBX Policy Details
  { re: /tooltip “Add Quote to Account”|tooltip "Add Quote to Account"/i, fn: ev => {
      const q = ev.addquote && ev.addquote.gridAddQuote; if (!q) return R('BLOCKED', 'Add Quote scenario did not reach the WB landing page');
      if (!q.found) return R('FAIL', 'No Add Quote button in the Actions column for the account', shot(ev, 'addquote', 'dashboard'));
      const tip = q.tooltip || q.title;
      const bad = [tip !== 'Add Quote to Account' && 'tooltip "' + tip + '"', q.firstStep !== 'Product Lines' && 'wizard opened on ' + q.firstStep + ' instead of Product Lines Selection', q.productLines && !q.wbx && 'BOP only landed on ' + q.landing + ' (expected WriteBiz Express Policy Details)'].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PASS', (bad.length ? bad.join('; ') + '. ' : '') + `Tooltip "${tip}"; BOP only -> ${q.landing || 'not reached'}`, shot(ev, 'addquote', 'grid-add-quote')); } },
  // Restaurants TC004: restaurant business type question
  { re: /question “Please select your restaurant business type:” is displayed/i, fn: ev => {
      const f = fld(ev, 'main', 'account-qualification', x => /RestaurantBusinessType/i.test(x.id));
      if (!f) return R('FAIL', 'Restaurant business type question not found on Account Qualification (BOP answer)', shot(ev, 'main', 'account-qualification'));
      const want = ['Restaurant-Casual Dining', 'Restaurant-Fast Food', 'Restaurant-Fine Dining', 'Restaurant-Limited Cooking'];
      const opts = (f.options || []).filter(Boolean); const miss = want.filter(w => !opts.includes(w)); const extra = opts.filter(o => !want.includes(o));
      const other = fld(ev, 'other', 'account-qualification', x => /RestaurantBusinessType/i.test(x.id));
      const cpp = fld(ev, 'cpp', 'account-qualification', x => /RestaurantBusinessType/i.test(x.id));
      const bad = [miss.length && 'missing values: ' + miss.join(', '), extra.length && 'unexpected values: ' + extra.join(', '), other && 'also shown for the non-722 NAICS', cpp && 'still shown when CPP is answered'].filter(Boolean);
      const notes = [snap(ev, 'other', 'account-qualification') ? 'not shown for the non-722 NAICS' : null, snap(ev, 'cpp', 'account-qualification') ? 'not shown for CPP' : null].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PARTIAL', (bad.length ? bad.join('; ') + ' | ' : 'Question shown for BOP with values ' + opts.join(', ') + (notes.length ? '; ' + notes.join('; ') : '') + '. ')
        + 'Not run: required-field validation with it left blank, the N/A answer, and one submission per restaurant type.', shot(ev, 'main', 'account-qualification')); } },

  // Business Type (Businessowners) / Property Type (Risk Details) defaulted + read-only
  { re: /Business Type \(Businessowners tab\) and Property Type \(Risk Details tab\) are defaulted/i, fn: ev => {
      const bt = fld(ev, 'main', 'businessowners', x => x.id === 'ddlBusinessType'); const pt = fld(ev, 'main', 'risk-details', x => x.id === 'ddlPropertyType');
      if (!bt || !pt) return R('BLOCKED', 'Business Type / Property Type field not captured' + (!bt ? ' (Businessowners)' : '') + (!pt ? ' (Risk Details)' : ''));
      const want = acctType(ev); const bad = [want && bt.value !== want && `Business Type ${bt.value} (account level ${want})`, want && pt.value !== want && `Property Type ${pt.value} (account level ${want})`, !ro(bt) && 'Business Type editable', !ro(pt) && 'Property Type editable'].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PARTIAL', (bad.length ? bad.join('; ') : `Business Type and Property Type both "${bt.value}" (account level ${want || '?'}) and read-only`) + '. Only the one restaurant type used by this run was checked (other three types not run).', shot(ev, 'main', 'businessowners')); } },

  // Additional Coverages filter tabs + grid columns
  { re: /fields are available on the Additional Coverages section:[\s\S]*Tabs\(All/i, fn: ev => {
      const s = snap(ev, 'main', 'filter-tabs') || snap(ev, 'main', 'businessowners'); if (!s) return R('BLOCKED', 'Businessowners Additional Coverages not captured');
      const btn = (s.buttons || []).map(b => b.text.trim()); const heads = (s.tables || []).map(t => t.head.map(h => h.trim()));
      const tabs = ['All', 'Additional Coverages', 'Conditions', 'Exclusions', 'Additional Insured Coverages'].filter(x => !btn.some(b => b.toLowerCase() === x.toLowerCase()) && !new RegExp('\\n' + x + '\\n', 'i').test(s.text || ''));
      const cols = ['Type', 'Selected', 'Coverage Name', 'Actions']; const grid = heads.find(h => cols.every(c => h.includes(c)));
      const bad = [tabs.length && 'tabs missing: ' + tabs.join(', '), !grid && 'grid columns not Type / Selected / Coverage Name / Actions (found ' + JSON.stringify(heads).slice(0, 150) + ')'].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PASS', bad.length ? bad.join('; ') : 'Tabs All, Additional Coverages, Conditions, Exclusions, Additional Insured Coverages and grid columns Type, Selected, Coverage Name, Actions shown', shot(ev, 'main', 'filter-tabs')); } },

  // Verified Flood Zone in the Verification box
  { re: /“Verified Flood Zone” is added|"Verified Flood Zone" is added/i, fn: ev => {
      const t = (snap(ev, 'main', 'risk-details') || {}).text || ''; if (!t) return R('BLOCKED', 'Risk Details not captured');
      const ver = (t.match(/Verified [^\n]+/g) || []);
      return /Verified Flood Zone/i.test(t) ? R('PASS', 'Verification box: ' + ver.join('; '), shot(ev, 'main', 'risk-details'))
        : R('FAIL', '"Verified Flood Zone" not in the Verification box; it shows: ' + (ver.join('; ') || 'nothing') + ' (confirm whether "Verified Non-Flood Risk" is the intended wording)', shot(ev, 'main', 'risk-details')); } },

  // Location + Jurisdiction coverages (state-specific jurisdiction items only expected in their own state)
  { re: /Location Coverages and Jurisdiction Standard Coverages are displayed/i, fn: (ev, g, c) => {
      const t = (snap(ev, 'main', 'risk-details') || {}).text || ''; if (!t) return R('BLOCKED', 'Risk Details not captured');
      const st = String(process.env.TEST_STATE || 'PA').toUpperCase();
      const want = ['Property Deductibles', 'Computer Fraud And Funds Transfer Fraud'];
      const stateOnly = [['Colorado Natural Disaster Mitigation Fee', 'CO'], ['Stop Gap', 'OH/ND/WA/WY']];
      const miss = want.filter(w => !t.toLowerCase().includes(w.toLowerCase()));
      const so = stateOnly.map(([n, s]) => `${n} ${t.toLowerCase().includes(n.toLowerCase()) ? 'shown' : 'not shown'} (${s} only)`);
      return R(miss.length ? 'FAIL' : 'PASS', (miss.length ? 'Missing: ' + miss.join(', ') : 'Property Deductibles (location) and Computer Fraud And Funds Transfer Fraud (jurisdiction) shown') + ` on ${st}; ` + so.join('; '), shot(ev, 'main', 'risk-details')); } },

  // Building Details placed under the location section
  { re: /Building Details section is displayed under the Location Additional Coverages/i, fn: ev => {
      const t = (snap(ev, 'main', 'risk-details') || {}).text || ''; if (!t) return R('BLOCKED', 'Risk Details not captured');
      const loc = idx(t, 'Location Coverages'), bd = idx(t, 'Building Details'), bc = idx(t, 'Building Coverages') >= 0 ? idx(t, 'Building Coverages') : t.search(/\nBuilding\s*\n/);
      if (bd < 0) return R('FAIL', 'Building Details section not found', shot(ev, 'main', 'risk-details'));
      const ok = loc >= 0 && bd > loc && (bc < 0 || bd < bc);
      return R(ok ? 'PASS' : 'FAIL', (ok ? 'Building Details follows the location coverages and precedes the building coverages.' : 'Building Details is not below the location coverages.') + sectionNote(t), shot(ev, 'main', 'risk-details')); } },

  // Classification Details placement + Class Group hidden + Property Type prefilled read-only
  { re: /Classification Details section is displayed under the Building Additional Coverages/i, fn: ev => {
      const t = (snap(ev, 'main', 'risk-details') || {}).text || ''; if (!t) return R('BLOCKED', 'Risk Details not captured');
      const bd = idx(t, 'Building Details'), cd = idx(t, 'Classification Details'); const pt = fld(ev, 'main', 'risk-details', x => x.id === 'ddlPropertyType');
      const classGroup = /\nClass Group\s*\n/i.test(t) || !!fld(ev, 'main', 'risk-details', x => /ClassGroup/i.test(x.id));
      const want = acctType(ev) || (fld(ev, 'main', 'businessowners', x => x.id === 'ddlBusinessType') || {}).value;
      const bad = [cd < 0 && 'Classification Details not found', cd >= 0 && bd >= 0 && cd < bd && 'Classification Details above Building Details', classGroup && 'Class Group field shown', pt && want && pt.value !== want && `Property Type ${pt.value} (expected ${want})`, pt && !ro(pt) && 'Property Type editable', !pt && 'Property Type field not found'].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PARTIAL', (bad.length ? bad.join('; ') : `Classification Details below the building section, no Class Group, Property Type "${pt.value}" prefilled and read-only`) + '. Horizontal layout of the building fields needs a visual check (screenshot).' + sectionNote(t), shot(ev, 'main', 'risk-details')); } },

  // No classification additional coverages for the group
  { re: /no Classification Additional Coverages are available for/i, fn: ev => {
      const t = (snap(ev, 'main', 'risk-details') || {}).text || ''; if (!t) return R('BLOCKED', 'Risk Details not captured');
      const i = idx(t, 'Classification Coverages'); if (i < 0) return R('FAIL', 'Classification Coverages section not found', shot(ev, 'main', 'risk-details'));
      const after = t.slice(i).split(/To the best of my knowledge/i)[0].split('\n').map(s => s.trim()).filter(Boolean);
      const covs = after.filter(s => /^[A-Z][A-Za-z ,()'’&-]{3,80}$/.test(s) && !/^(Classification Coverages|Business Personal Property|Business Personal Property Limit|Yes|No|Limit|Deductible)$/i.test(s));
      return covs.length ? R('FAIL', 'Classification additional coverages offered: ' + covs.join('; '), shot(ev, 'main', 'risk-details'))
        : R('PARTIAL', 'Only Business Personal Property under Classification Coverages; no classification additional coverages offered. PolicyCenter comparison not run.', shot(ev, 'main', 'risk-details')); } },

  // Payroll Min/Max grid + minimum-payroll message - only when the class rates on Annual Payroll
  { re: /Payroll Min\/Max is displayed|minimum payroll amount is xxx/i, fn: ev => {
      const b = fld(ev, 'main', 'risk-details', x => x.id === 'txtLiabilityExposureBase');
      if (!b) return R('BLOCKED', 'Liability Exposure Base not captured');
      if (!/payroll/i.test(b.value || '')) return R('NOT_AUTOMATED', `The class used rates on "${b.value || 'blank'}", not Annual Payroll - needs a payroll-rated class for this group (none found in the class list used)`);
      const t = (snap(ev, 'main', 'risk-details') || {}).text || '';
      return /Payroll\s*(Min|Max)/i.test(t) ? R('PASS', 'Payroll Min/Max grid shown for Annual Payroll', shot(ev, 'main', 'risk-details')) : R('FAIL', 'Liability Exposure Base is Annual Payroll but no Payroll Min/Max grid shown', shot(ev, 'main', 'risk-details')); } },

  // PolicyCenter change on a WBX submission (Restaurants TC077, Wholesaler TC073, ...): Save Draft keeps WBX, Quote converts
  { re: /changed to Standard BOP submission and Standard BOP page headings and tabs are displayed on portal if any change is performed/i, fn: ev => {
      const p = ev.pcconvert && ev.pcconvert.pcConvert; if (!p) return R('BLOCKED', 'PolicyCenter conversion scenario did not run' + (ev.pcconvert && ev.pcconvert.error ? ': ' + ev.pcconvert.error : ''));
      if (p.error && !p.wbAfterQuote) return R('BLOCKED', 'PolicyCenter conversion: ' + p.error, shot(ev, 'pcconvert', 'risk-details'));
      const wf0 = (p.pcStart || {}).workflow, s = p.save || {}, q = p.quote || {}, wfS = (s.after || {}).workflow, wfQ = (q.after || {}).workflow;
      const bad = [];
      if (!/Express/i.test(wf0 || '')) bad.push(`PC Portal Workflow Type at start "${wf0 || 'blank'}" (expected WB Express)`);
      if (s.error) bad.push('Save Draft: ' + s.error); else if (!/Express/i.test(wfS || '')) bad.push(`after Save Draft (not rated) Portal Workflow Type "${wfS || 'blank'}" (expected still WBX)`);
      if (p.wbAfterSave && !p.wbAfterSave.wbx) bad.push(`after the unrated PC change WriteBiz opened ${p.wbAfterSave.url} (expected WriteBiz Express)`);
      if (q.error) bad.push('Quote: ' + q.error); else if (wfQ) bad.push(`after Quote (rated) Portal Workflow Type still "${wfQ}" (expected blank/null)`);
      if (!p.wbAfterQuote || p.wbAfterQuote.wbx) bad.push(`after the rated PC change WriteBiz opened ${(p.wbAfterQuote || {}).url || '?'}${p.wbAfterQuote && p.wbAfterQuote.wbxHeader ? ' with "WriteBiz Express" header' : ''} (expected Standard BOP)`);
      const ok = `PC ${p.submission}: Portal Workflow Type "${wf0}"; Business Description changed + Save Draft -> "${wfS}", WriteBiz still ${p.wbAfterSave && p.wbAfterSave.wbx ? 'WriteBiz Express' : '?'}; changed + Quote -> "${wfQ || 'blank'}", WriteBiz opened Standard BOP (${(p.wbAfterQuote || {}).url})`;
      return R(bad.length ? 'FAIL' : 'PASS', bad.length ? bad.join('; ') : ok + (q.messages && q.messages.length ? '. PC messages on Quote: ' + q.messages.slice(0, 3).join(' | ') : ''), shot(ev, 'pcconvert', 'wb-after-pc-quote') || shot(ev, 'pcconvert', 'risk-details')); } },
  { re: /quote\/issue the Standard BOP submission and the WriteBiz Express submission details remains unchanged/i, fn: ev => {
      const p = ev.pcconvert && ev.pcconvert.pcConvert; const sd = p && p.standard;
      if (!p || !p.wbAfterQuote || p.wbAfterQuote.wbx) return R('BLOCKED', 'Submission was not converted to Standard BOP by the PolicyCenter change (see the conversion case)');
      const bad = [];
      if (p.lostValues && p.lostValues.length) bad.push('WBX Policy Details values not found after conversion: ' + p.lostValues.join(', '));
      if (!sd) bad.push('standard BOP flow not run'); else if (sd.error) bad.push('standard BOP flow stopped: ' + sd.error);
      const done = sd ? `standard BOP tabs walked (${sd.milestones.join(' > ').slice(0, 300)}); quote ${sd.quoteNumber || '-'}; policy ${sd.policyNumber || 'not issued'}` : '';
      return R(bad.length ? 'FAIL' : sd.policyNumber ? 'PASS' : 'PARTIAL', (bad.length ? bad.join('; ') + '. ' : '') + done, shot(ev, 'pcconvert', 'standard-quoted') || shot(ev, 'pcconvert', 'wb-after-pc-quote')); } },
];

module.exports = { EXTRA };
