// Capture what a WriteBiz screen shows (headings, fields, buttons, links, messages) as JSON + a full-page screenshot.
// Used by the WB Express exploration run and as evidence in the WB Express result documents.
const fs = require('fs');
const path = require('path');

async function snapshot(page, dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const data = await page.evaluate(() => {
    const vis = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const t = el => (el.innerText || el.value || '').replace(/\s+/g, ' ').trim();
    const labelFor = el => {
      if (el.id) { const l = document.querySelector(`label[for="${el.id}"]`); if (l && t(l)) return t(l); }
      const g = el.closest('.form-group, .col, td, .row'); const l = g && g.querySelector('label'); if (l && t(l)) return t(l);
      // coverage-term dropdowns (bootstrap-select): the label sits in an ancestor beside the select's wrapper
      let a = el.parentElement;
      for (let i = 0; a && i < 6; i++, a = a.parentElement) {
        const c = [...a.querySelectorAll('label, .control-label, .term-label, span.label, div.label')].find(x => !x.contains(el) && t(x) && !x.querySelector('select'));
        if (c) return t(c);
      }
      return el.getAttribute('aria-label') || el.name || '';
    };
    return {
      url: location.href, title: document.title,
      headings: [...document.querySelectorAll('h1,h2,h3,h4,h5,.panel-title,.card-header,.section-title,legend')].filter(vis).map(t).filter(Boolean).slice(0, 80),
      fields: [...document.querySelectorAll('input:not([type=hidden]),select,textarea')].filter(el => vis(el) || (el.tagName === 'SELECT' && el.closest('.bootstrap-select') && vis(el.closest('.bootstrap-select')))).map(el => ({
        id: el.id, name: el.name, tag: el.tagName.toLowerCase(), type: el.type, label: labelFor(el).slice(0, 150),
        value: el.tagName === 'SELECT' ? (el.options[el.selectedIndex] || {}).text : (el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value),
        options: el.tagName === 'SELECT' ? [...el.options].map(o => o.text.trim()).slice(0, 40) : undefined,
        disabled: el.disabled, readonly: el.readOnly, required: el.required || el.getAttribute('aria-required') === 'true',
      })).slice(0, 400),
      buttons: [...document.querySelectorAll('button, input[type=button], input[type=submit], a.btn')].filter(vis).map(el => ({ text: t(el).slice(0, 60), id: el.id, title: el.title, disabled: el.disabled })).filter(b => b.text || b.title).slice(0, 120),
      links: [...document.querySelectorAll('a')].filter(vis).map(a => ({ text: t(a).slice(0, 80), href: a.getAttribute('href'), title: a.title })).filter(a => a.text || a.title).slice(0, 120),
      messages: [...document.querySelectorAll('.alert, .validation-summary-errors, .field-validation-error, .error, .text-danger, .modal.show .modal-body, #dgic-status-message')].filter(vis).map(t).filter(Boolean).slice(0, 30),
      tables: [...document.querySelectorAll('table')].filter(vis).map(tb => ({ id: tb.id, head: [...tb.querySelectorAll('th')].map(t), rows: [...tb.querySelectorAll('tbody tr')].slice(0, 60).map(tr => [...tr.cells].map(t)) })).slice(0, 20),
      text: document.body.innerText.replace(/[ \t]+/g, ' ').slice(0, 80000),
    };
  }).catch(e => ({ error: e.message }));
  const base = path.join(dir, name.replace(/[^\w.-]+/g, '_'));
  fs.writeFileSync(base + '.json', JSON.stringify(data, null, 2));
  await page.screenshot({ path: base + '.png', fullPage: true }).catch(() => {});
  return data;
}

module.exports = { snapshot };
