/* Home hero, right side: a tab for each chain that holds the whole model. Each tab draws one dot per stored piece, in the blob shape of the old pixel wall, and every dot links to the public explorer.
   A tab only appears once its list (site/manifests/*.json) is published; with none, the pixel wall stays. */
(function () {
  var wall = document.querySelector('.h-wall'); if (!wall) return;
  var SRC = [
    { id: 'hegota', tab: 'Hegotá devnet-0', file: 'manifests/hegota-qwen3.5-0.8b.json', label: '4,194 blobs of Qwen, on Ethereum', tab2: 'Hegotá · 4,194 blobs',
      items: function (m) { var out = []; m.txs.forEach(function (t) { for (var k = 0; k < t.count; k++) out.push({ t: 'Qwen blob ' + fmt(t.first + k + 1) + ' of ' + fmt(m.blobs), s1: 'sent in tx ' + t.hash.slice(0, 8) + '…' + t.hash.slice(-6), s2: '', href: 'https://dora.hegota-devnet-0.ethpandaops.io/search?q=' + t.hash }); }); return out; } },
    { id: 'solana', tab: 'Solana Edgenet', file: 'manifests/solana-qwen3.5-0.8b.json', label: '533 pieces of Qwen, on Solana', tab2: 'Solana · 533 pieces',
      items: function (m) { return m.accounts.map(function (a, i) { return { t: 'Qwen piece ' + (i + 1) + ' of ' + fmt(m.accounts.length), s1: a.address.slice(0, 6) + '…' + a.address.slice(-6), s2: 'bytes ' + fmt(a.offset) + ' to ' + fmt(a.offset + a.length - 1), href: 'https://explorer.solana.com/address/' + a.address + '?cluster=custom&customUrl=' + encodeURIComponent(m.cluster || 'https://edgenet.solana.com') }; }); } }
  ];
  var tip = null, box = null, tabs = null, cur = null, ready = [], timer = 0;
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }
  function fmt(n) { return n.toLocaleString('en-US'); }
  function showTip(d, it) {
    if (!tip) { tip = el('div', 'ac-tip'); tip.setAttribute('aria-hidden', 'true'); document.body.appendChild(tip); }
    tip.textContent = ''; tip.appendChild(el('b', '', it.t)); tip.appendChild(el('span', '', it.s1)); if (it.s2) tip.appendChild(el('span', '', it.s2)); tip.appendChild(el('em', '', 'Click to see it on-chain'));
    tip.style.display = 'flex'; var r = d.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    /* The detail box sits beside the dot, never over the tabs. */
    var x = r.right + 14; if (x + w > window.innerWidth - 8) x = r.left - w - 14; x = Math.max(8, x);
    var top = tabs ? tabs.getBoundingClientRect().bottom + 8 : 8, y = Math.min(Math.max(top, r.top + r.height / 2 - h / 2), window.innerHeight - h - 8);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  function hideTip() { if (tip) tip.style.display = 'none'; }
  function draw() {
    var src = cur, items = src.list, W = wall.clientWidth;
    BlobDots.shape(items.length, function (sh) {
      var Dw = Math.floor(Math.min(W, window.innerWidth >= 900 ? Math.max(320, (window.innerHeight - 380) / sh.ar) : W)), Dh = Math.round(Dw * sh.ar), size = Math.max(3, Math.round(sh.spacing * Dw * 0.84 * 10) / 10);
      box.textContent = ''; box.style.width = Dw + 'px'; box.style.height = Dh + 'px'; box.setAttribute('aria-label', src.label);
      var frag = document.createDocumentFragment();
      sh.pts.forEach(function (q, i) {
        var it = items[i], d = el('a', 'ac-dot'); d.href = it.href; d.target = '_blank'; d.rel = 'noopener noreferrer';
        d.style.width = d.style.height = size + 'px'; d.style.left = (q.x * Dw - size / 2).toFixed(1) + 'px'; d.style.top = (q.y * Dw - size / 2).toFixed(1) + 'px'; d.style.background = q.c;
        d.setAttribute('aria-label', it.t + ', open on the explorer');
        d.addEventListener('mouseenter', function () { showTip(d, it); }); d.addEventListener('focus', function () { showTip(d, it); });
        d.addEventListener('mouseleave', hideTip); d.addEventListener('blur', hideTip); frag.appendChild(d);
      });
      box.appendChild(frag);
    });
  }
  function pick(src) {
    cur = src; hideTip();
    [].forEach.call(tabs.children, function (b) { var on = b.getAttribute('data-id') === src.id; b.className = 'hd-tab' + (on ? ' on' : ''); b.setAttribute('aria-selected', on); });
    var la = wall.querySelector('.h-lbl.a'); if (la) la.style.display = 'none';
    draw();
  }
  var HAND = '<svg viewBox="0 0 60 98" width="46" height="75" aria-hidden="true"><g stroke="#1E1650" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"><rect x="17" y="3" width="14" height="48" rx="7" fill="#FFE98A"/><rect x="29" y="32" width="28" height="24" rx="9" fill="#FFE98A"/><rect x="14" y="40" width="44" height="40" rx="14" fill="#FFE98A"/><path d="M15 50 C7 48 4 56 8 62 L15 70" fill="#FFE98A"/><rect x="15" y="78" width="42" height="18" rx="4" fill="#3B2FC9"/></g><path d="M31 44h24M31 56h22" stroke="#1E1650" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg>';
  var hand = null, handIn = null, auto = 0, paused = false, stopped = false, step = 0, hp = null;
  /* Fingertip target in wall coordinates. */
  function aim(x, y) { hand.style.transform = 'translate(' + Math.round(x - 18) + 'px,' + Math.round(y - 2) + 'px)'; }
  function rel(node, atBottom) { var w = wall.getBoundingClientRect(), r = node.getBoundingClientRect(); return { x: r.left - w.left + r.width / 2, y: (atBottom ? r.bottom : r.top + r.height / 2) - w.top }; }
  function stopAuto() { stopped = true; clearInterval(auto); clearTimeout(hp); hideTip(); if (hand) { hand.style.opacity = '0'; setTimeout(function () { if (hand) hand.style.display = 'none'; }, 400); } }
  /* One click a second: Hegotá tab, Solana tab, then a random dot, and round again. */
  function startAuto() {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || ready.length < 2) return;
    hand = el('div', 'hd-hand'); handIn = el('div', 'hd-hand-in'); handIn.innerHTML = HAND; hand.appendChild(handIn); wall.appendChild(hand);
    var t0 = rel(tabs.querySelector('[data-id="' + cur.id + '"]'), true); aim(t0.x, t0.y);
    wall.addEventListener('mouseenter', function () { paused = true; }); wall.addEventListener('mouseleave', function () { paused = false; });
    box.addEventListener('click', stopAuto);
    function once() {
      if (paused || stopped || document.hidden) return;
      var n = ready.length, k = step++ % (n + 1), target, act;
      if (k < n) { var sr = ready[k], tb = tabs.querySelector('[data-id="' + sr.id + '"]'); target = rel(tb, true); act = function () { pick(sr); }; }
      else { var dots = box.children, d = dots[Math.floor(Math.random() * dots.length)]; if (!d) return; target = rel(d, false); act = function () { d.classList.add('poke'); showTip(d, cur.list[[].indexOf.call(dots, d)]); hp = setTimeout(function () { d.classList.remove('poke'); hideTip(); }, 700); }; }
      hand.classList.add('fly'); aim(target.x, target.y);
      setTimeout(function () { if (stopped) return; handIn.classList.add('tap'); act(); setTimeout(function () { handIn.classList.remove('tap'); hand.classList.remove('fly'); }, 160); }, 500);
    }
    auto = setInterval(once, 1000);
  }
  function setup() {
    if (!ready.length) return;
    ready.sort(function (x, y) { return SRC.indexOf(x) - SRC.indexOf(y); });
    tabs = el('div', 'hd-tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Chain');
    ready.forEach(function (s) { var b = el('button', 'hd-tab', s.tab2); b.title = s.label; b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('data-id', s.id); b.onclick = function () { stopAuto(); pick(s); }; tabs.appendChild(b); });
    box = el('div', 'ac-dots hd'); box.setAttribute('role', 'group');
    wall.insertBefore(box, wall.firstChild); wall.insertBefore(tabs, wall.firstChild); wall.classList.add('dots-on');
    var lb = wall.querySelector('.h-lbl.b'); if (lb) lb.textContent = 'sha256 matches ✓';
    pick(ready[0]); startAuto();
    window.addEventListener('resize', function () { clearTimeout(timer); timer = setTimeout(draw, 150); });
  }
  var left = SRC.length;
  SRC.forEach(function (s) {
    fetch(s.file, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (m) {
      s.list = s.items(m); if (!s.list.length) throw 0; ready.push(s);
    }).catch(function () {}).then(function () { if (--left === 0) setup(); });
  });
})();
