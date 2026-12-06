// Parse a QA test-design workbook (.xlsx) into test cases. Works on the WB Express layout (sheets "1.Section",
// columns: TC# | Name | ... | Pre-condition | ... | Step | Expected) and on any sheet with a header row naming the
// columns (Test Case / Name / Summary / Title, Step / Action, Expected). Steps continue on the rows below a case.
const XLSX = require('xlsx');

const HEAD = {
  id: /^(tc|test\s*case)?\s*(#|id|no\.?|number)$|^s\.?\s*no\.?$/i,
  name: /test\s*case(\s*name)?$|^(name|summary|title|scenario|test\s*scenario)$/i,
  pre: /pre-?\s*condition/i,
  step: /^(test\s*)?steps?(\s*description)?$|^action$/i,
  expected: /expected/i,
};

function headerOf(rows) {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const r = rows[i].map(x => String(x).trim()); const col = {};
    r.forEach((v, j) => { for (const [k, re] of Object.entries(HEAD)) if (col[k] === undefined && v && re.test(v)) col[k] = j; });
    if (col.name !== undefined && (col.step !== undefined || col.expected !== undefined)) return { row: i, col };
  }
  return null;
}

function parseWorkbook(buf) {
  const wb = XLSX.read(buf, { type: 'buffer' }); const out = []; let tcAuto = 0;
  for (const sheet of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '' });
    if (!rows.length) continue;
    let h = headerOf(rows);
    // WB Express workbooks: data sheets are "1.Product Eligibility" etc. with fixed columns
    if (!h && /^\d\./.test(sheet)) h = { row: 0, col: { id: 0, name: 1, pre: 3, step: 5, expected: 6 } };
    if (!h) continue;
    const c = h.col; let cur = null;
    for (const r of rows.slice(h.row + 1)) {
      const id = c.id !== undefined ? String(r[c.id]).trim() : ''; const name = String(r[c.name] || '').trim();
      const isNew = name && (c.id === undefined || /^\w*\d+$/.test(id));
      if (isNew) {
        const n = (id.match(/\d+/) || [])[0];
        cur = { tc: n ? +n : ++tcAuto, name, section: sheet.replace(/^\d+\./, '').trim(), precondition: c.pre !== undefined ? String(r[c.pre]).trim() : '', steps: [] };
        out.push(cur);
      }
      const step = c.step !== undefined ? String(r[c.step]).trim() : ''; const exp = c.expected !== undefined ? String(r[c.expected]).trim() : '';
      if (cur && (step || exp)) cur.steps.push({ step, expected: exp });
    }
  }
  // duplicate numbers across sheets: renumber in file order so every case has a unique tc
  const seen = new Set(); if (out.some(c => seen.size === seen.add(c.tc).size)) out.forEach((c, i) => { c.tc = i + 1; });
  return out;
}

module.exports = { parseWorkbook };
