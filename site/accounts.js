/* Shows every Solana account that holds part of the model, each linked to the public explorer: one dot per account (fits one screen), or a list of 25 per page, with a search box. */
(function () {
  var MANIFEST = 'manifests/solana-qwen3.5-0.8b.json', PER = 25;
  var WALLET = '9eLP5RC4Pe1ZLT1oX5yKC3RbBxfBarch2ezCMomrD7ap';
  var list = document.getElementById('list'), stats = document.getElementById('stats'), btns = document.getElementById('btns');
  var m = null, view = [], page = 1, mode = 'dots', tip = null, rz = 0;
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }
  function ex(a) { return 'https://explorer.solana.com/address/' + a + '?cluster=custom&customUrl=' + encodeURIComponent((m && m.cluster) || 'https://edgenet.solana.com'); }
  function fmt(n) { return n.toLocaleString('en-US'); }
  function link(cls, text, href, ext) { var a = el('a', cls, text); a.href = href; if (ext) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } return a; }
  function stat(k, v, wide) { var d = el('div', 'ac-stat' + (wide ? ' wide' : '')); d.appendChild(el('span', '', k)); d.appendChild(el('b', '', v)); stats.appendChild(d); }
  function empty(msg) { list.textContent = ''; list.appendChild(el('p', 'cl-empty', msg)); }
  function hash() { var t = (location.hash || '').replace('#', ''), r = /^p(\d+)$/.exec(t); page = r ? parseInt(r[1], 10) : 1; }
  function tools() {
    var t = el('div', 'ac-tools'), q = el('input', 'ac-find'); q.type = 'search'; q.placeholder = 'Find by number or address'; q.setAttribute('aria-label', 'Find an account');
    q.value = search; q.addEventListener('input', function () { search = q.value.trim(); filter(); page = 1; render(); var f = document.querySelector('.ac-find'); if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } });
    var sw = el('div', 'ac-sw'); sw.setAttribute('role', 'group'); sw.setAttribute('aria-label', 'View');
    [['dots', 'Dots'], ['list', 'List']].forEach(function (v) { var b = el('button', 'ac-tab' + (mode === v[0] ? ' on' : ''), v[1]); b.type = 'button'; b.setAttribute('aria-pressed', mode === v[0]); b.onclick = function () { mode = v[0]; render(); }; sw.appendChild(b); });
    t.appendChild(q); t.appendChild(sw); t.appendChild(el('span', 'cl-pgi', fmt(view.length) + ' of ' + fmt(m.accounts.length) + ' accounts')); return t;
  }
  function showTip(d, a) {
    if (!tip) { tip = el('div', 'ac-tip'); tip.setAttribute('aria-hidden', 'true'); document.body.appendChild(tip); }
    tip.textContent = ''; tip.appendChild(el('b', '', 'Qwen piece ' + (a.i + 1) + ' of ' + m.accounts.length)); tip.appendChild(el('span', '', a.address.slice(0, 6) + '…' + a.address.slice(-6)));
    tip.appendChild(el('span', '', 'bytes ' + fmt(a.offset) + ' to ' + fmt(a.offset + a.length - 1))); tip.appendChild(el('em', '', 'Click to see this piece on-chain'));
    tip.style.display = 'flex'; var r = d.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    var x = r.right + 14; if (x + w > window.innerWidth - 8) x = r.left - w - 14; x = Math.max(8, x);
    var bar = document.querySelector('.ac-tools'), top = bar ? bar.getBoundingClientRect().bottom + 8 : 8, y = Math.min(Math.max(top, r.top + r.height / 2 - h / 2), window.innerHeight - h - 8);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  function hideTip() { if (tip) tip.style.display = 'none'; }
  function renderDots() {
    var N = m.accounts.length, ok = {}; view.forEach(function (a) { ok[a.i] = 1; });
    var box = el('div', 'ac-dots'); list.appendChild(box);
    BlobDots.shape(N, function (sh) {
      var cs = getComputedStyle(list), W = list.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), Dw = Math.floor(Math.min(W, Math.max(300, (window.innerHeight - 210) / sh.ar))), size = Math.max(6, Math.round(sh.spacing * Dw * 0.84));
      box.style.width = Dw + 'px'; box.style.height = Math.round(Dw * sh.ar) + 'px';
      sh.pts.forEach(function (q, k) {
        var a = m.accounts[k], d = link('ac-dot' + (ok[a.i] ? '' : ' off') + (search && ok[a.i] ? ' hit' : ''), '', ex(a.address), true);
        d.style.width = d.style.height = size + 'px'; d.style.left = (q.x * Dw - size / 2).toFixed(1) + 'px'; d.style.top = (q.y * Dw - size / 2).toFixed(1) + 'px'; d.style.background = q.c;
        d.setAttribute('aria-label', 'Account #' + (a.i + 1) + ', ' + a.address + ', open on the explorer');
        d.addEventListener('mouseenter', function () { showTip(d, a); }); d.addEventListener('focus', function () { showTip(d, a); });
        d.addEventListener('mouseleave', hideTip); d.addEventListener('blur', hideTip); box.appendChild(d);
      });
      if (!view.length) list.appendChild(el('p', 'cl-empty', 'No account matches that.'));
      else list.appendChild(el('p', 'cl-hint', 'Each dot is one piece of the Qwen3.5-0.8B model, stored in its own Solana account. Together they rebuild the exact file, from the first byte at the top to the last at the bottom. Click a dot to see its piece on the explorer.'));
    });
  }
  function render() {
    hideTip(); list.textContent = ''; list.appendChild(tools());
    if (mode === 'dots') return renderDots();
    var pages = Math.max(1, Math.ceil(view.length / PER)); if (page > pages) page = pages; if (page < 1) page = 1;
    if (!view.length) { list.appendChild(el('p', 'cl-empty', 'No account matches that.')); return; }
    view.slice((page - 1) * PER, page * PER).forEach(function (a) {
      var r = el('div', 'ac-row'); r.appendChild(el('span', 'ac-n', '#' + (a.i + 1)));
      r.appendChild(link('ac-addr', a.address, ex(a.address), true));
      r.appendChild(el('span', 'ac-meta', 'bytes ' + fmt(a.offset) + ' to ' + fmt(a.offset + a.length - 1)));
      list.appendChild(r);
    });
    var nav = el('nav', 'cl-pager'); nav.setAttribute('aria-label', 'Pages');
    var prev = el('button', 'cl-pg', '← Previous'), next = el('button', 'cl-pg', 'Next →'); prev.type = next.type = 'button';
    prev.disabled = page <= 1; next.disabled = page >= pages;
    prev.onclick = function () { go(page - 1); }; next.onclick = function () { go(page + 1); };
    nav.appendChild(prev); nav.appendChild(el('span', 'cl-pgi', 'Page ' + page + ' of ' + pages)); nav.appendChild(next); list.appendChild(nav);
  }
  function go(p) { page = p; history.replaceState(null, '', p > 1 ? '#p' + p : location.pathname + location.search); render(); window.scrollTo({ top: 0 }); }
  var search = '';
  function filter() {
    var s = search.toLowerCase(), n = /^#?(\d+)$/.exec(s);
    view = !s ? m.accounts : m.accounts.filter(function (a) { return n ? (a.i + 1) === parseInt(n[1], 10) : s.length >= 3 && a.address.toLowerCase().indexOf(s) >= 0; });
  }
  fetch(MANIFEST, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (j) {
    m = j; m.accounts.forEach(function (a, i) { a.i = i; }); view = m.accounts;
    stat('File', m.name); stat('Size', fmt(m.bytes) + ' bytes'); stat('Accounts', fmt(m.accounts.length)); stat('Network', 'Solana Edgenet');
    stat('SHA-256 of the whole file', m.sha256, true);
    btns.appendChild(link('h-btn p', 'Open account #1 on the explorer ↗', ex(m.accounts[0].address), true));
    btns.appendChild(link('h-btn s', 'Wallet that paid and signed ↗', ex(WALLET), true));
    btns.appendChild(link('h-btn s', 'Download the manifest', MANIFEST, false));
    var cmd = el('div', 'ac-cmd', 'npm run sol-fetch -- site/manifests/solana-qwen3.5-0.8b.json --out qwen.gguf');
    stats.parentNode.insertBefore(el('p', 'cl-hint', 'To rebuild the file yourself and compare its fingerprint with the one above:'), btns.nextSibling); stats.parentNode.insertBefore(cmd, btns.nextSibling.nextSibling);
    hash(); if (page > 1) mode = 'list'; render();
  }).catch(function () { empty('The account list is not published yet. It appears here as soon as the Solana upload has been verified.'); });
  window.addEventListener('resize', function () { clearTimeout(rz); rz = setTimeout(function () { if (m && mode === 'dots') { var f = document.querySelector('.ac-find'), v = f && f.value; render(); if (v) document.querySelector('.ac-find').value = v; } }, 150); });
  window.addEventListener('hashchange', function () { if (m) { hash(); render(); } });
})();
