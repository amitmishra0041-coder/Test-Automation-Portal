// Step 4: the reviewer's decision on an AI-written check.
//   approve -> pending/<STORY>/TC<n>.js (+ result, group.js) moves to approved/; WB Express runs use it from then on
//   reject  -> pending files removed, comment kept; "retry" re-queues the agent with the comment
//   release -> commit approved checks, bump the Runner version, release:code, push (owner machine only)
const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const store = require('./store');
const ROOT = path.join(__dirname, '..', '..');

function moveIf(from, to) { if (!fs.existsSync(from)) return false; fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); fs.unlinkSync(from); return true; }

function approve(story, tc, by) {
  tc = String(tc).replace(/\D/g, '');
  const p = store.ruleFile('pending', story, tc), a = store.ruleFile('approved', story, tc);
  if (!fs.existsSync(p)) throw new Error('No pending check for TC' + tc);
  moveIf(p, a); moveIf(p.replace(/\.js$/, '.result.json'), a.replace(/\.js$/, '.result.json'));
  const g = path.join(path.dirname(p), 'group.js'); if (fs.existsSync(g)) fs.copyFileSync(g, path.join(path.dirname(a), 'group.js'));
  return store.updateCase(story, tc, { status: 'approved', review: { by, at: new Date().toISOString(), decision: 'approved' }, released: false }, { event: 'approved', by });
}

function reject(story, tc, by, comment) {
  tc = String(tc).replace(/\D/g, '');
  const p = store.ruleFile('pending', story, tc);
  for (const f of [p, p.replace(/\.js$/, '.result.json')]) try { fs.unlinkSync(f); } catch (e) { /* none */ }
  return store.updateCase(story, tc, { status: 'rejected', review: { by, at: new Date().toISOString(), decision: 'rejected', comment } }, { event: 'rejected', by, comment });
}

// Release approved checks to the team: same recipe as every Runner code release.
function release(by) {
  const CCA = path.join(ROOT, '..', 'ClaimCenter-Automation');
  const pkgF = path.join(CCA, 'electron-app', 'package.json');
  if (!fs.existsSync(pkgF)) throw new Error('Release runs only on the owner machine (ClaimCenter-Automation not found)');
  const git = (args, cwd = ROOT) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(['add', 'helpers/caseAuto/approved']);
  const staged = git(['diff', '--cached', '--name-only']).trim();
  if (!staged) throw new Error('No new approved checks to release');
  git(['commit', '-m', `Case Automation: release approved checks (${staged.split('\n').length} file(s)) - approved by ${by}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`]);
  git(['push', '-q']);
  const pkg = JSON.parse(fs.readFileSync(pkgF, 'utf8')); const v = pkg.version.split('.'); v[2] = +v[2] + 1; pkg.version = v.join('.');
  fs.writeFileSync(pkgF, JSON.stringify(pkg, null, 2) + '\n');
  // release token etc. come from ClaimCenter-Automation/.env - loaded into the child env only, never logged
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  try { for (const line of fs.readFileSync(path.join(CCA, '.env'), 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch (e) { /* no .env */ }
  const outp = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'release:code'], { cwd: path.join(CCA, 'electron-app'), env, encoding: 'utf8', shell: process.platform === 'win32', timeout: 15 * 60 * 1000 });
  git(['add', 'electron-app/package.json'], CCA); git(['commit', '-m', `Runner ${pkg.version}: Case Automation approved checks\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`], CCA); git(['push', '-q'], CCA);
  // mark everything approved as released
  for (const s of store.stories()) { const st = store.state(s.key); let ch = false; for (const k of Object.keys(st)) if (st[k].status === 'approved' && !st[k].released) { st[k].released = pkg.version; ch = true; } if (ch) store.saveState(s.key, st); }
  return { version: pkg.version, files: staged.split('\n'), log: outp.split('\n').filter(l => /release:code/.test(l)).slice(-3) };
}

module.exports = { approve, reject, release };
