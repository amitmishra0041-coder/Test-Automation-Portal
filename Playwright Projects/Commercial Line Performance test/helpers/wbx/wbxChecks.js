// WB Express case checks: each catalog case (helpers/wbx/wbxCases.json) is matched by its name to a rule that judges
// the evidence captured by the scenario runs (ev.main / ev.decline / ev.cpp / ev.other / ev.location / ev.building).
// Result: PASS | FAIL | PARTIAL (some of the case verified, rest noted) | BLOCKED (an earlier defect stops the flow) |
//         NOT_AUTOMATED (needs a scenario this suite does not run yet - listed so QA sees the gap).
const has = (s, re) => re.test(String(s || ''));
const txt = (ev, k, n) => (ev[k] && ev[k][n] && ev[k][n].text) || '';
const shot = (ev, k, n) => (ev[k] && ev[k][n] && ev[k][n].file) || null;
const field = (ev, k, n, id) => ((ev[k] && ev[k][n] && ev[k][n].fields) || []).find(f => f.id === id);
const { EXTRA } = require("./wbxChecksExtra");
const R = (status, detail, evidence) => ({ status, detail, evidence });

// "WriteBiz" bold, "Express" italic, colour #003C71 = rgb(0, 60, 113)
function headerRule(ev) { const h = ((ev.main && ev.main.probes && ev.main.probes.businessowners) || {}).header; if (!h) return null;
  const parts = h.parts.length ? h.parts : [h.whole]; const wb = parts.find(x => /WriteBiz/i.test(x.text)) || h.whole; const ex = parts.find(x => /Express/i.test(x.text)) || h.whole;
  const bold = Number(wb.weight) >= 600 || /bold/.test(wb.weight); const ital = ex.style === 'italic'; const col = [wb.color, ex.color].every(c => /rgb\(0, 60, 113\)/.test(c));
  const d = `WriteBiz weight ${wb.weight}, Express style ${ex.style}, colour ${wb.color}`;
  return bold && ital && col ? { ok: 'header style matches (' + d + ')' } : { bad: 'header style differs (' + d + '; expected bold / italic / #003C71)' }; }
function stuckGate(ev) { const i = ev.main && ev.main.issue; return i && i.error && /Issuance row .* never appeared/.test(i.error) ? R('BLOCKED', 'Approved in PolicyCenter but the submission never reached the WriteBiz issuance cart; PolicyCenter still shows "Quoted / Under UW Review"', shot(ev, 'main', 'after-issue')) : null; }
function quoteGate(ev) { return ev.main && ev.main.quoted ? null : R('BLOCKED', 'Submission could not be quoted: ' + ((ev.main && ev.main.blocker) || 'main scenario did not reach Review')); }
function scenarioGate(ev, k, what) { return ev[k] ? null : R('NOT_AUTOMATED', `${what} scenario was not run`); }

const RULES = [
  { re: /created if the eligibility checks are met AND answered account questions are non-fatal/i, fn: (ev, g) => {
      const m = ev.main || {}; if (!m.wbx) return R('FAIL', `Landed on ${m.landingPage || '?'} instead of the WriteBiz Express Policy Details page`, shot(ev, 'main', 'landing'));
      const done = ['account creation -> WriteBiz Express Policy Details'], bad = [], open = [];
      const gq = ev.addquote && ev.addquote.gridAddQuote;
      if (gq && gq.productLines) (gq.wbx ? done : bad).push('WB landing-page Add Quote (BOP only) -> ' + (gq.landing || '?') + (gq.wbx ? '' : ' (expected WriteBiz Express)'));
      else open.push('WB landing-page Add Quote not reached');
      const cs = ev.addquote && ev.addquote.csBopOnly;
      if (cs && cs.productLines) (cs.wbx ? done : bad).push('Client Summary Add New Quote (BOP only) -> ' + (cs.landing || '?') + (cs.wbx ? '' : ' (expected WriteBiz Express)'));
      else open.push('Client Summary Add New Quote (BOP only) not run');
      const pc = m.pc;
      if (pc && !pc.error && pc.workflow) (/WB Express/i.test(pc.workflow) ? done : bad).push(`PolicyCenter Portal Workflow Type "${pc.workflow}"` + (/WB Express/i.test(pc.workflow) ? '' : ' (expected WB Express)'));
      else open.push('PolicyCenter WBX flag not read' + (pc && pc.error ? ' (' + pc.error + ')' : ''));
      return R(bad.length ? 'FAIL' : open.length ? 'PARTIAL' : 'PASS', (bad.length ? bad.join('; ') + '. ' : '') + 'Verified: ' + done.join('; ') + (open.length ? '. Not verified: ' + open.join('; ') : '') + '.', shot(ev, 'main', 'landing')); } },
  { re: /risk is rejected .* fatal response/i, fn: (ev, g) => scenarioGate(ev, 'decline', 'Fatal-answer') || (() => {
      if (!ev.decline.declined) return R('FAIL', `Fatal answer (${ev.decline.fatalAnswer}) did not decline the account`, shot(ev, 'decline', 'after-qualification'));
      const tried = (ev.fatal && ev.fatal.tried) || []; const notDeclined = tried.filter(x => !x.declined && !x.error); const errs = tried.filter(x => x.error);
      const per = tried.map(x => `"${x.question}" = ${x.answer}: ${x.error ? 'not run (' + x.error.slice(0, 60) + ')' : x.declined ? 'declined' : 'NOT declined (' + (x.page || 'submission created') + ')'}`).join('; ');
      const base = `Fatal answer (${ev.decline.fatalAnswer}) declined`;
      if (notDeclined.length) return R('FAIL', base + '; group questions: ' + per, shot(ev, 'decline', 'after-qualification'));
      const listed = (g.groupQuestions || []).length;
      const anq = ev.decline.addNewQuoteShown; if (anq && ev.decline.addNewQuoteEnabled !== false) return R('FAIL', base + ' but "Add New Quote" is still offered (clickable) after the decline', shot(ev, 'decline', 'after-qualification'));
      if (anq) return R('PARTIAL', base + '; "Add New Quote" is still displayed on Client Summary but disabled (expected: not displayed) - confirm whether disabled is acceptable', shot(ev, 'decline', 'after-qualification'));
      return R(errs.length || (listed && !tried.length) || anq == null ? 'PARTIAL' : 'PASS', base + (tried.length ? '; each group question with its fatal answer: ' + per : listed ? '; per-question fatal runs not done' : '; no group-specific fatal questions for this group') + (anq === 0 ? '; "Add New Quote" not offered after the decline' : '; Add New Quote not checked'), shot(ev, 'decline', 'after-qualification')); })() },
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
  { re: /lands on WriteBiz Express Policy Details tab with (heading|top header)/i, fn: ev => { if (!has(txt(ev, 'main', 'policy-details'), /WriteBiz\s*Express/)) return R('FAIL', 'No "WriteBiz Express" heading on Policy Details', shot(ev, 'main', 'policy-details'));
      const p = pr(ev, 'main', 'policyDetails'); if (!p || p.error) return R('BLOCKED', 'Policy Details probe: ' + ((p && p.error) || 'not run'));
      const tabs = p.tabs.join(' | '); const miss = ['Policy Details', 'Businessowners', 'Risk Details', 'Rate', 'Review'].filter(x => !p.tabs.some(tb => tb.toLowerCase().startsWith(x.toLowerCase())));
      const uw = p.tabs.some(tb => /^(UW|Underwriting)\b/i.test(tb)); const editable = p.readOnly.filter(x => x.editable).map(x => x.sec + ':' + x.id);
      // Primary Named Insured renders as display text (not inputs) = read-only; Agency Code is txtProducerCode
      const code = field(ev, 'main', 'policy-details', 'txtProducerCode'); const pniText = /Primary Named Insured\s*\n[^\n]+/.test(txt(ev, 'main', 'policy-details'));
      if (!p.readOnly.length && pniText && code) { p.readOnly.push({ sec: 'Primary Named Insured', id: '(display text)', editable: false }, { sec: 'Agency', id: 'txtProducerCode', editable: !(code.disabled || code.readonly) }); if (!(code.disabled || code.readonly)) editable.push('Agency:txtProducerCode'); }
      const bad = [miss.length && 'Tabs missing: ' + miss.join(', '), uw && 'UW tab shown', editable.length && 'Editable read-only fields: ' + editable.join(', '), !p.readOnly.length && 'Primary Named Insured / Agency Code fields not found'].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PASS', (bad.length ? bad.join('; ') + ' | ' : '"WriteBiz Express" heading; ') + 'tabs: ' + tabs + '; ' + p.readOnly.length + ' Primary Named Insured / Agency Code field(s) read-only. PolicyCenter WBX flag step not checked here (see TC1).', shot(ev, 'main', 'policy-details')); } },
  { re: /"WriteBiz Express" is displayed as the page header .*Businessowners tab/i, fn: ev => has(txt(ev, 'main', 'businessowners'), /WriteBiz\s*Express/) ? R('PASS', 'Header shown', shot(ev, 'main', 'businessowners')) : R('FAIL', 'Header not found', shot(ev, 'main', 'businessowners')) },
  { re: /land on Businessowners tab and it has the following sections/i, fn: ev => { const t = txt(ev, 'main', 'businessowners'); const miss = ['Business Operations', 'Coverages', 'Additional Coverages'].filter(s => !t.includes(s)); return miss.length ? R('FAIL', 'Missing: ' + miss.join(', '), shot(ev, 'main', 'businessowners')) : R('PASS', 'Business Operations, Coverages, Additional Coverages shown', shot(ev, 'main', 'businessowners')); } },
  { re: /horizontal layout on Business Operations section/i, fn: (ev, g) => { const p = pr(ev, 'main', 'businessowners'); if (!p || p.error) return R('BLOCKED', 'Businessowners probe: ' + ((p && p.error) || 'not run'));
      const f = p.fields; const bt = f['Business Type'] || {}, tr = f['Terrorism Coverage Applies'] || {}, le = f['Legal Entity'] || {}, yr = f['Year Business Started'] || {};
      const bad = [];
      for (const [n, x] of Object.entries(f)) if (!x.found) bad.push(n + ' not found');
      if (le.found && !le.value) bad.push('Legal Entity not prefilled'); if (yr.found && !yr.value) bad.push('Year Business Started not prefilled');
      if (bt.found && !String(bt.value || '').toLowerCase().includes(g.businessType.split(' ')[0].toLowerCase())) bad.push(`Business Type = "${bt.value}" (expected ${g.businessType})`);
      if (bt.found && !(bt.disabled || bt.textOnly)) bad.push('Business Type is editable');
      if (tr.found && !/^yes/i.test(tr.value || '')) bad.push(`Terrorism Coverage Applies = "${tr.value}" (expected Yes)`);
      if (!p.horizontal) bad.push('fields are not on one row');
      const hb = headerRule(ev); if (hb && hb.bad) bad.push(hb.bad);
      const vals = Object.entries(f).map(([n, x]) => `${n}="${x.value || ''}"`).join(', ');
      return R(bad.length ? 'FAIL' : 'PASS', (bad.length ? bad.join('; ') + ' | ' : 'One row: ') + vals + (hb && hb.ok ? '; ' + hb.ok : ''), shot(ev, 'main', 'businessowners')); } },
  { re: /link titled “BOP Coverage Level Information”/i, fn: ev => { if (!has(txt(ev, 'main', 'businessowners'), /BOP Coverage Level Information/)) return R('FAIL', 'Link not found', shot(ev, 'main', 'businessowners'));
      const p = pr(ev, 'main', 'businessowners'); if (!p || p.error) return R('BLOCKED', 'Businessowners probe: ' + ((p && p.error) || 'not run'));
      const want = 'The BOP Plus endorsements include many additional, broadened and increased coverages'; const all = [...(p.tooltip || []), ...(p.tooltipHover || [])];
      const hit = all.find(x => x.includes(want)); const full = hit && /Please click on the BOP Coverage Level link for additional details/.test(hit);
      return R(full ? 'PASS' : 'FAIL', 'Link shown next to Coverages; tooltip ' + (hit ? (full ? 'text matches' : 'text differs: "' + hit.slice(0, 250) + '"') : 'not found' + (all.length ? ' (found: "' + all.join('" / "').slice(0, 200) + '")' : '')), shot(ev, 'main', 'businessowners')); } },
  { re: /fields are available on the Additional Coverages section: - Tabs/i, fn: ev => { const t = txt(ev, 'main', 'businessowners'); const tb = ((ev.main.businessowners || {}).tables || []).find(x => /AdditionalCoverages/i.test(x.id)) || {};
      const miss = ['All', 'Additional Coverages', 'Conditions', 'Exclusions', 'Additional Insured'].filter(s => !t.includes(s)).concat(['Type', 'Selected', 'Coverage Name', 'Actions'].filter(h => !(tb.head || []).includes(h)));
      return miss.length ? R('FAIL', 'Missing: ' + miss.join(', '), shot(ev, 'main', 'businessowners')) : R('PASS', 'Tabs and grid columns (Type, Selected, Coverage Name, Actions) shown', shot(ev, 'main', 'businessowners')); } },
  { re: /View Available Form Details/i, fn: ev => { if (!has(txt(ev, 'main', 'businessowners'), /View Available Form Details/)) return R('FAIL', 'Link not found', shot(ev, 'main', 'businessowners'));
      const f = (pr(ev, 'main', 'businessowners') || {}).formsLink; if (!f) return R('BLOCKED', 'Forms-link probe not run');
      const ok = f.newTab ? !/access-denied|denied|not found|404/i.test(f.url + ' ' + f.title + ' ' + f.body) && /form/i.test(f.url + ' ' + f.title + ' ' + f.body) : !/CLBOPLite/i.test(f.url) && /form/i.test(f.url);
      return R(ok ? 'PASS' : 'FAIL', `Link shown; clicking it opened ${f.newTab ? 'a new tab' : 'the same tab'}: ${f.url}${f.title ? ' ("' + f.title + '")' : ''}`, f.file || shot(ev, 'main', 'businessowners')); } },
  { re: /Additional Coverages grid is sorted alphabetically/i, fn: ev => { const tb = ((ev.main.businessowners || {}).tables || []).find(x => /AdditionalCoverages/i.test(x.id)); if (!tb) return R('FAIL', 'Grid not found');
      const names = tb.rows.map(r => r[2]).filter(Boolean); const sorted = [...names].sort((a, b) => a.localeCompare(b));
      const bad = names.findIndex((n, i) => n !== sorted[i]);
      return bad < 0 ? R('PASS', names.length + ' rows in alphabetical order') : R('FAIL', `Out of order at row ${bad + 1}: "${names[bad]}" (expected "${sorted[bad]}")`, shot(ev, 'main', 'businessowners')); } },
  { re: /land on Risk Details tab and it has the following sections/i, fn: ev => { const t = txt(ev, 'main', 'risk-details'); const want = ['WriteBiz Express', 'Physical Location Address', 'Location Coverages', 'Location Additional Coverages', 'Building Details', 'Building Coverages', 'Building Additional Coverages', 'Classification Details', 'Classification Coverages', 'Classification Additional Coverages']; const miss = want.filter(s => !t.toLowerCase().includes(s.toLowerCase()));
      const hb = headerRule(ev); const bad = [miss.length && 'Missing: ' + miss.join(', '), hb && hb.bad].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PASS', bad.length ? bad.join(' | ') : 'All 9 sections shown under the "WriteBiz Express" header' + (hb ? ' (' + hb.ok + ')' : ''), shot(ev, 'main', 'risk-details')); } },
  { re: /"Verify Address" button is hidden and "Add New Location"/i, fn: ev => { const b = ((ev.main['risk-details'] || {}).buttons || []).map(x => x.text);
      const ok = b.includes('Add New Location') && !b.some(x => /Verify Address/.test(x)); return R(ok ? 'PASS' : 'FAIL', 'Buttons: ' + b.filter(x => /Location|Verify/.test(x)).join(', '), shot(ev, 'main', 'risk-details')); } },
  { re: /Territory Code is uneditable/i, fn: ev => { const f = field(ev, 'main', 'risk-details', 'ddlLocationTerritory'); if (!f) return R('FAIL', 'Territory Code not found');
      return f.disabled && f.value ? R('PARTIAL', `Territory Code ${f.value}, read-only; required-field messages not triggered`, shot(ev, 'main', 'risk-details')) : R('FAIL', `Territory Code value "${f.value || ''}", disabled=${f.disabled}` + (ev.main.risk && ev.main.risk.addressRekeyed ? ' (empty for the generated address - re-keyed)' : ''), shot(ev, 'main', 'risk-details')); } },
  { re: /Popup appears with the message “By adding a second location/i, fn: ev => { const p = ev.main['Add New Location']; if (!p) return R('NOT_AUTOMATED', 'Popup scenario not run');
      return p.shown && /redirected to our standard Businessowners workflow/i.test(p.text) ? R('PASS', p.text.slice(0, 250), shot(ev, 'main', 'Add-New-Location-popup')) : R('FAIL', 'Popup text: ' + (p.text || 'none'), shot(ev, 'main', 'Add-New-Location-popup')); } },
  { re: /Popup appears with the message “By adding a second building/i, fn: ev => { const p = ev.main['Add New Building']; if (!p) return R('NOT_AUTOMATED', 'Popup scenario not run');
      return p.shown && /redirected to our standard Businessowners workflow/i.test(p.text) ? R('PASS', p.text.slice(0, 250), shot(ev, 'main', 'Add-New-Building-popup')) : R('FAIL', 'Popup text: ' + (p.text || 'none'), shot(ev, 'main', 'Add-New-Building-popup')); } },
  { re: /stayed on the Risk Details page when "Cancel" is clicked on the popup from Add New Location/i, fn: ev => { const p = ev.location && ev.location['Add New Location']; if (!p) return R('NOT_AUTOMATED', 'Conversion scenario not run');
      if (!p.stayedOnRisk || !p.convertedToStandard) return R('FAIL', `Cancel stayed=${p.stayedOnRisk}, after OK page=${p.afterOkPage}`, shot(ev, 'location', 'Add-New-Location-after-ok'));
      const ch = (p.retained || {}).changed || []; const miss = (p.carried || {}).missing || [];
      const bad = [ch.length && 'changed after Cancel: ' + ch.join('; '), miss.length && 'not carried into standard BOP: ' + miss.join('; ')].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PASS', `Cancel stayed on Risk Details with ${(p.retained || {}).before || 0} value(s) unchanged; OK converted to standard BOP (${p.afterOkPage}) and ${((p.carried || {}).checked || 0) - miss.length}/${(p.carried || {}).checked || 0} Risk Details value(s) found there` + (bad.length ? ' | ' + bad.join(' | ') : ''), shot(ev, 'location', 'Add-New-Location-after-ok')); } },
  { re: /stayed on the Risk Details page when "Cancel" is clicked on the popup from Add New Building/i, fn: ev => { const p = ev.building && ev.building['Add New Building']; if (!p) return R('NOT_AUTOMATED', 'Conversion scenario not run');
      if (!p.stayedOnRisk || !p.convertedToStandard) return R('FAIL', `Cancel stayed=${p.stayedOnRisk}, after OK page=${p.afterOkPage}`, shot(ev, 'building', 'Add-New-Building-after-ok'));
      const ch = (p.retained || {}).changed || []; const miss = (p.carried || {}).missing || [];
      const bad = [ch.length && 'changed after Cancel: ' + ch.join('; '), miss.length && 'not carried into standard BOP: ' + miss.join('; ')].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PASS', `Cancel stayed on Risk Details with ${(p.retained || {}).before || 0} value(s) unchanged; OK converted to standard BOP (${p.afterOkPage}) and ${((p.carried || {}).checked || 0) - miss.length}/${(p.carried || {}).checked || 0} Risk Details value(s) found there` + (bad.length ? ' | ' + bad.join(' | ') : ''), shot(ev, 'building', 'Add-New-Building-after-ok')); } },
  { re: /“Add New Building” button is displayed under the building details/i, fn: ev => { const has = ((ev.main['risk-details'] || {}).buttons || []).some(b => b.text === 'Add New Building'); if (!has) return R('FAIL', 'Add New Building button not found', shot(ev, 'main', 'risk-details'));
      const p = pr(ev, 'main', 'riskDetails'); if (!p || p.error) return R('BLOCKED', 'Risk Details probe: ' + ((p && p.error) || 'not run'));
      const pos = Object.entries(p.building).map(([k, v]) => k + (v.found ? '@' + v.top : ' not found')).join(', ');
      return R(p.buildingHorizontal ? 'PASS' : 'FAIL', `Add New Building shown; building fields ${p.buildingHorizontal ? 'on one row' : 'not on one row'} (${pos})`, shot(ev, 'main', 'risk-details')); } },
  { re: /Property Type field is defaulted to/i, fn: (ev, g) => { const t = txt(ev, 'main', 'risk-details'); const p = pr(ev, 'main', 'riskDetails'); if (!p || p.error) return R('BLOCKED', 'Risk Details probe: ' + ((p && p.error) || 'not run'));
      const pt = p.cls['Property Type'] || {}; const cg = p.cls['Class Group'] || {}; const rd = p.buildingHorizontal;
      const ptVal = pt.value || (t.match(/Property Type\s*\*?\s*\n\s*([^\n]+)/) || [])[1] || '';
      const bad = [!pt.found && 'Property Type not found', pt.found && !String(ptVal).toLowerCase().includes(g.businessType.split(' ')[0].toLowerCase()) && `Property Type = "${ptVal}" (expected ${g.businessType})`, pt.found && !(pt.disabled || pt.textOnly) && 'Property Type is editable', cg.found && 'Class Group is displayed', !rd && 'building fields not on one row', !/Classification Details/i.test(t) && 'Classification Details section not found'].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PASS', bad.length ? bad.join('; ') : `Property Type "${ptVal}" read-only; Class Group not shown; building fields on one row; Classification Details shown`, shot(ev, 'main', 'risk-details')); } },
  { re: /“To the best of my knowledge, information, and belief/i, fn: ev => { const f = field(ev, 'main', 'risk-details', 'btn_Yes'), n = field(ev, 'main', 'risk-details', 'btn_No');
      if (!f) return R('FAIL', 'Question not found', shot(ev, 'main', 'risk-details'));
      return !f.value && !(n && n.value) ? R('PASS', 'Shown at the end of Risk Details, required (*), not defaulted', shot(ev, 'main', 'risk-details')) : R('FAIL', 'Question is pre-answered', shot(ev, 'main', 'risk-details')); } },
  { re: /Quoting is initiated by clicking “Next” from the Risk Details/i, fn: ev => quoteGate(ev) || (() => { const n = ev.buildingcov && ev.buildingcov.navRate;
      const first = 'Rate Quote from Risk Details reached the Review Summary tab (quote ' + (ev.main.quoteNumber || '?') + ')';
      if (!n || n.error || !n.shown) return R('PARTIAL', first + '; left-navigation Rate ' + (n ? (n.error ? 'not run: ' + n.error : 'tab not found') : 'not run'), shot(ev, 'main', 'review'));
      return R(n.quoted ? 'PASS' : 'FAIL', first + '; left-navigation Rate ' + (n.quoted ? 'also quoted (Review reached)' : 'did not quote: stayed on ' + n.page + (n.messages.length ? ' - ' + n.messages.join(' / ').slice(0, 200) : '')), shot(ev, 'buildingcov', 'nav-rate') || shot(ev, 'main', 'review')); })() },
  { re: /"WriteBiz Express" is displayed as the page header .*Review tab/i, fn: ev => quoteGate(ev) || (has(txt(ev, 'main', 'review-summary'), /WriteBiz\s*Express/) ? R('PASS', 'Header shown', shot(ev, 'main', 'review-summary')) : R('FAIL', 'Header not found', shot(ev, 'main', 'review-summary'))) },
  { re: /policy details are displayed under Insured\/Policy Summary/i, fn: ev => quoteGate(ev) || (() => { const t = txt(ev, 'main', 'review-summary'); if (!/Insured\/Policy Summary/.test(t)) return R('FAIL', 'Insured/Policy Summary section not found', shot(ev, 'main', 'review-summary'));
      const bc = ((ev.main['review-summary'] || {}).fields || []).find(f => /Base Company/i.test(f.label || f.id)); const bcText = /Base Company|\nCompany\s*\n/i.test(t);
      const bcLocked = bc ? !!(bc.disabled || bc.readonly) : bcText; const tier = /Pricing Tier/i.test(t);
      const bad = [tier && 'Pricing Tier section still shown', !bcText && !bc && 'Base Company not shown', bc && !bcLocked && 'Base Company is editable'].filter(Boolean);
      return R(bad.length ? 'FAIL' : 'PASS', bad.length ? bad.join('; ') : `Insured/Policy Summary shown; Base Company ${bc ? 'field read-only (' + bc.value + ')' : 'shown as text (not editable)'}; no Pricing Tier section`, shot(ev, 'main', 'review-summary')); })() },
  { re: /buttons to display on Review page/i, fn: ev => quoteGate(ev) || (() => { const t = txt(ev, 'main', 'review-summary'); const want = [['Edit current quote', /Edit (current )?Quote/i], ['Add New Quote', /Add New Quote/i], ['Add Umbrella Coverage', /Umbrella/i]];
      const miss = want.filter(([, re]) => !re.test(t)).map(([n]) => n); return R(miss.length ? 'FAIL' : 'PASS', miss.length ? 'Missing: ' + miss.join(', ') : 'Edit Quote, Add New Quote and Umbrella action shown', shot(ev, 'main', 'review-summary')); })() },
  { re: /lands on the Forms tab and a grid/i, fn: ev => quoteGate(ev) || (() => { const d = ev.main.forms; if (!d) return R('FAIL', 'Forms tab not reached'); const tb = (d.tables || [])[0] || {};
      const miss = ['Form Number', 'Effective Date', 'Form Description'].filter(h => !(tb.head || []).some(x => x.includes(h))); return miss.length ? R('FAIL', 'Columns missing: ' + miss.join(', '), d.file) : R((tb.head || []).some(x => /Action/.test(x)) ? 'FAIL' : 'PASS', `Columns: ${(tb.head || []).join(', ')}; ${(tb.rows || []).length} form(s)`, d.file); })() },
  { re: /lands on the Documents tab and a grid/i, fn: ev => quoteGate(ev) || (() => { const d = ev.main.documents; if (!d) return R('FAIL', 'Documents tab not reached'); const tb = (d.tables || [])[0] || {};
      const miss = ['Document', 'Document Status', 'Actions'].filter(h => !(tb.head || []).some(x => x.includes(h))); return miss.length ? R('FAIL', 'Columns missing: ' + miss.join(', '), d.file) : R('PASS', `Columns: ${(tb.head || []).join(', ')}`, d.file); })() },
  { re: /only Application and Premium Summary documents are available/i, fn: ev => quoteGate(ev) || (() => { const d = ev.main.documents; if (!d) return R('FAIL', 'Documents tab not reached'); const rows = ((d.tables || [])[0] || {}).rows || [];
      const names = rows.map(r => r[1] || r[0]).filter(Boolean); const extra = names.filter(n => !/Application|Premium Summary/i.test(n));
      if (extra.length || !names.length) return R('FAIL', 'Documents: ' + (names.join(', ') || 'none'), d.file);
      const v = (pr(ev, 'main', 'documents') || {}).views || []; const notOpened = v.filter(x => !x.newTab).map(x => x.name || '?');
      if (!v.length) return R('FAIL', 'Documents: ' + names.join(', ') + '; no view icon found to open them', d.file);
      return R(notOpened.length ? 'FAIL' : 'PASS', 'Documents: ' + names.join(', ') + (notOpened.length ? '; did not open in a new tab: ' + notOpened.join(', ') : '; each opened in a new tab'), d.file); })() },

  // ---- interactive probes (wbxProbes.js) ----
  { re: /BOP flyer .* new browser tab when "BOP Coverage Level Information"/i, fn: ev => { const p = pr(ev, 'main', 'flyer'); if (!p || p.error) return R('BLOCKED', 'Flyer probe: ' + ((p && p.error) || 'not run'));
      if (!p.shown) return R('FAIL', 'BOP Coverage Level Information link not shown', shot(ev, 'main', 'businessowners'));
      if (p.newTab && /access-denied|denied|error/i.test(p.url)) return R('FAIL', 'Link opened a new tab but it shows ' + p.url + ' instead of the BOP flyer', p.file);
      return p.newTab ? R('PARTIAL', 'Link opened a new tab: ' + p.url + (p.contentType ? ' (' + p.contentType + ')' : '') + '. Logos on the flyer not compared - see screenshot.', p.file) : R('FAIL', 'Link did not open a new tab', shot(ev, 'main', 'businessowners')); } },
  { re: /coverages are sorted according to the filter tab/i, fn: ev => { const p = pr(ev, 'main', 'filterTabs'); if (!p || p.error) return R('BLOCKED', 'Filter-tab probe: ' + ((p && p.error) || 'not run'));
      const bad = []; const map = { 'Additional Coverages': /^Additional Coverages?$/i, Conditions: /^Conditions?$/i, Exclusions: /^Exclusions?$/i, 'Additional Insured Coverages': /^Additional Insured/i };
      for (const [tab, re] of Object.entries(map)) { const x = p[tab]; if (!x || !x.shown) { bad.push(tab + ' tab not shown'); continue; } const other = (x.types || []).filter(ty => !re.test(ty)); if (other.length) bad.push(`${tab} tab also lists ${other.join(', ')}`); }
      const all = p.All || {}; const summary = Object.entries(p).map(([k, v]) => `${k}: ${(v.names || []).length}`).join(', ');
      return bad.length ? R('FAIL', bad.join('; ') + ' (' + summary + ')', shot(ev, 'main', 'filter-tabs')) : R('PASS', 'Each filter tab lists only its own coverage type (' + summary + ')', shot(ev, 'main', 'filter-tabs')); } },
  { re: /minimum Business Personal Property \(BPP\) Limit is \$1,000.*No Building coverage/i, fn: ev => bppRule(ev, 'main') },
  { re: /minimum Business Personal Property \(BPP\) Limit is \$1,000.*added Building coverage/i, fn: ev => bppRule(ev, 'buildingcov') },
  { re: /spinner.*Validating and Quoting Submission/i, fn: ev => { const sp = ev.main && ev.main.spinner; if (!sp) return quoteGate(ev) || R('BLOCKED', 'Rate not clicked');
      if (!sp.seen) return R('FAIL', '"Validating and Quoting Submission" not seen while quoting (polled every 200ms)', shot(ev, 'main', 'review'));
      return sp.progressBar || sp.percent ? R('FAIL', 'Spinner shown but a progress bar/percentage was also displayed', shot(ev, 'main', 'review')) : R('PASS', '"Validating and Quoting Submission" spinner shown; no progress bar or percentage', shot(ev, 'main', 'review')); } },
  { re: /Rate tab is greyed out\/disabled/i, fn: ev => quoteGate(ev) || (() => { const p = pr(ev, 'main', 'review'); if (!p || p.error) return R('BLOCKED', 'Review probe: ' + ((p && p.error) || 'not run')); const n = p.rateNav || {};
      const dis = /disabled|inactive|grey|gray/i.test(n.cls || '') || n.disabledAttr || n.pointer === 'none' || Number(n.opacity) < 1;
      return R(dis && p.readOnly ? 'PASS' : 'FAIL', `Rate tab: class="${n.cls || ''}", pointer-events=${n.pointer}, opacity=${n.opacity}, color=${n.color}; "Read-Only" text ${p.readOnly ? 'shown' : 'not found'}`, shot(ev, 'main', 'review-state')); })() },
  { re: /Credit Slider and Next Steps/i, fn: ev => quoteGate(ev) || (() => { const p = pr(ev, 'main', 'review'); if (!p || p.error) return R('BLOCKED', 'Review probe: ' + ((p && p.error) || 'not run'));
      if (!p.creditSlider && p.promptPayerNotEligible) return R('BLOCKED', `Quote ${p.premium} is a minimum-premium policy - WriteBiz does not offer the credit slider for it; needs a larger risk`, shot(ev, 'main', 'review-state'));
      if (!p.creditSlider) return R('FAIL', `Credit slider not shown (premium ${p.premium}${p.promptPayerNotEligible ? ', minimum-premium policy' : ''}); Next Steps ${p.nextSteps ? 'shown' : 'missing'}`, shot(ev, 'main', 'review-state'));
      return p.premiumAfterSlide && p.premiumAfterSlide !== p.premium ? R('PASS', `Slider moved: premium ${p.premium} -> ${p.premiumAfterSlide}; Next Steps shown`, shot(ev, 'main', 'review-state')) : R('FAIL', `Slider shown but premium did not change (${p.premium} -> ${p.premiumAfterSlide})`, shot(ev, 'main', 'review-state')); })() },
  { re: /second premium below to Annual Premium value on review page when Prompt Payer/i, fn: ev => quoteGate(ev) || (() => { const p = pr(ev, 'main', 'review'); if (!p || p.error) return R('BLOCKED', 'Review probe not run');
      if (p.promptPayerNotEligible) return R('NOT_AUTOMATED', `This quote (${p.premium}) is under the Prompt Payer minimum premium - needs a higher-premium risk`, shot(ev, 'main', 'review-state'));
      return p.secondPremium ? R('PASS', 'Prompt Payer premium ' + p.secondPremium + ' shown below Term Premium ' + p.premium, shot(ev, 'main', 'review-state')) : R('FAIL', 'No Prompt Payer premium shown', shot(ev, 'main', 'review-state')); })() },
  { re: /tool tip message of “Premium if Prompt Payer Discount applies”/i, fn: ev => quoteGate(ev) || (() => { const p = pr(ev, 'main', 'review'); if (!p || p.error) return R('BLOCKED', 'Review probe not run');
      if (p.promptPayerNotEligible) return R('NOT_AUTOMATED', `This quote (${p.premium}) is under the Prompt Payer minimum premium - label not shown; needs a higher-premium risk`, shot(ev, 'main', 'review-state'));
      return /Prompt pay discount of up to 5%/i.test(p.promptPayerTooltip || '') ? R('PASS', 'Tooltip: ' + p.promptPayerTooltip, shot(ev, 'main', 'review-state')) : R('FAIL', 'Tooltip: ' + (p.promptPayerTooltip || 'none'), shot(ev, 'main', 'review-state')); })() },
  { re: /not eligible for the Prompt Payer Discount due to minimum premium/i, fn: ev => quoteGate(ev) || (() => { const p = pr(ev, 'main', 'review') || {};
      return p.promptPayerNotEligible ? R('PASS', 'Message shown under Submission Reminders for premium ' + p.premium, shot(ev, 'main', 'review-summary')) : R('NOT_AUTOMATED', 'Quote premium ' + p.premium + ' is above the minimum - message not expected for this risk', shot(ev, 'main', 'review-summary')); })() },
  { re: /Regenerate button is not displayed/i, fn: ev => quoteGate(ev) || (() => { const p = pr(ev, 'main', 'documents'); if (!p || p.error) return R('BLOCKED', 'Documents probe: ' + ((p && p.error) || 'not run'));
      return p.regenerate ? R('FAIL', 'Regenerate shown on the Documents grid', shot(ev, 'main', 'documents')) : R('PASS', 'No Regenerate action on the Documents grid', shot(ev, 'main', 'documents')); })() },
  { re: /“Email Selected” and “Download Selected” buttons are available/i, fn: ev => quoteGate(ev) || (() => { const p = pr(ev, 'main', 'documents'); if (!p || p.error) return R('BLOCKED', 'Documents probe: ' + ((p && p.error) || 'not run'));
      if (!p.after) return R('FAIL', 'No document checkbox found', shot(ev, 'main', 'documents'));
      const ok = p.before.email === false && p.before.download === false && p.after.email && p.after.download;
      return R(ok ? 'PASS' : 'FAIL', `Before selecting: Email=${p.before.email}, Download=${p.before.download}; after: Email=${p.after.email}, Download=${p.after.download}`, shot(ev, 'main', 'documents-selected')); })() },
  { re: /No Documents Available” message is displayed if No documents/i, fn: () => R('NOT_AUTOMATED', 'Needs DocRepo to return no documents (cannot be forced from the portal)') },
  { re: /lands on the “Review cart” page and submission is displayed under Submit Quote\(s\) For Approval/i, fn: ev => issueRule(ev, /Review Cart|Submit.*Approval/i, 'Review Cart opened and the quote was listed under Submit Quote(s) For Approval') },
  { re: /submit the quote for approval from review cart/i, fn: ev => issueRule(ev, /Approv/i, 'Quote submitted for approval from Review Cart') },
  { re: /submit for issuance and issue the submission/i, fn: ev => { const i = ev.main && ev.main.issue; if (!i) return quoteGate(ev) || R('NOT_AUTOMATED', 'Issuance not run (WBX_ISSUE=0)'); const sg = stuckGate(ev); if (sg) return sg;
      return i.policyNumber ? R('PASS', 'Issued: policy ' + i.policyNumber, shot(ev, 'main', 'after-issue')) : R('FAIL', 'Issuance failed: ' + (i.error || 'no policy number'), shot(ev, 'main', 'after-issue')); } },
  { re: /submission is created, quoted, submitted and issued on WB and all data entered on WB correctly mapped/i, fn: ev => { const i = ev.main && ev.main.issue; if (!i) return quoteGate(ev) || R('NOT_AUTOMATED', 'Issuance not run'); const sg = stuckGate(ev); if (sg) return sg;
      return i.policyNumber ? R('PARTIAL', 'Created, quoted, submitted and issued on WB (policy ' + i.policyNumber + '). PolicyCenter field mapping and the named PC transactions (change/cancel/reinstate/renewal) not automated.', shot(ev, 'main', 'after-issue')) : R('FAIL', 'Issuance failed: ' + (i.error || 'no policy number'), shot(ev, 'main', 'after-issue')); } },
  { re: /validation message on Policy Details page when Policy Term/i, fn: ev => { const p = pr(ev, 'location', 'policyTerm'); if (!p || p.error) return R('BLOCKED', 'Policy term probe: ' + ((p && p.error) || 'not run'));
      if (p.shown === false) return R('FAIL', 'Effective/expiration date fields not found on Policy Details');
      const parts = [`expiration after effective change ${p.expirationAfterEffChange} (expected ${p.expectedExpiration})`, `>90 days: "${p.msgOver90 || 'no message'}"`, `<30 days: "${p.msgUnder30 || 'no message'}"`, `>2 years: "${p.msgOver2y || 'no message'}"`];
      const ok = p.expirationAfterEffChange === p.expectedExpiration && p.msgOver90 && p.msgUnder30 && p.msgOver2y;
      return R(ok ? 'PASS' : 'FAIL', parts.join('; '), shot(ev, 'location', 'policy-term-over-90')); } },
  { re: /"Verify Address" button is displayed and user is required to click/i, fn: ev => { const p = pr(ev, 'buildingcov', 'address'); if (!p || p.error) return R('BLOCKED', 'Address probe: ' + ((p && p.error) || 'not run'));
      const ok = !p.verifyBefore && p.verifyAfterEdit && p.blockedWithoutVerify;
      return R(ok ? 'PASS' : 'FAIL', `Verify Address before edit: ${p.verifyBefore}; after editing Street: ${p.verifyAfterEdit}; leaving without verifying blocked: ${p.blockedWithoutVerify}${p.msgWithoutVerify ? ' ("' + p.msgWithoutVerify + '")' : ''}`, shot(ev, 'buildingcov', 'address-edited')); } },
  { re: /supplied address could not be properly validated/i, fn: ev => { const p = pr(ev, 'buildingcov', 'address'); if (!p || p.error) return R('BLOCKED', 'Address probe: ' + ((p && p.error) || 'not run'));
      return R(p.noHitMessage && p.blockedAfterNoHit ? 'PASS' : 'FAIL', `No-hit message ${p.noHitMessage ? 'shown' : 'not shown'}; continuing blocked: ${p.blockedAfterNoHit}. Messages: ${p.messages || '-'}`, shot(ev, 'buildingcov', 'address-no-hit')); } },
  { re: /Mortgagee Summary section below/i, fn: ev => mort(ev, p => [p.section && p.addNew && p.addExisting, `Mortgagee section ${p.section ? 'shown' : 'missing'}; Add New ${p.addNew}; Add Existing ${p.addExisting}`, 'mortgagee-section']) },
  { re: /columns in the grid of Mortgagee - Summary/i, fn: ev => mort(ev, p => { const want = ['Mortgagee Name', 'Mortgagee Type', 'Loan Number', 'Actions']; const miss = want.filter(w => !(p.columns || []).some(c => c.includes(w))); return [!miss.length, 'Columns: ' + ((p.columns || []).join(', ') || 'grid not found') + (miss.length ? '; missing ' + miss.join(', ') : ''), 'mortgagee-section']; }) },
  { re: /add new Mortgagee by clicking on Add New button/i, fn: ev => mort(ev, p => { const q = p.popup || {}; const added = (p.afterAdd || []).some(r => /WBX Test Bank/.test(r));
      return [q.shown && !q.hasLocation && !q.hasBuilding && added, `Popup ${q.shown ? 'shown' : 'not shown'}; Location field ${q.hasLocation ? 'shown' : 'not shown'}; Building field ${q.hasBuilding ? 'shown' : 'not shown'}; added to grid: ${added}${p.popupMessages ? ' (popup messages: ' + p.popupMessages + ')' : ''}`, 'mortgagee-added']; }) },
  { re: /add existing Mortgagee by clicking on Add Existing/i, fn: ev => mort(ev, p => { const q = p.addExistingPopup || {}; const e = p.editPopup || {};
      if (q.error) return [false, `Add Existing did not open the picker - WriteBiz showed: "${q.error}"`, 'mortgagee-add-existing'];
      const okPopup = q.shown && !q.hasLocation && !q.hasBuilding && !e.hasLocation && !e.hasBuilding;
      const picked = p.addExistingPicked ? `picked "${p.addExistingPicked}" - added to grid: ${p.addExistingAdded}` : 'no existing contact listed to pick';
      return [okPopup && !!p.addExistingAdded, `Add Existing popup ${q.shown ? 'shown' : 'not shown'} (Location ${q.hasLocation}, Building ${q.hasBuilding}); edit popup Location ${e.hasLocation}, Building ${e.hasBuilding}; ${picked}.`, p.addExistingPicked ? 'mortgagee-add-existing-picked' : 'mortgagee-add-existing', okPopup && !p.addExistingPicked]; }) },
  { re: /added Mortgagee in the grid has Edit and Delete icons/i, fn: ev => mort(ev, p => [p.rowIcons && p.editPopup && p.deleted, `Row actions: ${(p.rowIcons || []).join(', ') || 'none'}; edit opened: ${!!p.editPopup}; deleted: ${p.deleted}`, 'mortgagee-edit']) },
];

const pr = (ev, k, n) => ev[k] && ev[k].probes && ev[k].probes[n];
function bppRule(ev, k) {
  const p = pr(ev, k, 'bppMinimum'); if (!ev[k]) return R('NOT_AUTOMATED', k + ' scenario not run');
  if (!p || p.error) return R('BLOCKED', 'BPP probe: ' + ((p && p.error) || 'not run'));
  if (!p.shown) return R('FAIL', 'BPP Limit field not shown', shot(ev, k, 'risk-details'));
  const ok = /minimum Business Personal Property \(BPP\) Limit is \$1,000/i.test(p.message) && p.stayed;
  return R(ok ? 'PASS' : 'FAIL', `BPP ${p.entered} entered (default "${p.defaulted}"): message "${p.message || 'none'}"; stayed on Risk Details: ${p.stayed}${p.message ? '' : '. Messages: ' + p.allMessages}`, shot(ev, k, 'bppMinimum'));
}
function issueRule(ev, re, okText) {
  const i = ev.main && ev.main.issue; if (!i) return quoteGate(ev) || R('NOT_AUTOMATED', 'Issuance not run (WBX_ISSUE=0)');
  const m = (i.milestones || []).join(' > ');
  // Seen on every WBX submission in TEST (3002797781, 3002797854): UW issues approved + lock released in PolicyCenter, but
  // the submission stays "Quoted / Under UW Review" and never reaches the WriteBiz Buy Now (issuance) cart.
  if (i.error && /Issuance row .* never appeared/.test(i.error)) return R('BLOCKED', 'Approved in PolicyCenter (' + m + ') but the submission never reached the WriteBiz issuance cart; PolicyCenter still shows "Quoted / Under UW Review". Needs WBX approval-to-issuance confirmed with the WriteBiz team.', shot(ev, 'main', 'after-issue'));
  return (i.milestones || []).some(x => re.test(x)) || i.policyNumber ? R('PASS', okText + (m ? ' (' + m + ')' : ''), shot(ev, 'main', 'after-issue')) : R('FAIL', 'Stopped: ' + (i.error || m || 'no milestone'), shot(ev, 'main', 'after-issue'));
}
function mort(ev, fn) {
  if (!ev.buildingcov) return R('NOT_AUTOMATED', 'Building-coverage scenario not run');
  const p = pr(ev, 'buildingcov', 'mortgagee'); if (!p || p.error) return R('BLOCKED', 'Mortgagee probe: ' + ((p && p.error) || 'not run'));
  const [ok, detail, s, partial] = fn(p); return R(ok ? (partial ? 'PARTIAL' : 'PASS') : 'FAIL', detail, shot(ev, 'buildingcov', s) || shot(ev, 'buildingcov', 'mortgagee-section'));
}

// Generic: "as per PM / following sections" steps list the expected items as bullets - check each is on the screen.
const STATES = /Alabama|Arizona|Delaware|Georgia|Iowa|Illinois|Indiana|Maine|Maryland|Michigan|North Carolina|Nebraska|New Hampshire|New Mexico|Ohio|South Carolina|South Dakota|Tennessee|Texas|Utah|Virginia|Wisconsin|Kentucky|New York|New Jersey/i;
// Expected items listed as bullets in a case step (not the shared "following sections" step). Conditional (*), other-state
// and "(Conditional ...)" items are skipped; "Label: a, b, c" bullets are split into their items.
function listedItems(c, state = 'PA') {
  const out = [];
  for (const st of c.steps || []) {
    const s = String(st.step || '');
    if (!s.includes('•') || /following sections/i.test(s) || !/as per|Coverages|Additional Insured|Conditions|Exclusions/i.test(s)) continue;
    for (let b of s.split('•').slice(1)) {
      b = b.split(/\r?\n\s*\(/)[0].replace(/\s+/g, ' ').trim();
      if (/\(Conditional/i.test(b)) continue;
      b = b.replace(/\((suggested)\)/ig, '').trim();
      const m = b.match(/^(Additional Coverages|Additional Insured|Conditions|Exclusions)\s*:\s*(.*)$/i);
      const parts = m ? m[2].split(m[2].includes(';') ? ';' : /,(?![^()]*\))/).map(x => x.trim()).map(x => /Additional Insured/i.test(m[1]) && !/^Additional Insured|^Government/i.test(x) ? 'Additional Insured - ' + x : x) : [b];
      for (let p of parts) {
        p = p.replace(/\s*\([^)]*\)\s*$/, '').trim();
        if (!p || p.endsWith('*') || p.length > 110) continue;
        const home = { PA: /Pennsylvania/i, DE: /Delaware/i, WI: /Wisconsin/i, MI: /Michigan/i, MD: /Maryland/i, OH: /Ohio/i }[String(process.env.TEST_STATE || state || 'PA').toUpperCase()] || /Pennsylvania/i;
        if ((STATES.test(p) || /Pennsylvania/i.test(p)) && !home.test(p)) continue;
        out.push(p);
      }
    }
  }
  return [...new Set(out)];
}
const page4 = section => /Risk Details/i.test(section) ? 'risk-details' : /BOP Cov|Businessowners/i.test(section) ? 'businessowners' : null;
const loose = s => s.toLowerCase().replace(/[‘’'`]/g, "'").replace(/[–—-]/g, '-').replace(/[^a-z0-9'-]+/g, ' ').replace(/\s*-\s*/g, ' - ').trim();
function genericList(c, ev) {
  const items = listedItems(c); const pg = page4(c.section || '');
  if (!items.length || !pg || !ev.main || !ev.main[pg]) return null;
  const sing = s => loose(s).replace(/(\w{3,})s\b/g, '$1'); // "Loss Payables Clauses" vs "Loss Payable Clauses"
  const hay = sing(ev.main[pg].text || '');
  // state-specific coverages: missing on a state where they do not apply is expected, not a FAIL
  const st = String(process.env.TEST_STATE || 'PA').toUpperCase();
  const STATE_ONLY = [[/mine subsidence/i, ['PA', 'OH', 'IL', 'IN', 'KY', 'WV']], [/colorado/i, ['CO']], [/stop gap/i, ['OH', 'ND', 'WA', 'WY']]];
  const notHere = i => STATE_ONLY.some(([re, ss]) => re.test(i) && !ss.includes(st));
  const miss = items.filter(i => !hay.includes(sing(i)) && !notHere(i));
  return miss.length ? R('FAIL', `${items.length - miss.length}/${items.length} listed coverages shown on ${pg}. Missing: ${miss.join('; ')}`, shot(ev, 'main', pg))
    : (() => {
      const cd = (ev.buildingcov && ev.buildingcov.probes && ev.buildingcov.probes.cards) || null;
      const listed = `All ${items.length} listed coverages shown on ${pg} (${items.join('; ').slice(0, 300)})`;
      if (!cd || cd.error) return R('PARTIAL', listed + '. Card buttons not exercised' + (cd && cd.error ? ' (' + cd.error + ')' : '') + '; PolicyCenter sync not checked.', shot(ev, 'main', pg));
      const c = cd.collapse || {}, a = cd.add || {}, rm = cd.remove || {};
      const bad = [a.found === false && 'no addable coverage card found', a.coverage && a.added === false && `adding ${a.label || a.coverage} did not select it`, a.coverage && rm.removed === false && `removing ${a.label || a.coverage} did not deselect it`].filter(Boolean);
      const done = `collapse/expand ${c.works ? 'works (' + (c.card || 'card') + ')' : 'needs manual check (no card collapsed when its header was clicked)'}; added ${a.label || a.coverage || '-'}${a.popup ? ' (popup filled + saved)' : ''} and removed it`;
      // PolicyCenter: the quoted main submission read back from PC (Businessowners / Locations / Buildings and Classifications)
      const pc = ev.main && ev.main.pc; const pcHay = pc && !pc.error ? sing(Object.values(pc.screens || {}).join('\n')) : null;
      const inPc = pcHay ? items.filter(i => pcHay.includes(sing(i))) : [];
      const pcNote = !pcHay ? 'PolicyCenter sync not checked (' + ((pc && pc.error) || 'main submission not read in PolicyCenter') + ')'
        : `PolicyCenter (${pc.submission}): ${inPc.length}/${items.length} listed coverages also shown` + (inPc.length < items.length ? ' - not in PC: ' + items.filter(i => !inPc.includes(i)).join('; ').slice(0, 250) + ' (expected if not selected on this quote)' : '');
      const ok = !bad.length && c.works && pcHay;
      return R(bad.length ? 'FAIL' : ok ? 'PASS' : 'PARTIAL', listed + '. ' + (bad.length ? bad.join('; ') : done) + '. ' + pcNote + '.', shot(ev, 'buildingcov', 'card-added') || shot(ev, 'main', pg));
    })();
}

// Coverage-term defaults: "Term – defaulted to Value" pairs. On WriteBiz each dropdown renders its options and then the
// selected value, so the selected value is the first option line that repeats after the term's label.
function defaults(c, ev) {
  const s = ((c.steps || []).map(x => x.step).join('\n') + '\n' + c.name).replace(/(^|\s)o\s+(?=[A-Z])/g, '\n');
  const pairs = [...new Map([...s.matchAll(/([A-Z][A-Za-z/ ]{3,60}?)\s*[–-]\s*defaulted to\s*[“"]?([^.”"\n]+?)[”"]?\s*(?:\.|\n|$)/g)].map(m => [m[1].trim(), m[2].trim()])).entries()];
  if (!pairs.length || !ev.main || !ev.main.businessowners) return null;
  const t = ev.main.businessowners.text || '';
  const conv = v => v.replace(/\$?(\d+)M\b/, (_, n) => (Number(n) * 1e6).toLocaleString('en-US')).replace(/\$/g, '').trim();
  const res = pairs.map(([term, val]) => {
    const want = conv(val); const m = t.match(new RegExp('(^|\\n)[ \\t]*' + term.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '[ \\t]*\\*?[ \\t]*\\r?\\n'));
    const fl = (ev.main.businessowners.fields || []).find(x => x.tag === 'select' && x.label && loose(x.label) === loose(term));
    let got = fl ? fl.value : null;
    if (got == null && m) { const seg = t.slice(m.index + m[0].length, m.index + m[0].length + 600).split('\n').map(x => x.trim()).filter(Boolean); const seen = new Set(); for (const x of seg) { if (seen.has(x)) { got = x; break; } seen.add(x); } if (got == null && seg.length && !pairs.some(([p]) => loose(p) === loose(seg[0])) && !/Limit|Deductible Type|Level$/i.test(seg[0])) got = seg[0] + ' (only option)'; }
    return { term, want, got, ok: got != null && got.replace(/ \(only option\)$/, '') === want };
  });
  const bad = res.filter(r => !r.ok);
  // dropdown values not captured (page text only shows the next label) - an automation gap, not a WriteBiz defect
  if (bad.length && bad.every(r => r.got == null)) return R('BLOCKED', 'Coverage-term dropdown values could not be read from the Businessowners page: ' + bad.map(r => r.term).join(', '), shot(ev, 'main', 'businessowners'));
  return R(bad.length ? 'FAIL' : 'PASS', res.map(r => `${r.term}: ${r.got == null ? 'not found' : r.got} (expected ${r.want})`).join('; '), shot(ev, 'main', 'businessowners'));
}

// Scenario each rule reads (automation errors there make the case BLOCKED, not FAIL)
function scenarioOf(name) { if (/fatal/i.test(name)) return 'decline'; if (/“CPP”|"CPP"/i.test(name)) return 'cpp'; if (/NAICS codes other than/i.test(name)) return 'other'; if (/Cancel" is clicked on the popup from Add New Location/i.test(name)) return 'location'; if (/Cancel" is clicked on the popup from Add New Building/i.test(name)) return 'building';
  if (/Mortgagee|added Building coverage/i.test(name)) return 'buildingcov'; if (/Policy Term/i.test(name)) return 'location'; if (/Verify Address|could not be properly validated/i.test(name)) return 'buildingcov'; return 'main'; }

function evaluate(caseObj, ev, g) {
  const rule = RULES.find(r => r.re.test(caseObj.name)) || EXTRA.find(r => r.re.test(caseObj.name));
  if (!rule) {
    try { const d = /defaulted/i.test(caseObj.name) && defaults(caseObj, ev); if (d) return d; const gl = genericList(caseObj, ev); if (gl) return gl; } catch (e) { return R('FAIL', 'Check error: ' + e.message); }
    // Case Automation: an approved (reviewed) AI-written check for this story's case
    const ca = g && g.story && require('../caseAuto/rules').approvedFor(g.story, caseObj);
    if (ca) return require('../caseAuto/rules').judge(ca, ev, g, caseObj);
    return R('NOT_AUTOMATED', notAutomatedReason(caseObj.name));
  }
  const sk = scenarioOf(caseObj.name);
  // main submission never created (WriteBiz sent the account back to the dashboard, both attempts): every main-scenario
  // screen check has nothing to look at - BLOCKED, not FAIL (TC1/TC4 keep their own landing-page verdict)
  if (sk === 'main' && ev.main && !ev.main.wbx && !ev.main.declined && /dashboard/i.test(String(ev.main.landingPage || '')) && !/created if the eligibility checks are met|lands on WriteBiz Express Policy Details screen if only one/i.test(caseObj.name))
    return R('BLOCKED', 'Main WriteBiz Express submission was not created: after account creation WriteBiz returned to the dashboard (' + (ev.main.blocker || ev.main.landingPage) + ')');
  if (ev[sk] && ev[sk].error && !(ev[sk].wbx || ev[sk].declined || ev[sk].productLines)) return R('BLOCKED', `Automation could not complete the ${sk} scenario: ${ev[sk].error}`);
  try { return rule.fn(ev, g, caseObj) || R('NOT_AUTOMATED', 'No result'); } catch (e) { return R('FAIL', 'Check error: ' + e.message); }
}

function notAutomatedReason(n) {
  if (/PolicyCenter|Policy Center|PC/i.test(n)) return 'Needs a PolicyCenter-side change/check not automated yet';
  if (/multiple submissions|WB Landing page|Add Quote/i.test(n)) return 'Needs the multi-submission / Add Quote path (not automated yet)';
  if (/ANI, DBA, Premium Finance/i.test(n)) return 'Needs ANI/DBA/Premium Finance contact add/edit/remove (not automated yet)';
  if (/schedule items/i.test(n)) return 'Needs a schedule-item coverage add/edit/remove (not automated yet)';
  return 'No automated check yet for this case';
}

module.exports = { evaluate, RULES, listedItems };
