// WB Express page-detail probes (complete the PARTIAL cases): tab list, read-only fields, header styling, horizontal
// layout, tooltip text, forms-library link, building-field layout, classification read-only state, popup data retention.
// Each records into ev[key].probes.<name> via the shared safe() wrapper and never throws.
const path = require('path');

const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
async function safe(ev, key, name, fn) {
  ev[key].probes = ev[key].probes || {};
  try { ev[key].probes[name] = await fn(); } catch (e) { ev[key].probes[name] = { error: e.message.split('\n')[0] }; }
  return ev[key].probes[name];
}

// Position + state of the input/select that belongs to each label text (first visible match)
function fieldInfo(page, labels) {
  return page.evaluate(labels => {
    const vis = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const lc = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const out = {};
    const nodes = [...document.querySelectorAll('label, span, div, td, th, p')].filter(e => e.children.length <= 2 && vis(e));
    for (const want of labels) {
      const w = lc(want).replace(/[?*:]/g, '');
      const lab = nodes.find(e => lc(e.innerText).replace(/[?*:]/g, '') === w) || nodes.find(e => lc(e.innerText).replace(/[?*:]/g, '').startsWith(w));
      if (!lab) { out[want] = { found: false }; continue; }
      let ctl = null, a = lab;
      for (let i = 0; a && i < 6 && !ctl; i++, a = a.parentElement) {
        ctl = [...a.querySelectorAll('input:not([type=hidden]), select, textarea, .bootstrap-select button')].find(c => vis(c) || (c.tagName === 'SELECT' && c.closest('.bootstrap-select')));
      }
      const r = (ctl && ctl.closest('.bootstrap-select') ? ctl.closest('.bootstrap-select') : ctl || lab).getBoundingClientRect();
      const lr = lab.getBoundingClientRect();
      let sel = ctl && ctl.closest('.bootstrap-select') ? ctl.closest('.bootstrap-select').querySelector('select') : ctl;
      out[want] = { found: true, top: Math.round(lr.top + window.scrollY), left: Math.round(lr.left), ctlTop: Math.round(r.top + window.scrollY),
        value: sel ? (sel.tagName === 'SELECT' ? (sel.options[sel.selectedIndex] || {}).text : (sel.type === 'checkbox' || sel.type === 'radio') ? (sel.checked ? 'Yes' : 'No') : sel.value) : null,
        beside: !!ctl && Math.abs(r.top - lr.top) <= 20 && r.left > lr.left,
        disabled: sel ? !!(sel.disabled || sel.readOnly || sel.getAttribute('aria-readonly') === 'true' || sel.closest('[disabled]')) : null,
        textOnly: !sel };
    }
    return out;
  }, labels);
}
// fields share a row when their label tops are within 25px (horizontal layout)
// "horizontal layout" on WriteBiz = each label sits to the left of its control on the same line (label | field)
const sameRow = info => { const f = Object.values(info).filter(x => x.found); return f.length > 0 && f.every(x => x.beside || x.textOnly); };

// TC11: tabs present (UW absent) + read-only Primary Named Insured / Agency Code
async function policyDetails(page, t, ev, key) {
  return safe(ev, key, 'policyDetails', async () => {
    const tabs = await page.evaluate(() => [...document.querySelectorAll('.nav a, .nav-item, [role=tab], .ui-xcontrols-xajaxtab')].filter(e => e.offsetParent !== null).map(e => e.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean)).catch(() => []);
    const ro = await page.evaluate(() => {
      const res = [];
      const secs = [...document.querySelectorAll('div, fieldset, section')].filter(d => /^\s*(Primary Named Insured|Agency Information)/i.test((d.querySelector('h1,h2,h3,h4,h5,legend,.panel-title,.card-header') || {}).innerText || ''));
      for (const s of secs) for (const el of s.querySelectorAll('input:not([type=hidden]), select, textarea')) {
        if (el.offsetParent === null && !el.closest('.bootstrap-select')) continue;
        const sec = /Agency/i.test(s.innerText.slice(0, 40)) ? 'Agency' : 'Primary Named Insured';
        if (sec === 'Agency' && !/code/i.test(el.id + el.name)) continue;
        res.push({ sec, id: el.id, editable: !(el.disabled || el.readOnly) });
      }
      return res.slice(0, 40);
    }).catch(() => []);
    // try typing into the first one that claims to be editable - a real edit proves it is not read-only
    return { tabs: [...new Set(tabs)].slice(0, 20), readOnly: ro };
  });
}

// TC16: header styling + horizontal Business Operations fields; TC17 tooltip; TC22 forms library link
async function businessowners(page, t, ev, key) {
  return safe(ev, key, 'businessowners', async () => {
    const r = {};
    r.header = await page.evaluate(() => {
      const h = [...document.querySelectorAll('h1,h2,h3,h4,.page-header,.header,div,span')].find(e => /^WriteBiz\s*Express$/i.test(e.innerText.replace(/\s+/g, ' ').trim()) && e.offsetParent !== null && e.children.length <= 3);
      if (!h) return null;
      const parts = [...h.querySelectorAll('*')].filter(x => !x.children.length);
      const st = el => { const s = getComputedStyle(el); return { text: el.innerText.trim(), weight: s.fontWeight, style: s.fontStyle, color: s.color }; };
      return { whole: st(h), parts: parts.map(st) };
    }).catch(() => null);
    r.fields = await fieldInfo(page, ['Legal Entity', 'Year Business Started', 'Business Type', 'Terrorism Coverage Applies']);
    r.horizontal = sameRow(r.fields);
    // tooltip next to the BOP Coverage Level Information link: title / data-original-title / hover popover
    r.tooltip = await page.evaluate(() => {
      const link = [...document.querySelectorAll('a')].find(a => /BOP Coverage Level Information/i.test(a.innerText));
      if (!link) return null;
      let a = link.parentElement; const texts = [];
      for (let i = 0; a && i < 3; i++, a = a.parentElement) for (const e of a.querySelectorAll('[title], [data-original-title], [data-content], [data-bs-original-title], [data-tooltip]')) texts.push(e.getAttribute('data-original-title') || e.getAttribute('data-bs-original-title') || e.getAttribute('title') || e.getAttribute('data-content') || e.getAttribute('data-tooltip'));
      return texts.filter(Boolean).map(s => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    }).catch(() => null);
    if (!r.tooltip || !r.tooltip.some(x => /BOP Plus/i.test(x))) {
      const icon = page.locator('xpath=//a[contains(normalize-space(.),"BOP Coverage Level Information")]/following::*[self::i or self::span or self::img or self::a][1]').first();
      await icon.hover().catch(() => {}); await page.waitForTimeout(1200);
      const pop = await page.locator('.tooltip, .popover, [role=tooltip]').filter({ visible: true }).allInnerTexts().catch(() => []);
      r.tooltipHover = pop.map(norm);
    }
    // TC22 forms library
    const fl = page.getByRole('link', { name: /View Available Form Details/i }).first();
    if (await fl.isVisible().catch(() => false)) {
      const [pop] = await Promise.all([page.context().waitForEvent('page', { timeout: 20000 }).catch(() => null), fl.click().catch(() => {})]);
      if (pop) { await pop.waitForLoadState('load', { timeout: 30000 }).catch(() => {}); await pop.waitForTimeout(2000); const file = path.join(t.dir, 'forms-library-tab.png'); await pop.screenshot({ path: file }).catch(() => {}); r.formsLink = { newTab: true, url: pop.url(), title: await pop.title().catch(() => ''), body: norm(await pop.locator('body').innerText().catch(() => '')).slice(0, 300), file }; await pop.close().catch(() => {}); }
      else { r.formsLink = { newTab: false, url: page.url() }; if (!/CLBOPLite/i.test(page.url())) await page.goBack().catch(() => {}); }
    }
    return r;
  });
}

// TC38 building fields horizontal, TC43 Property Type / Class Group read-only
async function riskDetails(page, t, ev, key) {
  return safe(ev, key, 'riskDetails', async () => {
    const building = await fieldInfo(page, ['Building Description', 'Construction Type', 'Year of Construction', 'Roof Type']);
    const cls = await fieldInfo(page, ['Property Type', 'Class Group', 'Classification Description', 'Class Code']);
    return { building, buildingHorizontal: sameRow(building), cls };
  });
}

// TC33/TC40: values on Risk Details before the popup vs after Cancel (and after OK -> standard BOP, where present)
async function captureValues(page) {
  return page.evaluate(() => {
    const o = {};
    for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea')) {
      if (!el.id || /ddlState|ratingstates|Search|_input_search/i.test(el.id)) continue;
      const v = el.tagName === 'SELECT' ? ((el.options[el.selectedIndex] || {}).text || '') : el.value;
      if (v && v.trim() && !/^(select|nothing selected)/i.test(v.trim())) o[el.id] = v.trim();
    }
    return o;
  }).catch(() => ({}));
}

module.exports = { policyDetails, businessowners, riskDetails, captureValues, fieldInfo, sameRow };
