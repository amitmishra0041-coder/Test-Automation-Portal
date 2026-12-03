// Word result document for one WB Express group run (same layout family as caRefreshReport.js):
// header, summary counts, observations, one row per test case (result + detail), then each case's evidence screenshot.
const fs = require('fs');
const path = require('path');
const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, ImageRun, ShadingType, BorderStyle, HeadingLevel } = require('docx');

const COLORS = { PASS: '17692E', FAIL: '9B1C1C', PARTIAL: '8A5A00', BLOCKED: '9B1C1C', NOT_AUTOMATED: '667085' };
const FILLS = { PASS: 'E3F6E8', FAIL: 'FDE8E8', PARTIAL: 'FFF3D6', BLOCKED: 'FDE8E8', NOT_AUTOMATED: 'F1F3F5' };
const LINE = { style: BorderStyle.SINGLE, size: 4, color: 'BFC6D0' };
const para = (text, opts = {}) => new Paragraph({ spacing: { after: 80 }, children: [new TextRun({ text: String(text == null ? '' : text), ...opts })] });
const heading = (text, level = HeadingLevel.HEADING_2) => new Paragraph({ heading: level, spacing: { before: 260, after: 100 }, children: [new TextRun({ text, bold: true })] });
const cell = (text, { w, fill, bold, color } = {}) => new TableCell({
  width: w ? { size: w, type: WidthType.PERCENTAGE } : undefined, shading: fill ? { type: ShadingType.CLEAR, fill, color: 'auto' } : undefined,
  margins: { top: 50, bottom: 50, left: 90, right: 90 }, borders: { top: LINE, bottom: LINE, left: LINE, right: LINE },
  children: [new Paragraph({ children: [new TextRun({ text: String(text == null ? '' : text), bold, color, size: 18 })] })],
});
const table = rows => new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows });
function image(file) {
  if (!file || !fs.existsSync(file)) return [];
  const data = fs.readFileSync(file); if (data.toString('ascii', 1, 4) !== 'PNG') return [];
  const w = data.readUInt32BE(16), h = data.readUInt32BE(20); const k = Math.min(1, 620 / w, 760 / h);
  return [new Paragraph({ children: [new ImageRun({ type: 'png', data, transformation: { width: Math.round(w * k), height: Math.round(h * k) } })] })];
}

// run: { story, label, env, state, executedAt, submissions[], observations[], results[{tc, section, name, status, detail, evidence}] }
async function writeWbxDoc(run, outFile) {
  const counts = {}; run.results.forEach(r => { counts[r.status] = (counts[r.status] || 0) + 1; });
  const kids = [
    new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: `WB Express - ${run.label} (${run.story})`, bold: true })] }),
    table([['Environment', run.env], ['State', run.state], ['Executed', run.executedAt], ['Submissions', (run.submissions || []).join(', ') || '-'],
      ['Results', Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')]]
      .map(([k, v]) => new TableRow({ children: [cell(k, { w: 22, bold: true, fill: 'F4F6F8' }), cell(v, { w: 78 })] }))),
    para('PASS = verified as written; PARTIAL = the main point verified, the rest listed in the detail; BLOCKED = an earlier defect stops the flow; NOT_AUTOMATED = needs a scenario this suite does not run yet.', { italics: true, color: '667085' }),
  ];
  if ((run.observations || []).length) { kids.push(heading('Observations')); run.observations.forEach(o => kids.push(para('• ' + o))); }
  kids.push(heading('Test cases'));
  kids.push(table([new TableRow({ tableHeader: true, children: ['TC', 'Section', 'Test case', 'Result', 'Detail'].map((h, i) => cell(h, { w: [5, 13, 42, 10, 30][i], bold: true, fill: 'E7EBF0' })) })]
    .concat(run.results.map(r => new TableRow({ children: [cell(r.tc, { w: 5 }), cell(r.section, { w: 13 }), cell(r.name.replace(/^TC\d+_/, ''), { w: 42 }),
      cell(r.status, { w: 10, bold: true, color: COLORS[r.status], fill: FILLS[r.status] }), cell(r.detail, { w: 30 })] })))));
  const withShots = run.results.filter(r => r.evidence && fs.existsSync(r.evidence));
  const seen = new Set();
  if (withShots.length) kids.push(heading('Evidence'));
  for (const r of withShots) {
    kids.push(para(`TC${r.tc} - ${r.status}: ${r.detail}`, { bold: true }));
    if (!seen.has(r.evidence)) { seen.add(r.evidence); kids.push(...image(r.evidence)); } else kids.push(para('(same screenshot as above)', { italics: true, color: '667085' }));
  }
  const doc = new Document({ sections: [{ children: kids }] });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, await Packer.toBuffer(doc));
  return outFile;
}

module.exports = { writeWbxDoc };
