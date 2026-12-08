// Parse the WB Express QA test-design workbooks (S:\Shared Folders\Policy Center Initiative\Quality Assurance\Amit\WB Express) into helpers/wbx/wbxCases.json:
// one entry per test case with its section, name, pre-condition and steps (step, expected).
const XLSX = require('xlsx'); const fs = require('fs'); const path = require('path');
const { GROUPS } = require('../../helpers/wbx/wbxGroups');
const out = {};
for (const [key, g] of Object.entries(GROUPS)) {
  const wb = XLSX.readFile(g.workbook); const cases = [];
  for (const sheet of wb.SheetNames.filter(n => /^\d\./.test(n))) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '' });
    let cur = null;
    for (const r of rows.slice(1)) {
      const id = String(r[0]).trim(), name = String(r[1]).trim();
      if (/^\d+$/.test(id) && name) { cur = { tc: +id, name, section: sheet.replace(/^\d\./, '').trim(), precondition: String(r[3]).trim(), steps: [] }; cases.push(cur); }
      if (cur && String(r[5]).trim()) cur.steps.push({ step: String(r[5]).trim(), expected: String(r[6]).trim() });
    }
  }
  out[key] = { story: g.story, label: g.label, workbook: path.basename(g.workbook), cases };
  console.log(key, g.story, cases.length, 'cases');
}
fs.writeFileSync(path.join(__dirname, '../../helpers/wbx/wbxCases.json'), JSON.stringify(out, null, 1));
