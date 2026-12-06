// Read a Jira issue for the Case Automation agent: summary, description, comments, status, links, attachments, recent
// field changes. Credentials come from the Runner's .env (JIRA_EMAIL / JIRA_API_TOKEN) inside this script only - the
// agent sees the issue text, never the token. Output is framed as untrusted data.
const path = require('path');
try { require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') }); } catch (e) { /* env already set */ }
const site = () => String(process.env.JIRA_SITE || 'donegalgroup.atlassian.net').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const auth = () => 'Basic ' + Buffer.from(`${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`).toString('base64');

async function get(p) {
  const r = await fetch(`https://${site()}${p}`, { headers: { Authorization: auth(), Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Jira GET ${p.split('?')[0]} -> ${r.status}`);
  return r.json();
}
// Atlassian Document Format -> plain text
function adf(n) {
  if (!n) return ''; if (typeof n === 'string') return n;
  if (Array.isArray(n)) return n.map(adf).join('');
  const kids = adf(n.content || []);
  switch (n.type) {
    case 'text': return n.text || '';
    case 'hardBreak': return '\n';
    case 'paragraph': case 'heading': return kids + '\n';
    case 'listItem': return '- ' + kids.trim() + '\n';
    case 'tableRow': return '| ' + (n.content || []).map(c => adf(c).trim()).join(' | ') + ' |\n';
    case 'mention': return '@' + ((n.attrs && n.attrs.text) || '').replace(/^@/, '');
    case 'inlineCard': case 'blockCard': return (n.attrs && n.attrs.url) || '';
    case 'mediaSingle': case 'media': return '[attachment image]\n';
    case 'codeBlock': return '```\n' + kids + '\n```\n';
    default: return kids;
  }
}

async function issue(key) {
  key = String(key).trim().toUpperCase(); if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) throw new Error('Not a Jira key: ' + key);
  if (!process.env.JIRA_EMAIL || !process.env.JIRA_API_TOKEN) throw new Error('Jira credentials are not configured in the Runner .env');
  const j = await get(`/rest/api/3/issue/${key}?expand=changelog&fields=summary,description,status,issuetype,priority,labels,components,fixVersions,environment,attachment,issuelinks,parent,subtasks,created,updated,reporter,assignee,comment`);
  const f = j.fields || {};
  let comments = (f.comment && f.comment.comments) || [];
  if (f.comment && f.comment.total > comments.length) { try { comments = (await get(`/rest/api/3/issue/${key}/comment?maxResults=200`)).comments || comments; } catch (e) { /* keep first page */ } }
  const hist = ((j.changelog && j.changelog.histories) || []).slice(-25).map(h => ({ at: h.created, by: h.author && h.author.displayName, items: (h.items || []).map(i => `${i.field}: ${String(i.fromString || '').slice(0, 80)} -> ${String(i.toString || '').slice(0, 120)}`) }));
  return {
    key, url: `https://${site()}/browse/${key}`, type: f.issuetype && f.issuetype.name, status: f.status && f.status.name, priority: f.priority && f.priority.name,
    summary: f.summary, labels: f.labels, components: (f.components || []).map(c => c.name), fixVersions: (f.fixVersions || []).map(v => v.name),
    reporter: f.reporter && f.reporter.displayName, assignee: f.assignee && f.assignee.displayName, created: f.created, updated: f.updated,
    environment: adf(f.environment).trim(), description: adf(f.description).trim(),
    comments: comments.map(c => ({ at: c.created, by: c.author && c.author.displayName, text: adf(c.body).trim() })),
    attachments: (f.attachment || []).map(a => `${a.filename} (${a.mimeType}, ${a.created})`),
    links: (f.issuelinks || []).map(l => { const o = l.outwardIssue || l.inwardIssue; return o ? `${(l.type && (l.outwardIssue ? l.type.outward : l.type.inward)) || 'relates to'} ${o.key}: ${o.fields && o.fields.summary} [${o.fields && o.fields.status && o.fields.status.name}]` : null; }).filter(Boolean),
    parent: f.parent ? `${f.parent.key}: ${f.parent.fields && f.parent.fields.summary}` : null,
    subtasks: (f.subtasks || []).map(s => `${s.key}: ${s.fields && s.fields.summary} [${s.fields && s.fields.status && s.fields.status.name}]`),
    history: hist,
  };
}

module.exports = { issue };
