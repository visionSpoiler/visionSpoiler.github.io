// 공통 스크립트: 현재 경로 표시 + 활성 메뉴 강조
(function () {
  var path = location.pathname;
  document.querySelectorAll('[data-current-path]').forEach(function (el) { el.textContent = path; });

  var section = document.body.getAttribute('data-section');
  if (section) {
    document.querySelectorAll('.nav a[data-nav="' + section + '"]').forEach(function (a) { a.classList.add('active'); });
  }
})();
