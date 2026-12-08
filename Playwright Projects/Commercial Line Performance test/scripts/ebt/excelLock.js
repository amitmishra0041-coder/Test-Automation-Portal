// scripts/ebt/excelLock.js — who has a workbook open in Excel, ignoring stale lock files.
// Excel leaves "~$name.xlsx" next to an open workbook (owner name = length-prefixed string at byte 1). On the S:
// ShareFile drive that file often outlives Excel (crash, or the sync never removes it), which blocked updates with
// "open in Excel by <you>" while nothing was open. So a lock file only counts when the workbook really can't be
// opened exclusively right now.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function inUse(file) {
  const ps = `try { $s=[IO.File]::Open($env:XL_FILE,'Open','ReadWrite','None'); $s.Close(); 'free' } catch { 'busy' }`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { env: { ...process.env, XL_FILE: file }, encoding: 'utf8', timeout: 20000 });
  return !/free/.test(r.stdout || ''); // can't tell -> treat as in use (safe side)
}

// Owner name when the workbook is open in Excel, else null.
function lockOwner(file) {
  for (const l of [`~$${path.basename(file)}`, `~$${path.basename(file).slice(2)}`].map((n) => path.join(path.dirname(file), n))) {
    let b;
    try { b = fs.readFileSync(l); } catch { continue; }
    if (!inUse(file)) return null; // stale lock file
    return b.slice(1, 1 + b[0]).toString('latin1').trim() || 'someone';
  }
  return null;
}

module.exports = { lockOwner };
