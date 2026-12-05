// Run WB Express groups in parallel: N at a time, each start at least STAGGER seconds after the previous one.
// Group-major: every state of one group before the next group (fix gaps per group before moving on).
// node scripts/wbxRunParallel.js [--states DE,WI,MI] [--env test] [--parallel 2] [--stagger 120] [GROUP ...]
const { spawn } = require('child_process'); const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..');
const a = process.argv.slice(2); const opt = (k, d) => { const i = a.indexOf('--' + k); if (i < 0) return d; const v = a[i + 1]; a.splice(i, 2); return v; };
const states = String(opt('states', opt('state', 'PA'))).split(',').map(x => x.trim().toUpperCase()).filter(Boolean), env = opt('env', 'test'), par = +opt('parallel', 2), stagger = +opt('stagger', 120) * 1000;
const groups = a.length ? a : Object.keys(require(path.join(ROOT, 'helpers/wbx/wbxGroups.js')).GROUPS);
const queue = groups.flatMap(g => states.map(st => ({ g, st }))); let running = 0, lastStart = 0; const results = {};
function next() {
  if (!queue.length) { if (!running) { console.log('ALL DONE'); for (const k of Object.keys(results)) console.log(k + ': ' + results[k]); } return; }
  if (running >= par) return;
  const wait = lastStart + stagger - Date.now(); if (lastStart && wait > 0) return setTimeout(next, wait);
  const { g, st: state } = queue.shift(); const key = g + ' ' + state; running++; lastStart = Date.now();
  const log = path.join(ROOT, 'runtime-data', `wbx-par-${state}-${g}.log`);
  const out = fs.openSync(log, 'w');
  console.log(new Date().toISOString() + ' start ' + g + ' ' + state);
  const p = spawn('npx', ['playwright', 'test', 'WBX_Cases.test.js', '--project=chromium', '--retries=0', `--output=test-results-wbx-${g}-${state}`],
    { cwd: ROOT, shell: true, stdio: ['ignore', out, out], env: { ...process.env, WBX_GROUP: g, TEST_ENV: env, TEST_STATE: state } });
  const kill = setTimeout(() => p.kill(), 9000 * 1000);
  p.on('exit', () => { clearTimeout(kill); running--; const m = (fs.readFileSync(log, 'utf8').match(/WBX RESULT .*/) || [''])[0]; results[key] = m.slice(0, 200) || 'no result'; console.log(new Date().toISOString() + ' end ' + key + ' ' + (m || 'no result')); next(); });
  next();
}
next();
