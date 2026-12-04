(function () {
  var sp = new URLSearchParams(location.search);
  if (sp.get('overlay') === '1') {
    document.documentElement.classList.add('overlay-mode');
    var rawScale = parseFloat(sp.get('scale') || '');
    var sz = sp.get('size') || 'medium';
    var fallback = sz === 'small' ? 0.78 : (sz === 'large' ? 1.26 : 1);
    var sc = isFinite(rawScale) ? Math.min(1.65, Math.max(0.6, rawScale)) : fallback;
    document.documentElement.style.setProperty('--pet-scale', String(sc));
    document.documentElement.dataset.overlaySize = sz;
    if (sp.get('mini') === '1') {
      document.documentElement.classList.add('mini-mode');
    }
  }
})();
