/* Jelly wobble: the blob picture sways like jelly when the page is scrolled, and settles back by itself.
   A damped spring is pushed by the scroll speed (up or down), so a quick flick shakes it more than a slow one.
   Skipped for people who asked for less motion. */
(function () {
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var els = [].slice.call(document.querySelectorAll('[data-jelly]'));
  if (!els.length || reduce) return;
  var x = 0, v = 0, y = 0, w = 0, lastY = window.scrollY, raf = 0, visible = false;
  els.forEach(function (e) { e.style.willChange = 'transform'; e.style.transformOrigin = '50% 60%'; });
  var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (en) {
    visible = en.some(function (i) { return i.isIntersecting; });
  }, { rootMargin: '120px' }) : null;
  if (io) els.forEach(function (e) { io.observe(e); }); else visible = true;
  function apply() {
    var t = 'skewY(' + (x * 0.5).toFixed(3) + 'deg) rotate(' + (x * 0.3).toFixed(3) + 'deg) scale(' + (1 + y * 0.012).toFixed(4) + ',' + (1 - y * 0.012).toFixed(4) + ')';
    els.forEach(function (e) { e.style.transform = t; });
  }
  function tick() {
    /* two springs with different stiffness, so the shake is not a plain back-and-forth */
    v += -0.07 * x; v *= 0.9; x += v;
    w += -0.11 * y; w *= 0.88; y += w;
    apply();
    if (Math.abs(x) < 0.01 && Math.abs(v) < 0.01 && Math.abs(y) < 0.01 && Math.abs(w) < 0.01) {
      x = v = y = w = 0; els.forEach(function (e) { e.style.transform = ''; }); raf = 0; return;
    }
    raf = requestAnimationFrame(tick);
  }
  function onScroll() {
    var d = window.scrollY - lastY; lastY = window.scrollY;
    if (!visible || !d) return;
    d = Math.max(-50, Math.min(50, d));
    v += d * 0.05; w += Math.abs(d) * 0.03;
    if (!raf) raf = requestAnimationFrame(tick);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
})();
