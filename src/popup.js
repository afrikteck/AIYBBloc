(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false }));
      } catch (_) {
        resolve({ ok: false });
      }
    });
  }

  function fmtDate(ts) {
    if (!ts) return '—';
    try {
      return new Date(ts).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
    } catch (_) {
      return new Date(ts).toLocaleString();
    }
  }

  function todayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function render(state) {
    if (!state || !state.ok) return;
    const s = state.settings || {};
    $('enabled').checked = s.enabled !== false;
    $('mode').value = s.mode || 'hide';
    const th = String(s.threshold || 0.8);
    $('threshold').value = ['0.8', '0.6', '0.95'].includes(th) ? th : '0.8';
    $('useLabels').checked = s.useLabels !== false;
    $('useChannels').checked = s.useChannels !== false;
    $('useKeywords').checked = s.useKeywords !== false;
    $('useLearned').checked = s.useLearned !== false;
    $('showWatchBanner').checked = s.showWatchBanner !== false;

    const meta = state.filtersMeta || {};
    const fs = state.filterStats || {};
    $('fVersion').textContent = fs.version || meta.version || '—';
    $('fFetched').textContent = meta.fetchedAt ? fmtDate(meta.fetchedAt) : '—';
    $('fChannels').textContent = String(fs.channels != null ? fs.channels : '—');
    $('fKeywords').textContent = String(fs.keywords != null ? fs.keywords : '—');
    const st = $('refreshStatus');
    if (meta.error) {
      st.textContent = 'Dernière mise à jour en échec : ' + meta.error;
      st.className = 'status err';
    } else if (meta.source === 'bundled') {
      st.textContent = 'Filtres embarqués (mise à jour en attente)';
      st.className = 'status';
    } else if (meta.fetchedAt) {
      st.textContent = 'Filtres à jour';
      st.className = 'status ok';
    }

    const stats = state.stats || {};
    const byDay = stats.byDay || {};
    $('sToday').textContent = String(byDay[todayKey()] || 0);
    $('sTotal').textContent = String(stats.hidden || 0);
    $('sCache').textContent = String(state.labelsCount || 0);
    $('blockedCounts').textContent =
      'Bloquées par vous : ' + (state.userBlock || []).length + ' · Chaînes autorisées : ' + (state.userAllow || []).length;
  }

  function reload() {
    return send({ type: 'getState' }).then(render);
  }

  function save(patch) {
    return send({ type: 'saveSettings', patch }).then(reload);
  }

  function bind() {
    $('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
    $('mode').addEventListener('change', (e) => save({ mode: e.target.value }));
    $('threshold').addEventListener('change', (e) => save({ threshold: Number(e.target.value) }));
    for (const id of ['useLabels', 'useChannels', 'useKeywords', 'useLearned', 'showWatchBanner']) {
      $(id).addEventListener('change', (e) => save({ [id]: e.target.checked }));
    }
    $('refreshFilters').addEventListener('click', async () => {
      const btn = $('refreshFilters');
      const st = $('refreshStatus');
      btn.disabled = true;
      st.textContent = 'Mise à jour en cours…';
      st.className = 'status';
      const res = await send({ type: 'refreshFilters' });
      btn.disabled = false;
      await reload();
      if (res && res.ok) {
        st.textContent = 'Filtres mis à jour (version ' + ((res.meta && res.meta.version) || '?') + ')';
        st.className = 'status ok';
      } else {
        st.textContent = 'Échec de la mise à jour' + (res && res.error ? ' : ' + res.error : '');
        st.className = 'status err';
      }
    });
    $('clearLabels').addEventListener('click', async () => {
      await send({ type: 'clearLabels' });
      await reload();
    });
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local') reload();
      });
    } catch (_) {
      /* ignore */
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    bind();
    reload();
  });
})();
