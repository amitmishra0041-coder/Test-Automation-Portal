// WB Express (ABP-1814/1817/1820/1823/1824): read and answer WriteBiz question forms generically.
// Account Qualification and Product Eligibility render each question as a row holding one of
//   select#xddl_Question_...  |  radio input[name^="rdo_Question_"] (labels .btn Yes/No)  |  input#txt_Question_...
// The question text is the row's label. Answers are given by question-text snippet; anything not named gets a
// non-fatal default (see DEFAULT_YES). Conditional questions appear after an answer, so answerAll() loops until stable.

const DEFAULT_YES = [
  /active business operation/i, /always carried insurance/i, /best of my knowledge/i, /certify/i,
  /burglar alarm/i, /pest control/i, /protection class 8 or better/i, /sprinkler/i, /open and operating year-round/i, /fenced-in/i, /policy in place to ensure no storage/i,
];

async function readQuestions(page) {
  return page.evaluate(() => {
    const vis = el => { if (!el) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const rowOf = el => el.closest('.form-group, .question-row, .row, tr') || el.parentElement;
    const textOf = row => {
      const lab = row.querySelector('label:not(.btn), .control-label, .question-text, span.lbl, legend');
      return ((lab && lab.innerText) || row.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 400);
    };
    const out = []; const seen = new Set();
    document.querySelectorAll('select[id*="_Question_"], input[type="radio"][name*="_Question_"], input[id^="txt_Question_"], textarea[id*="_Question_"]').forEach(el => {
      const key = el.type === 'radio' ? el.name : el.id;
      if (!key || seen.has(key)) return; // a hidden stale copy (left behind by a panel reload) must not hide the visible one
      let shown = vis(el);
      if (el.type === 'radio') shown = [...document.getElementsByName(el.name)].some(r => vis(r) || vis(document.querySelector(`label[for="${r.id}"]`)) || vis(r.closest('label')));
      if (!shown) return; seen.add(key);
      const row = rowOf(el);
      const q = { key, type: el.tagName === 'SELECT' ? 'select' : el.type === 'radio' ? 'radio' : 'text', text: textOf(row) };
      if (q.type === 'select') { q.options = [...el.options].map(o => ({ v: o.value, t: o.text.trim() })); q.value = el.value; q.disabled = el.disabled; }
      else if (q.type === 'radio') { const rs = [...document.getElementsByName(el.name)]; q.options = rs.map(r => ({ v: r.value, t: (document.querySelector(`label[for="${r.id}"]`)?.innerText || r.value).trim(), id: r.id })); q.value = (rs.find(r => r.checked) || {}).value || ''; }
      else { q.value = el.value; q.disabled = el.disabled || el.readOnly; }
      out.push(q);
    });
    return out;
  });
}

function pickAnswer(q, answers) {
  for (const [snip, ans] of answers) if ((snip instanceof RegExp ? snip.test(q.text) : q.text.toLowerCase().includes(String(snip).toLowerCase()))) return ans;
  if (q.type === 'radio') return DEFAULT_YES.some(r => r.test(q.text)) ? 'Yes' : 'No';
  if (q.type === 'select') {
    if (/BOP or CPP/i.test(q.text)) return 'BOP';
    if (/power units/i.test(q.text)) return 'N/A, no CA';
    if (/number of employees/i.test(q.text)) return 'N/A, no WC';
    if (/subcontracted/i.test(q.text)) return '0-15';
    const first = (q.options || []).find(o => o.v && o.v.trim());
    return first ? first.t : null;
  }
  if (q.type === 'text') return /sales|revenue|receipts/i.test(q.text) ? '45555' : (/square f/i.test(q.text) ? '2000' : '1');
  return null;
}

async function setAnswer(page, q, ans) {
  if (ans == null) return false;
  if (q.type === 'select') {
    const o = q.options.find(o => o.t === ans) || q.options.find(o => o.t.toLowerCase().includes(String(ans).toLowerCase())) || q.options.find(o => o.v === ans);
    if (!o) return false;
    if (q.value === o.v) return true;
    await page.locator(`[id="${q.key}"]`).selectOption(o.v).catch(() => {});
  } else if (q.type === 'radio') {
    const o = q.options.find(o => o.t.toLowerCase() === String(ans).toLowerCase()) || q.options.find(o => o.v.endsWith('_' + ans));
    if (!o) return false;
    if (q.value === o.v) return true;
    const lab = page.locator(`label[for="${o.id}"]`).first();
    if (!(await lab.click({ force: true, timeout: 4000 }).then(() => true).catch(() => false))) {
      await page.evaluate(id => { const r = document.getElementById(id); if (r) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); r.dispatchEvent(new Event('click', { bubbles: true })); } }, o.id);
    }
  } else {
    if (q.value && q.value.replace(/\D/g, '') === String(ans).replace(/\D/g, '')) return true;
    const el = page.locator(`[id="${q.key}"]`);
    await el.click({ clickCount: 3 }).catch(() => {}); await el.press('Control+A').catch(() => {}); await el.press('Delete').catch(() => {});
    await page.keyboard.type(String(ans), { delay: 25 }); await el.blur().catch(() => {});
  }
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(300);
  return true;
}

// answers: [[snippet|RegExp, answerText], ...] - first match wins. Returns the final list of questions with values.
async function answerAll(page, answers = [], { log = console.log, maxPasses = 6 } = {}) {
  const done = new Map();
  for (let pass = 0; pass < maxPasses; pass++) {
    const qs = await readQuestions(page);
    let changed = false;
    for (const q of qs) {
      const ans = pickAnswer(q, answers);
      const sig = q.key + '=' + ans;
      if (done.get(q.key) === sig && q.value) continue;
      const ok = await setAnswer(page, q, ans);
      done.set(q.key, sig);
      if (ok && !q.value) changed = true;
      if (!q.value) log(`  Q "${q.text.slice(0, 90)}" = ${ans}${ok ? '' : ' (NOT SET)'}`);
    }
    if (!changed) break;
  }
  return readQuestions(page);
}

module.exports = { readQuestions, answerAll, pickAnswer, DEFAULT_YES };
