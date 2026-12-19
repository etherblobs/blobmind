// Changelog page: reads changelog.json (built from the git history on every publish) and filters it.
(function () {
  var NAMES = { site: 'Website', contract: 'Contract', tools: 'Tools & tests' }
  var list = document.getElementById('list'), hint = document.getElementById('hint')
  var buttons = [].slice.call(document.querySelectorAll('.cl-f'))
  var PER = 10, data = null, on = {}, page = 1

  function fromHash() {
    var h = location.hash.replace('#', '').split(',')
    h.forEach(function (k) {
      if (NAMES[k]) on[k] = true
      else if (/^p\d+$/.test(k)) page = Math.max(1, parseInt(k.slice(1), 10))
    })
  }
  function saveHash() {
    var k = Object.keys(on).filter(function (x) { return on[x] })
    if (page > 1) k.push('p' + page)
    history.replaceState(null, '', k.length ? '#' + k.join(',') : location.pathname + location.search)
  }
  function day(iso) { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }

  function render() {
    var picked = Object.keys(on).filter(function (k) { return on[k] })
    buttons.forEach(function (b) { b.setAttribute('aria-pressed', on[b.dataset.k] ? 'true' : 'false') })
    hint.textContent = picked.length ? 'Showing: ' + picked.map(function (k) { return NAMES[k] }).join(' + ') + '. Tap a group again to remove it.' : 'Showing everything. Pick one or more groups to narrow it down.'
    var shown = data.entries.filter(function (e) { return !picked.length || e.c.some(function (k) { return on[k] }) })
    list.textContent = ''
    if (!shown.length) { list.appendChild(el('p', 'cl-empty', 'Nothing in that group yet.')); return }
    var pages = Math.ceil(shown.length / PER)
    if (page > pages) page = pages
    var from = (page - 1) * PER, part = shown.slice(from, from + PER)
    var groups = {}, order = []
    part.forEach(function (e) { var d = day(e.date); if (!groups[d]) { groups[d] = []; order.push(d) } groups[d].push(e) })
    order.forEach(function (d) {
      var box = el('section', 'cl-day'), h = el('h2', null, d)
      h.appendChild(el('small', null, groups[d].length + (groups[d].length === 1 ? ' change' : ' changes')))
      box.appendChild(h)
      groups[d].forEach(function (e) {
        var row = el('div', 'cl-item'), tags = el('span', 'cl-tags')
        e.c.forEach(function (k) { tags.appendChild(el('span', 'cl-tag ' + k, NAMES[k])) })
        row.appendChild(tags)
        row.appendChild(el('p', null, e.t))
        var a = el('a', null, 'details'); a.href = 'https://github.com/' + data.repo + '/commit/' + e.h; a.target = '_blank'; a.rel = 'noopener noreferrer'
        row.appendChild(a)
        box.appendChild(row)
      })
      list.appendChild(box)
    })
    if (pages > 1) list.appendChild(pager(pages, from, part.length, shown.length))
  }

  function go(p) { page = p; saveHash(); render(); window.scrollTo({ top: 0, behavior: 'smooth' }) }
  function pager(pages, from, n, total) {
    var nav = el('nav', 'cl-pager'), prev = el('button', 'cl-pg', '\u2190 Newer'), next = el('button', 'cl-pg', 'Older \u2192')
    nav.setAttribute('aria-label', 'Pages')
    prev.type = next.type = 'button'
    prev.disabled = page <= 1; next.disabled = page >= pages
    prev.addEventListener('click', function () { go(page - 1) })
    next.addEventListener('click', function () { go(page + 1) })
    nav.appendChild(prev)
    nav.appendChild(el('span', 'cl-pgi', 'Page ' + page + ' of ' + pages + ' \u00b7 ' + (from + 1) + '\u2013' + (from + n) + ' of ' + total))
    nav.appendChild(next)
    return nav
  }

  buttons.forEach(function (b) {
    b.addEventListener('click', function () { on[b.dataset.k] = !on[b.dataset.k]; page = 1; saveHash(); render() })
  })

  fetch('changelog.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json() }).then(function (j) {
    data = j
    Object.keys(NAMES).forEach(function (k) { document.getElementById('n-' + k).textContent = j.entries.filter(function (e) { return e.c.indexOf(k) >= 0 }).length })
    fromHash(); render()
  }).catch(function () {
    list.textContent = ''
    var p = el('p', 'cl-empty', 'The list could not be loaded. You can read the full history on '), a = el('a', null, 'GitHub')
    a.href = 'https://github.com/etherblobs/blobmind/commits/main'; p.appendChild(a); p.appendChild(document.createTextNode('.'))
    list.appendChild(p)
  })
})()
