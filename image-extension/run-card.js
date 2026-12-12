(() => {
  if (globalThis.kaldrishtiRunCardInstalled) return;
  globalThis.kaldrishtiRunCardInstalled = true;
  let removeCurrent;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message.type !== 'show-run-card') return;
    removeCurrent?.(false);
    removeCurrent = mount(message);
    reply(true);
  });

  function mount({ id, mode, preview, icon }) {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial!important;position:fixed!important;top:16px!important;right:16px!important;z-index:2147483647!important;width:min(314px,calc(100vw - 32px))!important';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        *{box-sizing:border-box}
        section{font:13px/1.4 'Segoe UI',system-ui,sans-serif;color:#0f2942;background:#fbfdff;border:1px solid #ccdbe9;border-radius:13px;box-shadow:0 10px 30px #10294326;overflow:hidden;animation:appear .2s ease-out}
        header{display:flex;align-items:center;gap:7px;padding:8px 11px 7px;border-bottom:1px solid #dee8f1}
        header canvas{width:19px;height:19px}
        header strong{flex:1;font-size:12px;font-weight:700}
        button{font:inherit;cursor:pointer;color:#164a9c;border:0;border-radius:5px;background:transparent;padding:2px 4px}
        button:hover{background:#e8f0fc}button:focus-visible{outline:2px solid #2563eb}
        .close{font-size:19px;line-height:1;color:#526a78}
        .content{display:flex;gap:10px;padding:10px 11px 8px}
        .thumb{width:44px;height:44px;border-radius:6px;background:#121c30;object-fit:contain;flex:none}
        .body{min-width:0;flex:1}.title{font-weight:700;overflow-wrap:anywhere}.stage{font-size:11px;line-height:1.35;color:#526a78;margin-top:2px;overflow-wrap:anywhere}
        .track{height:5px;background:#e0e9f5;border-radius:8px;margin:0 11px 10px;overflow:hidden}
        .fill{height:100%;width:0;background:#245be4;border-radius:8px;transition:width .22s ease}
        .track[data-busy=true] .fill{width:34%!important;animation:sweep 1.2s ease-in-out infinite alternate}
        section[data-tone=ai] .title{color:#a62324}section[data-tone=ai] .fill{background:#b73432}
        section[data-tone=review] .title{color:#805516}section[data-tone=review] .fill{background:#a96d16}
        footer{display:flex;justify-content:flex-end;padding:0 8px 7px}footer button{font-weight:650;font-size:12px}
        [hidden]{display:none}
        @keyframes appear{from{opacity:0;transform:translateY(-6px)}}
        @keyframes sweep{to{transform:translateX(195%)}}
        @media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
      </style>
      <section aria-label="KalDrishti analysis progress">
        <header><canvas width="38" height="38" aria-hidden="true"></canvas><strong></strong><button type="button" class="close" aria-label="Dismiss analysis preview">×</button></header>
        <div class="content"><canvas class="thumb" width="88" height="88" aria-hidden="true" hidden></canvas><div class="body" role="status"><div class="title">Analysis running</div><div class="stage">Waiting for desktop</div></div></div>
        <div class="track" role="progressbar" aria-label="Analysis progress" data-busy="true"><div class="fill"></div></div>
        <footer hidden><button type="button" class="open">Open in KalDrishti</button></footer>
      </section>`;
    const get = selector => root.querySelector(selector);
    async function paint(selector, data) {
      const bitmap = await createImageBitmap(await (await fetch(data)).blob());
      const canvas = get(selector);
      const scale = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
      const width = bitmap.width * scale;
      const height = bitmap.height * scale;
      canvas.getContext('2d').drawImage(bitmap, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      bitmap.close();
      canvas.hidden = false;
    }
    void paint('header canvas', icon).catch(() => {});
    if (preview) void paint('.thumb', preview).catch(() => {});
    get('header strong').textContent = mode === 'quick' ? 'Quick Analysis' : 'Forensic Analysis';
    let timer;
    let removed = false;
    function remove(clear = true) {
      if (clear) void chrome.runtime.sendMessage({ type: 'run-card-dismiss', id }).catch(() => {});
      removed = true;
      clearTimeout(timer);
      host.remove();
    }
    get('.close').onclick = remove;
    get('.open').onclick = async event => {
      if (!event.isTrusted) return;
      const response = await chrome.runtime.sendMessage({ type: 'run-card-open', id }).catch(() => null);
      if (response?.ok) remove();
      else get('.stage').textContent = 'Desktop could not open the analysis. Find it in extension History.';
    };
    (document.fullscreenElement || document.documentElement).append(host);

    async function refresh() {
      const result = await chrome.runtime.sendMessage({ type: 'run-card-status', id }).catch(() => null);
      if (removed) return;
      if (result?.expired) { remove(); return; }
      const active = ['pending', 'queued', 'running'].includes(result?.state);
      const assessment = result?.assessments?.[0];
      const done = result?.done;
      const total = result?.total;
      const fraction = total ? Math.max(0, Math.min(100, Math.round(100 * done / total))) : 0;
      get('section').dataset.tone = result?.tone || 'review';
      get('.title').textContent = active ? 'Analysis running' : result?.error ? 'Analysis unavailable' : assessment?.title || 'Analysis complete';
      const counts = total ? done + ' / ' + total + ' checks' : '';
      get('.stage').textContent = active ? [result.stage || 'Waiting for desktop', counts].filter(Boolean).join(' · ') :
        result?.error || (result?.state === 'partial' ? 'Limited coverage · ' + counts : counts);
      get('.stage').hidden = !get('.stage').textContent;
      get('.track').dataset.busy = String(active && !fraction);
      get('.track').hidden = !active;
      if (total) get('.track').setAttribute('aria-valuenow', String(fraction));
      else get('.track').removeAttribute('aria-valuenow');
      get('.fill').style.width = fraction + '%';
      get('footer').hidden = !result?.caseId;
      timer = setTimeout(active ? refresh : remove, active ? 2250 : 12000);
    }
    void refresh();
    return remove;
  }
})();
