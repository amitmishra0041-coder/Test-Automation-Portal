// CA Refresh batch: runs every state x line of business one after another (one shared login on Test - never in parallel),
// keeps a summary file, and emails the Word result documents of each state as soon as that state is done.
//   node scripts/runCaRefreshBatch.js --states PA,TX --lobs BUSINESS_AUTO,AUTO_DEALERS --env test --until RATING --email 1
// Quiet by design: one line per finished run in runtime-data/ca-refresh/batch/<stamp>/summary.txt (read it once at the end).
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const DATA = require(path.join(ROOT, 'helpers', 'caRefreshData.json'));
// --pairs PA:BUSINESS_AUTO,AZ:AUTO_DEALERS reruns just those runs (grouped by state for the emails); otherwise --states x --lobs
const pairs = (arg('pairs', '') || '').split(',').filter(Boolean).map((x) => x.split(':'));
const states = pairs.length ? [...new Set(pairs.map((x) => x[0]))] : (arg('states', DATA.states.join(',')) || '').split(',').filter(Boolean);
const lobsDefault = (arg('lobs', 'BUSINESS_AUTO,AUTO_DEALERS')).split(',').filter(Boolean);
const lobsFor = (state) => (pairs.length ? pairs.filter((x) => x[0] === state).map((x) => x[1]) : lobsDefault);
const lobs = pairs.length ? [...new Set(pairs.map((x) => x[1]))] : lobsDefault;
const env = arg('env', 'test');
const until = arg('until', 'RATING'); // RATING | ISSUANCE
const sendEmail = arg('email', '1') !== '0';
const shareRoot = arg('share', String.raw`S:\Shared Folders\Policy Center Initiative\Quality Assurance\Amit\CARefresh\Results`) === '0' ? '' : arg('share', String.raw`S:\Shared Folders\Policy Center Initiative\Quality Assurance\Amit\CARefresh\Results`);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.join(ROOT, 'runtime-data', 'ca-refresh', 'batch', stamp);
fs.mkdirSync(outDir, { recursive: true });
const summaryFile = path.join(outDir, 'summary.txt');
const say = (s) => { fs.appendFileSync(summaryFile, s + '\n'); };

// --resume 1: reuse each run's existing submission (the quote in its saved test-data-<state>-CARefresh-<lob>.json) and redo only the
// Auto Dealers step - no new account (saves ~25 of ~40 min); the result document is rebuilt from the old results + the new step.
const resume = arg('resume', '0') === '1';
const resumeQuote = (state, lob) => {
  if (!resume) return '';
  try { return String(JSON.parse(fs.readFileSync(path.join(ROOT, 'runtime-data', `test-data-${state}-CARefresh-${lob}.json`), 'utf8')).quoteNumber || '').replace(/D/g, ''); } catch (e) { return ''; }
};

const runOne = (state, lob) => new Promise((resolve) => {
  const log = path.join(outDir, `${state}-${lob}.log`);
  if (resume && !resumeQuote(state, lob)) { fs.writeFileSync(log, `RESUME_NO_BASELINE: no saved quote for ${state} ${lob}
`); return resolve({ state, lob, doc: '', validation: '', status: 'FAIL', err: 'RESUME_NO_BASELINE: no saved quote to resume', log }); }
  const out = fs.openSync(log, 'w');
  const p = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['playwright', 'test', 'Create_CA.test.js', '--project=chromium', '--retries=0', `--output=${arg('output', 'test-results-qa')}`], {
    cwd: ROOT, shell: process.platform === 'win32', stdio: ['ignore', out, out],
    env: { ...process.env, PW_HEADLESS: arg('headless', '1') === '0' ? '' : '1', TEST_ENV: env, TEST_STATE: state, CA_REFRESH: '1', CA_REFRESH_LOB: lob, TEST_DATA_TAG: `CARefresh-${lob}`, CA_REFRESH_STOP_AT: until === 'RATING' ? 'RATING' : '', CA_RESUME_QUOTE: resumeQuote(state, lob) },
  });
  const killer = setTimeout(() => { try { process.platform === 'win32' ? spawn('taskkill', ['/PID', String(p.pid), '/T', '/F']) : p.kill('SIGKILL'); } catch (e) { /* ignore */ } }, 70 * 60 * 1000); // the test itself stops at 60 min
  p.on('close', () => {
    clearTimeout(killer);
    const text = fs.readFileSync(log, 'utf8');
    const doc = (/CA Refresh result document: (.+\.docx)/.exec(text) || [])[1] || '';
    const val = (/CA Refresh coverage validation: (\{.*\})/.exec(text) || [])[1] || '';
    const failed = /^\s+1 failed/m.test(text);
    const err = (/Test execution failed: ([^\n]{0,200})/.exec(text) || [])[1] || '';
    resolve({ state, lob, doc, validation: val, status: failed ? 'FAIL' : 'PASS', err, log });
  });
});

const mail = async (state, results) => {
  if (!sendEmail || !process.env.SMTP_HOST || !process.env.TO_EMAIL) return;
  const nodemailer = require('nodemailer');
  const t = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 25, secure: false, tls: { rejectUnauthorized: false } });
  const rows = results.map((r) => {
    let v = {}; try { v = JSON.parse(r.validation || '{}'); } catch (e) { /* none */ }
    return `<tr><td>${r.lob.replace('_', ' ')}</td><td>${r.status}</td><td>${v.found ?? ''}</td><td>${v.missing ?? ''}</td><td>${v.termMismatches ?? ''}</td><td>${v.additionsAdded ?? ''}/${(v.additionsAdded ?? 0) + (v.additionsFailed ?? 0)}</td><td>${(r.err || '').replace(/</g, '&lt;').slice(0, 160)}</td></tr>`;
  }).join('');
  await t.sendMail({
    from: process.env.FROM_EMAIL, to: process.env.TO_EMAIL,
    subject: `CA Refresh ${state} (${env.toUpperCase()}, until ${until.toLowerCase()}): ${results.map((r) => `${r.lob === 'AUTO_DEALERS' ? 'AD' : 'BA'} ${r.status}`).join(', ')}`,
    html: `<p>CA Refresh result documents for <b>${state}</b> are attached.</p><table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>Line</th><th>Run</th><th>Found</th><th>Missing</th><th>Term mismatches</th><th>Additions added</th><th>Note</th></tr>${rows}</table>`,
    attachments: results.filter((r) => r.doc && fs.existsSync(r.doc)).map((r) => ({ filename: path.basename(r.doc), path: r.doc })),
  }).then(() => say(`  emailed ${state}`)).catch((e) => say(`  email for ${state} failed: ${e.message}`));
};

(async () => {
  say(`batch ${stamp}: ${pairs.length ? 'pairs=' + pairs.map((x) => x.join(':')).join(',') : 'states=' + states.join(',') + ' lobs=' + lobs.join(',')} env=${env} until=${until}`);
  let noDocStreak = 0; // two runs in a row without a result document = WriteBiz down (e.g. a deployment): stop
  for (const state of states) {
    const results = [];
    for (const lob of lobsFor(state)) {
      const r = await runOne(state, lob);
      results.push(r);
      say(`${state} ${lob}: ${r.status} | doc=${path.basename(r.doc || '-')} | ${r.validation} ${r.err ? '| ' + r.err : ''}`);
      // QA reads the documents from the team share: copy each one there as soon as its run reaches rating (--share 0 = off)
      if (shareRoot && r.doc && fs.existsSync(r.doc) && /OK Quote Rated Successfully/.test(fs.readFileSync(r.log, 'utf8'))) {
        // --share-date 2026-11-05 keeps a multi-day batch in one dated folder (default: today)
        const d = new Date(); const dir = path.join(shareRoot, (arg('share-date', '') || `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`) + (resume ? '-updated' : '')); // resumed runs: their own dated folder
        try { fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(r.doc, path.join(dir, path.basename(r.doc))); say(`  copied to ${dir}`); } catch (e) { say(`  copy to ${dir} failed: ${e.message}`); }
      }
      noDocStreak = r.doc ? 0 : noDocStreak + 1;
      if (noDocStreak >= 2) break;
    }
    await mail(state, results);
    say(`STATE DONE ${state}`);
    if (noDocStreak >= 2) { say('STOPPED: two runs in a row produced no result document - WriteBiz looks unavailable'); break; }
  }
  say('BATCH DONE');
})();
