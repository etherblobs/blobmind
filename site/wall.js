/* Hero pixel wall: 4,194 squares (one per blob). Moving the pointer over it sends soft ripples through the grid. */
(function () {
  var img = document.querySelector('img[data-wall]'); if (!img) return;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function start() {
    var W = img.naturalWidth, H = img.naturalHeight, P = 4, GX = W / P, GY = H / P;
    var src = document.createElement('canvas'); src.width = W; src.height = H;
    var sx = src.getContext('2d'); sx.drawImage(img, 0, 0);
    var d = sx.getImageData(0, 0, W, H).data, cells = [];
    for (var gy = 0; gy < GY; gy++) for (var gx = 0; gx < GX; gx++) {
      var i = ((gy * P + 1) * W + gx * P + 1) * 4;
      if (d[i + 3] > 40) cells.push({ x: gx, y: gy, c: 'rgb(' + d[i] + ',' + d[i + 1] + ',' + d[i + 2] + ')' });
    }
    var cv = document.createElement('canvas'); cv.className = img.className; cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', img.alt); cv.style.cssText = img.style.cssText + ';touch-action:pan-y;cursor:crosshair';
    img.parentNode.replaceChild(cv, img);
    var ctx = cv.getContext('2d'), w = 0, h = 0, u = 1, dpr = 1, raf = 0, last = 0, lx = -1, ly = -1, hot = 0;
    var grid = {}, heat = new Float32Array(cells.length);
    cells.forEach(function (c, i) { grid[c.x + ',' + c.y] = i; });
    function size() {
      var r = cv.getBoundingClientRect(); dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = r.width; h = w * H / W; cv.style.height = h + 'px'; cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); u = w / GX; draw(performance.now());
    }
    /* Squares near the pointer hop up in three hard steps and drop back, like pixels being poked. */
    function draw(now) {
      var dt = last ? Math.min(.05, (now - last) / 1000) : .016; last = now;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
      var side = u * 0.82, off = (u - side) / 2, any = false;
      for (var k = 0; k < cells.length; k++) {
        var c = cells[k], hk = heat[k];
        if (hk > 0) { hk -= dt / .55; heat[k] = hk < 0 ? 0 : hk; any = true; }
        var lift = Math.ceil(Math.max(0, hk) * 3) / 3 * u * .9;
        ctx.fillStyle = c.c; ctx.fillRect(c.x * u + off, c.y * u + off - lift, side, side);
      }
      if (any) raf = requestAnimationFrame(draw); else { raf = 0; last = 0; }
    }
    function poke(e, R) {
      var r = cv.getBoundingClientRect(), px = (e.clientX - r.left) / u, py = (e.clientY - r.top) / u;
      var x0 = Math.floor(px - R), x1 = Math.ceil(px + R), y0 = Math.floor(py - R), y1 = Math.ceil(py + R);
      for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++) {
        var i = grid[x + ',' + y]; if (i === undefined) continue;
        var d = Math.hypot(x + .5 - px, y + .5 - py); if (d <= R) heat[i] = Math.max(heat[i], 1 - d / (R * 1.6));
      }
      if (!raf) raf = requestAnimationFrame(draw);
    }
    if (!reduce) {
      cv.addEventListener('pointermove', function (e) { poke(e, 4); });
      cv.addEventListener('pointerdown', function (e) { poke(e, 10); });
    }
    window.addEventListener('resize', size); size();
  }
  if (img.complete && img.naturalWidth) start(); else img.addEventListener('load', start);
})();
