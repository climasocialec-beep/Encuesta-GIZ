// Escudo anti-inspección (silencia consola, bloquea menú contextual y atajos DevTools)
try {
  const noop = function () {};
  ['log', 'debug', 'info', 'warn', 'error', 'table', 'trace', 'dir', 'dirxml'].forEach((m) => {
    if (window.console && typeof window.console[m] === 'function') {
      window.console[m] = noop;
    }
  });
} catch {}

document.addEventListener(
  'contextmenu',
  function (e) {
    e.preventDefault();
    e.stopPropagation();
    return false;
  },
  true
);

document.addEventListener(
  'keydown',
  function (e) {
    const code = e.keyCode || e.which;
    if (code === 123) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
    if (e.ctrlKey && e.shiftKey && (code === 73 || code === 74 || code === 67)) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
    if (e.metaKey && e.altKey && (code === 73 || code === 74 || code === 67)) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
    if ((e.ctrlKey && code === 85) || (e.metaKey && e.altKey && code === 85)) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
    if ((e.ctrlKey || e.metaKey) && code === 83) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
  },
  true
);

function detectDevTools() {
  const isMobile =
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
    navigator.maxTouchPoints > 0 ||
    window.innerWidth < 768;
  if (isMobile) return;
  const threshold = 170;
  const widthDiff = window.outerWidth - window.innerWidth > threshold;
  const heightDiff = window.outerHeight - window.innerHeight > threshold;
  if (widthDiff || heightDiff) {
    const shield = document.getElementById('devToolsShield');
    if (shield) shield.hidden = false;
  }
}
window.addEventListener('resize', detectDevTools, { passive: true });
