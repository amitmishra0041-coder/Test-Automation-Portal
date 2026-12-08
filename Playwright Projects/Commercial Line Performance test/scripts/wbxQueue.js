// Run WB Express groups ONE state at a time from a queue file, re-read before every run so it can be edited live:
//   runtime-data/wbx-queue.txt   one "GROUP STATE [ENV]" per line (e.g. "WHOLESALER MI", "WHOLESALER DE qa", or "WHOLESALER DE qa schedule,location" = rerun only those scenarios and merge into the last full run); empty the file to stop after the current run
// Each finished run appends "<time> GROUP STATE <WBX RESULT json>" to runtime-data/wbx-queue.log.
const fs = require('fs'); const path = require('path'); const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const Q = path.join(ROOT, 'runtime-data', 'wbx-queue.txt'), LOG = path.join(ROOT, 'runtime-data', 'wbx-queue.log');
const pop = () => { const lines = fs.readFileSync(Q, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')); if (!lines.length) return null; fs.writeFileSync(Q, lines.slice(1).join('\n') + '\n'); return lines[0].split(/\s+/); };
for (let job; (job = pop());) {
  const [group, state, env = 'test', only = ''] = job; const t0 = new Date().toISOString(); // optional 4th field: scenarios to rerun + merge into the last full run
  fs.appendFileSync(LOG, `${t0} start ${group} ${state} ${env}${only ? ' merge:' + only : ''}\n`);
  const r = spawnSync('npx', ['playwright', 'test', 'WBX_Cases.test.js', '--project=chromium', '--retries=0', `--output=test-results-wbx-${group}-${state}-${env}`],
    { cwd: ROOT, env: { ...process.env, WBX_GROUP: group, TEST_ENV: env, TEST_STATE: state, ...(only ? { WBX_SCENARIOS: only, WBX_MERGE: '1' } : {}) }, encoding: 'utf8', shell: true, maxBuffer: 512 * 1024 * 1024 });
  const res = ((r.stdout || '').match(/WBX RESULT [^\n]+/) || ['WBX RESULT missing (exit ' + r.status + ')'])[0];
  fs.writeFileSync(path.join(ROOT, 'runtime-data', `wbx-${group}-${state}${env === 'test' ? '' : '-' + env}.log`), (r.stdout || '') + (r.stderr || ''));
  fs.appendFileSync(LOG, `${new Date().toISOString()} end ${group} ${state} ${env} ${res}\n`);
}
fs.appendFileSync(LOG, `${new Date().toISOString()} queue empty\n`);
