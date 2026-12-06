// Runner "Case Automation" tab: upload -> coverage -> agent -> review -> release. Plain DOM, no framework (like the rest of the Runner).
(function () {
  var root, cur = null, sel = null, isAdmin = false, timer = null, filter = 'all';
  function em() { return window.__myEmail || ''; }
  function q(u) { return u + (u.indexOf('?') < 0 ? '?' : '&') + 'email=' + encodeURIComponent(em()); }
  function api(u, body) {
    return fetch(q(u), body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ email: em() }, body)) } : {})
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.statusText); return j; }); });
  }
  function h(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  var LABEL = { covered: 'Covered', similar: 'Similar exists', 'new': 'Needs automation', queued: 'Queued', 'agent-running': 'Agent working', review: 'Waiting for review', approved: 'Approved', rejected: 'Rejected', 'agent-failed': 'Agent could not finish' };
  var COLOR = { covered: '#1a7f37', approved: '#1a7f37', similar: '#9a6700', 'new': '#6e7781', queued: '#0969da', 'agent-running': '#0969da', review: '#8250df', rejected: '#cf222e', 'agent-failed': '#cf222e' };
  function chip(s) { return '<span style="display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;color:#fff;background:' + (COLOR[s] || '#6e7781') + '">' + h(LABEL[s] || s) + '</span>'; }

  function shell() {
    root.innerHTML =
      '<div class="page-head"><h1>Case Automation</h1><p>Upload a test-design workbook; see which cases are already automated; let the agent automate the rest; review and release.' +
      '<span class="info-dot" tabindex="0" aria-label="More info">i<span class="tooltip-bubble">1 Upload: the workbook is read into test cases (any sheet with a test case name and Step / Expected columns). 2 Coverage: each case is matched to existing automation - no AI. 3 Automate (admins, on the owner\'s computer only): Claude Code writes a check for one case, may only write in a review folder, and verifies it on TEST. 4 Review: approve to use it in runs, or reject with a comment to retry. 5 Release: approved checks ship to everyone with the next Runner update.</span></span></p></div>' +
      '<div class="card"><div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">' +
      '<input type="file" id="caFile" accept=".xlsx,.xls">' +
      '<input id="caStory" placeholder="Story key (e.g. ABP-1823)" style="width:170px">' +
      '<select id="caGroup"><option value="">WB Express group (optional)</option></select>' +
      '<button class="run" id="caUpload">Upload &amp; match</button><span id="caMsg" class="muted"></span></div>' +
      '<div id="caJiraRow" style="display:none;margin-top:8px;flex-wrap:wrap;gap:8px;align-items:center"><b>Or from a Jira defect:</b> <input id="caJira" placeholder="e.g. GCCM-1410" style="width:140px"> <input id="caJiraNote" placeholder="Notes for the agent (optional)" style="width:280px"> <button class="run" id="caJiraGo" title="The agent reads the defect and its comments, writes test cases, automates and runs them on TEST, and e-mails you the results document">Write &amp; automate tests</button></div></div>' +
      '<div style="display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap">' +
      '<div class="card" style="flex:0 0 260px;min-width:220px"><b>Stories</b><div id="caStories" style="margin-top:6px"></div><div id="caAgent" class="muted" style="margin-top:10px;font-size:12px"></div></div>' +
      '<div class="card" style="flex:1 1 520px;min-width:300px"><div id="caStoryHead"></div><div id="caCases"></div></div></div>' +
      '<div class="card" id="caDetail" style="display:none"></div>';
    document.getElementById('caUpload').onclick = upload;
    document.getElementById('caJiraGo').onclick = function () {
      var k = document.getElementById('caJira').value.trim(); var msg = document.getElementById('caMsg');
      if (!/^[A-Za-z][A-Za-z0-9]+-\d+$/.test(k)) { msg.textContent = 'Enter a Jira key like GCCM-1410'; return; }
      api('/api/caseauto/jira', { key: k, comment: document.getElementById('caJiraNote').value }).then(function (j) { msg.textContent = 'Agent started on ' + j.story + ' - you will get an e-mail with the results'; cur = j.story; loadStories(); }).catch(function (e) { msg.textContent = e.message; });
    };
  }

  function upload() {
    var f = document.getElementById('caFile').files[0]; var msg = document.getElementById('caMsg');
    if (!f) { msg.textContent = 'Pick a workbook first'; return; }
    msg.textContent = 'Reading ' + f.name + '...';
    var rd = new FileReader();
    rd.onload = function () {
      var b64 = String(rd.result).split(',')[1];
      api('/api/caseauto/upload', { filename: f.name, contentBase64: b64, story: document.getElementById('caStory').value, group: document.getElementById('caGroup').value })
        .then(function (j) { msg.textContent = j.cases + ' cases read into ' + j.story; cur = j.story; loadStories(); })
        .catch(function (e) { msg.textContent = e.message; });
    };
    rd.readAsDataURL(f);
  }

  function loadStories() {
    return api('/api/caseauto/stories').then(function (j) {
      var gs = document.getElementById('caGroup'); if (gs && gs.options.length < 2) j.groups.forEach(function (g) { var o = document.createElement('option'); o.value = g.key; o.textContent = g.label + ' (' + g.story + ')'; gs.appendChild(o); });
      var el = document.getElementById('caStories');
      el.innerHTML = j.stories.length ? j.stories.map(function (s) {
        var c = s.counts || {}; var done = (c.covered || 0) + (c.approved || 0);
        return '<div class="ca-story" data-k="' + h(s.key) + '" style="padding:6px;border-radius:6px;cursor:pointer;' + (s.key === cur ? 'background:rgba(9,105,218,.12)' : '') + '"><b>' + h(s.key) + '</b><br><span class="muted" style="font-size:12px">' + h(s.label) + '<br>' + done + '/' + s.total + ' automated' + (c.review ? ' &middot; ' + c.review + ' to review' : '') + '</span></div>';
      }).join('') : '<span class="muted">No stories yet - upload a workbook.</span>';
      [].forEach.call(el.querySelectorAll('.ca-story'), function (d) { d.onclick = function () { cur = d.dataset.k; sel = null; loadStories(); }; });
      agentLine(j.agent);
      if (!cur && j.stories[0]) cur = j.stories[0].key;
      if (cur) loadStory();
    }).catch(function (e) { root.innerHTML = '<div class="card">Case Automation unavailable: ' + h(e.message) + '</div>'; });
  }
  function agentLine(a) {
    var el = document.getElementById('caAgent'); if (!el || !a) return;
    el.innerHTML = a.enabled ? ('Agent: ' + (a.running ? 'working on ' + h(a.running.story) + ' TC' + h(a.running.tc) : 'idle') + (a.queued.length ? ' &middot; ' + a.queued.length + ' queued' : ''))
      : 'Agent: off on this computer (runs on the owner\'s machine only)';
    clearTimeout(timer); if (a.running || a.queued.length) timer = setTimeout(function () { if (document.getElementById('caAgent')) loadStories(); }, 15000);
  }

  function loadStory() {
    api('/api/caseauto/story/' + encodeURIComponent(cur)).then(function (j) {
      var cs = j.cases; var c = {}; cs.forEach(function (x) { c[x.status] = (c[x.status] || 0) + 1; });
      var todo = (c['new'] || 0) + (c.similar || 0) + (c['agent-failed'] || 0);
      var rel = (c.approved || 0);
      document.getElementById('caStoryHead').innerHTML =
        '<div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;align-items:center"><div><b>' + h(j.meta.story) + '</b> ' + h(j.meta.label) + (j.meta.group ? ' <span class="muted">(' + h(j.meta.group) + ')</span>' : '') + '<br><span class="muted" style="font-size:12px">uploaded ' + h(String(j.meta.uploadedAt).slice(0, 10)) + ' from ' + h(j.meta.file) + '</span></div>' +
        '<div class="actions" style="margin:0">' + (isAdmin ? '<button class="run" id="caAuto"' + (todo && j.agent.enabled ? '' : ' disabled') + ' title="Queue the agent on every case that is not covered">Automate ' + todo + ' uncovered</button> <button id="caRel"' + (rel ? '' : ' disabled') + ' title="Commit approved checks and publish a Runner update">Release approved</button> <button id="caMail" title="Word document with every case and its verdict, e-mailed to you">Email results</button>' : '') + '</div></div>' +
        (j.meta.jira ? '<div class="muted" style="font-size:12px;margin-top:4px">Jira <a href="' + h(j.meta.jira.url || '#') + '" target="_blank">' + h(j.meta.jira.key) + '</a> ' + h(j.meta.jira.summary || '') + (j.meta.jobStatus ? ' &middot; agent: ' + h(j.meta.jobStatus) : '') + (j.meta.jira.understanding ? '<br>Change understood: ' + h(j.meta.jira.understanding) : '') + '</div>' : '') +
        '<div style="margin:8px 0;display:flex;gap:6px;flex-wrap:wrap">' + ['all', 'covered', 'similar', 'new', 'review', 'approved', 'rejected', 'agent-failed'].filter(function (k) { return k === 'all' || c[k]; }).map(function (k) { return '<button class="ca-f" data-f="' + k + '" style="' + (filter === k ? 'font-weight:700' : '') + '">' + (k === 'all' ? 'All ' + cs.length : h(LABEL[k]) + ' ' + c[k]) + '</button>'; }).join('') + '</div>';
      [].forEach.call(document.querySelectorAll('.ca-f'), function (b) { b.onclick = function () { filter = b.dataset.f; loadStory(); }; });
      var ab = document.getElementById('caAuto'); if (ab) ab.onclick = function () { ab.disabled = true; api('/api/caseauto/automate', { story: cur }).then(function (r) { agentLine(r.agent); loadStory(); }).catch(function (e) { alert(e.message); }); };
      var rb = document.getElementById('caRel'); if (rb) rb.onclick = function () { if (!confirm('Commit the approved checks, publish a Runner code update and push?')) return; rb.disabled = true; rb.textContent = 'Releasing...'; api('/api/caseauto/release', {}).then(function (r) { alert('Released Runner ' + r.version); loadStory(); }).catch(function (e) { alert(e.message); rb.disabled = false; rb.textContent = 'Release approved'; }); };
      var mb = document.getElementById('caMail'); if (mb) mb.onclick = function () { mb.disabled = true; mb.textContent = 'Sending...'; api('/api/caseauto/report', { story: cur }).then(function (r) { mb.textContent = 'Sent to ' + r.sentTo; }).catch(function (e) { alert(e.message); mb.disabled = false; mb.textContent = 'Email results'; }); };
      var rows = cs.filter(function (x) { return filter === 'all' || x.status === filter; });
      document.getElementById('caCases').innerHTML = '<table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr><th style="text-align:left">TC</th><th style="text-align:left">Case</th><th style="text-align:left">Status</th><th style="text-align:left">Verdict on TEST</th></tr></thead><tbody>' +
        rows.map(function (x) {
          var why = x.match ? (x.match.kind === 'similar' ? 'like ' + x.match.by : x.match.by || '') : '';
          return '<tr class="ca-row" data-tc="' + x.tc + '" style="cursor:pointer;border-top:1px solid rgba(128,128,128,.2)' + (sel == x.tc ? ';background:rgba(9,105,218,.08)' : '') + '"><td>' + x.tc + '</td><td title="' + h(x.name) + '">' + h(x.name.replace(/^TC\d+_?/, '').slice(0, 110)) + '<br><span class="muted" style="font-size:11px">' + h(x.section) + (why ? ' &middot; ' + h(why) : '') + '</span></td><td>' + chip(x.status) + '</td><td>' + (x.result ? h(x.result.status) : '') + '</td></tr>';
        }).join('') + '</tbody></table>';
      [].forEach.call(document.querySelectorAll('.ca-row'), function (r) { r.onclick = function () { sel = r.dataset.tc; openCase(); loadStory(); }; });
      agentLine(j.agent);
    }).catch(function (e) { document.getElementById('caCases').textContent = e.message; });
  }

  function openCase() {
    var d = document.getElementById('caDetail'); d.style.display = ''; d.innerHTML = 'Loading TC' + h(sel) + '...';
    api('/api/caseauto/case/' + encodeURIComponent(cur) + '/' + sel).then(function (j) {
      var st = j.state || {}; var res = j.result;
      var steps = j.case.steps.map(function (s, i) { return '<tr><td>' + (i + 1) + '</td><td>' + h(s.step) + '</td><td>' + h(s.expected) + '</td></tr>'; }).join('');
      var code = j.pending || j.approved;
      var adminBtns = !isAdmin ? '' :
        (j.pending ? '<button class="run" id="caApprove">Approve</button> <input id="caComment" placeholder="What to change" style="width:260px"> <button id="caReject">Reject</button> <button id="caRetry">Reject &amp; retry with comment</button>'
          : (['new', 'similar', 'agent-failed', 'rejected'].indexOf(st.status || 'new') >= 0 ? '<input id="caComment" placeholder="Hint for the agent (optional)" style="width:260px"> <button class="run" id="caOne">Automate this case</button>' : ''));
      d.innerHTML = '<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><b>TC' + h(j.case.tc) + ' ' + h(j.case.name.replace(/^TC\d+_?/, '')) + '</b><span>' + chip(st.status || 'new') + ' <button id="caClose">Close</button></span></div>' +
        (j.case.precondition ? '<details><summary>Pre-condition</summary><pre style="white-space:pre-wrap">' + h(j.case.precondition) + '</pre></details>' : '') +
        '<details' + (code ? '' : ' open') + '><summary>Steps (' + j.case.steps.length + ')</summary><table style="font-size:12px;width:100%"><tr><th>#</th><th style="text-align:left">Step</th><th style="text-align:left">Expected</th></tr>' + steps + '</table></details>' +
        (res ? '<div style="margin-top:8px"><b>Verdict on TEST:</b> ' + h(res.status) + ' &mdash; ' + h(res.detail) + '<br><span class="muted" style="font-size:12px">' + h(res.at) + (res.probe ? ' &middot; live probe' : ' &middot; judged from saved screens') + '</span></div>' : '') +
        (j.shot ? '<div style="margin-top:6px"><a href="' + q(j.shot) + '" target="_blank"><img src="' + q(j.shot) + '" style="max-width:100%;max-height:360px;border:1px solid rgba(128,128,128,.3)"></a></div>' : '') +
        (st.agent && st.agent.summary ? '<div style="margin-top:8px"><b>Agent summary</b><pre style="white-space:pre-wrap;font-size:12px">' + h(st.agent.summary) + '</pre></div>' : '') +
        (code ? '<details><summary>Check code (' + (j.pending ? 'waiting for review' : 'approved') + ')</summary><pre style="white-space:pre-wrap;font-size:12px;max-height:420px;overflow:auto">' + h(code) + '</pre></details>' : '') +
        (st.review && st.review.comment ? '<div class="muted" style="font-size:12px">Last review: ' + h(st.review.decision) + ' by ' + h(st.review.by) + ': ' + h(st.review.comment) + '</div>' : '') +
        (j.agentLog && !code ? '<details><summary>Agent log (tail)</summary><pre style="white-space:pre-wrap;font-size:11px;max-height:300px;overflow:auto">' + h(j.agentLog) + '</pre></details>' : '') +
        '<div class="actions" style="margin-top:8px">' + adminBtns + '</div>';
      document.getElementById('caClose').onclick = function () { d.style.display = 'none'; sel = null; loadStory(); };
      var cm = function () { var c = document.getElementById('caComment'); return c ? c.value : ''; };
      var act = function (u, body) { api(u, Object.assign({ story: cur, tc: sel }, body)).then(function () { openCase(); loadStory(); loadStories(); }).catch(function (e) { alert(e.message); }); };
      var b;
      if ((b = document.getElementById('caApprove'))) b.onclick = function () { act('/api/caseauto/approve', {}); };
      if ((b = document.getElementById('caReject'))) b.onclick = function () { if (!cm()) return alert('Say what is wrong'); act('/api/caseauto/reject', { comment: cm() }); };
      if ((b = document.getElementById('caRetry'))) b.onclick = function () { if (!cm()) return alert('Say what to change'); act('/api/caseauto/reject', { comment: cm(), retry: true }); };
      if ((b = document.getElementById('caOne'))) b.onclick = function () { api('/api/caseauto/automate', { story: cur, tcs: [sel], comment: cm() }).then(function () { openCase(); loadStory(); }).catch(function (e) { alert(e.message); }); };
    }).catch(function (e) { d.textContent = e.message; });
  }

  window.__loadCaseAuto = function () {
    root = document.getElementById('caseAutoRoot'); if (!root) return;
    if (!document.getElementById('caStories')) shell();
    fetch(q('/api/entitlements')).then(function (r) { return r.json(); }).then(function (e) { isAdmin = !!e.admin; var jr = document.getElementById('caJiraRow'); if (jr) jr.style.display = isAdmin ? 'flex' : 'none'; }).catch(function () { }).then(loadStories);
  };
})();
