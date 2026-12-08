// Local test-runner server for the Playwright suites in this repo, the
// sibling ClaimCenter-Automation repo, and the sibling cc-migration-
// reconciliation project. Serves runner/index.html and exposes:
//   GET  /api/config          - LOB / state / env / tier catalogs the UI renders from
//   GET  /api/stream          - SSE channel: live output + job/queue status
//   POST /api/run             - enqueue one or more jobs (policy / claims / reconciliation / updateValidation / pdfCompare / smartComm / jiraReport)
//   POST /api/stop            - kill the running job and clear the queue
//   POST /api/recon/upload    - save a bulk claims file (.csv/.xlsx) for a reconciliation job
//   POST /api/jiraReport/tracks       - add a custom Jira query as a new track
//   DELETE /api/jiraReport/tracks/:key - remove a custom Jira query track
//   GET  /reports/recon/*     - the reconciliation project's generated reports (static)
//   GET  /reports/pdf-compare/* - PDF Compare's generated Excel reports (static)
//   GET  /reports/jira/*      - the Jira Sprint Report's generated Excel workbook (static)
//
// Start with:  node runner/server.js   (from this project root, or anywhere)
'use strict';

const path = require('path');
const fs = require('fs');
// Anchored at this repo's root (not process.cwd()) - when this server runs
// from inside the packaged Electron app, cwd is unpredictable, but __dirname
// still resolves correctly since the file itself is still at runner/server.js
// wherever it's bundled. dotenv never overwrites an already-set process.env
// value, so anything electron-app/main.js sets before requiring this file
// (packaged settings, see "Packaged runtime" below) still wins.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const express = require('express');
const { spawn, exec } = require('child_process');
const { ENV_URLS } = require('../helpers/envConfig');

// ── Packaged runtime (electron-app) ─────────────────────────────────────────
// electron-app/main.js sets RUNNER_PACKAGED=1 and RUNNER_NODE_EXEC (its own
// process.execPath, run with ELECTRON_RUN_AS_NODE=1 - the standard way to use
// Electron's bundled Node as a drop-in replacement for a system Node install)
// before require()-ing this file in-process. Plain `node runner/server.js`
// dev use never sets these, so every job below falls through to today's bare
// npx/node - nothing changes for normal dev use.
const PACKAGED = process.env.RUNNER_PACKAGED === '1';
const BUNDLED_NODE_EXEC = process.env.RUNNER_NODE_EXEC || process.execPath;
const PACKAGED_NODE_OPTIONS = [process.env.NODE_OPTIONS, '--experimental-require-module', '--disable-warning=ExperimentalWarning']
  .filter(Boolean).join(' ');
// Suites that need a 3rd sibling repo (cc-migration-reconciliation) or a
// bundled Python runtime - deferred to a later release; see buildReconJob/
// buildUpdateValidationJob/buildPdfCompareJob's own PACKAGED guards below.
const PACKAGED_UNAVAILABLE_SUITES = ['reconciliation', 'updateValidation', 'pdfCompare'];

// ── Tab-level entitlements ───────────────────────────────────────────────────
// Gates which tabs a packaged install may use, independent of PACKAGED_UNAVAILABLE_SUITES
// above (that's "not built yet for anyone"; this is "built, but needs approval for you").
// In plain dev use (this repo, run directly) everything stays open - the entitlements
// file only ever narrows a PACKAGED build, see allowedSuitesFor() below.
const ENTITLEMENTS_URL = process.env.RUNNER_ENTITLEMENTS_URL
  || 'https://raw.githubusercontent.com/amitmish0041/ClaimCenter-Automation/main/electron-app/entitlements/entitlements.json';
// electron-app/main.js points this at app.getPath('userData') so a grant
// survives app updates/restarts even if a later fetch fails (offline, GitHub
// unreachable, etc.) - falls back to this repo's own runtime-data folder so
// plain `node runner/server.js` dev use still has somewhere to cache to.
const ENTITLEMENTS_CACHE_FILE = process.env.RUNNER_ENTITLEMENTS_CACHE
  || path.join(__dirname, '..', 'runtime-data', 'entitlements-cache.json');
const ENTITLEMENTS_POLL_MS = 15 * 60 * 1000;
let entitlementsCache = { default: ['smartComm'], grants: {} };

function loadCachedEntitlements() {
  try {
    const parsed = JSON.parse(fs.readFileSync(ENTITLEMENTS_CACHE_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object') entitlementsCache = parsed;
  } catch (e) { /* no cache yet, or unreadable - keep the smartComm-only default */ }
}

async function refreshEntitlements() {
  try {
    const resp = await fetch(ENTITLEMENTS_URL, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const parsed = await resp.json();
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.default)) {
      throw new Error('Malformed entitlements.json');
    }
    entitlementsCache = parsed;
    fs.mkdirSync(path.dirname(ENTITLEMENTS_CACHE_FILE), { recursive: true });
    fs.writeFileSync(ENTITLEMENTS_CACHE_FILE, JSON.stringify(parsed, null, 2));
  } catch (e) {
    console.error('Entitlements refresh failed (keeping last-known-good copy):', e.message);
  }
}

// Not gated at all outside a packaged build - this repo's own dev/shared-server
// use predates entitlements entirely and every suite already in production use
// there shouldn't suddenly need an approval step.
function allowedSuitesFor(email) {
  // No identity, no tools (user, 2026-11-02) — in every build, not just the packaged one.
  if (!EMAIL_RE.test(String(email || '').trim())) return [];
  if (!PACKAGED) return SUITES.slice();
  if (isAdmin(email)) return SUITES.slice(); // an admin can use every tool (they manage access, after all)
  // activeEntitlements() prefers the admin-set config on V: (live), falling back to the GitHub-sourced cache -
  // read here rather than mutating entitlementsCache, so the async GitHub refresh can't clobber an admin's grants.
  const ent = activeEntitlements();
  const key = String(email || '').trim().toLowerCase();
  const granted = (key && ent.grants && ent.grants[key]) || ent.default || ['smartComm'];
  // smartComm is always on, regardless of what the entitlements file says -
  // it's the one tool every packaged install should be able to use out of
  // the box per the original ask, so a malformed/missing entitlements file
  // can never accidentally lock out the one thing that must always work.
  // Matches the SUITES/pools casing (camelCase, see SUITES below) - confirmed live that an entitlements
  // default of lowercase 'smartcomm' never actually matched the real suite key 'smartComm' anywhere it was
  // compared against, silently defeating the entire "on by default" guarantee this function exists to give.
  return Array.from(new Set([...granted, 'smartComm']));
}

// This runner can be used by anyone, but its maintainer should always get a copy of every emailed report,
// regardless of whose address was typed into the UI's own "Report Email" field — added 2026-10-02 per user
// request. Every report sender here (nodemailer's `to`) already accepts a comma-separated address list, so
// this just appends the owner's address instead of needing a separate CC mechanism.
// `let` (not const) so an admin can change the owner/CC address from the Admin tab (see applyAdminConfig).
let ALWAYS_CC_EMAIL = 'amitmishra@donegalgroup.com';
// Identifies who is submitting/stopping a run, so this shared, single-server tool can let a second,
// different person in alongside whoever is already running something (see SUITE_MAX_PARALLEL below) and show
// everyone who currently holds a session — added 2026-10-05 per user request ("tool can only be used by
// one person at a time"). Same shape as the reportEmail checks already scattered through the job builders.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function withAlwaysCc(email) {
  const typed = String(email || '').trim();
  if (!typed) return ALWAYS_CC_EMAIL;
  if (typed.toLowerCase() === ALWAYS_CC_EMAIL.toLowerCase()) return typed;
  return `${typed},${ALWAYS_CC_EMAIL}`;
}

// ── Admin config (shared on the team drive, edited in-app by an admin) ───────
// ONE shared file on V: (RUNNER_ADMIN_CONFIG, set by electron-app/main.js) holding everything an admin can
// change without a rebuild: who's an admin, tab access (entitlements), environment URLs, the mail relay, and
// S3 settings. Read by every installed copy; written only by the Admin tab. Entirely OPTIONAL and
// backward-compatible: if the file is absent/unreadable (no V:, offline, not set up yet), NOTHING changes -
// entitlements still come from GitHub, URLs from helpers/envConfig.js, SMTP/S3 from their env defaults. Each
// field below is applied only when the admin actually set it, so a partial config never blanks a working value.
const ADMIN_CONFIG_FILE = process.env.RUNNER_ADMIN_CONFIG
  || path.join(__dirname, '..', 'runtime-data', 'admin-config.json');
const ADMIN_CONFIG_POLL_MS = 2 * 60 * 1000;
let adminConfig = {};

function applyAdminConfig() {
  if (adminConfig.ownerEmail) ALWAYS_CC_EMAIL = String(adminConfig.ownerEmail).trim();
  // Entitlements are NOT copied into entitlementsCache here - allowedSuitesFor reads them live via
  // activeEntitlements() so the async GitHub refresh (refreshEntitlements) can never overwrite an admin's grants.
  // Environment URLs: overlay only the keys the admin actually set onto helpers/envConfig.js's defaults.
  if (adminConfig.environmentUrls && typeof adminConfig.environmentUrls === 'object') {
    for (const k of Object.keys(adminConfig.environmentUrls)) {
      const v = adminConfig.environmentUrls[k];
      // Each env is an object { writeBizUrl, policyCenterUrl } - merge so a partial override keeps the other URL,
      // and a stray string never clobbers the object shape buildPolicyJob depends on.
      if (v && typeof v === 'object') ENV_URLS[k] = Object.assign({}, ENV_URLS[k], v);
    }
  }
  // SMTP + S3: set the env vars spawned jobs inherit, only when a value was provided.
  const smtp = adminConfig.smtp || {};
  if (smtp.host) process.env.EMAIL_SMTP_HOST = String(smtp.host);
  if (smtp.port) process.env.EMAIL_SMTP_PORT = String(smtp.port);
  if (smtp.from) process.env.EMAIL_FROM = String(smtp.from);
  const s3 = adminConfig.s3 || {};
  if (s3.adminUrl) process.env.SMARTCOMM_S3_ADMIN_URL = String(s3.adminUrl);
  if (s3.loginEmail) process.env.SMARTCOMM_OKTA_LOGIN_EMAIL = String(s3.loginEmail);
  if (s3.sessionOwner) process.env.SMARTCOMM_OKTA_SESSION_OWNER = String(s3.sessionOwner);
}

function loadAdminConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(ADMIN_CONFIG_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object') { adminConfig = parsed; applyAdminConfig(); }
  } catch (e) { /* no admin-config yet, or drive unreachable - keep every current default */ }
}

function adminEmails() {
  const list = (adminConfig.adminEmails || []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
  return list.length ? list : [ALWAYS_CC_EMAIL.toLowerCase()];
}
function isAdmin(email) {
  return adminEmails().includes(String(email || '').trim().toLowerCase());
}
// Tab access comes from the admin-set config on V: when present (live, authoritative), else the GitHub-sourced
// cache - read by allowedSuitesFor on every check so no async refresh can clobber an admin's grants.
function activeEntitlements() {
  if (adminConfig.entitlements && Array.isArray(adminConfig.entitlements.default)) return adminConfig.entitlements;
  return entitlementsCache;
}

const POLICY_DIR = path.join(__dirname, '..');
const CLAIMS_DIR = path.join(__dirname, '..', '..', 'ClaimCenter-Automation');
const RECON_DIR = path.join(__dirname, '..', '..', 'cc-migration-reconciliation');
const RECON_UPLOADS_DIR = path.join(RECON_DIR, 'data', 'uploads');
const RECON_REPORTS_DIR = path.join(RECON_DIR, 'reports');
const PDF_COMPARE_SCRIPT = path.join(POLICY_DIR, 'tools', 'pdf-compare', 'compare_insurance_pdfs.py');
const PDF_COMPARE_REPORTS_DIR = path.join(POLICY_DIR, 'reports', 'pdf-compare');
const JIRA_REPORT_SCRIPT = path.join(POLICY_DIR, 'scripts', 'jiraReport.js');
const JIRA_STATUS_DECK_SCRIPT = path.join(POLICY_DIR, 'scripts', 'jiraStatusDeck.js');
const JIRA_REPORTS_DIR = path.join(POLICY_DIR, 'reports', 'jira');
const CC_UI_REPORTS_DIR = path.join(CLAIMS_DIR, 'results', 'ccUi');
const S3_DOWNLOAD_SCRIPT = path.join(CLAIMS_DIR, 'scripts', 'downloadSmartCommFile.js');
const S3_DOWNLOADS_DIR = path.join(CLAIMS_DIR, 'results', 's3Downloads');
// SmartCOMM tool, "BillingCenter documents" view: scripts/sortBcSmartCommPdfs.js pulls every BC SmartCOMM PDF from
// S3 (Inbound Pending > smartcomm > output > output > archive > processing) and files it per template on the team drive.
const BC_DOCS_SCRIPT = path.join(CLAIMS_DIR, 'scripts', 'sortBcSmartCommPdfs.js');
const BC_DOCS_DIR = process.env.BC_SORT_OUT || 'S:\\Shared Folders\\Policy Center Initiative\\Quality Assurance\\Amit\\SmartComm\\BillingCenter-Templates';
// The same refresh also files the request payloads (scripts/sortBcPayloadsByEvent.js) by eventName; a payload has
// the same guid as its PDF, so each document links to the XML it was generated from.
const BC_REFRESH_SCRIPT = path.join(CLAIMS_DIR, 'scripts', 'refreshBcDocsAndPayloads.js');
const BC_PAYLOAD_DIR = process.env.BC_PAYLOAD_OUT || 'S:\\Shared Folders\\Policy Center Initiative\\Quality Assurance\\Amit\\SmartComm\\BillingCenter-Payloads';
const S3_ESTABLISH_SESSION_SCRIPT = path.join(CLAIMS_DIR, 'scripts', 'establishS3Session.js');
// OneInc payment test designs (ClaimCenter-Automation's helpers/oneInc + scripts/runOneInc.js). The workbooks and
// the AutomationResults folder live under ONEINC_DIR (default S:\Shared Folders\Policy Center Initiative\Quality Assurance\Amit\OneInc, the team share).
const ONEINC_SCRIPT = path.join(CLAIMS_DIR, 'scripts', 'runOneInc.js');
const ONEINC_TIERS = ['test', 'dev'];
function oneIncModule(name) { return require(path.join(CLAIMS_DIR, 'helpers', 'oneInc', name)); }
function oneIncResultsDir() { try { return oneIncModule('reportService').RESULTS_DIR; } catch (e) { return null; } }
// S3 defaults come from the helper itself (s3AdminService.js), so the Admin tab pre-fills the real values an
// admin can then tweak - no second copy to drift. Requiring it is side-effect-free (consts + functions only).
let S3_HELPER_DEFAULTS = { adminUrl: '', loginEmail: '' };
try {
  const _s3svc = require(path.join(CLAIMS_DIR, 'helpers', 's3Download', 's3AdminService'));
  S3_HELPER_DEFAULTS = { adminUrl: _s3svc.S3_ADMIN_URL || '', loginEmail: _s3svc.LOGIN_EMAIL || '' };
} catch (e) { /* helper not reachable in some dev layouts - the Admin tab just shows blank S3 then */ }
// Mirrors scripts/jiraReport.js's ALL_TRACK_KEYS/TRACK_DEFS - kept as a
// separate literal (not required in) so this server has zero dependency on
// exceljs/axios just to render the tab's chip labels.
const JIRA_TRACKS = {
  Enhancement: { label: 'Enhancement' },
  ClaimCenter: { label: 'ClaimCenter' },
  SmartComm: { label: 'SmartComm' },
  NautilusOther: { label: 'Nautilus/Other Projects' },
};
// Donegal's Jira Cloud site - not a secret (it's in .env.example). Used whenever neither Settings nor .env sets
// JIRA_SITE, so an installed copy only needs each person's own Jira email + API token (Settings tab).
const DEFAULT_JIRA_SITE = 'donegalgroup.atlassian.net';
function jiraConfigured() {
  return Boolean(process.env.JIRA_EMAIL && process.env.JIRA_API_TOKEN);
}
// "https://donegalgroup.atlassian.net/jira/..." -> "donegalgroup.atlassian.net" - jiraReport.js builds
// "https://${JIRA_SITE}/rest/..." itself, so a pasted browser URL would otherwise break every request.
function normalizeJiraSite(site) {
  return String(site || '').trim().replace(/^https?:\/\//i, '').replace(/[\/?#].*$/, '');
}
// User-added queries (runner's "Add a new query" form) - same file
// scripts/jiraReport.js reads at fetch time, so a track added here is
// immediately usable in a run with no server restart needed.
const CUSTOM_TRACKS_FILE = path.join(POLICY_DIR, 'scripts', 'jiraTracks.custom.json');
const PORT = process.env.RUNNER_PORT || 3000;

function loadCustomTracks() {
  try {
    const list = JSON.parse(fs.readFileSync(CUSTOM_TRACKS_FILE, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function saveCustomTracks(list) {
  fs.writeFileSync(CUSTOM_TRACKS_FILE, JSON.stringify(list, null, 2) + '\n');
}

// Every track key/chart-visible label the UI and jiraReport.js can currently
// select from - built-ins first, then whatever's in the custom file, read
// fresh each call so an add/remove shows up without a restart.
function getAllJiraTracks() {
  const tracks = {};
  Object.keys(JIRA_TRACKS).forEach((k) => { tracks[k] = { label: JIRA_TRACKS[k].label, custom: false }; });
  loadCustomTracks().forEach((c) => { tracks[c.key] = { label: c.label, custom: true, jql: c.jql, filterDoneRetired: Boolean(c.filterDoneRetired) }; });
  return tracks;
}

// Excel sheet names: <=31 chars, no \ / ? * [ ] : - and keeping the 3
// existing reserved sheet names free avoids a custom track silently
// colliding with the Data/Summary sheets jiraReport.js always writes.
const RESERVED_SHEET_NAMES = new Set(['Data', 'Summary - By Track-Sprint', 'Summary - By Assignee']);
function sanitizeSheetName(label) {
  return String(label).replace(/[\\/?*[\]:]/g, '-').trim().slice(0, 31) || 'Track';
}
function sanitizeTrackKey(label) {
  const key = String(label).replace(/[^A-Za-z0-9]/g, '');
  return key || 'Track' + Date.now();
}

fs.mkdirSync(RECON_UPLOADS_DIR, { recursive: true });
fs.mkdirSync(PDF_COMPARE_REPORTS_DIR, { recursive: true });
fs.mkdirSync(JIRA_REPORTS_DIR, { recursive: true });
fs.mkdirSync(CC_UI_REPORTS_DIR, { recursive: true });
fs.mkdirSync(S3_DOWNLOADS_DIR, { recursive: true });

loadCachedEntitlements();
refreshEntitlements(); // fire-and-forget on boot, don't delay server startup on a slow/offline GitHub fetch
setInterval(refreshEntitlements, ENTITLEMENTS_POLL_MS);
// Shared admin config (V:) is applied AFTER the GitHub entitlements above, so an admin's in-app changes win.
// Re-read on a timer so one admin's grant/revoke reaches everyone else without an app restart.
loadAdminConfig();
setInterval(loadAdminConfig, ADMIN_CONFIG_POLL_MS);

// ── Per-install settings (packaged build only - Settings tab in index.html) ─
// Persisted name/email/SmartCOMM data dir/credentials for a standalone install. A packaged build never
// ships either repo's .env (stage-resources.js excludes it so no secret is ever baked into the installer),
// so this is the ONLY place an installed copy gets its ClaimCenter/WriteBiz logins from. electron-app/
// main.js points RUNNER_SETTINGS_FILE at app.getPath('userData'); falls back to runtime-data/ for dev use.
const SETTINGS_FILE = process.env.RUNNER_SETTINGS_FILE
  || path.join(__dirname, '..', 'runtime-data', 'runner-settings.json');

function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (e) { return {}; }
}

// Settings field -> the env var every spawned job inherits it as (spawn's env starts from process.env).
// `secret` fields are stored byte-for-byte (a leading/trailing space is a legal password character);
// everything else is trimmed.
const SETTINGS_ENV_FIELDS = [
  { field: 'smartCommDataDir', env: 'SMARTCOMM_DATA_DIR' },
  { field: 'ccUser', env: 'CC_USER' },
  { field: 'ccPass', env: 'CC_PASS', secret: true },
  { field: 'ccAdminUser', env: 'CC_ADMIN_USER' },
  { field: 'ccAdminPass', env: 'CC_ADMIN_PASS', secret: true },
  // ContactManager (OneInc cases that edit an Address Book contact for the test and restore it afterwards).
  { field: 'cmUser', env: 'CM_USER' },
  { field: 'cmPass', env: 'CM_PASS', secret: true },
  // One WriteBiz login for every state (used when a state has no WB_USER_<state> of its own) - field names wbUser / wbPass.
  { field: 'wbUser', env: 'WB_USER' },
  { field: 'wbPass', env: 'WB_PASS', secret: true },
  ...['DE', 'PA', 'MI', 'WI'].flatMap((st) => [
    { field: `wbUser${st}`, env: `WB_USER_${st}` },
    { field: `wbPass${st}`, env: `WB_PASS_${st}`, secret: true },
  ]),
  // Jira Report tab (scripts/jiraReport.js) - each person's OWN Atlassian login; site falls back to DEFAULT_JIRA_SITE.
  { field: 'jiraSite', env: 'JIRA_SITE' },
  { field: 'jiraEmail', env: 'JIRA_EMAIL' },
  { field: 'jiraApiToken', env: 'JIRA_API_TOKEN', secret: true },
];

// Whatever each var was BEFORE Settings touched it - this repo's own .env in dev use, electron-app/main.js's
// bundled SmartCOMM data path in a packaged build, or nothing. A blank Settings field restores this rather
// than deleting outright, so saving the form just to change your email can never wipe a value a dev
// machine's own .env was already providing.
const ENV_BASELINE = {};
SETTINGS_ENV_FIELDS.forEach(({ env }) => { ENV_BASELINE[env] = process.env[env]; });

function applySettingsToEnv(settings) {
  for (const { field, env } of SETTINGS_ENV_FIELDS) {
    if (settings[field]) process.env[env] = settings[field];
    else if (ENV_BASELINE[env] === undefined) delete process.env[env];
    else process.env[env] = ENV_BASELINE[env];
  }
}

// Once at boot (so a restart remembers last session's settings), again on every POST /api/settings below.
applySettingsToEnv(loadSettings());

// ── Usage tracking (team-wide, via a shared append-only log) ────────────────
// Every accepted run appends one JSON line here; the Stats tab reads + aggregates it. A packaged build points
// RUNNER_USAGE_LOG at the shared V: drive (see electron-app/main.js) so ONE file collects everyone's runs -
// no backend, no token. Append-only, one line per run, so concurrent writers from different machines don't
// corrupt each other. Best-effort on both ends: a logging failure (drive down, lock) must NEVER block a run,
// and an unreadable/missing log just reads as "no data yet".
const USAGE_LOG_FILE = process.env.RUNNER_USAGE_LOG
  || path.join(__dirname, '..', 'runtime-data', 'usage.jsonl');

function recordUsage(rec) {
  try {
    fs.mkdirSync(path.dirname(USAGE_LOG_FILE), { recursive: true });
    fs.appendFileSync(USAGE_LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...rec }) + '\n');
  } catch (e) { /* never let usage logging break a run */ }
}

function readUsage() {
  try {
    return fs.readFileSync(USAGE_LOG_FILE, 'utf8')
      .split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch (e) { return null; } })
      .filter(Boolean);
  } catch (e) { return []; }
}

// ── Catalogs (single source of truth - the UI just renders these) ──────────

// LOB -> spec file, mirrors runners/run-states.ps1's $testFile switch.
const POLICY_LOB = {
  BOP:     { label: 'BOP',          file: 'Create_BOP.test.js' },
  PACKAGE: { label: 'Package (CP)', file: 'Create_Package.test.js' },
  CA:      { label: 'CA',           file: 'Create_CA.test.js' },
};
const POLICY_STATES = ['DE', 'WI', 'PA', 'MI'];
// "CA Refresh" project (Jira ABP-593): the CA policy workflow plus coverage validation from the test-case
// preconditions + product model, for every state those test cases name. Data: helpers/caRefreshData.json.
const CA_REFRESH_DATA = require(path.join(POLICY_DIR, 'helpers', 'caRefreshData.json'));
const CA_REFRESH_STATES = CA_REFRESH_DATA.states;
const CA_REFRESH_LOB = { BUSINESS_AUTO: { label: 'Business Auto' }, AUTO_DEALERS: { label: 'Auto Dealers' } };
// "WB Express" project (ABP-1814/1817/1820/1823/1824): one job per WBX group runs WBX_Cases.test.js - every test case of
// that group's QA workbook judged and written to a Word result document (runtime-data/wbx). Groups: helpers/wbx/wbxGroups.js.
const WBX_GROUPS = Object.fromEntries(Object.entries(require(path.join(POLICY_DIR, 'helpers', 'wbx', 'wbxGroups.js')).GROUPS).map(([k, g]) => [k, { label: `${g.label} (${g.story})` }]));
// same states as the standard Policy suite (WB Express is offered wherever BOP is written)
const WBX_STATES = POLICY_STATES;
const POLICY_PROJECTS = {
  REGRESSION: { label: 'Regression' },
  CA_REFRESH: { label: 'CA Refresh' },
  WB_EXPRESS: { label: 'WB Express' },
};
// Shown in this order regardless of which are wired up yet; the UI greys out
// any key missing from helpers/envConfig.js's ENV_URLS so a click can never
// silently run against the wrong URL (getEnvUrls() falls back to qa).
const POLICY_ENV_ORDER = ['test', 'qa', 'dev', 'training', 'perf'];

// LOB -> ClaimCenter project name (playwright.config.js) + the env var
// getNextPolicy() reads for that LOB (see helpers/claimCenterBase.js and
// tests/lob/*.e2e.test.js, all currently hardcoded to the _PA policy var).
const CLAIMS_LOB = {
  BOP:     { label: 'BOP',          project: 'E2E - BOP',                policyVar: 'POLICY_BOP_PA' },
  PACKAGE: { label: 'Package (CP)', project: 'E2E - Commercial Package', policyVar: 'POLICY_CP_PA' },
  CA:      { label: 'CA',           project: 'E2E - Commercial Auto',    policyVar: 'POLICY_CAU_PA' },
  PA:      { label: 'PA Auto',      project: 'E2E - PA Auto',            policyVar: 'POLICY_PA_AUTO' },
  HO:      { label: 'Homeowners',   project: 'E2E - Homeowners',         policyVar: 'POLICY_HO_PA' },
  WC:      { label: 'Workers Comp', project: 'E2E - Workers Comp',       policyVar: 'POLICY_WC_PA' },
};
// E2E steps the Claims tab can switch on/off (ClaimCenter-Automation helpers/e2eSteps.js reads CC_E2E_STEPS).
// FNOL always runs unless an existing claim # is given; activities always run.
const CLAIMS_STEPS = {
  reserve:  { label: 'Reserve',              default: true },
  payment:  { label: 'Partial payment',      default: true },
  approval: { label: 'Approval',             default: true },
  recovery: { label: 'Subro recovery + credit', default: true },
  close:    { label: 'Final payment + close', default: false },
};
const CLAIMS_PLATFORMS = ['cloud']; // CC_ENV — claims are created on cloud only (user, 2026-11-03)
const CLAIMS_TIERS = ['test', 'dev'];         // CC_TIER

// Regression Test Design V1.0 (85 cases across 36 cards) + RX cases added beyond it (LOB / integration variants) — ClaimCenter-Automation's tests/Regression specs, cloud only.
// The case list, automation status (AUTOMATED / PARTIAL / MANUAL), limitations and the test data each case needs live in
// that repo's helpers/regression/catalog.json (read fresh on every request, so a git pull there shows up without a
// restart); each case's last result is results/regression/latest/<TC>.json, written by the specs themselves.
const REGRESSION_TIERS = ['test', 'dev'];
const REGRESSION_CATALOG = path.join(CLAIMS_DIR, 'helpers', 'regression', 'catalog.json');
const REGRESSION_RESULTS = path.join(CLAIMS_DIR, 'results', 'regression');
const REGRESSION_ID_RE = /^(TC|RX)\d{3}$/; // TC = Regression Test Design V1.0, RX = cases added beyond it
function loadRegressionCatalog() {
  return JSON.parse(fs.readFileSync(REGRESSION_CATALOG, 'utf8'));
}
// Which of a case's required env vars are missing for a tier. "A|B" = either one. POLICY_* vars also count when set
// per tier (POLICY_X_TEST), the way claimCenterBase.getNextPolicy reads them. Looks at this process's environment
// (Settings) and ClaimCenter-Automation/.env.
function regressionMissing(c, tier, claimsEnv) {
  const has = (v) => [v, `${v}_${String(tier).toUpperCase()}`].some((k) => { const v = String(process.env[k] || claimsEnv[k] || '').trim(); return v && !/XXXX/i.test(v); }); // XXXX = .env placeholder
  return (c.requires || []).filter((req) => !req.split('|').some(has));
}
function readRegressionLatest(id) {
  try { return JSON.parse(fs.readFileSync(path.join(REGRESSION_RESULTS, 'latest', `${id}.json`), 'utf8')); } catch (e) { return null; }
}

// Migration-reconciliation tier options — same CC_TIER axis as the claims
// suite, but a separate constant since the two projects' tier support can
// (and currently does — see cc-migration-reconciliation's own README) drift
// independently, e.g. one tier being temporarily down on one side.
const RECON_TIERS = ['test', 'dev'];

// SmartCOMM Template Validator — cloud only (see ClaimCenter-Automation's
// helpers/smartComm/); DEV/TEST/QA are cloud instance tiers, a different
// axis from claims' onprem/cloud split above. "qa" needs CC_BASE_URL_CLOUD_QA
// set in that repo's .env before it'll hit the right instance — same
// unenforced convention the claims suite's own tiers already rely on
// (claimCenterBase.js falls back silently if a tier's URL isn't set, it
// doesn't hard-fail), not a new gap introduced here.
const SMARTCOMM_TIERS = ['dev', 'test', 'qa'];
const SMARTCOMM_CATALOG_PATH = path.join(CLAIMS_DIR, 'helpers', 'smartComm', 'catalogService.js');

// The template list lives in Claims_Documents_Index.xlsx (BA/QA-maintained),
// read fresh on every /api/config call so an edit to that spreadsheet shows
// up without restarting this server — this repo never copies its rows in.
function getSmartCommTemplates() {
  try {
    const catalogService = require(SMARTCOMM_CATALOG_PATH);
    return catalogService.loadTemplateCatalog({ refresh: true })
      .map((t) => ({ digNumber: t.digNumber, documentName: t.documentName, states: t.states, lob: t.lob, interactiveOrOnDemand: t.interactiveOrOnDemand }));
  } catch (e) {
    console.error('SmartCOMM catalog unavailable:', e.message);
    return [];
  }
}

// Data Update & Dropdown Validation — a DIFFERENT test from reconciliation:
// it opens Edit on every section, compares dropdown option lists, and
// ALWAYS clicks Update to confirm old claim data still saves cleanly. It
// WRITES to whatever claims it's pointed at. Same tier axis as reconciliation.
const UPDATE_VALIDATION_TIERS = ['test', 'dev'];

const app = express();
app.use(express.json({ limit: '15mb' })); // bulk claims-file uploads travel as base64 JSON — see /api/recon/upload
// Real sign-in (runner/auth.js): an emailed 6-digit code proves who you are; every route below acts as that person.
const auth = require('./auth').createAuth({
  dataDir: path.dirname(SETTINGS_FILE),
  packaged: PACKAGED,
  sendMail: (msg) => require('nodemailer').createTransport({
    host: process.env.EMAIL_SMTP_HOST || 'smtp.donegalgroup.com', port: Number(process.env.EMAIL_SMTP_PORT) || 25, secure: false, tls: { rejectUnauthorized: false },
  }).sendMail({ from: process.env.EMAIL_FROM || 'automation@donegalgroup.com', ...msg }),
});
auth.mount(app);

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

// Generated reports (HTML/XLSX/JSON/CSV) served read-only so the UI can link straight to them after a run.
app.use('/reports/recon', express.static(RECON_REPORTS_DIR));
app.use('/reports/pdf-compare', express.static(PDF_COMPARE_REPORTS_DIR));
app.use('/reports/jira', express.static(JIRA_REPORTS_DIR));
app.use('/reports/cc-ui', express.static(CC_UI_REPORTS_DIR));
app.use('/reports/s3-download', express.static(S3_DOWNLOADS_DIR));
app.use('/reports/bc-docs', express.static(BC_DOCS_DIR));
app.use('/reports/bc-payloads', express.static(BC_PAYLOAD_DIR, { setHeaders: (r) => r.type('text/plain') }));
// Template folders + their PDFs (newest first) for the BillingCenter documents view.
app.get('/api/smartComm/bcDocs', (req, res) => {
  try {
    if (!fs.existsSync(BC_DOCS_DIR)) return res.json({ dir: BC_DOCS_DIR, templates: [], refreshedAt: null });
    const idx = path.join(BC_DOCS_DIR, 'index.csv');
    // index.csv (written by the script on every refresh) is the whole listing — one file read instead of
    // stat-ing every PDF on the network drive (725 files took ~6 s that way). Columns: file,template,downloaded,re_line.
    const byTemplate = {};
    if (fs.existsSync(idx)) {
      fs.readFileSync(idx, 'utf8').split(/\r?\n/).slice(1).forEach((l) => {
        const m = l.match(/^([^,]+),([^,]+),([^,]*),"?(.*?)"?$/);
        if (!m) return;
        (byTemplate[m[2]] = byTemplate[m[2]] || []).push({ name: m[1], subject: m[4], mtime: Date.parse(m[3]) || 0 });
      });
    }
    const templates = Object.keys(byTemplate).sort()
      .map((name) => ({ name, files: byTemplate[name].sort((a, b) => b.mtime - a.mtime) }));
    // Payloads: index.csv columns guid,eventName,account,channel,s3LastModified.
    const pidx = path.join(BC_PAYLOAD_DIR, 'index.csv'), payloads = {}, events = {};
    if (fs.existsSync(pidx)) fs.readFileSync(pidx, 'utf8').split(/\r?\n/).slice(1).forEach((l) => {
      const [guid, event] = l.split(','); if (!guid || !event) return;
      payloads[guid] = event; events[event] = (events[event] || 0) + 1;
    });
    res.json({ dir: BC_DOCS_DIR, templates, refreshedAt: fs.existsSync(idx) ? fs.statSync(idx).mtimeMs : null,
      payloadDir: BC_PAYLOAD_DIR, payloads, payloadEvents: events, payloadsRefreshedAt: fs.existsSync(pidx) ? fs.statSync(pidx).mtimeMs : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// OneInc AutomationResults (Reports/Screenshots/Logs/Evidence/...) — the HTML reports link to their screenshots with
// relative paths, so serving the whole folder keeps those links working from the browser.
app.use('/reports/oneinc', (req, res, next) => {
  const dir = oneIncResultsDir();
  if (!dir || !fs.existsSync(dir)) return res.status(404).send('No OneInc results yet');
  return express.static(dir)(req, res, next);
});
// Open a OneInc result file (the per-case Word documents) IN PLACE from the results folder on V: with its own program.
// Through the browser a .docx is downloaded into Downloads as "<id> (2).docx", marked as from the internet, and Word
// refused to open those copies for the team (2026-10-28). Only inside the desktop app and only for requests from this
// PC; otherwise { opened: false } and the page falls back to the download.
app.post('/api/oneInc/openFile', express.json(), async (req, res) => {
  try {
    const root = oneIncResultsDir();
    const rel = String((req.body && req.body.url) || '').replace(/^\/reports\/oneinc\//, '').split('/').map(decodeURIComponent).join(path.sep);
    const file = root ? path.resolve(root, rel) : '';
    if (!root || !file.startsWith(path.resolve(root) + path.sep) || !fs.existsSync(file)) return res.status(404).json({ opened: false, error: 'file not found' });
    const local = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || '');
    if (!process.versions.electron || !local) return res.json({ opened: false, path: file });
    const err = await require('electron').shell.openPath(file);
    res.json(err ? { opened: false, path: file, error: err } : { opened: true, path: file });
  } catch (e) { res.status(500).json({ opened: false, error: e.message }); }
});

// ── OneInc: scenario inventory (workbooks + classification + Jira readiness + last status) and run history ───
let oneIncInventoryCache = null;
// Workbook inventory + classification + Jira readiness, cached 5 minutes (refresh forces a reload).
async function loadOneIncInventory(refresh) {
    if (!oneIncInventoryCache || refresh || Date.now() - oneIncInventoryCache.at > 5 * 60 * 1000) {
      // Drop the cached OneInc modules (recipes, recipe/profile extension files, reportService's results cache) so new
      // recipes and the latest results show without restarting the Runner (2026-10-21: parallel workers add recipes).
      const oneIncDir = path.join(CLAIMS_DIR, 'helpers', 'oneInc') + path.sep;
      for (const k of Object.keys(require.cache)) if (k.startsWith(oneIncDir)) delete require.cache[k];
      const inv = oneIncModule('inventoryService').loadInventory();
      const readiness = await oneIncModule('jiraReadiness').loadReadiness();
      const { classify } = oneIncModule('classifier');
      const { RECIPES } = oneIncModule('scenarioRecipes');
      oneIncInventoryCache = {
        at: Date.now(),
        data: {
          dir: inv.dir,
          jira: { available: readiness.available, reason: readiness.reason, site: process.env.JIRA_SITE || DEFAULT_JIRA_SITE },
          stories: inv.workbooks.map((w) => ({ story: w.story, title: w.meta.description || w.fileName, file: w.fileName, cases: w.sheets.reduce((a, s) => a + s.cases, 0), jira: readiness.stories[w.story] || null })),
          scenarios: inv.cases.map((tc) => {
            const cls = classify(tc, { readiness });
            return { scenarioId: tc.scenarioId, story: tc.story, sheet: tc.sheet, tcId: tc.tcId, name: tc.name, description: tc.description, priority: tc.priority,
              automation: cls.automation, reason: cls.reason, profile: RECIPES[tc.scenarioId] ? RECIPES[tc.scenarioId].profile : null };
          }),
        },
      };
    }
  return oneIncInventoryCache.data;
}

app.get('/api/oneInc/scenarios', async (req, res) => {
  try {
    const data = await loadOneIncInventory(Boolean(req.query.refresh));
    const rs = oneIncModule('reportService');
    // Last status = each case's newest ATTEMPTED result from ANY run (not just the newest run, where cases that
    // weren't selected used to look "NOT EXECUTED"). Non-automated cases keep their category reason.
    const agg = rs.aggregate();
    const last = {};
    for (const [id, l] of Object.entries(agg.latest)) last[id] = { status: l.status, reason: l.reason, devNote: l.devNote, runId: l.runId, at: l.at };
    const runs = rs.listRuns(undefined, 1);
    const latest = runs.length ? rs.loadRun(runs[0].runId) : null;
    // In progress: the run file says so (complete === false), or — for a run written before that flag existed —
    // scenarios are still "Queued" and the file was rewritten in the last 10 minutes.
    let latestRun = null;
    if (latest) {
      const queued = latest.results.filter((r) => /^Queued/.test(r.reason || '')).length;
      // A STOPPED run never writes complete=true — without an age limit it showed RUNNING forever (2026-10-22). The run
      // file is rewritten after every case and every provisioning step, so 30 min without a write = not running.
      const age = Date.now() - Date.parse(latest.run.finishedAt || latest.run.startedAt);
      const inProgress = (latest.run.complete === false && age < 30 * 60 * 1000)
        || (latest.run.complete === undefined && queued > 0 && age < 10 * 60 * 1000);
      const planned = latest.run.planned || latest.results.filter((r) => r.automation === 'AUTOMATED' && r.reason !== 'Automated, not selected for this run').length;
      latestRun = { runId: latest.run.runId, inProgress, planned, done: latest.run.done != null ? latest.run.done : planned - queued, summary: latest.run.summary };
    }
    res.json({ ...data, last, latestRunId: latest ? latest.run.runId : null, latestRun });
  } catch (e) {
    res.status(500).json({ error: `OneInc inventory unavailable: ${e.message}` });
  }
});
app.get('/api/oneInc/runs', (req, res) => {
  try {
    // Counts per run = only the scenarios that run attempted (reportService.aggregate), not the dev-pending /
    // not-selected rows every run report lists.
    const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 30));
    const agg = oneIncModule('reportService').aggregate();
    // Only what the history table shows (aggregate() also carries each run's header for /overview).
    res.json({ runs: agg.runs.slice(0, limit).map((r) => ({ runId: r.runId, startedAt: r.startedAt, durationMs: r.durationMs, scope: String(r.scope || '').slice(0, 200), complete: r.complete, tier: r.tier, counts: r.counts, byStory: r.byStory })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Test-data stock (ClaimCenter-Automation helpers/oneInc/testClaims.js): Unused / Used new claims per claim type and
// the Excel sheet that lists them — for the OneInc tab's "Create test data" step (2026-10-27).
app.get('/api/oneInc/testClaims', (req, res) => {
  try {
    const picker = oneIncModule('claimPicker');
    const pool = picker.readPool();
    const types = {};
    for (const [profile, list] of Object.entries(pool)) {
      if (profile.startsWith('_') || !Array.isArray(list)) continue;
      const t = types[profile] = { unused: [], used: 0, notUsable: 0 };
      for (const e of list) {
        if (!e.usable) t.notUsable++;
        else if (e.status === 'Unused') t.unused.push(e.claim);
        else t.used++;
      }
    }
    const sheet = oneIncModule('testClaims').SHEET_FILE;
    const root = oneIncResultsDir();
    const sheetUrl = root && fs.existsSync(sheet) ? '/reports/oneinc/' + path.relative(root, sheet).split(path.sep).map(encodeURIComponent).join('/') : null;
    res.json({ types, sheetUrl });
  } catch (e) {
    res.status(500).json({ error: `Test-data stock unavailable: ${e.message}` });
  }
});

// Status by Jira story: for every story, the LATEST attempted result of each automated case across all runs, the
// manual / needs-data counts, Jira readiness, and that story's own run history.
app.get('/api/oneInc/storyStatus', async (req, res) => {
  try {
    const data = await loadOneIncInventory(Boolean(req.query.refresh));
    const agg = oneIncModule('reportService').aggregate();
    const stories = data.stories.map((st) => {
      const sc = data.scenarios.filter((s) => s.story === st.story);
      const auto = sc.filter((s) => s.automation === 'AUTOMATED');
      const latest = { PASS: 0, FAIL: 0, BLOCKED: 0, NEVER: 0 };
      let lastTested = '';
      const cases = auto.map((s) => {
        const l = agg.latest[s.scenarioId];
        latest[l ? l.status : 'NEVER']++;
        if (l && l.at > lastTested) lastTested = l.at;
        return { scenarioId: s.scenarioId, name: s.name, status: l ? l.status : 'NEVER RUN', reason: l ? l.reason : '', devNote: l ? l.devNote : '',
          runId: l ? l.runId : null, at: l ? l.at : null, claim: l ? l.claim : '' };
      });
      const notAuto = {};
      sc.filter((s) => s.automation !== 'AUTOMATED').forEach((s) => { notAuto[s.automation] = (notAuto[s.automation] || 0) + 1; });
      const runs = agg.runs.filter((r) => r.byStory[st.story]).map((r) => ({ runId: r.runId, startedAt: r.startedAt, counts: r.byStory[st.story] }));
      return { story: st.story, title: st.title, jira: st.jira, totalCases: sc.length, automated: auto.length, latest, notAutomated: notAuto, lastTested, cases, runs };
    });
    stories.sort((a, b) => Number(a.story.replace(/\D/g, '')) - Number(b.story.replace(/\D/g, '')));
    res.json({ stories, jiraSite: data.jira.site });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ── OneInc tab, story-first layout (2026-11-12) ─────────────────────────────────────────────────────────
// The tab used to download every case, every story's cases and the whole latest run (about 1.9 MB) and draw all
// 729 rows. Now: /overview (totals + one line per story + is a run in progress), /story/:key (that story's cases,
// when it's clicked), /case (one case's last result, when "details" is opened), /currentRun (only the cases the
// latest run selected). The older /scenarios, /storyStatus and /runs/:id routes stay for anything still using them.
function oneIncLatestRun(agg) {
  const r = agg.runs[0];
  if (!r) return null;
  // In progress: the run file says so (complete === false), or — for a run written before that flag existed —
  // scenarios are still "Queued" and the file was rewritten in the last 10 minutes. A STOPPED run never writes
  // complete=true, so 30 min without a write = not running.
  const age = Date.now() - Date.parse(r.finishedAt || r.startedAt);
  const inProgress = (r.completeFlag === false && age < 30 * 60 * 1000) || (r.completeFlag === undefined && r.queued > 0 && age < 10 * 60 * 1000);
  const planned = r.planned || r.plannedCalc;
  return { runId: r.runId, inProgress, planned, done: r.done != null ? r.done : planned - r.queued, summary: r.summary, counts: r.counts, startedAt: r.startedAt };
}
function oneIncStoryRow(st, scenarios, agg) {
  const sc = scenarios.filter((x) => x.story === st.story);
  const auto = sc.filter((x) => x.automation === 'AUTOMATED');
  const latest = { PASS: 0, FAIL: 0, BLOCKED: 0, NEVER: 0 };
  let lastTested = '';
  for (const x of auto) { const l = agg.latest[x.scenarioId]; latest[l ? l.status : 'NEVER']++; if (l && l.at > lastTested) lastTested = l.at; }
  const notAutomated = {};
  sc.filter((x) => x.automation !== 'AUTOMATED').forEach((x) => { notAutomated[x.automation] = (notAutomated[x.automation] || 0) + 1; });
  return { story: st.story, title: st.title, jira: st.jira, totalCases: sc.length, automated: auto.length, latest, notAutomated, lastTested };
}
app.get('/api/oneInc/overview', async (req, res) => {
  try {
    const data = await loadOneIncInventory(Boolean(req.query.refresh));
    const agg = oneIncModule('reportService').aggregate();
    const stories = data.stories.map((st) => oneIncStoryRow(st, data.scenarios, agg))
      .sort((a, b) => Number(a.story.replace(/\D/g, '')) - Number(b.story.replace(/\D/g, '')));
    const totals = { cases: data.scenarios.length, automated: 0, PASS: 0, FAIL: 0, BLOCKED: 0, NEVER: 0, notAutomated: 0 };
    for (const s of stories) {
      totals.automated += s.automated; totals.notAutomated += s.totalCases - s.automated;
      for (const k of ['PASS', 'FAIL', 'BLOCKED', 'NEVER']) totals[k] += s.latest[k];
    }
    res.json({ totals, stories, jiraSite: data.jira.site, latestRun: oneIncLatestRun(agg), latestRunId: agg.runs[0] ? agg.runs[0].runId : null, runCount: agg.runs.length });
  } catch (e) { res.status(500).json({ error: `OneInc inventory unavailable: ${e.message}` }); }
});
app.get('/api/oneInc/story/:key', async (req, res) => {
  try {
    const data = await loadOneIncInventory(false);
    const st = data.stories.find((x) => x.story === req.params.key);
    if (!st) return res.status(404).json({ error: `No OneInc story "${req.params.key}"` });
    const agg = oneIncModule('reportService').aggregate();
    const cases = data.scenarios.filter((x) => x.story === st.story).map((x) => {
      const l = agg.latest[x.scenarioId];
      return { scenarioId: x.scenarioId, name: x.name, description: x.description, automation: x.automation, reason: x.reason,
        last: l ? { status: l.status, reason: l.reason, devNote: l.devNote, runId: l.runId, at: l.at, claim: l.claim } : null };
    });
    const runs = agg.runs.filter((r) => r.byStory[st.story]).slice(0, 15).map((r) => ({ runId: r.runId, startedAt: r.startedAt, counts: r.byStory[st.story] }));
    res.json({ ...oneIncStoryRow(st, data.scenarios, agg), cases, runs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// One run file is about 1 MB on the share — keep the last few parsed while their file is unchanged.
const oneIncRunFileCache = new Map();
function oneIncLoadRunCached(runId) {
  const rs = oneIncModule('reportService');
  if (!/^OneInc_[\w-]+$/.test(String(runId || ''))) return null;
  const file = path.join(rs.RESULTS_DIR, 'Reports', `${runId}.json`);
  let m = 0;
  try { m = fs.statSync(file).mtimeMs; } catch (_) { return null; }
  const hit = oneIncRunFileCache.get(runId);
  if (hit && hit.m === m) return hit.run;
  const run = rs.loadRun(runId);
  if (run) { oneIncRunFileCache.set(runId, { m, run }); while (oneIncRunFileCache.size > 4) oneIncRunFileCache.delete(oneIncRunFileCache.keys().next().value); }
  return run;
}
// Evidence paths become /reports/oneinc/... URLs so the UI can open them (same as /api/oneInc/runs/:id).
function oneIncResultUrls(r, root) {
  const toUrl = (f) => '/reports/oneinc/' + path.relative(root, f).split(path.sep).map(encodeURIComponent).join('/');
  const out = { ...r };
  out.evidenceUrls = (r.evidence || []).filter((f) => f.startsWith(root)).map(toUrl);
  out.stepShotUrls = (r.stepShots || []).map((f) => (f && f.startsWith(root) ? toUrl(f) : null));
  out.checks = (r.checks || []).map((c) => ({ ...c, screenshotUrl: c.screenshot && c.screenshot.startsWith(root) ? toUrl(c.screenshot) : null }));
  const review = path.join(root, 'Reports', 'CaseReviews', `${String(r.scenarioId).replace(/[^A-Za-z0-9_-]+/g, '_')}.docx`);
  out.reviewUrl = fs.existsSync(review) ? toUrl(review) : null;
  return out;
}
app.get('/api/oneInc/case', (req, res) => {
  try {
    const id = String(req.query.id || '');
    const last = oneIncModule('reportService').aggregate().latest[id];
    if (!last) return res.json({ scenarioId: id, result: null });
    const run = oneIncLoadRunCached(last.runId);
    const r = run && run.results.find((x) => x.scenarioId === id);
    res.json({ scenarioId: id, runId: last.runId, result: r ? oneIncResultUrls(r, oneIncResultsDir()) : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/oneInc/currentRun', (req, res) => {
  try {
    const agg = oneIncModule('reportService').aggregate();
    const lr = oneIncLatestRun(agg);
    if (!lr) return res.json({ run: null });
    const run = oneIncLoadRunCached(lr.runId);
    const root = oneIncResultsDir();
    const cases = ((run && run.results) || []).filter((r) => r.automation === 'AUTOMATED' && (/^(PASS|FAIL|BLOCKED)$/.test(r.status) || /^Queued/.test(r.reason || '')))
      .map((r) => {
        const review = path.join(root, 'Reports', 'CaseReviews', `${String(r.scenarioId).replace(/[^A-Za-z0-9_-]+/g, '_')}.docx`);
        return { scenarioId: r.scenarioId, name: r.name, status: r.status, reason: r.reason || '', claim: r.claim || '', durationMs: r.durationMs || 0,
          reviewUrl: /^(PASS|FAIL|BLOCKED)$/.test(r.status) && fs.existsSync(review) ? '/reports/oneinc/' + path.relative(root, review).split(path.sep).map(encodeURIComponent).join('/') : null };
      });
    res.json({ run: lr, cases });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/oneInc/runs/:id', (req, res) => {
  try {
    const run = oneIncModule('reportService').loadRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    const root = oneIncResultsDir();
    // Evidence paths become /reports/oneinc/... URLs so the UI can open them.
    const toUrl = (p) => '/reports/oneinc/' + path.relative(root, p).split(path.sep).map(encodeURIComponent).join('/');
    run.results.forEach((r) => {
      r.evidenceUrls = (r.evidence || []).filter((p) => p.startsWith(root)).map(toUrl);
      // Step-by-step screenshots (2026-10-21): stepShotUrls[i] pairs with stepsExecuted[i] (null when not captured).
      r.stepShotUrls = (r.stepShots || []).map((p) => (p && p.startsWith(root) ? toUrl(p) : null));
      (r.checks || []).forEach((c) => { c.screenshotUrl = c.screenshot && c.screenshot.startsWith(root) ? toUrl(c.screenshot) : null; });
      // Step-by-step Word document (.docx) of the case's LATEST result (scripts/oneIncCaseReviews.js, 2026-10-22).
      const review = path.join(root, 'Reports', 'CaseReviews', `${String(r.scenarioId).replace(/[^A-Za-z0-9_-]+/g, '_')}.docx`);
      r.reviewUrl = fs.existsSync(review) ? toUrl(review) : null;
    });
    run.urls = { html: `/reports/oneinc/Reports/${run.run.runId}.html`, json: `/reports/oneinc/Reports/${run.run.runId}.json`, csv: `/reports/oneinc/Reports/${run.run.runId}.csv`, log: `/reports/oneinc/Logs/${run.run.runId}.log`, caseReviews: '/reports/oneinc/Reports/CaseReviews/index.html' };
    res.json(run);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── CA Refresh results (Policy tab): one history line per run + the Word result document of each run ──────────────
const CA_REFRESH_DIR = path.join(POLICY_DIR, 'runtime-data', 'ca-refresh');
app.use('/reports/caRefresh', express.static(CA_REFRESH_DIR, {
  setHeaders: (res, file) => { if (/\.docx$/i.test(file)) res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`); },
}));
app.get('/api/caRefresh/runs', (req, res) => {
  try {
    const runs = [];
    const known = new Set();
    try {
      for (const line of fs.readFileSync(path.join(CA_REFRESH_DIR, 'history.jsonl'), 'utf8').split(String.fromCharCode(10))) {
        if (!line.trim()) continue;
        try { const r = JSON.parse(line); runs.push(r); known.add(r.doc); } catch (e) { /* skip a damaged line */ }
      }
    } catch (e) { /* no history yet */ }
    // Documents written before the history file existed: list them too (result unknown).
    for (const f of fs.existsSync(CA_REFRESH_DIR) ? fs.readdirSync(CA_REFRESH_DIR) : []) {
      const m = /^CARefresh_([A-Z_]+)_([A-Z]{2})_([a-z]+)_(\d+)\.docx$/.exec(f);
      if (m && !known.has(f)) runs.push({ time: new Date(Number(m[4])).toISOString(), lob: m[1], state: m[2], env: m[3], status: 'UNKNOWN', doc: f });
    }
    runs.sort((a, b) => String(b.time).localeCompare(String(a.time)));
    res.json({ runs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── WB Express results (Policy tab, project "WB Express"): one history line per group run + its Word result document ──
// WB Express results live on the team share (every teammate's Runner reads it) and in the local runtime-data/wbx
// (runs made on this machine). Both are read; the share wins when the same run folder is in both.
const WBX_DIR = path.join(POLICY_DIR, 'runtime-data', 'wbx');
const WBX_SHARE_DIR = process.env.WBX_SHARE_DIR || 'S:/Shared Folders/Policy Center Initiative/Quality Assurance/Amit/WB Express/results';
const wbxDirs = () => [WBX_SHARE_DIR, WBX_DIR].filter(d => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } });
const wbxStatic = { setHeaders: (res, file) => { if (/\.docx$/i.test(file)) res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`); } };
app.use('/reports/wbx', express.static(WBX_SHARE_DIR, wbxStatic), express.static(WBX_DIR, wbxStatic));
// Case Automation tab (upload cases -> coverage -> AI agent -> review -> release)
require('./caseAutoRoutes')(app, { isAdmin });
app.get('/api/wbx/runs', (req, res) => {
  try {
    const runs = [], seen = new Set();
    for (const d of wbxDirs()) {
      let lines = []; try { lines = fs.readFileSync(path.join(d, 'history.jsonl'), 'utf8').split(String.fromCharCode(10)); } catch (e) { /* no history */ }
      for (const line of lines) { if (!line.trim()) continue; try { const r = JSON.parse(line); const k = r.doc || r.time; if (!seen.has(k)) { seen.add(k); runs.push(r); } } catch (e) { /* skip */ } }
    }
    runs.sort((a, b) => String(b.time).localeCompare(String(a.time)));
    res.json({ runs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Latest case-by-case status per WB Express group (newest results.json for the env/state) + that group's run list.
app.get('/api/wbx/status', (req, res) => {
  try {
    const env = String(req.query.env || 'test').toLowerCase(); const state = String(req.query.state || '').toUpperCase();
    const all = new Map();
    for (const base of wbxDirs()) {
      let ds = []; try { ds = fs.readdirSync(base); } catch (e) { /* none */ }
      for (const d of ds) {
        if (all.has(d)) continue; const f = path.join(base, d, 'results.json');
        if (!fs.existsSync(f)) continue;
        try { const r = JSON.parse(fs.readFileSync(f, 'utf8')); all.set(d, { d, r, t: r.time || new Date(r.executedAt || 0).toISOString() }); } catch (e) { /* damaged */ }
      }
    }
    // live progress files (progress_<GROUP>_<env>_<STATE>.json) - running if updated in the last 20 minutes and not done
    const prog = {};
    for (const base of wbxDirs()) { let fsx = []; try { fsx = fs.readdirSync(base).filter(f => /^progress_.*\.json$/.test(f)); } catch (e) { /* none */ } for (const f of fsx) { try { const p = JSON.parse(fs.readFileSync(path.join(base, f), 'utf8')); if (p.env !== env || (state && p.state !== state)) continue; const prev = prog[p.group]; if (!prev || p.updated > prev.updated) prog[p.group] = p; } catch (e) { /* half-written */ } } }
    for (const k of Object.keys(prog)) { const p = prog[k]; p.running = !p.done && Date.now() - new Date(p.updated).getTime() < 20 * 60 * 1000; p.stalled = p.running && !!p.stepStarted && Date.now() - new Date(p.stepStarted).getTime() > 40 * 60 * 1000; p.stepMinutes = p.stepStarted ? Math.round((Date.now() - new Date(p.stepStarted).getTime()) / 60000) : null; }
    const groups = [];
    for (const key of Object.keys(WBX_GROUPS)) {
      const runs = [...all.values()].filter(x => x.d.startsWith(key + '_' + env + '_') && (!state || String(x.r.state || '').toUpperCase() === state))
        // a run where most cases are NOT_AUTOMATED is a partial (single-scenario) run - only show complete runs
        // complete runs only: written with a Word document, every scenario run (WBX_SCENARIOS subsets are probes)
        .filter(x => (x.r.results || []).filter(c => /scenario (was )?not run|Popup scenario not run/i.test(c.detail || '')).length < 3)
        .filter(x => x.r.doc && (!x.r.scenarios || ['main', 'decline', 'cpp', 'other', 'location', 'building', 'buildingcov'].every(s => x.r.scenarios.includes(s))))
        .sort((a, b) => String(b.t).localeCompare(String(a.t)));
      const hit = runs[0];
      if (!hit) { groups.push({ group: key, label: WBX_GROUPS[key].label, run: null, history: [], progress: prog[key] || null }); continue; }
      const cases = (hit.r.results || []).map(c => ({ tc: c.tc, section: c.section, name: c.name, status: c.status, detail: c.detail, evidence: c.evidence && !/^[A-Za-z]:|^\//.test(c.evidence) ? `/reports/wbx/${encodeURIComponent(hit.d)}/${c.evidence.split('/').map(encodeURIComponent).join('/')}` : null }));
      const counts = {}; for (const c of cases) counts[c.status] = (counts[c.status] || 0) + 1;
      groups.push({ group: key, label: WBX_GROUPS[key].label, progress: prog[key] || null,
        run: { folder: hit.d, state: hit.r.state, env: hit.r.env, time: hit.t, counts, cases, doc: hit.r.doc ? '/reports/wbx/' + encodeURIComponent(hit.r.doc) : null, submissions: hit.r.submissions || [], observations: (hit.r.observations || []).slice(0, 40) },
        history: runs.slice(0, 10).map(x => { const c = {}; for (const k of x.r.results || []) c[k.status] = (c[k.status] || 0) + 1; return { time: x.t, state: x.r.state, counts: c, doc: x.r.doc ? '/reports/wbx/' + encodeURIComponent(x.r.doc) : null }; }) });
    }
    res.json({ env, state: state || null, groups });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// The saved name belongs to the saved email; a different signed-in person doesn't inherit it.
function signedInSettings(req) {
  const s = loadSettings();
  if (!req.authEmail) return s;
  return { ...s, email: req.authEmail, name: String(s.email || '').toLowerCase() === req.authEmail ? s.name : '' };
}

// ── Regression tab: catalog + readiness + last result per case ──────────────────────────────────────────────────
app.get('/api/regression/catalog', (req, res) => {
  let catalog;
  try { catalog = loadRegressionCatalog(); } catch (e) {
    return res.status(501).json({ error: `Regression catalog not found at ${REGRESSION_CATALOG} — git pull ClaimCenter-Automation (needs helpers/regression/catalog.json).` });
  }
  const tier = REGRESSION_TIERS.includes(String(req.query.tier)) ? String(req.query.tier) : 'test';
  let claimsEnv = {};
  try { claimsEnv = require('dotenv').parse(fs.readFileSync(path.join(CLAIMS_DIR, '.env'))); } catch (_) { /* none */ }
  const cases = catalog.map((c) => {
    const last = readRegressionLatest(c.id);
    return {
      id: c.id, feature: c.feature, name: c.name, priority: c.priority, status: c.status, spec: c.spec, steps: c.steps,
      manualSteps: c.manualSteps, limitation: c.limitation, reuses: c.reuses, requires: c.requires, optional: c.optional,
      missing: c.status === 'MANUAL' ? [] : regressionMissing(c, tier, claimsEnv),
      last: last ? { status: last.status, reason: last.reason || '', claim: last.claim || '', finishedAt: last.finishedAt, runId: last.runId, durationMs: last.durationMs } : null,
    };
  });
  const features = [];
  for (const c of cases) {
    let f = features.find((x) => x.feature === c.feature);
    if (!f) features.push(f = { feature: c.feature, total: 0, AUTOMATED: 0, PARTIAL: 0, MANUAL: 0, PASS: 0, FAIL: 0, BLOCKED: 0 });
    f.total++; f[c.status]++;
    if (c.last && f[c.last.status] !== undefined) f[c.last.status]++;
  }
  res.json({ tier, tiers: REGRESSION_TIERS, cases, features });
});

// One case's latest evidence: steps, checks (expected / actual / PASS-FAIL), screenshot links.
app.get('/api/regression/results/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!REGRESSION_ID_RE.test(id)) return res.status(400).json({ error: 'bad case id' });
  const r = readRegressionLatest(id);
  if (!r) return res.status(404).json({ error: `${id} has not run yet` });
  const url = (p) => (p ? `/api/regression/shot?p=${encodeURIComponent(p)}` : null);
  res.json({ ...r, stepShotUrls: (r.stepShots || []).map(url), checks: (r.checks || []).map((c) => ({ ...c, screenshotUrl: url(c.screenshot) })) });
});

// Screenshots live under ClaimCenter-Automation/test-results (Playwright clears that folder on the next run, so only the
// most recent run's shots are still there). Served only from inside that repo.
app.get('/api/regression/shot', (req, res) => {
  const p = path.resolve(String(req.query.p || ''));
  const root = path.resolve(CLAIMS_DIR) + path.sep;
  if (!p.startsWith(root) || !/\.png$/i.test(p) || !fs.existsSync(p)) return res.status(404).end();
  res.sendFile(p);
});

// Last 300 case results across runs (newest first) — the Runs card.
app.get('/api/regression/history', (req, res) => {
  let lines = [];
  try { lines = fs.readFileSync(path.join(REGRESSION_RESULTS, 'history.jsonl'), 'utf8').split('\n').filter(Boolean); } catch (_) { /* none yet */ }
  const recs = lines.slice(-300).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean).reverse();
  const runs = {};
  for (const r of recs) {
    const x = runs[r.runId] = runs[r.runId] || { runId: r.runId, finishedAt: r.finishedAt, PASS: 0, FAIL: 0, BLOCKED: 0, cases: [] };
    if (x[r.status] !== undefined) x[r.status]++;
    x.cases.push(r);
  }
  res.json({ runs: Object.values(runs).slice(0, 15) });
});

app.get('/api/config', (req, res) => {
  res.json({
    packagedBuild: PACKAGED,
    agentEnabled: AGENT_ENABLED,
    agentAdminsOnly: AGENT_ADMINS_ONLY,
    appVersion: process.env.RUNNER_APP_VERSION || '',
    comingSoonSuites: PACKAGED ? PACKAGED_UNAVAILABLE_SUITES : [],
    settings: signedInSettings(req),
    authEnabled: auth.enabled,
    policy: {
      lobs: POLICY_LOB,
      states: POLICY_STATES,
      projects: POLICY_PROJECTS,
      caRefresh: { states: CA_REFRESH_STATES, lobs: CA_REFRESH_LOB },
      wbx: { states: WBX_STATES, lobs: WBX_GROUPS },
      envs: POLICY_ENV_ORDER.map((key) => ({ key, configured: Boolean(ENV_URLS[key]) })),
    },
    claims: {
      lobs: CLAIMS_LOB,
      steps: CLAIMS_STEPS,
      platforms: CLAIMS_PLATFORMS,
      tiers: CLAIMS_TIERS,
    },
    reconciliation: {
      tiers: RECON_TIERS,
    },
    updateValidation: {
      tiers: UPDATE_VALIDATION_TIERS,
    },
    smartComm: {
      templates: getSmartCommTemplates(),
      tiers: SMARTCOMM_TIERS,
    },
    pdfCompare: {
      scriptFound: fs.existsSync(PDF_COMPARE_SCRIPT),
    },
    jiraReport: {
      configured: jiraConfigured(),
      defaultSite: DEFAULT_JIRA_SITE,
      tracks: getAllJiraTracks(),
    },
  });
});

// ── Per-install settings (packaged build's Settings tab) ────────────────────
app.post('/api/settings', (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: `"${email}" doesn't look like a valid email address` });
  const settings = { name, email };
  for (const { field, secret } of SETTINGS_ENV_FIELDS) {
    const raw = String(body[field] || '');
    settings[field] = secret ? raw : raw.trim();
  }
  const dataDir = settings.smartCommDataDir;
  if (dataDir && (!fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory())) {
    return res.status(400).json({ error: `Folder does not exist: ${dataDir}` });
  }
  settings.jiraSite = normalizeJiraSite(settings.jiraSite);
  settings.jiraEmail = settings.jiraEmail.toLowerCase();
  if (settings.jiraEmail && !EMAIL_RE.test(settings.jiraEmail)) {
    return res.status(400).json({ error: `Jira email "${settings.jiraEmail}" doesn't look like a valid email address` });
  }
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  } catch (e) {
    return res.status(500).json({ error: `Failed to save settings: ${e.message}` });
  }
  const dataDirChanged = (process.env.SMARTCOMM_DATA_DIR || '') !== (dataDir || ENV_BASELINE.SMARTCOMM_DATA_DIR || '');
  applySettingsToEnv(settings);
  // catalogService.js reads SMARTCOMM_DATA_DIR into a module-level const on first require, so a changed
  // folder only reaches the in-app template list if that cached module is dropped - spawned validation
  // runs are fresh processes and pick the new value up on their own either way.
  if (dataDirChanged) delete require.cache[require.resolve(SMARTCOMM_CATALOG_PATH)];
  res.json({ ok: true, jiraReportConfigured: jiraConfigured() });
});

// ── Tab-level entitlements (packaged build only) ─────────────────────────────
// Read-only - approvals happen by editing entitlements.json on GitHub, not
// through this app. `allowed` always includes smartComm; `comingSoon` is the
// separate, always-locked-for-now list from PACKAGED_UNAVAILABLE_SUITES.
app.get('/api/entitlements', (req, res) => {
  const email = String(req.authEmail || req.query.email || '').trim().toLowerCase();
  res.json({
    packagedBuild: PACKAGED,
    allowed: allowedSuitesFor(email),
    comingSoon: PACKAGED ? PACKAGED_UNAVAILABLE_SUITES : [],
    ownerEmail: ALWAYS_CC_EMAIL,
    admin: isAdmin(email), // UI shows the Admin tab only when this is true
  });
});

// ── Admin console (admin-only): read/write the shared admin config on V: ─────
// All tools (keys) the Admin tab can grant/revoke, with friendly labels for the UI.
const SUITE_LABELS = {
  policy: 'WB (WriteBiz)', claims: 'Claims (ClaimCenter)', smartComm: 'SmartCOMM Validator', regression: 'Regression (ClaimCenter)',
  jiraReport: 'Jira Tools', reconciliation: 'Migration Reconciliation',
  updateValidation: 'Data Update & Dropdown Validation', pdfCompare: 'PDF Compare', oneInc: 'OneInc Payments',
};
app.get('/api/admin', (req, res) => {
  const email = String(req.authEmail || req.query.email || '').trim().toLowerCase();
  if (!isAdmin(email)) return res.status(403).json({ error: 'Admin access only.' });
  res.json({
    isAdmin: true,
    configFile: ADMIN_CONFIG_FILE,
    suites: SUITES.map((k) => ({ key: k, label: SUITE_LABELS[k] || k })),
    config: {
      ownerEmail: adminConfig.ownerEmail || ALWAYS_CC_EMAIL,
      adminEmails: adminConfig.adminEmails && adminConfig.adminEmails.length ? adminConfig.adminEmails : adminEmails(),
      entitlements: adminConfig.entitlements || { default: entitlementsCache.default, grants: entitlementsCache.grants || {} },
      environmentUrls: Object.keys(ENV_URLS).reduce((o, k) => { o[k] = Object.assign({}, ENV_URLS[k]); return o; }, {}),
      smtp: adminConfig.smtp || { host: process.env.EMAIL_SMTP_HOST || 'smtp.donegalgroup.com', port: process.env.EMAIL_SMTP_PORT || '25', from: process.env.EMAIL_FROM || 'automation@donegalgroup.com' },
      s3: adminConfig.s3 || { adminUrl: process.env.SMARTCOMM_S3_ADMIN_URL || S3_HELPER_DEFAULTS.adminUrl, loginEmail: process.env.SMARTCOMM_OKTA_LOGIN_EMAIL || S3_HELPER_DEFAULTS.loginEmail, sessionOwner: process.env.SMARTCOMM_OKTA_SESSION_OWNER || 'Amit Mishra (amitmishra@donegalgroup.com)' },
    },
  });
});
// Who has used which tool (from the shared usage log) — the Admin tab's "Add everyone who has used the tool".
app.get('/api/admin/usageTools', (req, res) => {
  const email = String(req.authEmail || req.query.email || '').trim().toLowerCase();
  if (!isAdmin(email)) return res.status(403).json({ error: 'Admin access only.' });
  const used = {};
  for (const r of readUsage()) {
    const e = String(r.email || '').trim().toLowerCase();
    if (EMAIL_RE.test(e) && SUITES.includes(r.tool)) (used[e] = used[e] || new Set()).add(r.tool);
  }
  res.json(Object.fromEntries(Object.entries(used).map(([e, s]) => [e, [...s]])));
});
app.post('/api/admin', (req, res) => {
  const body = req.body || {};
  const email = String(body.requestedBy || '').trim().toLowerCase();
  if (!isAdmin(email)) return res.status(403).json({ error: 'Admin access only.' });
  const next = body.config || {};
  const cfg = {
    ownerEmail: (next.ownerEmail && String(next.ownerEmail).trim()) || adminConfig.ownerEmail || ALWAYS_CC_EMAIL,
    adminEmails: Array.isArray(next.adminEmails) ? next.adminEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean) : adminEmails(),
    entitlements: (next.entitlements && Array.isArray(next.entitlements.default))
      ? { default: next.entitlements.default, grants: next.entitlements.grants || {} }
      : (adminConfig.entitlements || { default: entitlementsCache.default, grants: entitlementsCache.grants || {} }),
    environmentUrls: (next.environmentUrls && typeof next.environmentUrls === 'object') ? next.environmentUrls : (adminConfig.environmentUrls || {}),
    smtp: next.smtp || adminConfig.smtp || {},
    s3: next.s3 || adminConfig.s3 || {},
  };
  // Never let an admin lock themselves out - the person saving stays an admin.
  if (!cfg.adminEmails.includes(email)) cfg.adminEmails.push(email);
  try {
    fs.mkdirSync(path.dirname(ADMIN_CONFIG_FILE), { recursive: true });
    const tmp = ADMIN_CONFIG_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    fs.renameSync(tmp, ADMIN_CONFIG_FILE);
  } catch (e) {
    return res.status(500).json({ error: `Could not save admin config (is the team drive reachable?): ${e.message}` });
  }
  adminConfig = cfg;
  applyAdminConfig();
  res.json({ ok: true });
});

// ── Jira Sprint Report: manage custom queries ───────────────────────────────
// Lets the UI add a brand-new JQL-backed track without touching code - it
// gets appended to scripts/jiraTracks.custom.json (jiraReport.js reads that
// file at fetch time, so no restart needed) and immediately shows up as a
// new chip on the tab. Built-in tracks (Enhancement/ClaimCenter/SmartComm/
// NautilusOther) live only in code and can't be added/removed here.
// Weekly blocker / dependency notes for the Sprint status deck (scripts/statusNotes.js): the Jira tab sends the
// table pasted from the QA lead's status email (as rows of cells when it was an HTML table, else plain text).
app.get('/api/jiraReport/notes', (req, res) => {
  const statusNotes = require(path.join(POLICY_DIR, 'scripts', 'statusNotes.js'));
  const d = statusNotes.load();
  res.json({ savedAt: d.savedAt, savedBy: d.savedBy || '', count: d.count || 0, notes: d.notes || {}, deckText: d.deckText || {} });
});
// SMARTCOMM: QA cards (To Do) whose BA / Dev card is Done -> list, then move the ones the user ticks to Ready for QA
// (scripts/smartPromoteQa.js). Find is read-only; Move changes Jira only for the keys sent.
app.post('/api/jiraReport/promote/find', async (req, res) => {
  if (!jiraConfigured()) return res.status(400).json({ error: 'Jira isn\'t set up yet — enter your Jira email and API token on the Settings tab.' });
  try { res.json(await require(path.join(POLICY_DIR, 'scripts', 'smartPromoteQa.js')).findCandidates()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/jiraReport/promote/move', async (req, res) => {
  if (!jiraConfigured()) return res.status(400).json({ error: 'Jira isn\'t set up yet.' });
  const keys = Array.isArray((req.body || {}).keys) ? req.body.keys.filter((k) => /^SMART-\d+$/.test(String(k))).slice(0, 500) : [];
  if (!keys.length) return res.status(400).json({ error: 'No SMART cards selected.' });
  try {
    const results = await require(path.join(POLICY_DIR, 'scripts', 'smartPromoteQa.js')).moveToReadyForQa(keys);
    console.log(`[promote] ${(req.body || {}).requestedBy || 'someone'} moved ${results.filter((r) => r.moved).length}/${keys.length} SMART QA card(s) to Ready for QA`);
    res.json({ results });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// EBT feedback (scripts/ebt/ebtFiling.js): upload a business email (.msg/.eml) -> preview the GCCM Bug + tracker row
// -> file it (creates the Jira defect assigned to the Runner's Jira user, then fills the next EBT.GCCM.FD row).
const ebtFiling = () => require(path.join(POLICY_DIR, 'scripts', 'ebt', 'ebtFiling.js'));
app.post('/api/ebt/preview', async (req, res) => {
  const { filename, data } = req.body || {};
  if (!/\.(msg|eml)$/i.test(String(filename || '')) || !data) return res.status(400).json({ error: 'Upload an Outlook .msg or an .eml file.' });
  try { res.json(await ebtFiling().preview(Buffer.from(String(data), 'base64'), filename)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/ebt/file', async (req, res) => {
  if (!jiraConfigured()) return res.status(400).json({ error: 'Jira isn\'t set up yet — enter your Jira email and API token on the Settings tab.' });
  const { token, form, requestedBy } = req.body || {};
  try {
    const r = await ebtFiling().file(String(token || ''), form || {});
    console.log(`[ebt] ${requestedBy || 'someone'} filed ${r.id} as ${r.jira.key}; tracker ${r.tracker.ok ? 'updated' : 'NOT updated: ' + r.tracker.error}`);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/ebt/syncStatuses', async (req, res) => {
  if (!jiraConfigured()) return res.status(400).json({ error: 'Jira isn\'t set up yet.' });
  try { res.json(await ebtFiling().syncTrackerStatuses()); } catch (e) { res.status(500).json({ error: e.message }); }
});
// Weekly deck: refresh tracker statuses from JIRA (best effort), then write a dated copy of the user's newest
// status deck with slide 1 = weekly QA status and slide 2 = EBT status, numbers refreshed on both
// (scripts/ebt/deckUpdate.js; EBT_DECK_DIR / STATUS_DECK_DIR).
app.post('/api/ebt/deck', async (req, res) => {
  let sync = null, statuses = null;
  if (jiraConfigured()) {
    try { sync = await ebtFiling().syncTrackerStatuses(); } catch (e) {
      sync = { error: e.message };
      // Tracker locked: the deck still shows JIRA's current statuses.
      try { statuses = await require(path.join(POLICY_DIR, 'scripts', 'ebt', 'jiraDefect.js')).getStatuses((await require(path.join(POLICY_DIR, 'scripts', 'ebt', 'tracker.js')).listEntries()).map((x) => x.jiraId)); } catch { /* deck from tracker as-is */ }
    }
  }
  try { res.json({ ...(await require(path.join(POLICY_DIR, 'scripts', 'ebt', 'deckUpdate.js')).updateDeck(undefined, { statuses })), sync }); }
  catch (e) { res.status(500).json({ error: e.message, sync }); }
});
// Weekly EBT status e-mail on demand: scripts/ebt/weeklyStatusDraft.ps1 builds it (weeklyStatus.js) and saves an
// Outlook draft on this machine — the same thing the Sunday scheduled task does. Nothing is sent.
app.post('/api/ebt/weeklyEmail', (req, res) => {
  const ps1 = path.join(POLICY_DIR, 'scripts', 'ebt', 'weeklyStatusDraft.ps1');
  require('child_process').execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { cwd: POLICY_DIR, timeout: 300000, windowsHide: true }, (err, stdout, stderr) => {
    const out = String(stdout || '');
    const dir = (out.match(/\(([^()]*ebt-weekly[^()]*)\)/) || [])[1];
    if (err || !/draft saved:/.test(out)) return res.status(500).json({ error: `E-mail not built: ${String(stderr || (err && err.message) || out).trim().split(/\r?\n/).slice(0, 3).join(' ')}` });
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch { /* summary only */ }
    res.json({ subject: meta.subject || out.replace(/^[\s\S]*draft saved:\s*/, '').trim(), done: meta.done, scen: meta.scen, issues: meta.issues, open: meta.open });
  });
});
app.post('/api/ebt/retryTracker', async (req, res) => {
  try { res.json(await ebtFiling().retryTracker(String((req.body || {}).token || ''))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// The deck's header objective + per-area "Risk & Dependencies" text (statusNotes.saveDeckText).
app.post('/api/jiraReport/deckText', (req, res) => {
  const statusNotes = require(path.join(POLICY_DIR, 'scripts', 'statusNotes.js'));
  const { objective, risks, savedBy } = req.body || {};
  const t = statusNotes.saveDeckText({ objective: String(objective || '').slice(0, 1000), risks: risks || {} }, { savedBy: String(savedBy || '').slice(0, 200) });
  res.json({ savedAt: t.savedAt });
});
// Status emails for the one-page deck (statusNotes.ingestEmailFile): drop the QA leads' emails (.msg / .eml);
// one is kept per sender + subject, and the deck uses those from the last 10 days alongside live Jira data.
app.get('/api/jiraReport/statusEmails', (req, res) => {
  const statusNotes = require(path.join(POLICY_DIR, 'scripts', 'statusNotes.js'));
  res.json({ emails: statusNotes.emails().map((e) => ({ id: e.id, from: e.from, subject: e.subject, received: e.received, fresh: e.fresh, cards: Object.keys(e.byKey || {}).length, lines: (e.named || []).length })) });
});
app.post('/api/jiraReport/statusEmail', (req, res) => {
  const statusNotes = require(path.join(POLICY_DIR, 'scripts', 'statusNotes.js'));
  const { filename, data, savedBy } = req.body || {};
  if (!data || !/\.(msg|eml)$/i.test(String(filename || ''))) return res.status(400).json({ error: 'Drop an Outlook email (.msg) or an .eml file.' });
  try { res.json(statusNotes.ingestEmailFile(Buffer.from(String(data), 'base64'), String(filename), { savedBy: String(savedBy || '').slice(0, 200) })); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/jiraReport/statusEmail', (req, res) => {
  const statusNotes = require(path.join(POLICY_DIR, 'scripts', 'statusNotes.js'));
  res.json({ removed: statusNotes.removeEmail(String(req.query.id || '')) });
});
app.post('/api/jiraReport/notes', (req, res) => {
  const statusNotes = require(path.join(POLICY_DIR, 'scripts', 'statusNotes.js'));
  const { rows, text, source, savedBy } = req.body || {};
  const entries = statusNotes.parse({ rows, text });
  if (!entries.length) return res.status(400).json({ error: 'No Jira keys found — paste the status table (Key / Summary / Status / Notes) from the email.' });
  const d = statusNotes.save(entries, { source: String(source || 'pasted').slice(0, 200), savedBy: String(savedBy || '').slice(0, 200) });
  res.json({ savedAt: d.savedAt, count: d.count, keys: Object.keys(d.notes) });
});

app.post('/api/jiraReport/tracks', (req, res) => {
  const label = String((req.body || {}).label || '').trim();
  const jql = String((req.body || {}).jql || '').trim();
  const filterDoneRetired = Boolean((req.body || {}).filterDoneRetired);
  if (!label) return res.status(400).json({ error: 'Label is required' });
  if (!jql) return res.status(400).json({ error: 'JQL is required' });

  const allTracks = getAllJiraTracks();
  let key = sanitizeTrackKey(label);
  if (allTracks[key]) {
    return res.status(400).json({ error: `A track already uses the key "${key}" (derived from this label) - pick a different label` });
  }
  const sheetName = sanitizeSheetName(label);
  if (RESERVED_SHEET_NAMES.has(sheetName)) {
    return res.status(400).json({ error: `"${sheetName}" is a reserved sheet name (Data/Summary sheets) - pick a different label` });
  }

  const list = loadCustomTracks();
  list.push({ key, label, sheetName, jql, filterDoneRetired });
  saveCustomTracks(list);
  res.json({ ok: true, track: { key, label, custom: true } });
});

app.delete('/api/jiraReport/tracks/:key', (req, res) => {
  const list = loadCustomTracks();
  const next = list.filter((t) => t.key !== req.params.key);
  if (next.length === list.length) {
    return res.status(404).json({ error: `No custom track "${req.params.key}" found` });
  }
  saveCustomTracks(next);
  res.json({ ok: true });
});

// ── Migration reconciliation: bulk claims-file upload ───────────────────────
// Client reads the picked file as base64 (FileReader) and posts it as JSON —
// avoids pulling in a multipart-parsing dependency for what's a small
// claims list (a few hundred rows at most). Saved under a fixed uploads
// directory inside the reconciliation project so buildReconJob can verify
// any path it's asked to run against actually lives there (Section: don't
// let the UI hand an arbitrary filesystem path to a spawned process).
app.post('/api/recon/upload', (req, res) => {
  const { filename, contentBase64 } = req.body || {};
  if (!filename || !contentBase64) {
    return res.status(400).json({ error: 'filename and contentBase64 are required' });
  }
  const ext = path.extname(String(filename)).toLowerCase();
  if (ext !== '.csv' && ext !== '.xlsx' && ext !== '.xls') {
    return res.status(400).json({ error: 'Only .csv, .xlsx or .xls claims files are supported' });
  }
  const safeName = path.basename(String(filename)).replace(/[^A-Za-z0-9._-]/g, '_');
  const savedName = `${Date.now()}-${safeName}`;
  const savedPath = path.join(RECON_UPLOADS_DIR, savedName);
  try {
    fs.writeFileSync(savedPath, Buffer.from(contentBase64, 'base64'));
  } catch (e) {
    return res.status(500).json({ error: `Failed to save upload: ${e.message}` });
  }
  res.json({ ok: true, path: savedPath, filename: savedName });
});

// ── SSE broadcast ────────────────────────────────────────────────────────────

let sseClients = [];

function sendEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(event, data) {
  for (const res of sseClients) sendEvent(res, event, data);
}

app.get('/api/stream', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  sseClients.push(res);
  sendEvent(res, 'hello', {
    queue: allQueued().map((j) => ({ label: j.label, requestedBy: j.requestedBy })),
    running: allRunning().map((r) => ({ id: r.id, label: r.job.label, requestedBy: r.job.requestedBy, progress: r.progress, smartComm: r.smartComm || null })),
    stats,
  });
  req.on('close', () => {
    sseClients = sseClients.filter((c) => c !== res);
  });
});

// ── Job queue ────────────────────────────────────────────────────────────────
// Each SUITE (Policy, Claims, Reconciliation, Update Validation, PDF Compare, SmartCOMM, Jira Report) gets
// its own independent queue/running pool and its own SUITE_MAX_PARALLEL slots — CONFIRMED live 2026-10-07
// (user report): a single shared pool across every suite meant 2 people running SmartCOMM validations left
// BOTH slots occupied, so a third person's totally unrelated "run my BOP test" sat queued behind them for no
// real reason — these suites don't share a browser, a target system, or any other actual resource, so there
// was never a real contention to protect against, just an accident of how the queue was modeled as one pool.
// Within EACH suite's own pool, the same two ideas as before still apply: up to SUITE_MAX_PARALLEL jobs run
// concurrently, a newly-started job waits STAGGER_MS after that SAME suite's most recently started one before
// launching (so two browser sessions for the same automation never hit login at the exact same instant —
// mirrors runners/run-states.ps1's own -MaxParallel/-StaggerSeconds defaults), and processQueue() prefers to
// hand a freed slot to a queued job from someone NOT already running that suite, so the 2 slots naturally end
// up held by 2 DIFFERENT people instead of one person's own backlog hogging both (added 2026-10-05).
const SUITE_MAX_PARALLEL = 2;
const STAGGER_MS = 60000;
const SUITES = ['policy', 'claims', 'reconciliation', 'updateValidation', 'pdfCompare', 'smartComm', 'jiraReport', 'oneInc', 'regression'];

function makePool() { return { queue: [], running: [], staggerTimer: null }; }
const pools = {};
SUITES.forEach((s) => { pools[s] = makePool(); });

// Flattened views across every suite's pool — only for reporting to the UI (the 'hello'/'queued'/'job-start'/
// 'job-end' SSE payloads all show one combined queue/running list, same shape the client already expects;
// what changed is only how CONCURRENCY is enforced server-side, not what the UI displays).
function allQueued() { return SUITES.flatMap((s) => pools[s].queue); }
function allRunning() { return SUITES.flatMap((s) => pools[s].running); }
function allIdle() { return SUITES.every((s) => pools[s].queue.length === 0 && pools[s].running.length === 0); }

let nextJobId = 1;
let stats = { passed: 0, failed: 0 };
// Per-job progress (unlike `stats` above, which is a cumulative session
// total never reset between jobs) now lives on each entry in `running`,
// since more than one job can be in flight at once. `total` starts null -
// meaning "unknown, show an indeterminate bar" - until either source below
// reports a real count:
//   - Playwright jobs (policy/claims): its own list-reporter prints
//     "Running N test(s) using M worker(s)" as the very first line; `done`
//     then increments off the same ok/x result lines TEST_LINE_RE already
//     parses for `stats`, just counted per-job instead of cumulatively.
//   - PDF Compare jobs: compare_insurance_pdfs.py prints "Found N folder(s)
//     with PDF pairs to compare" once up front (see that script's
//     scan_and_compare()); `done` then increments once per "📁 <folder>"
//     line, printed right before each folder/pair starts processing.
// Other suites (reconciliation, update-validation) have no equivalent
// upfront count in their own output, so `total` just stays null for them
// and the UI falls back to an indeterminate/animated bar.
const RUNNING_TESTS_RE = /^Running (\d+) tests? using \d+ worker/;
const PDF_TOTAL_RE = /^Found (\d+) folder/;

// ── SmartCOMM step-by-step progress ─────────────────────────────────────────
// Per user request 2026-10-07: the SmartCOMM validator's console output is a dense, scrolling technical log
// (the exact thing that buried "waiting up to 360s for YOUR sign-in" among dozens of other lines). Rather
// than building a live browser-screencast view (a separate, larger undertaking — view-only anyway, since the
// actual Azure/MFA sign-in still has to happen in the real window), this parses the SAME log lines
// ClaimCenter-Automation's helpers/smartComm/*.js already print (via their own `log()`/`console.log()` calls
// — see e.g. validationService.js's `[SmartComm] ${scenario.scenarioId}: ...` convention) into a short,
// human-readable checklist per scenario: Opening claim → Signing in → Editing fields → ... An unrecognized
// line just stays out of this panel and still shows up in the raw "Console output" panel below (toggleable,
// not removed) — this never blocks or alters anything, it's a read-only re-presentation of output already
// being printed.
//
// Deliberately covers only the highest-value milestones, not every log line — see each rule's own regex for
// exactly which real, CONFIRMED-live log strings it matches. `lane` groups steps that belong together:
// - a scenario ID (e.g. "DIG47B-AUTO-MD") for everything printed with that scenario's own `[SmartComm] <id>: `
//   prefix (the vast majority of the interesting lines - see runInteractiveGeneration's `log` convention).
// - "tpl:<DIG>" for template-level lines that happen before any scenario exists yet (requirements-derived,
//   bulk-mode per-template start/result banners).
// - "_setup" for a handful of shared ClaimCenter-login lines that are printed with NO scenario prefix at all
//   (a different helper's own console.log, not validationService.js's scoped `log`) - with 2 concurrent
//   scenarios these can't be reliably attributed to one or the other, so they're shown as one shared lane
//   rather than guessed into the wrong scenario's checklist.
function stripSmartCommPrefix(text) {
  let m = /^\[SmartComm\] BLOCKED template (\S+): (.+)$/.exec(text);
  if (m) return { lane: `tpl:${m[1]}`, rest: m[2], terminal: 'error' };
  m = /^\[SmartComm\] BLOCKED (\S+): (.+)$/.exec(text);
  if (m) return { lane: m[1], rest: m[2], terminal: 'error' };
  m = /^\[SmartComm\] ERROR (\S+): (.+)$/.exec(text);
  if (m) return { lane: m[1], rest: m[2], terminal: 'error' };
  m = /^\[SmartComm\] (\S+): (.+)$/.exec(text);
  if (m) return { lane: m[1], rest: m[2] };
  return { lane: null, rest: text };
}

const SMARTCOMM_CONTENT_RULES = [
  { re: /^derived (\d+) requirements from (.+)$/, build: (m, lane) => ({ lane, step: 'requirements', status: 'done', label: 'Loaded template requirements', detail: `${m[1]} requirement(s) from ${m[2].split(/[\\/]/).pop()}` }) },
  { re: /^claim data — (.+)$/, build: (m, lane) => ({ lane, step: 'claimData', status: 'done', label: 'Read claim data', detail: m[1].slice(0, 160) }) },
  { re: /^opening claim (\S+) \(user=([^,]+),/, build: (m, lane) => ({ lane, step: 'openClaim', status: 'start', label: 'Opening claim', detail: `${m[1]} (user=${m[2]})` }) },
  { re: /^WARNING — no test-data claim actually matches/, build: (m, lane, rest) => ({ lane, step: 'openClaim', status: 'warn', label: 'Opening claim', detail: rest.slice(0, 160) }) },
  { re: /no permission to view claim/, build: (m, lane, rest) => ({ lane, step: 'openClaim', status: 'warn', label: 'Opening claim', detail: rest.slice(0, 160) }) },
  { re: /^login as .* failed/, build: (m, lane, rest) => ({ lane, step: 'login', status: 'warn', label: 'ClaimCenter login', detail: rest.slice(0, 160) }) },
  { re: /^\[AzureSession\] Loaded (\d+) saved cookie/, build: (m, lane) => ({ lane, step: 'signin', status: 'start', label: 'Signing in (Azure)', detail: `using a saved session (${m[1]} cookies)` }) },
  { re: /^\[Interactive\] Popup closed itself almost immediately/, build: (m, lane) => ({ lane, step: 'signin', status: 'start', label: 'Signing in (Azure)', detail: 'saved session may have worked — checking…' }) },
  { re: /^\[Interactive\] Waiting up to (\d+)s for sign-in/, build: (m, lane) => ({ lane, step: 'signin', status: 'waiting', label: 'SmartCOMM interactive session validation in progress', detail: `up to ${m[1]}s` }) },
  { re: /^\[Interactive\] Still waiting for sign-in… \((\d+)s left\)/, build: (m, lane) => ({ lane, step: 'signin', status: 'waiting', label: 'SmartCOMM interactive session validation in progress', detail: `${m[1]}s left` }) },
  { re: /^interactive editor: (\d+) merge field\(s\) found \((\d+) editable, (\d+) locked\)/, build: (m, lane) => ({ lane, step: 'editFields', status: 'start', label: 'Editing fields', detail: `${m[1]} field(s) — ${m[2]} editable, ${m[3]} locked` }) },
  { re: /^field #\d+ FAILED: (.+)$/, build: (m, lane) => ({ lane, step: 'editFields', status: 'warn', label: 'Editing fields', detail: m[1].slice(0, 160) }) },
  { re: /^made (\d+) choice selection/, build: (m, lane, rest) => ({ lane, step: 'choices', status: 'done', label: 'Applied Choices-panel selections', detail: rest.slice(0, 160) }) },
  { re: /^Document Properties Identifier: (.+)$/, build: (m, lane) => ({ lane, step: 'complete', status: 'done', label: 'Document completed', detail: m[1] }) },
  { re: /^\[S3\] ".*isn't a real PDF/, build: (m, lane, rest) => ({ lane, step: 's3', status: 'warn', label: 'Fetching document from S3', detail: rest.replace(/^\[S3\] /, '').slice(0, 160) }) },
  { re: /^\[S3\] "/, build: (m, lane, rest) => ({ lane, step: 's3', status: 'start', label: 'Fetching document from S3', detail: rest.replace(/^\[S3\] /, '').slice(0, 160) }) },
  { re: /^\[S3\] downloaded /, build: (m, lane, rest) => ({ lane, step: 's3', status: 'done', label: 'Fetching document from S3', detail: rest.replace(/^\[S3\] /, '').slice(0, 160) }) },
  { re: /^(PASS|FAIL|BLOCKED|ERROR) \((\d+) passed, (\d+) failed, (\d+) blocked, (\d+) skipped\)$/, build: (m, lane) => ({ lane, step: 'validate', status: m[1] === 'PASS' ? 'done' : 'warn', label: 'Scenario finished', detail: `${m[1]} — ${m[2]} passed, ${m[3]} failed, ${m[4]} blocked, ${m[5]} skipped` }) },
];

const SMARTCOMM_GENERAL_RULES = [
  { re: /^\[Bulk\] \((\d+)\/(\d+)\) (\S+) — starting\.\.\.$/, build: (m) => ({ lane: `tpl:${m[3]}`, step: 'template', status: 'start', label: `Template ${m[3]} (${m[1]}/${m[2]})`, detail: 'starting' }) },
  { re: /^\[Bulk\] \((\d+)\/(\d+)\) (\S+): (PASS|FAIL|BLOCKED|ERROR|CRASHED)(.*)$/, build: (m) => ({ lane: `tpl:${m[3]}`, step: 'template', status: m[4] === 'PASS' ? 'done' : (m[4] === 'CRASHED' || m[4] === 'ERROR') ? 'error' : 'warn', label: `Template ${m[3]} (${m[1]}/${m[2]})`, detail: `${m[4]}${m[5]}`.slice(0, 160) }) },
  { re: /^CC Login successful/, build: (m, lane, rest) => ({ lane: '_setup', step: 'ccLogin', status: 'done', label: 'ClaimCenter login', detail: rest.slice(0, 160) }) },
  { re: /^Switched login to: (.+)$/, build: (m) => ({ lane: '_setup', step: 'ccLogin', status: 'done', label: 'ClaimCenter login', detail: `switched to ${m[1]}` }) },
  { re: /^Opened existing claim: (.+)$/, build: (m) => ({ lane: '_setup', step: 'openClaim', status: 'done', label: 'Opening claim', detail: m[1] }) },
];

function classifySmartCommLine(text) {
  const { lane, rest, terminal } = stripSmartCommPrefix(text);
  if (lane && terminal) {
    return { lane, step: 'final', status: terminal, label: terminal === 'error' ? 'Blocked / Error' : 'Final', detail: rest.slice(0, 200) };
  }
  if (lane) {
    for (const rule of SMARTCOMM_CONTENT_RULES) {
      const m = rule.re.exec(rest);
      if (m) return rule.build(m, lane, rest);
    }
    return null;
  }
  for (const rule of SMARTCOMM_GENERAL_RULES) {
    const m = rule.re.exec(text);
    if (m) return rule.build(m, null, text);
  }
  return null;
}

function buildCaRefreshJob(j) {
  if (!CA_REFRESH_LOB[j.lob]) throw new Error(`Unknown CA Refresh line of business "${j.lob}"`);
  if (!CA_REFRESH_STATES.includes(j.state)) throw new Error(`Unknown CA Refresh state "${j.state}"`);
  const envKey = String(j.env || '').toLowerCase();
  if (!ENV_URLS[envKey]) throw new Error(`Env "${j.env}" isn't configured yet - add ENV_URLS.${envKey} in helpers/envConfig.js before running it.`);
  return {
    label: `CA Refresh · ${CA_REFRESH_LOB[j.lob].label} · ${j.state} · ${envKey.toUpperCase()}${j.until === 'RATING' ? ' · until rating' : ''}`,
    cwd: POLICY_DIR,
    cmd: 'npx',
    args: ['playwright', 'test', POLICY_LOB.CA.file, '--project=chromium'],
    env: { TEST_ENV: envKey, TEST_STATE: j.state, CA_REFRESH: '1', CA_REFRESH_LOB: j.lob, TEST_DATA_TAG: `CARefresh-${j.lob}`, CA_REFRESH_STOP_AT: j.until === 'RATING' ? 'RATING' : '' },
  };
}

function buildWbxJob(j) {
  if (!WBX_GROUPS[j.lob]) throw new Error(`Unknown WB Express group "${j.lob}"`);
  if (!WBX_STATES.includes(j.state)) throw new Error(`Unknown WB Express state "${j.state}"`);
  const envKey = String(j.env || '').toLowerCase();
  if (!ENV_URLS[envKey]) throw new Error(`Env "${j.env}" isn't configured yet - add ENV_URLS.${envKey} in helpers/envConfig.js before running it.`);
  return {
    label: `WB Express · ${WBX_GROUPS[j.lob].label} · ${j.state} · ${envKey.toUpperCase()}`,
    cwd: POLICY_DIR, cmd: 'npx', args: ['playwright', 'test', 'WBX_Cases.test.js', '--project=chromium', '--retries=0', `--output=test-results-wbx-${j.lob}-${j.state}`],
    env: { TEST_ENV: envKey, TEST_STATE: j.state, WBX_GROUP: j.lob },
  };
}

function buildPolicyJob(j) {
  if (j.project === 'CA_REFRESH') return buildCaRefreshJob(j);
  if (j.project === 'WB_EXPRESS') return buildWbxJob(j);
  const lob = POLICY_LOB[j.lob];
  if (!lob) throw new Error(`Unknown LOB "${j.lob}"`);
  if (!POLICY_STATES.includes(j.state)) throw new Error(`Unknown state "${j.state}"`);
  const envKey = String(j.env || '').toLowerCase();
  if (!ENV_URLS[envKey]) {
    throw new Error(
      `Env "${j.env}" isn't configured yet - add ENV_URLS.${envKey} in helpers/envConfig.js before running it.`
    );
  }
  return {
    label: `${lob.label} · ${j.state} · ${envKey.toUpperCase()}`,
    cwd: POLICY_DIR,
    cmd: 'npx',
    args: ['playwright', 'test', lob.file, '--project=chromium'],
    env: { TEST_ENV: envKey, TEST_STATE: j.state },
  };
}

function buildClaimsJob(j) {
  const lob = CLAIMS_LOB[j.lob];
  if (!lob) throw new Error(`Unknown LOB "${j.lob}"`);
  if (!CLAIMS_PLATFORMS.includes(j.platform)) throw new Error(`Unknown platform "${j.platform}"`);
  if (!CLAIMS_TIERS.includes(j.tier)) throw new Error(`Unknown tier "${j.tier}"`);
  const policyNumber = String(j.policyNumber || '').trim();
  const claimNumber = String(j.claimNumber || '').trim();
  if (claimNumber) checkClaimNumber(claimNumber);
  if (policyNumber && !/^[A-Za-z0-9-]+$/.test(policyNumber)) throw new Error(`"${policyNumber}" doesn't look like a policy number`);
  const steps = (Array.isArray(j.steps) ? j.steps : Object.keys(CLAIMS_STEPS).filter(k => CLAIMS_STEPS[k].default))
    .map(String).filter(k => CLAIMS_STEPS[k]);

  // getNextPolicy() checks POLICY_<VAR>_<TIER> before the bare POLICY_<VAR>
  // (helpers/claimCenterBase.js) - set both so the typed-in number wins no
  // matter which tier is selected.
  const env = { CC_ENV: j.platform, CC_TIER: j.tier, CC_E2E_STEPS: steps.join(',') || 'none' };
  if (policyNumber) {
    env[lob.policyVar] = policyNumber;
    env[`${lob.policyVar}_TEST`] = policyNumber;
    env[`${lob.policyVar}_DEV`] = policyNumber;
  }
  if (claimNumber) env.CC_E2E_CLAIM = claimNumber;
  // Neither given: helpers/e2eSteps.js picks a policy from the claim inventory spreadsheet (loss date near that claim's), else the .env list.
  if (!policyNumber && !claimNumber) Object.assign(env, { CC_E2E_POLICY_FROM_POOL: '1', CC_E2E_LOB: j.lob === 'PACKAGE' ? 'CP' : j.lob, CC_E2E_POLICY_VAR: lob.policyVar });

  return {
    label: `${lob.label} · ${claimNumber ? 'claim ' + claimNumber : (policyNumber || 'policy from pool')} · ${j.platform}/${j.tier} · ${steps.join('+') || 'FNOL only'}`,
    cwd: CLAIMS_DIR,
    cmd: 'npx',
    args: ['playwright', 'test', '--project', lob.project, '--workers=1'],
    env,
  };
}

// SmartCOMM tool, "ClaimCenter screens" mode: launches ClaimCenter-Automation's scripts/validateCcUi.js
// (requirement workbook vs the live Create-New-Document screens) instead of the template-content Playwright
// project. Every value that reaches the shell command line is validated against a strict pattern first.
// The SmartCOMM "Claim #" override. A SmartCOMM document ID (a GUID, as the S3 download takes) passes a plain
// letters/digits/dashes check but isn't a claim — 2026-10-14, DIG238 ran with one and ERRORed only after
// searching ClaimCenter for it. Reject it up front with a message that says what it is.
function checkClaimNumber(claimNumber) {
  if (!claimNumber) return;
  // A whole or trailing part of a GUID (the S3 mode accepts partial keys like "9a-45dd-a4d0-199082294229").
  if (/-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claimNumber)) {
    throw new Error(`"${claimNumber}" is a SmartCOMM document ID, not a claim number — use it in the S3 download mode; Claim # takes a claim like PA-PA-01-26-0000209`);
  }
  if (!/^[A-Za-z0-9-]+$/.test(claimNumber)) throw new Error(`"${claimNumber}" doesn't look like a claim number`);
}

function buildCcUiJob(j) {
  const dig = String(j.templateId || 'DIG52').trim().toUpperCase();
  if (!/^DIG\d+[A-Z]*$/.test(dig)) throw new Error(`"${dig}" is not a valid template ID`);
  if (!SMARTCOMM_TIERS.includes(j.tier)) throw new Error(`Unknown tier "${j.tier}"`);
  const claimNumber = String(j.claimNumber || '').trim();
  checkClaimNumber(claimNumber);
  const reportEmail = String(j.reportEmail || '').trim();
  if (reportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reportEmail)) {
    throw new Error(`"${reportEmail}" doesn't look like a valid email address`);
  }
  const writes = Boolean(j.writes);
  if (writes && j.tier !== 'test') throw new Error('The write scenario (Business Rule 1 saves a document) is only allowed on the TEST tier');
  const br2States = String(j.br2States || '').replace(/\s+/g, '');
  if (br2States && !/^[A-Za-z]{2}(,[A-Za-z]{2})*$/.test(br2States)) throw new Error('Activity-scan states must be 2-letter codes separated by commas, e.g. MD,DE,VA');

  const reportName = `ccui_${j.tier}_${dig}_${Date.now()}`;
  const args = ['scripts/validateCcUi.js', '--template', dig, '--report-name', reportName, '--email'];
  if (claimNumber) args.push('--claim', claimNumber);
  if (writes) args.push('--writes');
  if (br2States) args.push('--br2-states', br2States);
  if (j.noBr2) args.push('--no-br2');
  const env = { CC_ENV: 'cloud', CC_TIER: j.tier };
  env.EMAIL_TO = withAlwaysCc(reportEmail);
  return {
    label: `SmartCOMM UI · ${dig} · cloud/${j.tier}` + (claimNumber ? ` · claim ${claimNumber}` : '') + (writes ? ' · +write scenario' : '') + (reportEmail ? ` · report to ${reportEmail}` : ''),
    cwd: CLAIMS_DIR,
    cmd: 'node',
    args,
    env,
    reportUrls: { kind: 'ccUi', html: `/reports/cc-ui/${reportName}.html`, json: `/reports/cc-ui/${reportName}.json` },
  };
}

// SmartCOMM tool, "Download from S3" mode: launches ClaimCenter-Automation's scripts/downloadSmartCommFile.js
// (Guidewire's S3 Integration Files admin UI — see helpers/s3Download/s3AdminService.js for the login/branch/
// matching behaviour this was built against). Always forces Planet = Test; no CC_ENV/CC_TIER involved — this
// admin tool's own "Planet" setting is a separate concept from the claims suite's onprem/cloud + tier axes.
function buildS3DownloadJob(j) {
  if (!fs.existsSync(S3_DOWNLOAD_SCRIPT)) throw new Error(`downloadSmartCommFile.js not found at ${S3_DOWNLOAD_SCRIPT}`);
  const key = String(j.key || '').trim();
  if (!key) throw new Error('A key (or part of one) is required');
  if (key.length < 4) throw new Error('Key must be at least 4 characters — a very short key could match many unrelated files');
  if (!/^[A-Za-z0-9_\-./]+$/.test(key)) throw new Error('Key may only contain letters, numbers, "-", "_", "." and "/"');
  const reportEmail = String(j.reportEmail || '').trim();
  if (reportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reportEmail)) {
    throw new Error(`"${reportEmail}" doesn't look like a valid email address`);
  }
  const dirName = `${Date.now()}`;
  const outDir = path.join(S3_DOWNLOADS_DIR, dirName);
  const args = [S3_DOWNLOAD_SCRIPT, '--key', key, '--out-dir', outDir];
  args.push('--email', withAlwaysCc(reportEmail));
  return {
    label: `SmartCOMM S3 download · key "${key}"` + (reportEmail ? ` · email to ${reportEmail}` : ''),
    cwd: CLAIMS_DIR,
    cmd: 'node',
    args,
    env: {},
    reportUrls: { kind: 's3Download', manifest: `/reports/s3-download/${dirName}/manifest.json`, dir: `/reports/s3-download/${dirName}/` },
  };
}

// SmartCOMM tool, "Establish S3 Session" mode: launches ClaimCenter-Automation's
// scripts/establishS3Session.js in a VISIBLE (headed) browser window on this machine so a human can complete
// whatever Okta actually asks for once, then saves the resulting cookies (helpers/s3Download/oktaSessionStore.js)
// for every later "Download from S3" job to reuse — CONFIRMED live 2026-10-01 that a brand-new, cookie-less
// browser now gets an immediate Okta 400 "GENERAL_NONSUCCESS" rejection instead of the silent network-trust
// sign-in that used to work. Run this once up front, and again whenever a download job's error message says
// the saved session expired.
function buildS3SessionJob() {
  if (!fs.existsSync(S3_ESTABLISH_SESSION_SCRIPT)) throw new Error(`establishS3Session.js not found at ${S3_ESTABLISH_SESSION_SCRIPT}`);
  return {
    label: 'SmartCOMM S3 · establish session',
    cwd: CLAIMS_DIR,
    cmd: 'node',
    args: [S3_ESTABLISH_SESSION_SCRIPT],
    env: {},
  };
}

// SmartCOMM tool, "Template content" mode with 2+ templates selected: runs ClaimCenter-Automation's
// scripts/bulkValidateSmartComm.js (ONE shared browser across all templates, one consolidated Excel report —
// Summary tab, a "Common Issues" cross-template pattern-analysis tab, then one tab per scenario — emailed at
// the end) instead of queuing N separate single-template jobs that would each send their own report. Picking
// just one template keeps using the existing single-template path (buildSmartCommJob's default branch below)
// unchanged.
function buildSmartCommBulkJob(j) {
  const ids = Array.isArray(j.templateIds) ? j.templateIds.map((t) => String(t || '').trim().toUpperCase()).filter(Boolean) : [];
  if (ids.length < 2) throw new Error('Bulk mode needs at least 2 templates — pick just one for a single-template run instead.');
  for (const dig of ids) {
    if (!/^DIG\d+[A-Z]*$/.test(dig)) throw new Error(`"${dig}" is not a valid template ID`);
  }
  if (!SMARTCOMM_TIERS.includes(j.tier)) throw new Error(`Unknown tier "${j.tier}"`);
  const reportEmail = String(j.reportEmail || '').trim();
  if (reportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reportEmail)) {
    throw new Error(`"${reportEmail}" doesn't look like a valid email address`);
  }
  const outPath = path.join(CLAIMS_DIR, 'results', 'smartComm', 'bulk', `ui_bulk_${Date.now()}.json`);
  const env = { CC_ENV: 'cloud', CC_TIER: j.tier };
  env.EMAIL_TO = withAlwaysCc(reportEmail);
  const interactive = Boolean(j.interactive);
  if (interactive) env.SMARTCOMM_INTERACTIVE = '1';
  // validateTemplate() (called once per template by bulkValidateSmartComm.js) reads this env var directly —
  // same clamp as the single-template path, since it becomes a shell env var either way.
  const concurrency = Math.max(1, Math.min(5, parseInt(j.concurrency, 10) || 1));
  if (concurrency > 1) env.SMARTCOMM_CONCURRENCY = String(concurrency);
  // How many of a template's own matched scenarios to actually run — NOT the same as concurrency (how many
  // run AT ONCE). scenarioService.js reads this directly, defaulting to 3 when unset; 0 here means "leave it
  // unset, use that default" rather than trusting a falsy parseInt result as a real choice.
  const maxScenarios = j.maxScenarios ? Math.max(1, Math.min(3, parseInt(j.maxScenarios, 10) || 3)) : 0;
  if (maxScenarios > 0) env.SMARTCOMM_MAX_SCENARIOS_PER_TEMPLATE = String(maxScenarios);
  return {
    label: `SmartCOMM Bulk · ${ids.length} templates (${ids.join(', ')}) · cloud/${j.tier}` +
      (reportEmail ? ` · report to ${reportEmail}` : '') + (interactive ? ' · Interactive templates enabled' : '') +
      (concurrency > 1 ? ` · ${concurrency}x concurrent scenarios` : '') +
      (maxScenarios > 0 ? ` · ${maxScenarios} scenario(s)/template` : ''),
    cwd: CLAIMS_DIR,
    cmd: 'node',
    args: ['scripts/bulkValidateSmartComm.js', ids.join(','), outPath],
    env,
  };
}

function buildSmartCommJob(j) {
  if (j.mode === 'ui') return buildCcUiJob(j);
  if (j.mode === 's3') return buildS3DownloadJob(j);
  if (j.mode === 's3-session') return buildS3SessionJob();
  if (j.mode === 'bcDocs') {
    const script = fs.existsSync(BC_REFRESH_SCRIPT) ? BC_REFRESH_SCRIPT : BC_DOCS_SCRIPT; // older CC checkout: PDFs only
    if (!fs.existsSync(script)) throw new Error('sortBcSmartCommPdfs.js not found — git pull ClaimCenter-Automation');
    return { label: 'SmartCOMM · BillingCenter documents + payloads refresh from S3', cwd: CLAIMS_DIR, cmd: 'node', args: [script], env: { BC_SORT_OUT: BC_DOCS_DIR, BC_PAYLOAD_OUT: BC_PAYLOAD_DIR } };
  }
  if (j.mode === 'bulk') return buildSmartCommBulkJob(j);
  const dig = String(j.templateId || '').trim();
  if (!dig) throw new Error('Template is required');
  if (!SMARTCOMM_TIERS.includes(j.tier)) throw new Error(`Unknown tier "${j.tier}"`);
  const claimNumber = String(j.claimNumber || '').trim();
  checkClaimNumber(claimNumber);
  const reportEmail = String(j.reportEmail || '').trim();
  if (reportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reportEmail)) {
    throw new Error(`"${reportEmail}" doesn't look like a valid email address`);
  }

  const env = { CC_ENV: 'cloud', CC_TIER: j.tier, SMARTCOMM_TEMPLATE_ID: dig };
  // Optional manual override — validationService uses this claim directly
  // for a single scenario instead of matching the Test Data claim
  // inventory by the template's own LOB/State applicability. Handy for
  // testing a template that doesn't have a matching test-data claim yet.
  if (claimNumber) env.SMARTCOMM_CLAIM_NUMBER = claimNumber;
  // Overrides reportService's own default recipient (EMAIL_TO) so each person running a validation can get
  // their own copy too — remembered client-side (localStorage) so this is a one-time setup per browser, not
  // a per-run chore. withAlwaysCc ALSO always includes the tool's owner regardless of whose address was
  // typed in (added 2026-10-02 per request), so every report still reaches them even when someone else runs it.
  env.EMAIL_TO = withAlwaysCc(reportEmail);
  // Templates the index marks "Interactive" are BLOCKED unless this is set — that flow opens a real,
  // visible browser window and needs a person to clear an Azure SSO/MFA prompt in it, so it can't be part
  // of an unattended run by default.
  const interactive = Boolean(j.interactive);
  if (interactive) env.SMARTCOMM_INTERACTIVE = '1';
  // Runs this template's own scenarios concurrently (separate browser contexts) instead of one at a time —
  // see validateTemplate()'s own comment in ClaimCenter-Automation/helpers/smartComm/validationService.js.
  // Clamped here too (not just trusted from the client) since this becomes a shell env var.
  const concurrency = Math.max(1, Math.min(5, parseInt(j.concurrency, 10) || 1));
  if (concurrency > 1) env.SMARTCOMM_CONCURRENCY = String(concurrency);
  // How many of this template's own matched scenarios to actually run — NOT the same as concurrency (how
  // many run AT ONCE). scenarioService.js reads this directly, defaulting to 3 when unset; 0 here means
  // "leave it unset, use that default" rather than trusting a falsy parseInt result as a real choice.
  const maxScenarios = j.maxScenarios ? Math.max(1, Math.min(3, parseInt(j.maxScenarios, 10) || 3)) : 0;
  if (maxScenarios > 0) env.SMARTCOMM_MAX_SCENARIOS_PER_TEMPLATE = String(maxScenarios);

  return {
    label: `SmartCOMM · ${dig} · cloud/${j.tier}` + (claimNumber ? ` · claim ${claimNumber}` : '') + (reportEmail ? ` · report to ${reportEmail}` : '') + (interactive ? ' · Interactive templates enabled' : '') + (concurrency > 1 ? ` · ${concurrency}x concurrent scenarios` : '') + (maxScenarios > 0 ? ` · ${maxScenarios} scenario(s)` : ''),
    cwd: CLAIMS_DIR,
    cmd: 'npx',
    args: ['playwright', 'test', '--project', 'SmartCOMM Validator', '--workers=1'],
    env,
  };
}

// Migration reconciliation (cc-migration-reconciliation's own CLI — see its
// README): single mode compares one on-prem claim against one cloud claim
// (same number on both sides if the user only typed one — a real migrated
// pair often isn't available yet, see that README's environment note, so an
// asymmetric pair is the common case, not the exception); bulk mode reads
// an uploaded claims file (already saved by /api/recon/upload).
function buildReconJob(j) {
  if (PACKAGED) throw new Error('Migration Reconciliation isn\'t available in this build yet - planned for a future release.');
  if (!RECON_TIERS.includes(j.tier)) throw new Error(`Unknown tier "${j.tier}"`);
  const reportBase = `reconciliation-${j.tier}`;
  const reportUrls = {
    html: `/reports/recon/${reportBase}.html`,
    xlsx: `/reports/recon/${reportBase}.xlsx`,
    json: `/reports/recon/${reportBase}.json`,
  };

  if (j.mode === 'bulk') {
    const filePath = String(j.filePath || '').trim();
    if (!filePath) throw new Error('Uploaded claims file is required for bulk mode');
    const resolved = path.resolve(filePath);
    // Only ever run against a file we ourselves saved via /api/recon/upload
    // — never let the UI hand an arbitrary filesystem path to a spawned process.
    if (path.relative(RECON_UPLOADS_DIR, resolved).startsWith('..')) {
      throw new Error('Claims file must come from an upload');
    }
    return {
      label: `Reconciliation · bulk (${path.basename(resolved)}) · ${j.tier.toUpperCase()}`,
      cwd: RECON_DIR,
      cmd: 'npm',
      args: ['run', 'reconcile', '--', '--claims', resolved, '--tier', j.tier],
      env: {},
      reportUrls,
    };
  }

  const onprem = String(j.onpremClaim || '').trim();
  const cloud = String(j.cloudClaim || '').trim() || onprem;
  if (!onprem) throw new Error('On-prem claim number is required');

  const args = onprem === cloud
    ? ['run', 'reconcile', '--', '--claim', onprem, '--tier', j.tier]
    : ['run', 'reconcile', '--', '--onprem-claim', onprem, '--cloud-claim', cloud, '--tier', j.tier];
  const label = onprem === cloud
    ? `Reconciliation · ${onprem} · ${j.tier.toUpperCase()}`
    : `Reconciliation · ${onprem} (on-prem) / ${cloud} (cloud) · ${j.tier.toUpperCase()}`;

  return { label, cwd: RECON_DIR, cmd: 'npm', args, env: {}, reportUrls };
}

// Data Update & Dropdown Validation — same on-prem/cloud claim # + bulk
// upload shape as buildReconJob (and reuses the SAME /api/recon/upload
// endpoint/uploads dir — the claims-file format is identical, read by the
// same ClaimListReader), but runs the DIFFERENT `validate-updates` CLI,
// which WRITES to whichever claims it's pointed at.
function buildUpdateValidationJob(j) {
  if (PACKAGED) throw new Error('Data Update & Dropdown Validation isn\'t available in this build yet - planned for a future release.');
  if (!UPDATE_VALIDATION_TIERS.includes(j.tier)) throw new Error(`Unknown tier "${j.tier}"`);
  const reportBase = `update-validation-${j.tier}`;
  const reportUrls = {
    html: `/reports/recon/${reportBase}.html`,
    json: `/reports/recon/${reportBase}.json`,
  };

  if (j.mode === 'bulk') {
    const filePath = String(j.filePath || '').trim();
    if (!filePath) throw new Error('Uploaded claims file is required for bulk mode');
    const resolved = path.resolve(filePath);
    if (path.relative(RECON_UPLOADS_DIR, resolved).startsWith('..')) {
      throw new Error('Claims file must come from an upload');
    }
    return {
      label: `Update Validation · bulk (${path.basename(resolved)}) · ${j.tier.toUpperCase()}`,
      cwd: RECON_DIR,
      cmd: 'npm',
      args: ['run', 'validate-updates', '--', '--claims', resolved, '--tier', j.tier],
      env: {},
      reportUrls,
    };
  }

  const onprem = String(j.onpremClaim || '').trim();
  const cloud = String(j.cloudClaim || '').trim() || onprem;
  if (!onprem) throw new Error('On-prem claim number is required');

  const args = onprem === cloud
    ? ['run', 'validate-updates', '--', '--claim', onprem, '--tier', j.tier]
    : ['run', 'validate-updates', '--', '--onprem-claim', onprem, '--cloud-claim', cloud, '--tier', j.tier];
  const label = onprem === cloud
    ? `Update Validation · ${onprem} · ${j.tier.toUpperCase()}`
    : `Update Validation · ${onprem} (on-prem) / ${cloud} (cloud) · ${j.tier.toUpperCase()}`;

  return { label, cwd: RECON_DIR, cmd: 'npm', args, env: {}, reportUrls };
}

// PDF Compare - wraps compare_insurance_pdfs.py (from the QA Automation Suite
// desktop tool - same script, just spawned here instead of from its Tkinter
// GUI). Scans --input-dir for sub-folders of PDF pairs (or the folder itself
// with --flat), diffs each pair section-by-section using bold-header
// detection, and writes one consolidated Excel workbook. Input dir is a
// server-side path (this runner and the browser share the same machine, same
// as every other suite here) - never given to the browser, only referenced.
function buildPdfCompareJob(j) {
  if (PACKAGED) throw new Error('PDF Compare isn\'t available in this build yet - planned for a future release.');
  if (!fs.existsSync(PDF_COMPARE_SCRIPT)) {
    throw new Error(`compare_insurance_pdfs.py not found at ${PDF_COMPARE_SCRIPT}`);
  }
  const inputDir = String(j.inputDir || '').trim();
  if (!inputDir) throw new Error('Input folder is required');
  const resolvedInput = path.resolve(inputDir);
  if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isDirectory()) {
    throw new Error(`Input folder does not exist: ${resolvedInput}`);
  }

  let outName = String(j.outputName || '').trim() || 'results.xlsx';
  outName = path.basename(outName).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!outName.toLowerCase().endsWith('.xlsx')) outName += '.xlsx';
  const outPath = path.join(PDF_COMPARE_REPORTS_DIR, outName);

  const args = [PDF_COMPARE_SCRIPT, '--input-dir', resolvedInput, '--output', outPath];
  if (j.flat) args.push('--flat');
  // Independent of --flat: PDF pairs can live at any depth under the input
  // folder (e.g. root/state-folder/variant-folder/*.pdf) - neither --flat
  // (depth 0) nor the default (fixed depth 1) finds those, so this walks
  // every sub-folder recursively instead. See compare_insurance_pdfs.py's
  // find_pdf_pairs_recursive() for why this needed its own mode rather than
  // changing what --flat/default already do.
  if (j.recursive) args.push('--recursive');
  const limit = parseInt(j.limit, 10);
  if (Number.isFinite(limit) && limit > 0) args.push('--limit', String(limit));

  return {
    label: `PDF Compare · ${path.basename(resolvedInput)}${j.flat ? ' (flat)' : ''}${j.recursive ? ' (recursive)' : ''}`,
    cwd: POLICY_DIR,
    cmd: 'python',
    args,
    // The script prints emoji (e.g. folder icon) - Windows' default console
    // codepage (cp1252) can't encode those and the process crashes with
    // UnicodeEncodeError unless stdout/stderr are forced to UTF-8.
    env: { PYTHONIOENCODING: 'utf-8' },
    reportUrls: { xlsx: `/reports/pdf-compare/${outName}` },
  };
}

// Jira Sprint Report — pulls the selected areas (Enhancement/ClaimCenter/
// SmartComm/Nautilus-Other, default all four) straight from Jira's REST API
// and writes an Excel workbook (scripts/jiraReport.js), then emails it to the
// address typed in the UI (default: TO_EMAIL from .env). Replaces the earlier
// Power-Query workbook approach, which kept losing loaded tables to Excel
// COM/UI flakiness under automation; this path is deterministic and
// rerunnable. Each distinct track selection writes its own output file (see
// jiraReportFileName below) so running just one track doesn't clobber - or
// get confused with - a prior full run's report.
// OneInc Payments tab: runs ClaimCenter-Automation's scripts/runOneInc.js (cloud only). mode = 'all' | 'ids' |
// 'story' | 'rerun'. Scenario ids go through a temp file (a full selection is ~120 ids — too long to trust to a
// shell command line) and every value is pattern-checked first, since it ends up on that command line.
const ONEINC_ID_RE = /^GCCM-\d+\/[A-Za-z0-9-]+\/TC-?\d+(#\d+)?$/;
// Regression tab: runs ClaimCenter-Automation's "Regression" Playwright project on the selected cases (or every
// automated case of the selected features). The selection travels in REG_GREP (an env var — spawn runs with shell:true,
// so a "|" on the command line would be a shell pipe); the project's config turns it into its grep. MANUAL cases are
// never sent. Workers default to 1: the money cases share the financialRules claim registry (2 reserve actions per claim
// per day), and two FNOLs at once against the same tier policy can collide on claimant numbers.
function buildRegressionJob(j) {
  const catalog = loadRegressionCatalog();
  const tier = String(j.tier || 'test').toLowerCase();
  if (!REGRESSION_TIERS.includes(tier)) throw new Error(`Unknown tier "${j.tier}"`);
  let picked;
  if (j.mode === 'features') {
    const feats = (Array.isArray(j.features) ? j.features : []).map(String);
    if (!feats.length) throw new Error('Pick at least one feature');
    const known = new Set(catalog.map((c) => c.feature));
    const bad = feats.find((f) => !known.has(f));
    if (bad) throw new Error(`"${bad}" is not a feature in the regression catalog`);
    picked = catalog.filter((c) => feats.includes(c.feature) && c.status !== 'MANUAL');
  } else if (j.mode === 'all') {
    picked = catalog.filter((c) => c.status !== 'MANUAL');
  } else {
    const ids = (Array.isArray(j.ids) ? j.ids : []).map((s) => String(s).trim().toUpperCase());
    if (!ids.length) throw new Error('Select at least one automated case');
    const badId = ids.find((s) => !REGRESSION_ID_RE.test(s));
    if (badId) throw new Error(`"${badId}" is not a regression case id`);
    picked = catalog.filter((c) => ids.includes(c.id) && c.status !== 'MANUAL');
  }
  if (!picked.length) throw new Error('No automated cases in that selection (manual cases are not run)');
  const greps = [...new Set(picked.map((c) => c.grep).filter(Boolean))];
  const workers = Math.max(1, Math.min(2, parseInt(j.workers, 10) || 1));
  const runId = `Regression_${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}`;
  const what = j.mode === 'features' ? `${j.features.join(', ')} (${picked.length} cases)` : j.mode === 'all' ? `all automated (${picked.length})` : `${picked.length} case(s): ${picked.map((c) => c.id).join(' ')}`;
  return {
    label: `Regression · ${what.length > 120 ? what.slice(0, 117) + '…' : what} · cloud/${tier}${workers > 1 ? ` · ${workers} workers` : ''}`,
    cwd: CLAIMS_DIR,
    cmd: 'npx',
    args: ['playwright', 'test', '--project', 'Regression', `--workers=${workers}`],
    env: { CC_ENV: 'cloud', CC_TIER: tier, REG_GREP: greps.join('|'), REG_RUN_ID: runId, ...(j.allowExternal && tier === 'test' ? { REG_ALLOW_EXTERNAL: '1' } : {}) },
    reportUrls: { kind: 'regression', runId },
  };
}

function buildOneIncJob(j) {
  if (!fs.existsSync(ONEINC_SCRIPT)) throw new Error(`runOneInc.js not found at ${ONEINC_SCRIPT} — git pull ClaimCenter-Automation`);
  const tier = String(j.tier || 'test').toLowerCase();
  if (!ONEINC_TIERS.includes(tier)) throw new Error(`Unknown tier "${j.tier}"`);
  const mode = String(j.mode || 'ids');
  const args = [ONEINC_SCRIPT];
  let what;
  if (mode === 'all') { args.push('--all'); what = 'all automated scenarios'; }
  else if (mode === 'story') {
    const stories = (Array.isArray(j.stories) ? j.stories : []).map((s) => String(s).trim().toUpperCase());
    if (!stories.length || !stories.every((s) => /^GCCM-\d+$/.test(s))) throw new Error('Pick at least one story (GCCM-###)');
    args.push('--story', stories.join(',')); what = stories.join(', ');
  } else if (mode === 'rerun') {
    const runId = String(j.runId || '');
    if (!/^OneInc_[\w-]+$/.test(runId)) throw new Error('No previous run to re-run');
    args.push('--rerun-failed', runId); what = `failed/blocked of ${runId}`;
  } else {
    const ids = (Array.isArray(j.ids) ? j.ids : []).map((s) => String(s).trim());
    if (!ids.length) throw new Error('Select at least one automated scenario');
    const bad = ids.find((s) => !ONEINC_ID_RE.test(s));
    if (bad) throw new Error(`"${bad}" is not a OneInc scenario id`);
    const listFile = path.join(require('os').tmpdir(), `oneinc-ids-${Date.now()}.txt`);
    fs.writeFileSync(listFile, ids.join('\n'));
    args.push('--ids-file', listFile); what = `${ids.length} scenario(s)`;
  }
  // "Create test data" step: creates the NEW claims the selection needs (minus the Unused stock) and runs no test.
  if (j.dataOnly) {
    if (tier !== 'test') throw new Error('Test data (new claims) can only be created on the TEST tier');
    args.push('--data-only');
    return {
      label: `OneInc · Create test data · ${what} · cloud/${tier}`,
      cwd: CLAIMS_DIR,
      cmd: 'node',
      args,
      env: { CC_ENV: 'cloud', CC_TIER: tier },
      reportUrls: { kind: 'oneInc' },
    };
  }
  const allowFinish = Boolean(j.allowFinish);
  if (allowFinish && tier !== 'test') throw new Error('Submitting payments (Finish) is only allowed on the TEST tier');
  // Create fresh claims (FNOL) for the selected scenarios' claim profiles before executing — TEST only.
  const provision = Boolean(j.provision);
  if (provision && tier !== 'test') throw new Error('Creating claims upfront is only allowed on the TEST tier');
  if (provision) {
    const poolSize = Math.max(1, Math.min(5, parseInt(j.poolSize, 10) || 1));
    args.push('--provision', '--pool-size', String(poolSize));
    what += ` · fresh claims ×${poolSize}`;
  }
  // Parallel browsers for the screen checks (payment scenarios always run one at a time — see runOneInc.js).
  const workers = Math.max(1, Math.min(3, parseInt(j.workers, 10) || 1));
  if (workers > 1) { args.push('--workers', String(workers)); what += ` · ${workers} workers`; }
  return {
    label: `OneInc · ${what} · cloud/${tier}` + (allowFinish ? ' · Finish ENABLED' : ''),
    cwd: CLAIMS_DIR,
    cmd: 'node',
    args,
    env: { CC_ENV: 'cloud', CC_TIER: tier, ONEINC_ALLOW_FINISH: allowFinish ? '1' : '' },
    reportUrls: { kind: 'oneInc' },
  };
}

function jiraReportFileName(tracks, allKeys) {
  const allSelected = tracks.length === allKeys.length;
  return allSelected ? 'Sprint_Pending_Work_Report.xlsx' : `Sprint_Pending_Work_Report_${tracks.join('-')}.xlsx`;
}

// Same fallback SmartCOMM's reportService uses when no address is typed in the
// UI: the owner's own inbox (TO_EMAIL from .env, else this literal).
const JIRA_DEFAULT_REPORT_EMAIL = process.env.TO_EMAIL || 'amitmishra@donegalgroup.com';

function buildJiraReportJob(j) {
  if (!fs.existsSync(JIRA_REPORT_SCRIPT)) {
    throw new Error(`jiraReport.js not found at ${JIRA_REPORT_SCRIPT}`);
  }
  if (!jiraConfigured()) {
    throw new Error('Jira isn\'t set up yet - enter your Jira email and API token on the Settings tab (Jira credentials), then Save.');
  }
  const typedEmail = String(j.reportEmail || '').trim();
  if (typedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typedEmail)) {
    throw new Error(`"${typedEmail}" doesn't look like a valid email address`);
  }
  const reportEmail = typedEmail || JIRA_DEFAULT_REPORT_EMAIL;
  // Sprint status deck (PowerPoint for management): its own fixed areas (ClaimCenter + enhancements, OneInc,
  // SmartCOMM) and defect query — the track chips don't apply. See scripts/jiraStatusDeck.js.
  if (j.reportType === 'statusDeck') {
    if (!fs.existsSync(JIRA_STATUS_DECK_SCRIPT)) throw new Error(`jiraStatusDeck.js not found at ${JIRA_STATUS_DECK_SCRIPT}`);
    const deckName = `QA_Sprint_Status_${new Date().toISOString().slice(0, 10)}.pptx`;
    return {
      label: `Jira Sprint Status deck (PowerPoint) · email to ${reportEmail}`,
      cwd: POLICY_DIR,
      cmd: 'node',
      args: [JIRA_STATUS_DECK_SCRIPT, path.join(JIRA_REPORTS_DIR, deckName)],
      env: { JIRA_REPORT_EMAIL_TO: withAlwaysCc(reportEmail), JIRA_SITE: process.env.JIRA_SITE || DEFAULT_JIRA_SITE },
      reportUrls: { kind: 'jiraReport', pptx: `/reports/jira/${deckName}` },
    };
  }
  const allTracks = getAllJiraTracks();
  const allKeys = Object.keys(allTracks);
  const requested = Array.isArray(j.tracks) && j.tracks.length > 0 ? j.tracks : allKeys;
  const invalid = requested.filter((t) => !allTracks[t]);
  if (invalid.length) throw new Error(`Unknown track(s): ${invalid.join(', ')}`);
  // Keep a stable order regardless of how the UI sent them, so the same
  // selection always maps to the same output filename.
  const tracks = allKeys.filter((t) => requested.includes(t));

  const outName = jiraReportFileName(tracks, allKeys);
  const outPath = path.join(JIRA_REPORTS_DIR, outName);
  const trackLabel = tracks.length === allKeys.length ? 'all tracks' : tracks.join(', ');
  return {
    label: `Jira Sprint Report · ${trackLabel} · email to ${reportEmail}`,
    cwd: POLICY_DIR,
    cmd: 'node',
    args: [JIRA_REPORT_SCRIPT, outPath, tracks.join(',')],
    // jiraReport.js emails the finished workbook to this address (it only
    // sends when this is set, so direct CLI runs stay email-free).
    env: { JIRA_REPORT_EMAIL_TO: withAlwaysCc(reportEmail), JIRA_SITE: process.env.JIRA_SITE || DEFAULT_JIRA_SITE },
    reportUrls: { kind: 'jiraReport', xlsx: `/reports/jira/${outName}` },
  };
}

// What would stop this person's run before it starts (missing email / credentials for the tool). Returns
// { error, fix: { tab, field, label } } — the page shows it as a popup with a button to the field to fill in.
// Credentials come from Settings (applied to the environment) or, on a dev machine, the repo's .env.
const CRED_LABEL = {
  CC_USER: ['settingsCcUser', 'ClaimCenter username'], CC_PASS: ['settingsCcPass', 'ClaimCenter password'],
  CC_ADMIN_USER: ['settingsCcAdminUser', 'ClaimCenter admin username'], CC_ADMIN_PASS: ['settingsCcAdminPass', 'ClaimCenter admin password'],
  JIRA_EMAIL: ['settingsJiraEmail', 'Jira email'], JIRA_API_TOKEN: ['settingsJiraApiToken', 'Jira API token'],
};
function runBlocker(suite, jobs, identity) {
  if (!EMAIL_RE.test(identity)) return { error: "Your email isn't set up yet. Add it on the Settings tab, then try again.", fix: { tab: 'settings', field: 'settingsEmail', label: 'Your email' } };
  // ClaimCenter-Automation's own .env also feeds its tests (helpers/claimCenterBase.js loads it), so count it too.
  let claimsEnv = {};
  try { claimsEnv = require('dotenv').parse(fs.readFileSync(path.join(CLAIMS_DIR, '.env'))); } catch (_) { /* none */ }
  const need = (vars, toolName) => {
    const missing = vars.filter((v) => !String(process.env[v] || claimsEnv[v] || '').trim());
    if (!missing.length) return null;
    const [field, label] = CRED_LABEL[missing[0]];
    return { error: `${toolName} needs your ${missing.map((v) => CRED_LABEL[v][1]).join(', ')}. Add ${missing.length > 1 ? 'them' : 'it'} on the Settings tab, Save, then run again.`, fix: { tab: 'settings', field, label } };
  };
  const list = Array.isArray(jobs) ? jobs : [];
  if (suite === 'policy' || !suite) {
    for (const st of [...new Set(list.map((j) => j && j.state).filter(Boolean))]) {
      const user = process.env[`WB_USER_${st}`] || process.env.WB_USER, pass = process.env[`WB_PASS_${st}`] || process.env.WB_PASS;
      if (!String(user || '').trim() || !String(pass || '').trim()) {
        return { error: `WB tests need a WriteBiz login for ${st}. Add the ${st} username and password on the Settings tab (Policy credentials), Save, then run again.`, fix: { tab: 'settings', field: `settingsWbUser${st}`, label: `${st} WriteBiz login` } };
      }
    }
  }
  if (suite === 'claims') return need(['CC_USER', 'CC_PASS'], 'Claims (ClaimCenter)');
  if (suite === 'oneInc') return need(['CC_USER', 'CC_PASS'], 'OneInc Payments');
  if (suite === 'regression') return need(['CC_USER', 'CC_PASS'], 'Regression (ClaimCenter)');
  if (suite === 'smartComm' && !list.every((j) => j && /^s3/.test(String(j.mode || '')))) return need(['CC_USER', 'CC_PASS'], 'SmartCOMM validation'); // admin login: only some templates need it
  if (suite === 'jiraReport') return need(['JIRA_EMAIL', 'JIRA_API_TOKEN'], 'The Jira Sprint Report');
  return null;
}

app.post('/api/run', (req, res) => {
  const { suite, jobs, requestedBy } = req.body || {};
  const identity = String(requestedBy || '').trim().toLowerCase();
  const blocker = runBlocker(suite, jobs, identity);
  if (blocker) return res.status(400).json(blocker);
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return res.status(400).json({ error: 'No jobs provided' });
  }
  // Same fallback as the builder dispatch below: an unrecognized/missing `suite` is treated as 'policy' for
  // BOTH which builder runs and which pool the job lands in, so the two stay consistent with each other.
  const suiteKey = pools[suite] ? suite : 'policy';
  // Server-side backstop for the packaged build's tab-lock UI - a locked tab's panel never renders real
  // controls to submit from, but this closes the gap for anyone calling the API directly instead of clicking
  // through the UI. No-op (every suite always "allowed") outside a packaged build - see allowedSuitesFor().
  if (!allowedSuitesFor(identity).includes(suiteKey)) {
    return res.status(403).json({ error: `This tool isn't enabled for ${identity} yet - use "Request access" on its tab.` });
  }
  let built;
  try {
    built = jobs.map((j) => (
      suite === 'claims' ? buildClaimsJob(j)
        : suite === 'reconciliation' ? buildReconJob(j)
        : suite === 'updateValidation' ? buildUpdateValidationJob(j)
        : suite === 'pdfCompare' ? buildPdfCompareJob(j)
        : suite === 'smartComm' ? buildSmartCommJob(j)
        : suite === 'jiraReport' ? buildJiraReportJob(j)
        : suite === 'oneInc' ? buildOneIncJob(j)
        : suite === 'regression' ? buildRegressionJob(j)
        : buildPolicyJob(j)
    ));
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  built.forEach((b) => { b.requestedBy = identity; b.suite = suiteKey; });

  pools[suiteKey].queue.push(...built);
  broadcast('queued', {
    added: built.map((b) => ({ label: b.label, requestedBy: b.requestedBy })),
    queue: allQueued().map((j) => ({ label: j.label, requestedBy: j.requestedBy })),
  });
  processQueue(suiteKey);
  // Team-wide usage stat (best-effort) - one record per accepted submission. mode/tier come from the raw job
  // payload when present, so per-tool breakdowns can distinguish e.g. SmartCOMM template vs S3 vs ClaimCenter-UI.
  recordUsage({
    email: identity,
    name: (loadSettings().name || ''),
    tool: suiteKey,
    mode: (jobs[0] && jobs[0].mode) || '',
    tier: (jobs[0] && (jobs[0].tier || jobs[0].env)) || '',
    jobs: built.length,
  });
  res.json({ ok: true, queued: built.length });
});

// Team-wide usage stats for the Stats tab (shown to everyone) - aggregates the shared usage log.
// ── SmartCOMM results (the Results page) — read from ClaimCenter-Automation's results store ─────────────────
// (helpers/smartComm/resultsStore.js: results/smartComm/bulk + runs). Required per request so a `git pull` of
// ClaimCenter-Automation is picked up without restarting; an older checkout without the store gets a clear 501.
function resultsStore() {
  try { return require(path.join(CLAIMS_DIR, 'helpers', 'smartComm', 'resultsStore')); } catch (e) { return null; }
}
const RESULTS_NOT_AVAILABLE = 'Results need a newer ClaimCenter-Automation (git pull in that folder).';
app.get('/api/results/runs', (req, res) => {
  const store = resultsStore();
  if (!store) return res.status(501).json({ error: RESULTS_NOT_AVAILABLE });
  try {
    res.json({ runs: store.listRuns({ limit: Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 50)) }) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/results/runs/:id', (req, res) => {
  const store = resultsStore();
  if (!store) return res.status(501).json({ error: RESULTS_NOT_AVAILABLE });
  try {
    const run = store.getRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    res.json({ run, compare: store.compareWithPrevious(req.params.id) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/results/runs/:id/pdf', (req, res) => {
  const store = resultsStore();
  if (!store) return res.status(501).json({ error: RESULTS_NOT_AVAILABLE });
  const p = store.pdfPathFor(req.params.id, String(req.query.dig || ''), String(req.query.scenario || ''));
  if (!p) return res.status(404).json({ error: 'PDF not found (it may have been replaced by a later run)' });
  res.type('application/pdf').sendFile(p);
});

app.get('/api/stats', (req, res) => {
  const recs = readUsage();
  const byTool = {};
  const byUser = {};
  const usersSet = new Set();
  for (const r of recs) {
    const tool = r.tool || 'unknown';
    byTool[tool] = (byTool[tool] || 0) + 1;
    const key = (r.email || r.name || 'unknown').toLowerCase();
    usersSet.add(key);
    if (!byUser[key]) byUser[key] = { email: r.email || '', name: r.name || '', runs: 0, lastTs: '' };
    byUser[key].runs += 1;
    if (r.name && !byUser[key].name) byUser[key].name = r.name;
    if (!byUser[key].lastTs || r.ts > byUser[key].lastTs) byUser[key].lastTs = r.ts;
  }
  const toolLabels = {
    policy: 'WB (WriteBiz)', claims: 'Claims (ClaimCenter)', smartComm: 'SmartCOMM Validator', regression: 'Regression (ClaimCenter)',
    jiraReport: 'Jira Tools', reconciliation: 'Migration Reconciliation',
    updateValidation: 'Data Update & Dropdown Validation', pdfCompare: 'PDF Compare', oneInc: 'OneInc Payments',
  };
  res.json({
    totalRuns: recs.length,
    distinctUsers: usersSet.size,
    tools: Object.keys(byTool).sort((a, b) => byTool[b] - byTool[a]).map((k) => ({ key: k, label: toolLabels[k] || k, runs: byTool[k] })),
    users: Object.values(byUser).sort((a, b) => b.runs - a.runs),
    recent: recs.slice(-40).reverse(),
  });
});

// Scoped to the caller's own jobs by default, so one person sharing this tool can never kill a different
// person's run - only the tool's owner (ALWAYS_CC_EMAIL) gets the old "stop everything" behavior, as an
// escape hatch for clearing a stuck/abandoned job.
app.post('/api/stop', (req, res) => {
  const identity = String((req.body || {}).requestedBy || '').trim().toLowerCase();
  if (!EMAIL_RE.test(identity)) {
    return res.status(400).json({ error: 'Your email is required to stop a run.' });
  }
  const isOwner = identity === ALWAYS_CC_EMAIL.toLowerCase();
  // Owner's "stop everything" (or a normal user's "stop my own jobs") now has to sweep every suite's own
  // pool, since a person's jobs (or, for the owner, ALL jobs) can be spread across several of them at once.
  let clearedQueue = 0;
  const stoppedLabels = [];
  for (const s of SUITES) {
    const pool = pools[s];
    const before = pool.queue.length;
    pool.queue = isOwner ? [] : pool.queue.filter((j) => j.requestedBy !== identity);
    clearedQueue += before - pool.queue.length;
    if (isOwner && pool.staggerTimer) { clearTimeout(pool.staggerTimer); pool.staggerTimer = null; }
    const toStop = isOwner ? pool.running : pool.running.filter((r) => r.job.requestedBy === identity);
    stoppedLabels.push(...toStop.map((r) => r.job.label));
    toStop.forEach((r) => killTree(r.proc.pid));
  }
  stoppedLabels.forEach((label) => broadcast('stopped', { label }));
  res.json({ ok: true, clearedQueue, stoppedLabels });
});

function killTree(pid) {
  if (process.platform === 'win32') {
    exec(`taskkill /pid ${pid} /T /F`);
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch (_) { try { process.kill(pid, 'SIGKILL'); } catch (__) {} }
  }
}

// Matches Playwright's non-TTY list-reporter lines, e.g.:
//   ok 1 [chromium] › Create_BOP.test.js:18:1 › BOP Submission (5.3m)
//   x  1 [E2E - BOP] › tests\lob\BOP.e2e.test.js:52:3 › ... (8.4m)
const TEST_LINE_RE = /^\s*(ok|x)\s+\d+\s+(.+)$/;

// spawn(..., { shell: true }) does NOT escape array args on Windows - it just
// joins them with spaces (Node emits DEP0190 warning about this), so
// '--project', 'E2E - Commercial Package' would arrive as five separate
// words and silently break the Playwright project match. Quoting any arg
// that contains whitespace keeps it intact as one argument; harmless for the
// plain flags/filenames that don't need it.
function shellQuote(arg) {
  const s = String(arg);
  return /\s/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

function scheduleProcessQueue(suite, delayMs) {
  const pool = pools[suite];
  if (pool.staggerTimer) return; // already have a pending retry for THIS suite - it'll re-check everything
  pool.staggerTimer = setTimeout(() => { pool.staggerTimer = null; processQueue(suite); }, delayMs);
}

function processQueue(suite) {
  const pool = pools[suite];
  if (pool.queue.length === 0) {
    // Only announce a full, tool-wide idle reset once EVERY suite's pool is empty, not just this one -
    // matches the client's own 'queue-empty' handler, which blanket-resets its whole UI state.
    if (pool.running.length === 0 && allIdle()) broadcast('queue-empty', { stats });
    return;
  }
  if (pool.running.length >= SUITE_MAX_PARALLEL) return; // retried by this suite's own job-end handler below

  if (pool.running.length > 0) {
    const elapsed = Date.now() - Math.max(...pool.running.map((r) => r.startedAt));
    // WB Express: at least 2 minutes between parallel starts (user request 2026-12-05) - account creation on TEST WriteBiz is the bottleneck
    const isWbx = (x) => /^WB Express/.test((x && x.label) || '');
    const stagger = (isWbx(pool.queue[0]) || pool.running.some((r) => isWbx(r.job))) ? Math.max(STAGGER_MS, 120000) : STAGGER_MS;
    if (elapsed < stagger) {
      scheduleProcessQueue(suite, stagger - elapsed);
      return;
    }
  }

  // Prefer the first queued job (within THIS suite) from someone NOT already running it, so a slot that just
  // freed up goes to a different person before it goes to the already-running person's own next job in line -
  // this is what actually lets a second person in rather than being stuck behind one person's whole queue.
  // Falls back to plain FIFO (the queue's own front) when nobody else is waiting, so a lone user's jobs still
  // run back-to-back.
  const runningIdentities = new Set(pool.running.map((r) => r.job.requestedBy));
  let dequeueIdx = pool.queue.findIndex((j) => !runningIdentities.has(j.requestedBy));
  if (dequeueIdx === -1) dequeueIdx = 0;
  const job = pool.queue.splice(dequeueIdx, 1)[0];
  const id = nextJobId++;

  // Packaged build: swap bare 'npx'/'node' for Electron's own bundled Node (no system Node/npx on a clean
  // Windows machine - see "Packaged runtime" near the top of this file). Every PACKAGED job is already one of
  // these two (buildReconJob/buildUpdateValidationJob/buildPdfCompareJob, the only 'npm'/'python' builders,
  // all throw before a job ever reaches this point when PACKAGED is set - see their own guards), so the 'npm'/
  // 'python' cases below are an unreachable defensive fallback, not a real code path.
  let spawnCmd = job.cmd;
  let spawnArgs = job.args;
  if (PACKAGED) {
    if (job.cmd === 'npx') {
      // Every 'npx' job here is 'npx playwright ...' - args[0] is always the literal 'playwright'.
      // '@playwright/test/cli.js' (with the extension) isn't a path this package's own "exports" map allows -
      // confirmed live (ERR_PACKAGE_PATH_NOT_EXPORTED) - 'cli' (no extension) is the public subpath it exports.
      const playwrightCli = require.resolve('@playwright/test/cli', { paths: [job.cwd] });
      spawnCmd = BUNDLED_NODE_EXEC;
      spawnArgs = [playwrightCli, ...job.args.slice(1)];
    } else if (job.cmd === 'node') {
      spawnCmd = BUNDLED_NODE_EXEC;
      spawnArgs = job.args;
    } else {
      // Defensive only - unreachable in practice, since every PACKAGED job builder that would ever return
      // cmd:'npm'/'python' already throws before its job reaches the queue (see buildReconJob/
      // buildUpdateValidationJob/buildPdfCompareJob). This job was already removed from pool.queue above and
      // never added to pool.running, so there's nothing to clean up there - just report it and move on.
      broadcast('job-end', { id, label: job.label, requestedBy: job.requestedBy, code: 1, stats, reportUrls: null, queue: allQueued().map((q) => ({ label: q.label, requestedBy: q.requestedBy })) });
      broadcast('line', { id, label: job.label, requestedBy: job.requestedBy, stream: 'stderr', text: `"${job.cmd}" is not available in the packaged build yet` });
      processQueue(suite);
      return;
    }
  }

  const child = spawn(shellQuote(spawnCmd), spawnArgs.map(shellQuote), {
    cwd: job.cwd,
    shell: true, // resolves npx.cmd/npm.cmd on Windows in dev use; harmless no-op for an already-absolute packaged exe path
    detached: process.platform !== 'win32',
    // PACKAGED builds inherit PLAYWRIGHT_BROWSERS_PATH from process.env here (set once by electron-app/main.js
    // before requiring this file) - points Playwright at the bundled Chromium instead of trying to download one.
    // ELECTRON_RUN_AS_NODE makes BUNDLED_NODE_EXEC (Electron's own binary) behave as a plain `node <script>`
    // process instead of launching another full Electron/Chromium GUI instance - without this, every spawned
    // job here would pop a second app window instead of running headless-CLI-style as intended.
    // PACKAGED_NODE_OPTIONS: Electron 33's bundled Node is 20.18, which can't require() ESM-only packages
    // (@faker-js/faker 10 - helpers/randomData.js) without --experimental-require-module; system Node 22.12+
    // does it by default, which is why dev runs never hit it. Inherited by Playwright's worker processes too.
    env: { ...process.env, ...job.env, FORCE_COLOR: '0', ...(PACKAGED ? { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: PACKAGED_NODE_OPTIONS } : {}) },
  });
  const entry = { id, proc: child, job, startedAt: Date.now(), progress: { done: 0, total: null } };
  pool.running.push(entry);
  broadcast('job-start', {
    id, label: job.label, requestedBy: job.requestedBy,
    queue: allQueued().map((j) => ({ label: j.label, requestedBy: j.requestedBy })),
  });
  broadcast('progress', { id, label: job.label, ...entry.progress });

  const handleChunk = (stream) => (chunk) => {
    for (const rawLine of chunk.toString().split(/\r?\n/)) {
      if (rawLine === '') continue;
      broadcast('line', { id, label: job.label, requestedBy: job.requestedBy, stream, text: rawLine });

      const m = rawLine.match(TEST_LINE_RE);
      if (m && rawLine.includes('›')) {
        const status = m[1].toLowerCase() === 'ok' ? 'passed' : 'failed';
        stats[status] += 1;
        broadcast('test-result', { id, label: job.label, status, name: m[2], stats });
        entry.progress.done += 1;
        broadcast('progress', { id, label: job.label, ...entry.progress });
        continue;
      }

      const runningM = rawLine.match(RUNNING_TESTS_RE);
      if (runningM) {
        entry.progress.total = parseInt(runningM[1], 10);
        broadcast('progress', { id, label: job.label, ...entry.progress });
        continue;
      }

      const pdfTotalM = rawLine.match(PDF_TOTAL_RE);
      if (pdfTotalM) {
        entry.progress.total = parseInt(pdfTotalM[1], 10);
        broadcast('progress', { id, label: job.label, ...entry.progress });
        continue;
      }

      // OneInc (scripts/runOneInc.js): "[OneInc] TOTAL n" up front, then "[OneInc] (i/n) <id>: STATUS — reason" per
      // scenario — drives the progress bar and the OneInc tab's live status column.
      const oneTotal = /^\[OneInc\] TOTAL (\d+)$/.exec(rawLine);
      if (oneTotal) { entry.progress.total = parseInt(oneTotal[1], 10); broadcast('progress', { id, label: job.label, ...entry.progress }); continue; }
      const oneRes = /^\[OneInc\] \((\d+)\/(\d+)\) (\S+): (PASS|FAIL|BLOCKED)(?: — (.*))?$/.exec(rawLine);
      if (oneRes) {
        entry.progress.done = parseInt(oneRes[1], 10);
        entry.progress.total = parseInt(oneRes[2], 10);
        broadcast('progress', { id, label: job.label, ...entry.progress });
        broadcast('oneinc-result', { id, scenarioId: oneRes[3], status: oneRes[4], reason: oneRes[5] || '' });
        if (oneRes[4] === 'PASS') stats.passed += 1; else stats.failed += 1;
        continue;
      }
      const oneRun = /^\[OneInc\] run (OneInc_\d{8}_\d{6}_\w+)/.exec(rawLine);
      if (oneRun) entry.oneIncRunId = oneRun[1];
      const oneStart = /^\[OneInc\] \((\d+)\/(\d+)\) (\S+) — starting/.exec(rawLine);
      if (oneStart) broadcast('oneinc-result', { id, scenarioId: oneStart[3], status: 'RUNNING', reason: '' });

      if (rawLine.trimStart().startsWith('📁')) {
        entry.progress.done += 1;
        broadcast('progress', { id, label: job.label, ...entry.progress });
      }

      if (job.label.startsWith('SmartCOMM')) {
        const step = classifySmartCommLine(rawLine);
        if (step) {
          if (!entry.smartComm) entry.smartComm = { lanes: {} };
          let laneState = entry.smartComm.lanes[step.lane];
          if (!laneState) { laneState = { order: [], steps: {} }; entry.smartComm.lanes[step.lane] = laneState; }
          if (!laneState.steps[step.step]) laneState.order.push(step.step);
          laneState.steps[step.step] = { status: step.status, label: step.label, detail: step.detail };
          broadcast('smartcomm-step', { id, lane: step.lane, step: step.step, status: step.status, label: step.label, detail: step.detail });
        }
      }
    }
  };
  child.stdout.on('data', handleChunk('stdout'));
  child.stderr.on('data', handleChunk('stderr'));

  child.on('close', (code) => {
    pool.running = pool.running.filter((r) => r.id !== id);
    if (entry.oneIncRunId) markOneIncRunClosed(entry.oneIncRunId, code);
    broadcast('job-end', {
      id, label: job.label, requestedBy: job.requestedBy, code, stats, reportUrls: job.reportUrls || null,
      queue: allQueued().map((j) => ({ label: j.label, requestedBy: j.requestedBy })),
    });
    processQueue(suite);
  });

  child.on('error', (err) => {
    broadcast('line', { id, label: job.label, requestedBy: job.requestedBy, stream: 'stderr', text: `Failed to start: ${err.message}` });
  });

  // Try to fill this suite's next slot too - if SUITE_MAX_PARALLEL allows it, this recurses immediately and
  // (since pool.running now includes the job just started) hits the stagger check above, scheduling itself
  // for STAGGER_MS later instead of launching back-to-back.
  processQueue(suite);
}

// A OneInc run that was stopped (or crashed) never writes complete=true, so the UI kept showing it RUNNING
// (2026-10-22). When its process exits, mark the run file + its history entry complete (stopped: true if it hadn't).
function markOneIncRunClosed(runId, code) {
  try {
    const root = oneIncResultsDir();
    for (const f of [path.join(root, 'Reports', `${runId}.json`), path.join(root, 'RunHistory', `${runId}.json`)]) {
      if (!fs.existsSync(f)) continue;
      const d = JSON.parse(fs.readFileSync(f, 'utf8'));
      const r = d.run || d;
      if (r.complete === false) { r.complete = true; r.stopped = true; r.exitCode = code; fs.writeFileSync(f, JSON.stringify(d, null, 2)); }
    }
  } catch (e) { console.warn('[OneInc] could not mark run closed:', e.message); }
}

// Loopback only by default (the installed desktop app has no reason to be reachable from other machines, and
// there's no auth here - see EMAIL_RE above). The shared web Runner the team opens at http://<this-pc>:3000
// sets RUNNER_HOST=0.0.0.0 to listen on the network (2026-10-14: the team's URL stopped working when the
// default became loopback). Never on in the packaged app.
const HOST = !PACKAGED && process.env.RUNNER_HOST ? process.env.RUNNER_HOST : '127.0.0.1';
// Started from source while another Runner still answers on this port (an old window, or one left running for days):
// on Windows the new listen can still "succeed" while the browser keeps reaching the old server — so check first, and
// say so instead of looking started. The installed app manages its own server, so this is for source runs only.
// ── Assistant (experimental, dev Runner only) ───────────────────────────────
// Plan-and-run tasks over the Runner's own tools (runner/agent/). Off unless RUNNER_AGENT=1, never in the
// packaged build. No cloud AI: planning is rule-based, or a local model on this PC (AGENT_LOCAL_MODEL_URL).
// Assistant: dev Runner with RUNNER_AGENT=1, or the team app (everyone, from 2026-11-02; RUNNER_AGENT=0 turns it off,
// RUNNER_AGENT_ADMINS_ONLY=1 limits it to admins again). Admin-change commands only while sign-in is on — without it
// identity is just a typed email — and they still check isAdmin on every call.
const AGENT_ENABLED = PACKAGED ? process.env.RUNNER_AGENT !== '0' : process.env.RUNNER_AGENT === '1';
const AGENT_ADMINS_ONLY = PACKAGED && process.env.RUNNER_AGENT_ADMINS_ONLY === '1';
if (AGENT_ENABLED) {
  try {
    if (!auth.enabled) process.env.AGENT_ADMIN_TOOLS = '0';
    if (PACKAGED) {
      const userData = path.dirname(SETTINGS_FILE); // writable per-user folder (the install folder may not be)
      if (!process.env.AGENT_DATA_DIR) process.env.AGENT_DATA_DIR = path.join(userData, 'assistant');
      if (!process.env.AGENT_REPORT_DIR) process.env.AGENT_REPORT_DIR = path.join(userData, 'assistant', 'reports');
    }
    require('./agent/routes').mountAgent(app, {
      broadcast,
      host: {
        queueStatus: () => ({ queued: allQueued().map((j) => ({ label: j.label, requestedBy: j.requestedBy })), running: allRunning().map((r) => ({ label: r.job.label, requestedBy: r.job.requestedBy, progress: r.progress })) }),
        readUsage,
        allowUser: AGENT_ADMINS_ONLY ? isAdmin : null,
        isAdmin,
        allowedSuites: allowedSuitesFor,
        baseUrl: `http://127.0.0.1:${PORT}`,
        authHeaders: auth.internalHeaders, // runs / Admin changes go through this Runner's own /api/run and /api/admin
      },
    });
    console.log('Assistant enabled (RUNNER_AGENT=1).');
  } catch (e) { console.error(`Assistant failed to start: ${e.message}`); }
}

function startListening() {
  app.listen(PORT, HOST, onListening).on('error', (e) => {
    if (e.code === 'EADDRINUSE') { console.error(portInUseMessage()); process.exit(1); }
    throw e;
  });
}
function portInUseMessage() {
  return `\nPort ${PORT} is already in use — another Runner (or something else) is answering on it, so this one would never be reached.\n` +
    `Stop it first. In PowerShell:  Get-NetTCPConnection -LocalPort ${PORT} -State Listen | Select-Object OwningProcess\n` +
    `then:  Stop-Process -Id <that number>   — and run "npm run runner" again. (Or quit the installed ClaimCenter Runner app.)\n`;
}
if (PACKAGED) startListening();
else {
  const probe = require('http').get({ host: '127.0.0.1', port: PORT, path: '/api/config', timeout: 1500 }, (r) => {
    r.resume();
    console.error(portInUseMessage());
    process.exit(1);
  });
  probe.on('timeout', () => probe.destroy());
  probe.on('error', () => startListening()); // nothing answering: the port is free
}
function onListening() {
  console.log(`Test runner UI: http://localhost:${PORT}` + (HOST === '127.0.0.1' ? ' (this PC only)' : ` (network: http://${require('os').hostname()}:${PORT})`));
  console.log(`  Policy suite dir: ${POLICY_DIR}`);
  console.log(`  Claims suite dir: ${CLAIMS_DIR}`);
  console.log(`  Reconciliation project dir: ${RECON_DIR}`);
  if (PACKAGED) console.log(`  Packaged build - bundled Node: ${BUNDLED_NODE_EXEC}`);
}

module.exports = { app };
