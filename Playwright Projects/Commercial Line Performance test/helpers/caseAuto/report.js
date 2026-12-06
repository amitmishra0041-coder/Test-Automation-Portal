// Results document + review e-mail for a Case Automation story (uploaded workbook or Jira defect).
// Word document: summary table (case, verdict, what was seen) then one section per case (steps, verdict, screenshot).
// E-mail goes ONLY to the person who started the work (meta.requestedBy / uploadedBy) - never to an address the agent picks.
const fs = require('fs'); const path = require('path');
try { require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') }); } catch (e) { /* env set */ }
const store = require('./store');
const D = require('docx');

function verdictOf(story, c) {
  const st = store.state(story)[c.tc] || {};
  const res = st.result || store.readJ(store.ruleFile('pending', story, c.tc).replace(/\.js$/, '.result.json'), null) || store.readJ(store.ruleFile('approved', story, c.tc).replace(/\.js$/, '.result.json'), null);
  return { st, res };
}

async function build(story) {
  const m = store.meta(story); if (!m) throw new Error('Unknown story ' + story);
  const cs = store.cases(story);
  const P = (t, o = {}) => new D.Paragraph({ children: [new D.TextRun({ text: String(t || ''), ...o })] });
  const H = (t, l) => new D.Paragraph({ text: t, heading: l });
  const cell = (t, w, bold) => new D.TableCell({ width: { size: w, type: D.WidthType.PERCENTAGE }, children: [P(t, bold ? { bold: true } : {})] });
  const rows = [new D.TableRow({ tableHeader: true, children: [cell('TC', 6, 1), cell('Test case', 34, 1), cell('Verdict', 12, 1), cell('What was seen', 48, 1)] })];
  const counts = {};
  const sections = [];
  for (const c of cs) {
    const { st, res } = verdictOf(story, c);
    const v = res ? res.status : (st.match && st.match.kind === 'covered' ? 'COVERED' : 'NOT RUN');
    counts[v] = (counts[v] || 0) + 1;
    rows.push(new D.TableRow({ children: [cell(c.tc, 6), cell(c.name.replace(/^TC\d+_?/, ''), 34), cell(v, 12), cell(res ? res.detail : (st.match && st.match.by) || '', 48)] }));
    const body = [H(`TC${c.tc} ${c.name.replace(/^TC\d+_?/, '')}`, D.HeadingLevel.HEADING_2), P('Verdict: ' + v, { bold: true })];
    if (res) body.push(P(res.detail), P(`Checked ${String(res.at || '').slice(0, 16).replace('T', ' ')} on TEST${res.probe ? ' (live run)' : ' (from saved screens)'}`, { italics: true }));
    if (c.precondition) body.push(P('Pre-condition: ' + c.precondition.slice(0, 1500)));
    c.steps.forEach((s, i) => body.push(P(`${i + 1}. ${s.step}${s.expected ? '  →  Expected: ' + s.expected : ''}`)));
    if (res && res.evidence && /\.png$/i.test(res.evidence) && fs.existsSync(res.evidence)) {
      try { body.push(new D.Paragraph({ children: [new D.ImageRun({ data: fs.readFileSync(res.evidence), transformation: { width: 600, height: 380 }, type: 'png' })] })); } catch (e) { /* image too large */ }
    }
    sections.push(...body);
  }
  const intro = [H(`${m.story} — ${m.label || ''}`, D.HeadingLevel.TITLE), P(`Automated test results on TEST, ${new Date().toLocaleString('en-US')}`),
    P('Totals: ' + Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(' · '), { bold: true })];
  if (m.jira) intro.push(H('Defect', D.HeadingLevel.HEADING_1), P(`${m.jira.key} [${m.jira.status}] ${m.jira.summary}`), P(m.jira.url), P('Change understood by the agent: ' + (m.jira.understanding || '-')));
  const doc = new D.Document({ sections: [{ children: [...intro, H('Summary', D.HeadingLevel.HEADING_1), new D.Table({ width: { size: 100, type: D.WidthType.PERCENTAGE }, rows }), H('Cases', D.HeadingLevel.HEADING_1), ...sections] }] });
  const file = path.join(store.dirOf(story), `CaseAutomation_${store.safe(story)}_${new Date().toISOString().slice(0, 10)}.docx`);
  fs.writeFileSync(file, await D.Packer.toBuffer(doc));
  return { file, counts, m, cs };
}

async function send(story) {
  const { file, counts, m, cs } = await build(story);
  const to = m.requestedBy || m.uploadedBy; if (!to || !/@donegalgroup\.com$/i.test(to)) throw new Error('No Donegal requester e-mail on this story - document saved at ' + file);
  const rowsHtml = cs.map(c => { const { res } = verdictOf(story, c); return `<tr><td>${c.tc}</td><td>${c.name.replace(/^TC\d+_?/, '').replace(/</g, '&lt;').slice(0, 140)}</td><td><b>${res ? res.status : '-'}</b></td><td>${res ? String(res.detail).replace(/</g, '&lt;').slice(0, 300) : ''}</td></tr>`; }).join('');
  const html = `<p>Automated results for <b>${m.story}</b> ${m.label ? '(' + m.label + ')' : ''} on TEST.</p>` +
    (m.jira ? `<p>Defect <a href="${m.jira.url}">${m.jira.key}</a>: ${String(m.jira.summary).replace(/</g, '&lt;')}<br>${String(m.jira.understanding || '').replace(/</g, '&lt;')}</p>` : '') +
    `<p><b>${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(' · ')}</b></p><table border="1" cellpadding="4" style="border-collapse:collapse;font-size:12px"><tr><th>TC</th><th>Case</th><th>Verdict</th><th>What was seen</th></tr>${rowsHtml}</table>` +
    `<p>Checks are waiting for your review in the Runner &gt; Case Automation tab. Full document attached.</p>`;
  const t = require('nodemailer').createTransport({ host: process.env.EMAIL_SMTP_HOST || process.env.SMTP_HOST || 'smtp.donegalgroup.com', port: Number(process.env.EMAIL_SMTP_PORT || process.env.SMTP_PORT) || 25, secure: false, tls: { rejectUnauthorized: false } });
  await t.sendMail({ from: process.env.EMAIL_FROM || 'automation@donegalgroup.com', to, subject: `Case Automation results - ${m.story}${m.jira ? ' ' + String(m.jira.summary).slice(0, 80) : ''}`, html, attachments: [{ filename: path.basename(file), path: file }] });
  return { sentTo: to, file, counts };
}

module.exports = { build, send };
