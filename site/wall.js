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
    var ctx = cv.getContext('2d'), w = 0, h = 0, u = 1, dpr = 1, ripples = [], raf = 0, lastAdd = 0, lx = -1, ly = -1;
    function size() {
      var r = cv.getBoundingClientRect(); dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = r.width; h = w * H / W; cv.style.height = h + 'px'; cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); u = w / GX; draw(performance.now());
    }
    function draw(now) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
      ripples = ripples.filter(function (r) { return now - r.t < 2600; });
      var side = u * 0.82, off = (u - side) / 2;
      for (var k = 0; k < cells.length; k++) {
        var c = cells[k], cx = c.x + .5, cy = c.y + .5, ox = 0, oy = 0, sc = 1;
        for (var j = 0; j < ripples.length; j++) {
          var r = ripples[j], age = (now - r.t) / 1000, dx = cx - r.x, dy = cy - r.y, dist = Math.sqrt(dx * dx + dy * dy) || .001;
          var front = age * 16, env = Math.exp(-age * 1.5) * Math.exp(-Math.pow((dist - front) / 7, 2)) * r.a;
          var wv = Math.sin((dist - front) * .9) * env;
          ox += dx / dist * wv * .9; oy += dy / dist * wv * .9; sc += wv * .55;
        }
        var s = side * Math.max(.35, sc);
        ctx.fillStyle = c.c; ctx.fillRect((cx + ox) * u - s / 2, (cy + oy) * u - s / 2, s, s);
      }
      if (ripples.length) raf = requestAnimationFrame(draw); else raf = 0;
    }
    function add(e, a) {
      var r = cv.getBoundingClientRect(), x = (e.clientX - r.left) / u, y = (e.clientY - r.top) / u;
      ripples.push({ x: x, y: y, t: performance.now(), a: a }); if (ripples.length > 8) ripples.shift();
      if (!raf) raf = requestAnimationFrame(draw);
    }
    if (!reduce) {
      cv.addEventListener('pointermove', function (e) {
        var now = performance.now(), moved = Math.hypot(e.clientX - lx, e.clientY - ly);
        if (now - lastAdd > 140 && moved > 14) { lastAdd = now; lx = e.clientX; ly = e.clientY; add(e, 1); }
      });
      cv.addEventListener('pointerdown', function (e) { add(e, 2.2); });
    }
    window.addEventListener('resize', size); size();
  }
  if (img.complete && img.naturalWidth) start(); else img.addEventListener('load', start);
})();
