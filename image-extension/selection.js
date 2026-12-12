
(() => {
  function candidates(x, y) {
    const point = Number.isFinite(x) && Number.isFinite(y);
    const matches = [];
    function scan(root) {
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) scan(element.shadowRoot);
        if (!(element instanceof HTMLImageElement)) continue;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        if (rect.width < 64 || rect.height < 64 || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
        if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight) continue;
        if (point && (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom)) continue;
        const url = element.currentSrc || element.src;
        if (!url) continue;
        matches.push({ url, area: rect.width * rect.height });
      }
    }
    scan(document);
    matches.sort((a, b) => point ? a.area - b.area : b.area - a.area);
    return matches[0]?.url || null;
  }
  document.addEventListener('contextmenu', event => {
    if (!event.isTrusted) return;
    const url = candidates(event.clientX, event.clientY);
    chrome.runtime.sendMessage({ type: 'context-image', url }).catch(() => {});
  }, true);
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.type === 'largest-image') reply({ url: candidates() });
  });
})();
