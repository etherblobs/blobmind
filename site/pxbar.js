/* Pixel progress bars: a tiny blob drags the filled bar along like a rope.
   Works on any <div class="bar"><i></i></div>: it watches the inner <i> width and moves the blob with it. */
(function () {
  function init() {
    document.querySelectorAll('.bar').forEach(function (bar) {
      var fill = bar.querySelector('i'); if (!fill) return;
      bar.classList.add('px');
      var w = document.createElement('span'); w.className = 'pxw';
      w.innerHTML = '<span class="bm" data-kind="happy" data-s="2" aria-hidden="true"></span>';
      bar.appendChild(w);
      function sync() {
        var p = parseFloat(fill.style.width) || 0;
        w.style.left = p >= 100 ? "calc(100% - 52px)" : "calc(" + Math.min(p, 100) + "% - 14px)";
        w.classList.toggle('walk', p > 0 && p < 100); w.classList.toggle('fin', p >= 100);
        w.style.visibility = p > 0 ? 'visible' : 'hidden';
      }
      new MutationObserver(sync).observe(fill, { attributes: true, attributeFilter: ['style'] });
      sync();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
