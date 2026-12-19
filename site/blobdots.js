/* Lays N dots inside the silhouette of img/wall.png (the same blob as the pixel wall), keeping its colours. Shared by the home hero and the Solana accounts page. */
(function () {
  var cache = {}, waiting = [], img = null;
  function build(img, N) {
    var W = img.naturalWidth, H = img.naturalHeight, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var cx = cv.getContext('2d'); cx.drawImage(img, 0, 0); var d = cx.getImageData(0, 0, W, H).data;
    function at(x, y) { x = Math.floor(x / 4) * 4 + 1; y = Math.floor(y / 4) * 4 + 1; if (x < 0 || y < 0 || x >= W || y >= H) return null; var i = (y * W + x) * 4; return d[i + 3] > 8 ? 'rgb(' + d[i] + ',' + d[i + 1] + ',' + d[i + 2] + ')' : null; }
    function lattice(s) {
      var out = [], dy = s * 0.866, row = 0;
      for (var y = dy / 2; y < H; y += dy, row++) for (var x = (row % 2 ? s : s / 2); x < W; x += s) { var c = at(x, y); if (c) out.push({ x: x / W, y: y / W, c: c }); }
      return out;
    }
    var s = 20, pts = lattice(s); while (pts.length < N && s > 1) { s -= 0.05; pts = lattice(s); }
    var extra = pts.length - N;
    if (extra > 0) { var step = pts.length / extra, drop = {}; for (var k = 0; k < extra; k++) drop[Math.floor(k * step + step / 2)] = 1; pts = pts.filter(function (p, i) { return !drop[i]; }); }
    pts.sort(function (a, b) { return a.y - b.y || a.x - b.x; });
    return { pts: pts, spacing: s / W, ar: H / W };
  }
  window.BlobDots = { shape: function (N, cb) {
    if (cache[N]) return cb(cache[N]);
    function done() { cache[N] = build(img, N); cb(cache[N]); }
    if (img && img.complete && img.naturalWidth) return done();
    if (img) { img.addEventListener('load', done); return; }
    img = new Image(); img.addEventListener('load', done); img.src = 'img/wall.png';
  } };
})();
