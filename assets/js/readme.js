// README.md를 불러와 HTML로 변환해 보여주는 스크립트 (marked.js 사용)
(function () {
  var target = document.getElementById('readme');
  if (!target) return;
  var src = target.getAttribute('data-src') || '../README.md';

  // GitHub 방식 앵커 ID: 소문자 → 문자·숫자·공백·-·_ 외 제거 → 공백을 -로, 중복이면 -1, -2 ...
  function makeSlugger() {
    var seen = {};
    return function (text) {
      var base = text.trim().toLowerCase()
        .replace(/[️‍]/g, '')
        .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
        .replace(/ /g, '-');
      var slug = base;
      if (Object.prototype.hasOwnProperty.call(seen, base)) {
        seen[base] += 1;
        slug = base + '-' + seen[base];
      } else {
        seen[base] = 0;
      }
      return slug;
    };
  }

  fetch(src, { cache: 'no-cache' })
    .then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.text();
    })
    .then(function (md) {
      target.innerHTML = marked.parse(md, { gfm: true });

      var slug = makeSlugger();
      target.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(function (h) {
        h.id = slug(h.textContent);
      });

      // 외부 링크는 새 탭으로
      target.querySelectorAll('a[href^="http"]').forEach(function (a) {
        a.target = '_blank';
        a.rel = 'noopener';
      });

      // 표가 넓으면 가로 스크롤
      target.querySelectorAll('table').forEach(function (t) {
        var box = document.createElement('div');
        box.className = 'table-scroll';
        t.parentNode.insertBefore(box, t);
        box.appendChild(t);
      });

      // 주소에 #앵커가 있으면 렌더링 후 해당 위치로 이동
      if (location.hash) {
        var el = document.getElementById(decodeURIComponent(location.hash.slice(1)));
        if (el) el.scrollIntoView();
      }
    })
    .catch(function (err) {
      target.innerHTML = '<p class="bad">README.md를 불러오지 못했어요. (' + err.message + ')</p>' +
        '<p><a href="' + src + '">원문 보기</a></p>';
    });
})();
