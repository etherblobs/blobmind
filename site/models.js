/* Models page: reads the registry straight from the chain when the browser is allowed to,
   and otherwise shows the saved copy in models.json. */
(function () {
  var RPC = 'https://rpc.hegota-devnet-0.ethpandaops.io', REG = '0xd34a521163e68e3d55347046c21588775c7d47ea';
  var SEL_NEXT = '0xe472ae8b', SEL_GET = '0x6d361694';
  var list = document.getElementById('list'), src = document.getElementById('src'), cur = { featured: [], hidden: [] }, models = [], tab = 'f';
  function el(t, c, h) { var e = document.createElement(t); if (c) e.className = c; if (h != null) e.textContent = h; return e; }
  function call(data) {
    var ctl = new AbortController(), to = setTimeout(function () { ctl.abort(); }, 8000);
    return fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctl.signal,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: REG, data: data }, 'latest'] }) })
      .then(function (r) { return r.json(); }).then(function (j) { clearTimeout(to); if (!j.result) throw new Error('rpc'); return j.result; });
  }
  function words(hex) { var h = hex.slice(2), out = []; for (var i = 0; i < h.length; i += 64) out.push(h.slice(i, i + 64)); return out; }
  function pad(n) { return n.toString(16).padStart(64, '0'); }
  function decode(id, hex) {
    var w = words(hex), t = 1;                       /* word 0 = offset of the tuple, which is 0x20 */
    var nameOff = parseInt(w[t + 9], 16) / 32, len = parseInt(w[t + nameOff], 16), nh = '';
    for (var i = 0; i * 32 < len; i++) nh += w[t + nameOff + 1 + i];
    var name = decodeURIComponent(nh.slice(0, len * 2).replace(/(..)/g, '%$1'));
    return { id: id, status: parseInt(w[t + 1], 16), blobCount: parseInt(w[t + 3], 16), blobsRegistered: parseInt(w[t + 4], 16),
      totalBytes: BigInt('0x' + w[t + 6]).toString(), fileSha256: '0x' + w[t + 7], manifestRoot: '0x' + w[t + 8], owner: '0x' + w[t].slice(24), name: name };
  }
  function live() {
    return call(SEL_NEXT).then(function (r) {
      var n = parseInt(r, 16), jobs = [];
      for (var id = 1; id < n; id++) (function (id) { jobs.push(call(SEL_GET + pad(id)).then(function (x) { return decode(id, x); })); })(id);
      return Promise.all(jobs);
    });
  }
  function gb(b) { b = Number(b); return b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round(b / 1e6) + ' MB'; }
  function short(a) { return a.slice(0, 6) + '…' + a.slice(-4); }
  function card(m) {
    var c = el('div', 'mc'), ready = m.status === 2, pct = Math.floor(100 * m.blobsRegistered / Math.max(1, m.blobCount));
    var top = el('div'); top.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between';
    var nm = el('div', '', m.name); nm.style.cssText = "font-family:'Space Grotesk',Inter,sans-serif;font-weight:700;font-size:24px;color:#1E1650;word-break:break-word";
    var tag = el('span', '', ready ? 'Ready to download' : 'Uploading ' + pct + '%');
    tag.style.cssText = 'border:2px solid #1E1650;border-radius:999px;padding:2px 12px;font-size:13px;font-weight:600;background:' + (ready ? '#DFF5E4;color:#1B4D2E' : '#FFE98A;color:#1E1650');
    top.appendChild(nm); top.appendChild(tag); c.appendChild(top);
    var need = Math.max(2, Math.ceil(Number(m.totalBytes) * 1.3 / 1e9 + 1));
    var p = el('p', '', gb(m.totalBytes) + ' · ' + m.blobCount.toLocaleString('en-US') + ' blobs · needs a computer with about ' + need + ' GB of free memory');
    p.style.cssText = 'margin:0;font-size:15px;line-height:1.5;color:#4A4E5A'; c.appendChild(p);
    if (!ready) { var g = el('div', 'pg'); g.appendChild(el('i')); g.firstChild.style.width = pct + '%'; c.appendChild(g);
      var q = el('p', '', m.blobsRegistered.toLocaleString('en-US') + ' of ' + m.blobCount.toLocaleString('en-US') + ' blobs are on-chain so far. You can download it once it is ready.'); q.style.cssText = 'margin:0;font-size:14px;color:#565A66'; c.appendChild(q); }
    else { var f = el('div'); f.style.cssText = 'font-size:14px;color:#565A66'; f.textContent = 'File fingerprint (sha-256): ' + m.fileSha256.slice(0, 8) + '…' + m.fileSha256.slice(-4); c.appendChild(f);
      c.appendChild(el('code', '', 'npm run fetch -- --model-id ' + m.id + ' --out ' + m.name.replace(/[^a-zA-Z0-9._-]/g, '-') + '.gguf'));
      var a = el('a', '', 'Step-by-step guide →'); a.href = 'guide.html'; a.style.cssText = 'color:#3B2FC9;font-weight:600;font-size:15px'; c.appendChild(a); }
    var ex = 'https://dora.hegota-devnet-0.ethpandaops.io/search?q=';
    var pr = el('div'); pr.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center';
    var pa = el('a', '', 'Proof on Hegotá ↗'); pa.href = ex + m.owner; pa.target = '_blank'; pa.rel = 'noopener noreferrer';
    pa.title = 'Opens the Hegotá devnet explorer on the address that posted this model, where its blob transactions are listed.';
    pa.style.cssText = 'border:2px solid #1E1650;border-radius:999px;padding:6px 14px;font-size:14px;font-weight:600;color:#1E1650;background:#fff;box-shadow:2px 2px 0 #1E1650';
    var ra = el('a', '', 'Registry contract ↗'); ra.href = ex + (REG); ra.target = '_blank'; ra.rel = 'noopener noreferrer'; ra.style.cssText = 'color:#3B2FC9;font-weight:600;font-size:14px';
    pr.appendChild(pa); pr.appendChild(ra); c.appendChild(pr);
    var by = el('div', '', 'Model #' + m.id + ' · uploaded by ' + short(m.owner)); by.style.cssText = 'font-size:13px;color:#565A66;border-top:1px solid #E4E2DA;padding-top:10px'; c.appendChild(by);
    return c;
  }
  function render() {
    list.textContent = '';
    var vis = models.filter(function (m) { return cur.hidden.indexOf(m.id) < 0 && m.status > 0; });
    var feat = vis.filter(function (m) { return cur.featured.indexOf(m.id) >= 0; }), comm = vis.filter(function (m) { return cur.featured.indexOf(m.id) < 0; });
    var items = tab === 'f' ? feat : comm;
    document.getElementById('note-c').hidden = tab !== 'c';
    if (!items.length) { var e = el('p', '', tab === 'f' ? 'No featured models yet.' : 'No community models yet. Be the first one to upload.'); e.style.cssText = 'font-size:16px;color:#4A4E5A'; list.appendChild(e); }
    items.forEach(function (m) { list.appendChild(card(m)); });
  }
  function tabs() {
    ['f', 'c'].forEach(function (k) { var b = document.getElementById('tab-' + k); b.addEventListener('click', function () {
      tab = k; ['f', 'c'].forEach(function (j) { document.getElementById('tab-' + j).setAttribute('aria-selected', j === k ? 'true' : 'false'); }); render(); }); });
  }
  tabs();
  fetch('models.json').then(function (r) { return r.json(); }).catch(function () { return { curation: cur, models: [] }; }).then(function (snap) {
    cur = snap.curation || cur;
    live().then(function (m) { models = m; src.textContent = 'Read live from the chain just now.'; render(); })
      .catch(function () { models = snap.models || []; var d = snap.updatedAt ? new Date(snap.updatedAt).toUTCString().replace(' GMT', ' UTC') : 'earlier';
        src.textContent = 'Showing a saved copy from ' + d + '. Your browser could not reach the chain directly.'; render(); });
  });
})();
