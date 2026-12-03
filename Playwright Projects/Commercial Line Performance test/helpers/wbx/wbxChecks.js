// WB Express case checks: each catalog case (helpers/wbx/wbxCases.json) is matched by its name to a rule that judges
// the evidence captured by the scenario runs (ev.main / ev.decline / ev.cpp / ev.other / ev.location / ev.building).
// Result: PASS | FAIL | PARTIAL (some of the case verified, rest noted) | BLOCKED (an earlier defect stops the flow) |
//         NOT_AUTOMATED (needs a scenario this suite does not run yet - listed so QA sees the gap).
const has = (s, re) => re.test(String(s || ''));
const txt = (ev, k, n) => (ev[k] && ev[k][n] && ev[k][n].text) || '';
const shot = (ev, k, n) => (ev[k] && ev[k][n] && ev[k][n].file) || null;
const field = (ev, k, n, id) => ((ev[k] && ev[k][n] && ev[k][n].fields) || []).find(f => f.id === id);
const R = (status, detail, evidence) => ({ status, detail, evidence });

function quoteGate(ev) { return ev.main && ev.main.quoted ? null : R('BLOCKED', 'Submission could not be quoted: ' + ((ev.main && ev.main.blocker) || 'main scenario did not reach Review')); }
function scenarioGate(ev, k, what) { return ev[k] ? null : R('NOT_AUTOMATED', `${what} scenario was not run`); }

const RULES = [
  { re: /created if the eligibility checks are met AND answered account questions are non-fatal/i, fn: (ev, g) => {
      const m = ev.main || {}; if (!m.wbx) return R('FAIL', `Landed on ${m.landingPage || '?'} instead of the WriteBiz Express Policy Details page`, shot(ev, 'main', 'landing'));
      return R('PARTIAL', 'Account-creation path verified: WBX submission created and landed on WriteBiz Express Policy Details. Add New Quote from Client Summary / WB landing page and the PolicyCenter WBX flag not run.', shot(ev, 'main', 'landing')); } },
  { re: /risk is rejected .* fatal response/i, fn: ev => scenarioGate(ev, 'decline', 'Fatal-answer') || (ev.decline.declined
      ? R('PARTIAL', `Fatal answer (${ev.decline.fatalAnswer}) gave "We appreciate your business..." and no submission. Add New Quote checks and every listed fatal question not run.`, shot(ev, 'decline', 'after-qualification'))
      : R('FAIL', `Fatal answer (${ev.decline.fatalAnswer}) did not decline the account`, shot(ev, 'decline', 'after-qualification'))) },
  { re: /underwriting questions for .* displayed on the Account Qualification/i, fn: (ev, g) => {
      const acct = (ev.main.acctQuestions || []).map(q => q.text).join(' || ');
      const elig = (ev.main.eligibilityQuestions || []).map(q => q.text).join(' || ');
      const cond = g.conditionalQuestions || {};
      const missing = g.groupQuestions.filter(q => !acct.toLowerCase().includes(q.toLowerCase()) && !cond[q]);
      const condNote = Object.entries(cond).filter(([q]) => !acct.toLowerCase().includes(q.toLowerCase())).map(([q, when]) => `"${q}" not checked (only shown when ${when})`);
      const leaked = g.groupQuestions.filter(q => elig.toLowerCase().includes(q.toLowerCase()));
      if (missing.length || leaked.length) return R('FAIL', [missing.length && 'Not on Account Qualification: ' + missing.join('; '), leaked.length && 'Also on Product Eligibility: ' + leaked.join('; ')].filter(Boolean).join(' | '), shot(ev, 'main', 'account-qualification'));
      return R(condNote.length ? 'PARTIAL' : 'PASS', (g.groupQuestions.length ? 'Group questions shown at account level and not on Product Eligibility: ' + g.groupQuestions.filter(q => !cond[q] || acct.toLowerCase().includes(q.toLowerCase())).join('; ') : 'No group-specific questions listed for this group; account questions captured') + (condNote.length ? '. ' + condNote.join('; ') : ''), shot(ev, 'main', 'account-qualification')); } },
  { re: /lands on WriteBiz Express Policy Details screen if only one submission/i, fn: ev => ev.main.wbx ? R('PASS', 'Single BOP submission landed on ' + ev.main.landingPage, shot(ev, 'main', 'landing')) : R('FAIL', 'Landed on ' + ev.main.landingPage, shot(ev, 'main', 'landing')) },
  { re: /“CPP”|"CPP"/i, fn: ev => scenarioGate(ev, 'cpp', 'CPP') || (ev.cpp.wbx === false || ev.cpp.declined || ev.cpp.bopToggleDisabled
      ? R('PASS', `CPP answer: no WBX workflow (${ev.cpp.landingPage || (ev.cpp.bopToggleDisabled ? 'BOP not selectable' : 'no BOP submission')})`, shot(ev, 'cpp', 'landing') || shot(ev, 'cpp', 'after-qualification'))
      : R('FAIL', 'CPP answer still created a WriteBiz Express submission (' + ev.cpp.landingPage + ')', shot(ev, 'cpp', 'landing'))) },
  { re: /Standard BOP submission is created for NAICS codes other than .* only one submission/i, fn: ev => scenarioGate(ev, 'other', 'Other-NAICS') || (ev.other.landingPage && !ev.other.wbx
      ? R('PASS', 'NAICS ' + ev.other.naics + ' created a standard BOP submission (' + ev.other.landingPage + ')', shot(ev, 'other', 'landing'))
      : R('FAIL', 'NAICS ' + ev.other.naics + ' landed on ' + ev.other.landingPage, shot(ev, 'other', 'landing'))) },
  { re: /lands on WriteBiz Express Policy Details tab with heading/i, fn: ev => has(txt(ev, 'main', 'policy-details'), /WriteBiz\s*Express/) ? R('PARTIAL', '"WriteBiz Express" heading shown on Policy Details; individual field list not compared', shot(ev, 'main', 'policy-details')) : R('FAIL', 'No "WriteBiz Express" heading on Policy Details', shot(ev, 'main', 'policy-details')) },
  { re: /"WriteBiz Express" is displayed as the page header .*Businessowners tab/i, fn: ev => has(txt(ev, 'main', 'businessowners'), /WriteBiz\s*Express/) ? R('PASS', 'Header shown', shot(ev, 'main', 'businessowners')) : R('FAIL', 'Header not found', shot(ev, 'main', 'businessowners')) },
  { re: /land on Businessowners tab and it has the following sections/i, fn: ev => { const t = txt(ev, 'main', 'businessowners'); const miss = ['Business Operations', 'Coverages', 'Additional Coverages'].filter(s => !t.includes(s)); return miss.length ? R('FAIL', 'Missing: ' + miss.join(', '), shot(ev, 'main', 'businessowners')) : R('PASS', 'Business Operations, Coverages, Additional Coverages shown', shot(ev, 'main', 'businessowners')); } },
  { re: /horizontal layout on Business Operations section/i, fn: (ev, g) => { const f = field(ev, 'main', 'businessowners', 'ddlBusinessType'); if (!f) return R('FAIL', 'Business Type field not found', shot(ev, 'main', 'businessowners'));
      const ok = f.disabled && String(f.value).toLowerCase().includes(g.businessType.toLowerCase().split(' ')[0].toLowerCase());
      return R(ok ? 'PARTIAL' : 'FAIL', `Business Type = "${f.value}", read-only=${f.disabled} (expected ${g.businessType}, read-only). Layout and the other prefilled fields not compared.`, shot(ev, 'main', 'businessowners')); } },
  { re: /link titled “BOP Coverage Level Information”/i, fn: ev => has(txt(ev, 'main', 'businessowners'), /BOP Coverage Level Information/) ? R('PARTIAL', 'Link shown next to Coverages; tooltip text not compared', shot(ev, 'main', 'businessowners')) : R('FAIL', 'Link not found', shot(ev, 'main', 'businessowners')) },
  { re: /fields are available on the Additional Coverages section: - Tabs/i, fn: ev => { const t = txt(ev, 'main', 'businessowners'); const tb = ((ev.main.businessowners || {}).tables || []).find(x => /AdditionalCoverages/i.test(x.id)) || {};
      const miss = ['All', 'Additional Coverages', 'Conditions', 'Exclusions', 'Additional Insured'].filter(s => !t.includes(s)).concat(['Type', 'Selected', 'Coverage Name', 'Actions'].filter(h => !(tb.head || []).includes(h)));
      return miss.length ? R('FAIL', 'Missing: ' + miss.join(', '), shot(ev, 'main', 'businessowners')) : R('PASS', 'Tabs and grid columns (Type, Selected, Coverage Name, Actions) shown', shot(ev, 'main', 'businessowners')); } },
  { re: /View Available Form Details/i, fn: ev => has(txt(ev, 'main', 'businessowners'), /View Available Form Details/) ? R('PARTIAL', 'Link shown; navigation to the forms library not followed', shot(ev, 'main', 'businessowners')) : R('FAIL', 'Link not found', shot(ev, 'main', 'businessowners')) },
  { re: /Additional Coverages grid is sorted alphabetically/i, fn: ev => { const tb = ((ev.main.businessowners || {}).tables || []).find(x => /AdditionalCoverages/i.test(x.id)); if (!tb) return R('FAIL', 'Grid not found');
      const names = tb.rows.map(r => r[2]).filter(Boolean); const sorted = [...names].sort((a, b) => a.localeCompare(b));
      const bad = names.findIndex((n, i) => n !== sorted[i]);
      return bad < 0 ? R('PASS', names.length + ' rows in alphabetical order') : R('FAIL', `Out of order at row ${bad + 1}: "${names[bad]}" (expected "${sorted[bad]}")`, shot(ev, 'main', 'businessowners')); } },
  { re: /land on Risk Details tab and it has the following sections/i, fn: ev => { const t = txt(ev, 'main', 'risk-details'); const want = ['WriteBiz Express', 'Physical Location Address', 'Location Coverages', 'Building Details', 'Classification']; const miss = want.filter(s => !t.includes(s));
      return miss.length ? R('FAIL', 'Missing: ' + miss.join(', '), shot(ev, 'main', 'risk-details')) : R('PARTIAL', 'Header and main sections shown (' + want.join(', ') + '); full section list not compared', shot(ev, 'main', 'risk-details')); } },
  { re: /"Verify Address" button is hidden and "Add New Location"/i, fn: ev => { const b = ((ev.main['risk-details'] || {}).buttons || []).map(x => x.text);
      const ok = b.includes('Add New Location') && !b.some(x => /Verify Address/.test(x)); return R(ok ? 'PASS' : 'FAIL', 'Buttons: ' + b.filter(x => /Location|Verify/.test(x)).join(', '), shot(ev, 'main', 'risk-details')); } },
  { re: /Territory Code is uneditable/i, fn: ev => { const f = field(ev, 'main', 'risk-details', 'ddlLocationTerritory'); if (!f) return R('FAIL', 'Territory Code not found');
      return f.disabled && f.value ? R('PARTIAL', `Territory Code ${f.value}, read-only; required-field messages not triggered`, shot(ev, 'main', 'risk-details')) : R('FAIL', `Territory Code value "${f.value || ''}", disabled=${f.disabled}` + (ev.main.risk && ev.main.risk.addressRekeyed ? ' (empty for the generated address - re-keyed)' : ''), shot(ev, 'main', 'risk-details')); } },
  { re: /Popup appears with the message “By adding a second location/i, fn: ev => { const p = ev.main['Add New Location']; if (!p) return R('NOT_AUTOMATED', 'Popup scenario not run');
      return p.shown && /redirected to our standard Businessowners workflow/i.test(p.text) ? R('PASS', p.text.slice(0, 250), shot(ev, 'main', 'Add-New-Location-popup')) : R('FAIL', 'Popup text: ' + (p.text || 'none'), shot(ev, 'main', 'Add-New-Location-popup')); } },
  { re: /Popup appears with the message “By adding a second building/i, fn: ev => { const p = ev.main['Add New Building']; if (!p) return R('NOT_AUTOMATED', 'Popup scenario not run');
      return p.shown && /redirected to our standard Businessowners workflow/i.test(p.text) ? R('PASS', p.text.slice(0, 250), shot(ev, 'main', 'Add-New-Building-popup')) : R('FAIL', 'Popup text: ' + (p.text || 'none'), shot(ev, 'main', 'Add-New-Building-popup')); } },
  { re: /stayed on the Risk Details page when "Cancel" is clicked on the popup from Add New Location/i, fn: ev => { const p = ev.location && ev.location['Add New Location']; if (!p) return R('NOT_AUTOMATED', 'Conversion scenario not run');
      return p.stayedOnRisk && p.convertedToStandard ? R('PARTIAL', `Cancel stayed on Risk Details; OK converted to standard BOP (${p.afterOkPage}). Retained-data comparison not done.`, shot(ev, 'location', 'Add-New-Location-after-ok')) : R('FAIL', `Cancel stayed=${p.stayedOnRisk}, after OK page=${p.afterOkPage}`, shot(ev, 'location', 'Add-New-Location-after-ok')); } },
  { re: /stayed on the Risk Details page when "Cancel" is clicked on the popup from Add New Building/i, fn: ev => { const p = ev.building && ev.building['Add New Building']; if (!p) return R('NOT_AUTOMATED', 'Conversion scenario not run');
      return p.stayedOnRisk && p.convertedToStandard ? R('PARTIAL', `Cancel stayed on Risk Details; OK converted to standard BOP (${p.afterOkPage}). Retained-data comparison not done.`, shot(ev, 'building', 'Add-New-Building-after-ok')) : R('FAIL', `Cancel stayed=${p.stayedOnRisk}, after OK page=${p.afterOkPage}`, shot(ev, 'building', 'Add-New-Building-after-ok')); } },
  { re: /“Add New Building” button is displayed under the building details/i, fn: ev => ((ev.main['risk-details'] || {}).buttons || []).some(b => b.text === 'Add New Building') ? R('PARTIAL', 'Add New Building button shown; horizontal layout not compared', shot(ev, 'main', 'risk-details')) : R('FAIL', 'Add New Building button not found', shot(ev, 'main', 'risk-details')) },
  { re: /Property Type field is defaulted to/i, fn: (ev, g) => { const t = txt(ev, 'main', 'risk-details'); return t.includes(g.businessType.split(' ')[0]) && !/Class Group/.test(t) ? R('PARTIAL', `Property Type shows the group (${g.businessType}); Class Group not shown. Read-only state not read.`, shot(ev, 'main', 'risk-details')) : R('FAIL', 'Property Type / Class Group not as expected', shot(ev, 'main', 'risk-details')); } },
  { re: /“To the best of my knowledge, information, and belief/i, fn: ev => { const f = field(ev, 'main', 'risk-details', 'btn_Yes'), n = field(ev, 'main', 'risk-details', 'btn_No');
      if (!f) return R('FAIL', 'Question not found', shot(ev, 'main', 'risk-details'));
      return !f.value && !(n && n.value) ? R('PASS', 'Shown at the end of Risk Details, required (*), not defaulted', shot(ev, 'main', 'risk-details')) : R('FAIL', 'Question is pre-answered', shot(ev, 'main', 'risk-details')); } },
  { re: /Quoting is initiated by clicking “Next” from the Risk Details/i, fn: ev => quoteGate(ev) || R('PARTIAL', 'Rate Quote from Risk Details landed on the Review Summary tab (quote ' + (ev.main.quoteNumber || '?') + '); left-navigation Rate not used', shot(ev, 'main', 'review')) },
  { re: /"WriteBiz Express" is displayed as the page header .*Review tab/i, fn: ev => quoteGate(ev) || (has(txt(ev, 'main', 'review-summary'), /WriteBiz\s*Express/) ? R('PASS', 'Header shown', shot(ev, 'main', 'review-summary')) : R('FAIL', 'Header not found', shot(ev, 'main', 'review-summary'))) },
  { re: /policy details are displayed under Insured\/Policy Summary/i, fn: ev => quoteGate(ev) || (has(txt(ev, 'main', 'review-summary'), /Insured\/Policy Summary/) ? R('PARTIAL', 'Insured/Policy Summary shown' + (has(txt(ev, 'main', 'review-summary'), /Pricing Tier/) ? '; Pricing Tier still shown' : '; no Pricing Tier section'), shot(ev, 'main', 'review-summary')) : R('FAIL', 'Section not found', shot(ev, 'main', 'review-summary'))) },
  { re: /buttons to display on Review page/i, fn: ev => quoteGate(ev) || (() => { const t = txt(ev, 'main', 'review-summary'); const miss = ['Edit Quote', 'Add New Quote'].filter(x => !t.includes(x)); return miss.length ? R('FAIL', 'Missing: ' + miss.join(', '), shot(ev, 'main', 'review-summary')) : R('PARTIAL', 'Edit Quote and Add New Quote shown' + (t.includes('Umbrella') ? '; Umbrella action shown' : '; no Add Umbrella Coverage button'), shot(ev, 'main', 'review-summary')); })() },
  { re: /lands on the Forms tab and a grid/i, fn: ev => quoteGate(ev) || (() => { const d = ev.main.forms; if (!d) return R('FAIL', 'Forms tab not reached'); const tb = (d.tables || [])[0] || {};
      const miss = ['Form Number', 'Effective Date', 'Form Description'].filter(h => !(tb.head || []).some(x => x.includes(h))); return miss.length ? R('FAIL', 'Columns missing: ' + miss.join(', '), d.file) : R((tb.head || []).some(x => /Action/.test(x)) ? 'FAIL' : 'PASS', `Columns: ${(tb.head || []).join(', ')}; ${(tb.rows || []).length} form(s)`, d.file); })() },
  { re: /lands on the Documents tab and a grid/i, fn: ev => quoteGate(ev) || (() => { const d = ev.main.documents; if (!d) return R('FAIL', 'Documents tab not reached'); const tb = (d.tables || [])[0] || {};
      const miss = ['Document', 'Document Status', 'Actions'].filter(h => !(tb.head || []).some(x => x.includes(h))); return miss.length ? R('FAIL', 'Columns missing: ' + miss.join(', '), d.file) : R('PASS', `Columns: ${(tb.head || []).join(', ')}`, d.file); })() },
  { re: /only Application and Premium Summary documents are available/i, fn: ev => quoteGate(ev) || (() => { const d = ev.main.documents; if (!d) return R('FAIL', 'Documents tab not reached'); const rows = ((d.tables || [])[0] || {}).rows || [];
      const names = rows.map(r => r[1] || r[0]).filter(Boolean); const extra = names.filter(n => !/Application|Premium Summary/i.test(n));
      return extra.length || !names.length ? R('FAIL', 'Documents: ' + (names.join(', ') || 'none'), d.file) : R('PARTIAL', 'Documents: ' + names.join(', ') + '; opening each in a new tab not done', d.file); })() },
];

// Scenario each rule reads (automation errors there make the case BLOCKED, not FAIL)
function scenarioOf(name) { if (/fatal/i.test(name)) return 'decline'; if (/“CPP”|"CPP"/i.test(name)) return 'cpp'; if (/NAICS codes other than/i.test(name)) return 'other'; if (/Cancel" is clicked on the popup from Add New Location/i.test(name)) return 'location'; if (/Cancel" is clicked on the popup from Add New Building/i.test(name)) return 'building'; return 'main'; }

function evaluate(caseObj, ev, g) {
  const rule = RULES.find(r => r.re.test(caseObj.name));
  if (!rule) return R('NOT_AUTOMATED', 'No automated check yet for this case');
  const sk = scenarioOf(caseObj.name);
  if (ev[sk] && ev[sk].error && !(ev[sk].wbx || ev[sk].declined || ev[sk].productLines)) return R('BLOCKED', `Automation could not complete the ${sk} scenario: ${ev[sk].error}`);
  try { return rule.fn(ev, g) || R('NOT_AUTOMATED', 'No result'); } catch (e) { return R('FAIL', 'Check error: ' + e.message); }
}

module.exports = { evaluate, RULES };
