/*
 * IGM version page. Loaded by igm-version.html (after the UAT_URL / PROD_URL settings there).
 *   - UAT | Prod switch: every call goes to the address of the selected environment.
 *   - Update Version and Register IGM Version: upload a CSV, each row is sent to the API one by one, and you download the result CSV.
 *   - View NPs: the NPs registered on CARE with their IGM version.
 */
(function () {
  'use strict';

  const ID_HEADER = 'Share your pre production subscriber ID/IDs';
  const VERSION_HEADER = 'Share the IGM version';
  const ORG_HEADER = 'org_id';
  const RESULT_HEADERS = ['org_id', 'status', 'message', 'environment'];
  const REQUEST_TIMEOUT_MS = 30000;
  const VERSION_NAMES = { 2: 'IGMv1', 3: 'IGMv2' };

  const TEMPLATE_CSV = `${ID_HEADER},${VERSION_HEADER},${ORG_HEADER}\n`;
  const SAMPLE_CSV = `${TEMPLATE_CSV}seller-app.example.com,IGMv1,\nbuyer-app.example.org,IGMv2,\n,IGMv1,1001\nlogistics.example.net,IGMv2,1002\n`;

  const KINDS = {
    update: {
      route: '/api/plan/igm-version/update',
      okMessage: 'IGM version updated',
      confirm: (env) => `I understand this changes the IGM version of the NPs in the file in ${env}.`,
      sample: 'igm-version-sample.csv',
      template: 'igm-version-template.csv',
      result: 'igm-version-result.csv',
    },
    token: {
      route: '/api/plan/create-token-by-subscriber',
      okMessage: null, // taken from the API reply
      confirm: (env) => `I understand this creates real credentials for the NPs in the file in ${env}.`,
      sample: 'register-igm-version-sample.csv',
      template: 'register-igm-version-template.csv',
      result: 'register-igm-version-result.csv',
    },
  };

  const $ = (id) => document.getElementById(id);
  const text = (v) => String(v === null || v === undefined ? '' : v).trim();

  /* ---------------------------------------------------------------- environment */
  let env = 'uat';
  const urlOf = (e) => (e === 'prod' ? IGM_VERSION_CONFIG.PROD_URL : IGM_VERSION_CONFIG.UAT_URL);
  const envLabel = (e) => (e === 'prod' ? 'Prod' : 'UAT');
  const baseUrl = () => String(urlOf(env)).replace(/\/+$/, '');
  const listeners = [];

  function setEnv(next) {
    if (urlOf(next) === null || urlOf(next) === undefined) return;
    env = next;
    $('envSwitch').dataset.env = next;
    $('envUat').setAttribute('aria-checked', String(next === 'uat'));
    $('envProd').setAttribute('aria-checked', String(next === 'prod'));
    document.body.classList.toggle('prod', next === 'prod');
    $('modeBadge').textContent = envLabel(next);
    $('modeBadge').classList.toggle('prod', next === 'prod');
    listeners.forEach((fn) => fn());
  }

  /* ---------------------------------------------------------------- CSV */
  function parseCsv(input) {
    const src = String(input).replace(/^﻿/, '');
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (quoted) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
        } else field += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src[i + 1] === '\n') i += 1;
        row.push(field); field = ''; rows.push(row); row = [];
      } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  // A value starting with = + - @ would be run as a formula by Excel; prefix it so it stays text.
  const safeCell = (v) => (/^[=+\-@\t\r]/.test(String(v)) ? `'${v}` : String(v));
  const toCsv = (rows) => rows.map((r) => r.map((v) => {
    const s = safeCell(text(v));
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n') + '\r\n';

  function download(content, name) {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function toPlatformId(value) {
    const s = text(value).toLowerCase().replace(/[\s_-]+/g, '');
    if (s === 'igmv1' || s === 'v1' || s === '2') return 2;
    if (s === 'igmv2' || s === 'v2' || s === '3') return 3;
    return null;
  }
  const toOrgId = (value) => (/^[1-9]\d*$/.test(text(value)) ? Number(text(value)) : null);
  const cleanId = (value) => text(value).replace(/^https?:\/\//i, '').replace(/\/+$/, '');

  /* ---------------------------------------------------------------- API */
  function readableError(body) {
    const msg = body && (body.error && body.error.message !== undefined ? body.error.message : body.message);
    if (!msg) return 'Something went wrong.';
    if (typeof msg === 'string') return msg;
    if (msg.err_msg) return msg.err_msg;
    return Object.values(msg).filter((v) => typeof v === 'string').join(', ') || 'Something went wrong.';
  }

  const HALT = {
    'rate-limit': 'The API rate limit was reached (HTTP 429). Try again later.',
    timeout: 'A request timed out, so its outcome is unknown. Check that NP before retrying.',
    network: 'Could not reach the API. Check that it is running and allows this page (CORS).',
    'bad-endpoint': 'The API has no such endpoint at this address (HTTP 404).',
  };

  /** One POST. Resolves { ok, message, data } or { ok:false, halt, message } when the whole run should stop. */
  async function post(route, payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(`${baseUrl()}${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal,
      });
      const raw = await res.text();
      let body = null;
      try { body = JSON.parse(raw); } catch (e) { /* not JSON */ }
      if (res.status === 429) return { ok: false, halt: true, message: HALT['rate-limit'] };
      if (res.status === 404 && !body) return { ok: false, halt: true, message: HALT['bad-endpoint'] };
      if (!body || typeof body !== 'object') return { ok: false, message: `Unexpected response from the API (HTTP ${res.status})` };
      if (body.status === 'success') return { ok: true, data: body.data };
      return { ok: false, message: readableError(body) };
    } catch (err) {
      return { ok: false, halt: true, message: err && err.name === 'AbortError' ? HALT.timeout : HALT.network };
    } finally {
      clearTimeout(timer);
    }
  }

  /* ---------------------------------------------------------------- Update Version and Register IGM Version (CSV) */
  function wireBulk(section) {
    const kind = KINDS[section.dataset.bulk];
    section.querySelector('.bulk-body').append($('bulkTemplate').content.cloneNode(true));
    const q = (sel) => section.querySelector(sel);
    const drop = q('.drop'); const fileInput = q('input[type="file"]');
    const runBtn = q('.run'); const confirmBox = q('.check input'); const prodType = q('.prod-type');
    let csvText = '';
    let fileName = '';

    const refresh = () => {
      q('.check').classList.toggle('prod', env === 'prod');
      q('.confirm-text').textContent = kind.confirm(envLabel(env));
      q('.prod-row').hidden = env !== 'prod';
      const typed = env !== 'prod' || prodType.value.trim() === 'PROD';
      runBtn.disabled = !(csvText && confirmBox.checked && typed);
    };
    listeners.push(() => { confirmBox.checked = false; prodType.value = ''; refresh(); });

    const showError = (msg) => { q('.err').hidden = !msg; q('.err').textContent = msg || ''; };
    function loadFile(file) {
      showError('');
      if (!file) return;
      if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') { showError('Please choose a CSV file.'); return; }
      const reader = new FileReader();
      reader.onload = () => { csvText = String(reader.result); fileName = file.name; q('.drop-name').textContent = file.name; drop.classList.add('ready'); refresh(); };
      reader.readAsText(file);
    }
    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    fileInput.addEventListener('change', () => loadFile(fileInput.files[0]));
    ['dragover', 'dragenter'].forEach((n) => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((n) => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => loadFile(e.dataTransfer.files[0]));
    confirmBox.addEventListener('change', refresh);
    prodType.addEventListener('input', refresh);
    q('.tpl').addEventListener('click', () => download(TEMPLATE_CSV, kind.template));
    q('.smp').addEventListener('click', () => download(SAMPLE_CSV, kind.sample));

    runBtn.addEventListener('click', async () => {
      showError('');
      const table = parseCsv(csvText).filter((r) => r.some((c) => text(c)));
      if (!table.length) { showError('The file is empty.'); return; }
      const header = table[0].map((h) => text(h).toLowerCase());
      let idCol = header.indexOf(ID_HEADER.toLowerCase());
      let verCol = header.indexOf(VERSION_HEADER.toLowerCase());
      let orgCol = header.indexOf(ORG_HEADER);
      if (idCol < 0) idCol = 0;
      if (verCol < 0) verCol = 1;
      const out = table.map((r) => r.slice());
      RESULT_HEADERS.forEach((h) => { if (!header.includes(h)) { out[0].push(h); header.push(h); } });
      const col = (name) => header.indexOf(name);
      if (orgCol < 0) orgCol = col('org_id');
      const dataRows = table.slice(1);
      if (!dataRows.length) { showError('The file has a header but no rows.'); return; }

      const tbody = q('tbody'); tbody.replaceChildren();
      q('.result').hidden = false; q('.halted').hidden = true; q('.dl').hidden = true;
      runBtn.disabled = true; fileInput.disabled = true;
      const counts = { ok: 0, bad: 0 };
      const setCounts = (left) => { q('.n-ok').textContent = counts.ok; q('.n-bad').textContent = counts.bad; q('.n-left').textContent = left; };
      setCounts(dataRows.length);
      const busy = q('.busy'); busy.hidden = false;
      let halted = '';

      for (let i = 0; i < dataRows.length; i += 1) {
        const rowNo = i + 2;
        const cells = out[i + 1];
        while (cells.length < header.length) cells.push('');
        busy.textContent = `Processing row ${i + 1} of ${dataRows.length}...`;
        const idText = cleanId(cells[idCol]);
        const platformId = toPlatformId(cells[verCol]);
        const orgId = toOrgId(cells[orgCol]);
        let status = 'Failed'; let message = ''; let shownOrg = orgId || '';

        if (halted) { break; }
        if (!idText && !orgId) message = 'Add an org_id or a subscriber id';
        else if (!platformId) message = 'IGM version must be IGMv1 or IGMv2';
        else {
          const payload = { platform_id: platformId };
          if (orgId) payload.organisation_id = orgId; else payload.subscriber_id = idText;
          // eslint-disable-next-line no-await-in-loop
          const r = await post(kind.route, payload);
          if (r.ok) {
            status = 'Completed';
            shownOrg = (r.data && r.data.organisation_id) || shownOrg;
            message = kind.okMessage || (/already exists/i.test((r.data && r.data.message) || '') ? 'Token already existed' : 'Token created');
          } else if (r.halt) { halted = r.message; message = r.message; } else message = r.message;
        }
        if (halted && status !== 'Completed') { q('.halted').hidden = false; q('.halted').textContent = `Stopped early: ${halted}`; break; }

        cells[col('org_id')] = shownOrg; cells[col('status')] = status; cells[col('message')] = message; cells[col('environment')] = envLabel(env);
        if (status === 'Completed') counts.ok += 1; else counts.bad += 1;
        const tr = document.createElement('tr');
        [rowNo, idText || '(org_id)', VERSION_NAMES[platformId] || text(cells[verCol]), shownOrg, null, message].forEach((v, k) => {
          const td = document.createElement('td');
          if (k === 4) { const s = document.createElement('span'); s.className = `pill ${status}`; s.textContent = status; td.append(s); } else td.textContent = v;
          tr.append(td);
        });
        tbody.append(tr);
        setCounts(dataRows.length - counts.ok - counts.bad);
      }

      busy.hidden = true; fileInput.disabled = false;
      const dl = q('.dl'); dl.hidden = false;
      dl.onclick = (e) => { e.preventDefault(); download(toCsv(out), `${fileName.replace(/\.csv$/i, '')}-${kind.result}`); };
      refresh();
    });
    refresh();
  }

  /* ---------------------------------------------------------------- View NPs */
  function wireView() {
    const msg = (t) => { $('viewMsg').textContent = t || ''; };
    let rows = [];
    async function load() {
      msg('Loading...'); $('viewWrap').hidden = true; $('viewDownload').hidden = true;
      const payload = {};
      if ($('viewSearch').value.trim()) payload.search = $('viewSearch').value.trim();
      if ($('viewVersion').value) payload.platform_id = Number($('viewVersion').value);
      const r = await post('/api/plan/igm-version/list', payload);
      if (!r.ok) { msg(r.message); return; }
      rows = r.data || [];
      const body = $('viewBody'); body.replaceChildren();
      rows.forEach((row) => {
        const tr = document.createElement('tr');
        [row.organisation_id, row.organisation_name, null].forEach((v, k) => {
          const td = document.createElement('td');
          if (k === 2) { const s = document.createElement('span'); s.className = `pill ${row.igm_version}`; s.textContent = row.igm_version; td.append(s); } else td.textContent = v;
          tr.append(td);
        });
        body.append(tr);
      });
      msg(rows.length ? `${rows.length} NPs` : 'No NPs found.');
      $('viewWrap').hidden = !rows.length; $('viewDownload').hidden = !rows.length;
    }
    $('viewLoad').addEventListener('click', load);
    $('viewSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') load(); });
    $('viewDownload').addEventListener('click', () => download(
      toCsv([['org_id', 'organisation_name', 'igm_version', 'environment']].concat(rows.map((r) => [r.organisation_id, r.organisation_name, r.igm_version, envLabel(env)]))),
      `igm-version-nps-${env}.csv`,
    ));
    listeners.push(() => { rows = []; $('viewBody').replaceChildren(); $('viewWrap').hidden = true; $('viewDownload').hidden = true; msg(''); });
    return load;
  }

  /* ---------------------------------------------------------------- page wiring */
  document.querySelectorAll('[data-bulk]').forEach(wireBulk);
  const loadView = wireView();

  document.querySelectorAll('.tabs button').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b === btn)));
    ['update', 'view', 'token'].forEach((n) => { $(`tab-${n}`).hidden = n !== btn.dataset.tab; });
    if (btn.dataset.tab === 'view' && !$('viewBody').children.length) loadView();
  }));

  const uatOk = IGM_VERSION_CONFIG.UAT_URL !== null && IGM_VERSION_CONFIG.UAT_URL !== undefined;
  const prodOk = IGM_VERSION_CONFIG.PROD_URL !== null && IGM_VERSION_CONFIG.PROD_URL !== undefined;
  $('envUat').disabled = !uatOk;
  $('envProd').disabled = !prodOk;
  $('envUat').addEventListener('click', () => setEnv('uat'));
  $('envProd').addEventListener('click', () => setEnv('prod'));
  if (!uatOk && !prodOk) $('notConfigured').hidden = false;
  setEnv(uatOk ? 'uat' : 'prod');
}());
