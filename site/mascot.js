/* Pixel mascots: <span class="bm" data-kind="happy|shy|naughty|sci|sleepy|shock" data-s="5"></span>.
   Eyes, hands and arms are separate layers moved by CSS variables that follow the pointer. */
(function () {
  var EYE = '#14103A', n = 0;
  var BODY = { happy: 'img/body-happy.png', bnb: 'img/body-bnb.png', heg: 'img/body-heg.png', shy: 'img/body-happy.png', naughty: 'img/body-naughty.png', sci: 'img/body-scientist.png', sleepy: 'img/blob-sleepy.png', shock: 'img/blob-shock.png' };
  function build(node) {
    var kind = node.getAttribute('data-kind') || 'happy', S = +(node.getAttribute('data-s') || 5), id = 'm' + (++n);
    var W = 32 * S, H = 28 * S, html = '', tilt = '';
    function box(x, y, w, h, bg, extra) { return '<div style="position:absolute;left:' + x * S + 'px;top:' + y * S + 'px;width:' + w * S + 'px;height:' + h * S + 'px;background:' + bg + ';' + (extra || '') + '"></div>'; }
    function pup(x, y, w, h, slow, gy, hl) {
      var tr = slow ? '.45s steps(3)' : '.12s steps(2)';
      return '<div class="pu" style="position:absolute;left:' + x * S + 'px;top:' + y * S + 'px;width:' + w * S + 'px;height:' + h * S + 'px;background:' + EYE +
        ';transform:translate(calc(var(--' + id + 'x,0)*' + S + 'px),calc(var(--' + id + 'y,0)*' + (gy === 0 ? 0 : S) + 'px));transition:transform ' + tr + '">' +
        (hl ? '<div style="position:absolute;left:0;top:0;width:' + S + 'px;height:' + S + 'px;background:#fff"></div>' : '') + '</div>';
    }
    function scl(x, y, w, h, inner, delay) {
      return '<div class="bk" style="position:absolute;left:' + x * S + 'px;top:' + y * S + 'px;width:' + w * S + 'px;height:' + h * S + 'px;background:#fff;box-shadow:0 0 0 ' + S + 'px ' + EYE + ';animation-delay:' + delay + 's">' + inner + '</div>';
    }
    if (kind === 'happy' || kind === 'shy' || kind === 'bnb' || kind === 'heg') {
      [9, 19].forEach(function (ex) { html += scl(ex, 10, 4, 5, pup(1, 1, 2, 3, false, 1, true), 0); });
      [2, 27].forEach(function (x) { html += '<div style="position:absolute;left:' + x * S + 'px;top:' + 20 * S + 'px;width:' + 3 * S + 'px;height:' + 3 * S + 'px;background:#5B4DE8;border:' + S + 'px solid ' + EYE + ';box-sizing:border-box;transform:translateY(calc(var(--' + id + 'l,0)*-' + 4 * S + 'px));transition:transform .25s steps(3)"></div>'; });
      tilt = 'transform:rotate(calc(var(--' + id + 'r,0)*1deg));';
    } else if (kind === 'naughty') {
      [9, 18].forEach(function (ex) { html += scl(ex, 12, 4, 2, pup(1, 0, 2, 2, true, 0, false), 1.5) + box(ex, 11, 5, 1, EYE); });
    } else if (kind === 'sci') {
      [10, 19].forEach(function (x) { html += pup(x, 12, 2, 2, false, 1, false); });
      html += '<div style="position:absolute;left:' + 26 * S + 'px;top:' + 16 * S + 'px;width:' + 9 * S + 'px;height:' + 3 * S + 'px;transform-origin:' + Math.floor(1.5 * S) + 'px ' + Math.floor(1.5 * S) + 'px;transform:rotate(calc(var(--' + id + 'a,25)*1deg));transition:transform .3s steps(4)">' +
        '<div style="position:absolute;left:0;top:0;width:' + 7 * S + 'px;height:' + 3 * S + 'px;background:#5B4DE8;border:' + S + 'px solid ' + EYE + ';box-sizing:border-box"></div>' +
        '<div style="position:absolute;left:' + 6 * S + 'px;top:' + (-S) + 'px;width:' + 4 * S + 'px;height:' + 5 * S + 'px;background:#8B80F2;border:' + S + 'px solid ' + EYE + ';box-sizing:border-box"></div></div>';
    }
    node.style.cssText += ';width:' + W + 'px;height:' + H + 'px;' + tilt;
    if (!node.getAttribute('role')) { node.setAttribute('role', 'img'); }
    node.innerHTML = '<img src="' + BODY[kind] + '" width="' + W + '" height="' + H + '" alt="" style="display:block">' + html;
    if (kind !== 'sleepy' && kind !== 'shock') { node.setAttribute('data-blob', kind); node.setAttribute('data-bid', id); }
  }
  function track() {
    var mq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    if (mq && mq.matches) return;
    var root = document.documentElement, raf = 0, lx = 0, ly = 0, on = false;
    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
    function set(k, v) { root.style.setProperty(k, v); }
    function apply() {
      raf = 0;
      document.querySelectorAll('[data-blob]').forEach(function (el) {
        var kind = el.getAttribute('data-blob'), id = el.getAttribute('data-bid'), r = el.getBoundingClientRect();
        if (r.bottom < -400 || r.top > innerHeight + 400) return;
        var dx = on ? lx - (r.left + r.width / 2) : 0, dy = on ? ly - (r.top + r.height / 2) : 0, d = Math.hypot(dx, dy), s = kind === 'shy' ? -1 : 1;
        set('--' + id + 'x', Math.round(clamp(s * dx / 140, -1, 1)));
        set('--' + id + 'y', Math.round(clamp(s * dy / 140, -1, 1)));
        if (kind === 'happy' || kind === 'shy' || kind === 'bnb' || kind === 'heg') {
          set('--' + id + 'r', (s * clamp(dx / 260, -1, 1) * 5).toFixed(1));
          set('--' + id + 'l', !on ? 0 : d < 220 ? 1 : d < 420 ? 0.5 : 0);
        }
        if (kind === 'sci') set('--' + id + 'a', on && dx > 0 ? Math.round(clamp(Math.atan2(dy, dx) * 180 / Math.PI, -75, 75) / 15) * 15 : 25);
      });
    }
    window.addEventListener('pointermove', function (e) { lx = e.clientX; ly = e.clientY; on = true; if (!raf) raf = requestAnimationFrame(apply); }, { passive: true });
    document.documentElement.addEventListener('pointerleave', function () { on = false; if (!raf) raf = requestAnimationFrame(apply); });
  }
  function menu() {
    var nv = document.querySelector('.nv'); if (!nv) return;
    var ls = nv.querySelector('.links'); if (!ls) return;
    ls.id = ls.id || 'site-menu';
    var b = document.createElement('button'); b.type = 'button'; b.className = 'burger';
    b.setAttribute('aria-label', 'Menu'); b.setAttribute('aria-controls', ls.id); b.setAttribute('aria-expanded', 'false'); b.innerHTML = '<i></i>';
    nv.insertBefore(b, ls); nv.classList.add('js');
    function set(o) { nv.classList.toggle('open', o); b.setAttribute('aria-expanded', o ? 'true' : 'false'); }
    b.addEventListener('click', function () { set(!nv.classList.contains('open')); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') set(false); });
    ls.addEventListener('click', function (e) { if (e.target.closest('a')) set(false); });
  }
  function init() { menu(); document.querySelectorAll('.bm[data-kind]').forEach(build); track(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
