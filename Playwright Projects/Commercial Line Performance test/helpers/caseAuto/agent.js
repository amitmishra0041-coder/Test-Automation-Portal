// Step 3: Claude Code, headless, writes a check for one uncovered case. Admin-only and only on the owner's machine
// (CASEAUTO_AGENT=1 + the VS Code extension's claude.exe); team installs never send anything to the AI.
// Guard rails (enforced by Claude Code permissions, not by the prompt):
//   - may read the repo, but never .env files
//   - may create/edit files ONLY under helpers/caseAuto/pending/
//   - may run ONLY `node helpers/caseAuto/tryRule.js ...` (which itself only reaches TEST through the existing flows)
// One job at a time; each run's transcript is saved next to the story for review.
const fs = require('fs'); const path = require('path'); const os = require('os'); const { spawn } = require('child_process');
const store = require('./store');
const ROOT = path.join(__dirname, '..', '..');

function claudeBin() {
  if (process.env.CLAUDE_BIN && fs.existsSync(process.env.CLAUDE_BIN)) return process.env.CLAUDE_BIN;
  const ext = path.join(os.homedir(), '.vscode', 'extensions');
  let ds = []; try { ds = fs.readdirSync(ext).filter(d => /^anthropic\.claude-code-/.test(d)); } catch (e) { return null; }
  const ver = d => (d.match(/(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
  ds.sort((a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; });
  for (const d of ds) { const f = path.join(ext, d, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude'); if (fs.existsSync(f)) return f; }
  return null;
}
const enabled = () => process.env.CASEAUTO_AGENT === '1' && !!claudeBin();

const ALLOWED = ['Read', 'Grep', 'Glob', 'Edit(./helpers/caseAuto/pending/**)', 'Write(./helpers/caseAuto/pending/**)', 'Bash(node helpers/caseAuto/tryRule.js:*)', 'Skill'];
const DENIED = ['Read(//**/.env)', 'Read(//**/.env.*)', 'Read(//**/*.pem)', 'Read(//**/*.key)', 'Read(~/.ssh/**)', 'Read(~/.claude.json)', 'Read(~/.claude/**)', 'Read(~/AppData/**)', 'Read(//**/credentials*)', 'WebFetch', 'WebSearch', 'Agent'];

const queue = []; let running = null;
function status() { return { enabled: enabled(), running, queued: queue.map(j => ({ story: j.story, tc: j.tc })) }; }

function enqueueJira(key, { by, comment } = {}) {
  if (!enabled()) throw new Error('The automation agent runs only on the owner machine (CASEAUTO_AGENT=1 with Claude Code installed)');
  key = String(key).trim().toUpperCase(); if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) throw new Error('Not a Jira key: ' + key);
  const m = store.meta(key);
  if (!m) store.saveStory(key, { story: key, label: 'Jira defect ' + key, family: 'jira', group: null, requestedBy: by, uploadedBy: by, uploadedAt: new Date().toISOString(), file: 'Jira ' + key, jira: { key } }, []);
  else { m.requestedBy = by; store.saveStory(key, m, store.cases(key)); }
  if (queue.some(j => j.story === key && j.kind === 'jira') || (running && running.story === key)) return status();
  queue.push({ kind: 'jira', story: key, tc: 'ALL', by, comment }); setImmediate(next); return status();
}

function enqueue(story, tc, { by, comment } = {}) {
  if (!enabled()) throw new Error('The automation agent runs only on the owner machine (CASEAUTO_AGENT=1 with Claude Code installed)');
  tc = String(tc).replace(/\D/g, '');
  if (running && running.story === story && running.tc === tc) return status();
  if (queue.some(j => j.story === story && j.tc === tc)) return status();
  queue.push({ story, tc, by, comment });
  store.updateCase(story, tc, { status: 'queued' }, { event: 'queued', by, comment: comment || undefined });
  setImmediate(next); return status();
}

function prompt(j) {
  if (j.kind === 'jira') return [
    `Use the case-automation skill, section "Jira defect". Defect ${j.story} was handed to you by ${j.by || 'the reviewer'}.`,
    `Read it with: node helpers/caseAuto/tryRule.js jira ${j.story}`,
    `Then: understand what changed, write the test cases (helpers/caseAuto/pending/${j.story}/cases.json), register them with save-cases, write and check one rule per case, and finish with: node helpers/caseAuto/tryRule.js report ${j.story}`,
    j.comment ? `Reviewer notes: ${j.comment}` : '',
  ].filter(Boolean).join('\n');
  const m = store.meta(j.story) || {};
  return [
    `Use the case-automation skill. Automate story ${store.safe(j.story)} (${m.label || ''}${m.group ? ', WB Express group ' + m.group : ''}) test case TC${j.tc}.`,
    `Start with: node helpers/caseAuto/tryRule.js case ${store.safe(j.story)} ${j.tc}`,
    `Write the check to helpers/caseAuto/pending/${store.safe(j.story)}/TC${j.tc}.js, verify it with: node helpers/caseAuto/tryRule.js check ${store.safe(j.story)} ${j.tc}`,
    `and finish with a 3-line summary: what the check verifies, the verdict it gave on TEST, anything a reviewer should confirm.`,
    j.comment ? `Reviewer feedback on the previous attempt (address it): ${j.comment}` : '',
  ].filter(Boolean).join('\n');
}

function next() {
  if (running || !queue.length) return;
  const j = queue.shift(); running = { ...j, started: new Date().toISOString() };
  const logFile = path.join(store.dirOf(j.story), 'agent', `TC${j.tc}-${Date.now()}.log`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  if (j.kind !== 'jira') store.updateCase(j.story, j.tc, { status: 'agent-running', agent: { started: running.started, log: logFile } }, { event: 'agent started', by: j.by });
  else { const m = store.meta(j.story); m.jobStarted = running.started; m.jobLog = logFile; m.jobStatus = 'agent working'; store.saveStory(j.story, m, store.cases(j.story)); }
  const args = ['-p', prompt(j), '--output-format', 'json', '--max-turns', j.kind === 'jira' ? '300' : '80', '--allowedTools', ...ALLOWED, '--disallowedTools', ...DENIED];
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(claudeBin(), args, { cwd: ROOT, env, windowsHide: true });
  let outBuf = '';
  const log = fs.createWriteStream(logFile);
  child.stdout.on('data', d => { outBuf += d; log.write(d); });
  child.stderr.on('data', d => log.write(d));
  const killer = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } }, (j.kind === 'jira' ? 4 : 1) * 60 * 60 * 1000);
  child.on('close', code => {
    clearTimeout(killer); log.end();
    let summary = ''; let cost = null;
    try { const r = JSON.parse(outBuf.trim().split('\n').pop()); summary = String(r.result || '').slice(0, 3000); cost = r.total_cost_usd || null; } catch (e) { summary = outBuf.slice(-2000); }
    if (j.kind === 'jira') { finishJira(j, code, summary, cost, logFile); running = null; setImmediate(next); return; }
    const resF = store.ruleFile('pending', j.story, j.tc).replace(/\.js$/, '.result.json');
    const result = store.readJ(resF, null);
    const ok = fs.existsSync(store.ruleFile('pending', j.story, j.tc)) && result;
    store.updateCase(j.story, j.tc, { status: ok ? 'review' : 'agent-failed', agent: { started: running.started, ended: new Date().toISOString(), exit: code, log: logFile, summary, cost }, result: result || null },
      { event: ok ? 'check written - waiting for review' : 'agent finished without a verified check', exit: code });
    running = null; setImmediate(next);
  });
}

// a Jira job automates many cases in one session: afterwards every case with a pending check + result goes to review
function finishJira(j, code, summary, cost, logFile) {
  const m = store.meta(j.story);
  m.jobStatus = code === 0 ? 'done - waiting for review' : 'agent stopped (exit ' + code + ')'; m.jobEnded = new Date().toISOString(); m.jobSummary = summary; m.jobCost = cost;
  store.saveStory(j.story, m, store.cases(j.story));
  for (const c of store.cases(j.story)) {
    const has = fs.existsSync(store.ruleFile('pending', j.story, c.tc));
    const result = store.readJ(store.ruleFile('pending', j.story, c.tc).replace(/\.js$/, '.result.json'), null);
    store.updateCase(j.story, c.tc, { status: has && result ? 'review' : 'agent-failed', result, agent: { ended: m.jobEnded, log: logFile } }, { event: has && result ? 'check written from the defect - waiting for review' : 'no verified check for this case' });
  }
}

module.exports = { enqueue, enqueueJira, status, enabled, claudeBin };
