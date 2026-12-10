// ============================================================
// EVENT LISTENERS
// ============================================================
document.getElementById('supervisor-login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('login-error');
  errEl.hidden = true;
  try {
    const password = document.getElementById('sup-pass').value;
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'supervisor', password },
    });
    state.token = res.token;
    sessionStorage.setItem('cs_oe2_token', res.token);
    document.getElementById('sup-pass').value = '';
    await bootstrap();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.hidden = false;
  }
});

document.getElementById('btn-logout').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  logoutLocal();
});

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

document.getElementById('btn-refresh').addEventListener('click', () => switchView(state.currentView));

const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
if (btnToggleSidebar) {
  btnToggleSidebar.addEventListener('click', () => {
    const shell = document.getElementById('app-shell');
    const nextCollapsed = !shell.classList.contains('sidebar-collapsed');
    applySidebarState(nextCollapsed);
    localStorage.setItem('cs_sidebar_collapsed', nextCollapsed ? '1' : '0');
  });
}

document.querySelectorAll('[data-dash-panel]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.dashPanel;
    document.querySelectorAll('[data-dash-panel]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    ['quotas', 'territory', 'activity'].forEach((p) => {
      const el = document.getElementById(`dash-panel-${p}`);
      if (el) el.hidden = p !== target;
    });
    const qCtrl = document.getElementById('dash-quotas-controls');
    if (qCtrl) qCtrl.hidden = target !== 'quotas';
  });
});

document.querySelectorAll('[data-cati-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.catiTab;
    document.querySelectorAll('[data-cati-tab]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tray-rescheduled').hidden = tab !== 'rescheduled';
    const retEl = document.getElementById('tray-retries');
    if (retEl) retEl.hidden = tab !== 'retries';
    document.getElementById('tray-today').hidden = tab !== 'today';
  });
});

document.getElementById('cati-filter-prov').addEventListener('change', (e) => {
  const sel = document.getElementById('cati-filter-canton');
  const list = CANTONS_BY_PROV[e.target.value] || [];
  sel.innerHTML = '<option value="">Todos los cantones</option>' + list.map((c) => `<option value="${c}">${c}</option>`).join('');
  loadQueueOverview();
});

document.getElementById('cati-filter-canton').addEventListener('change', loadQueueOverview);

document.getElementById('btn-shift-toggle').addEventListener('click', async () => {
  try {
    if (state.activeShift) {
      await api('/api/shifts/end', { method: 'POST' });
      state.activeShift = null;
      state.activeContact = null;
      toast('Jornada cerrada');
    } else {
      const res = await api('/api/shifts/start', { method: 'POST' });
      state.activeShift = res.shift;
      toast('Jornada iniciada');
    }
    renderCati();
    loadQueueOverview();
  } catch (err) {
    toast(err.message, true);
  }
});

document.getElementById('btn-next-contact').addEventListener('click', takeNextContact);


const btnShieldReload = document.getElementById('btn-shield-reload');
if (btnShieldReload) {
  btnShieldReload.addEventListener('click', () => location.reload());
}

document.getElementById('btn-copy-phone').addEventListener('click', () => {
  if (!state.activeContact) return;
  copyTextToClipboard(state.activeContact.celular, 'Teléfono copiado');
});

document.getElementById('btn-wa-invite').addEventListener('click', () => {
  if (!state.activeContact || !state.waInviteText) return;
  copyTextToClipboard(state.waInviteText, 'Mensaje de invitación copiado');
});

document.getElementById('btn-wa-noanswer').addEventListener('click', () => {
  if (!state.activeContact || !state.waNoAnswerText) return;
  copyTextToClipboard(state.waNoAnswerText, 'Mensaje de no contestó copiado');
});

document.getElementById('btn-open-kobo').addEventListener('click', () => {
  if (!state.activeContact) return;
  api(`/api/contacts/${encodeURIComponent(state.activeContact.id)}/kobo-opened`, { method: 'POST' }).catch(() => {});
  state.activeContact.kobo_opened_at = new Date().toISOString();
  const st = document.getElementById('cati-kobo-status');
  st.textContent = `Abierto el ${fmtDate(state.activeContact.kobo_opened_at)}`;
  st.hidden = false;
});

document.querySelectorAll('#outcome-buttons .outcome-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedOutcome = btn.dataset.outcome;
    document.querySelectorAll('#outcome-buttons .outcome-btn').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    document.getElementById('reschedule-box').hidden = state.selectedOutcome !== 'rescheduled';
    document.getElementById('btn-save-call').disabled = false;
  });
});

document.querySelectorAll('[data-resched]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const d = new Date();
    if (btn.dataset.resched === '1h') d.setHours(d.getHours() + 1);
    else if (btn.dataset.resched === 'today16') d.setHours(16, 0, 0, 0);
    else if (btn.dataset.resched === 'tomorrow9') {
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
    }
    const localIso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    document.getElementById('cati-resched-input').value = localIso;
  });
});

document.getElementById('btn-save-call').addEventListener('click', async () => {
  if (!state.activeContact || !state.selectedOutcome) return;
  try {
    const durationSec = state.contactLoadedAt ? Math.floor((Date.now() - state.contactLoadedAt) / 1000) : 0;
    await api('/api/calls', {
      method: 'POST',
      body: {
        contactId: state.activeContact.id,
        outcome: state.selectedOutcome,
        rescheduledFor: document.getElementById('cati-resched-input').value,
        notes: document.getElementById('cati-notes').value,
        cantonConfirmed: state.activeContact.canton || '',
        barrioConfirmed: state.activeContact.barrio || '',
        durationSec,
        koboOpened: Boolean(state.activeContact.kobo_opened_at),
      },
    });
    toast('Gestión guardada');
    state.activeContact = null;
    await takeNextContact();
  } catch (err) {
    toast(err.message, true);
  }
});

document.getElementById('btn-release-contact').addEventListener('click', async () => {
  await api('/api/queue/release', { method: 'POST' }).catch(() => {});
  state.activeContact = null;
  renderCati();
  loadQueueOverview();
  toast('Contacto liberado');
});

['filter-q', 'filter-prov', 'filter-status', 'filter-kobo', 'filter-assigned', 'filter-shared'].forEach((id) => {
  document.getElementById(id).addEventListener('input', loadContacts);
  document.getElementById(id).addEventListener('change', loadContacts);
});

const quotaPicker = document.getElementById('quota-date-picker');
if (quotaPicker) {
  quotaPicker.addEventListener('change', async () => {
    try {
      const q = await api(`/api/quotas?date=${encodeURIComponent(quotaPicker.value)}`);
      renderQuotasTable(q);
    } catch (err) {
      toast(err.message, true);
    }
  });
}

['hist-q', 'hist-outcome'].forEach((id) => {
  document.getElementById(id).addEventListener('input', loadHistory);
  document.getElementById(id).addEventListener('change', loadHistory);
});

document.getElementById('admin-settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/settings', {
      method: 'PATCH',
      body: {
        kobo_url: document.getElementById('set-kobo-url').value,
        max_attempts: document.getElementById('set-max-attempts').value,
        cooldown_hours: document.getElementById('set-cooldown').value,
        campaign_goal: document.getElementById('set-goal').value,
        hourly_quota: document.getElementById('set-hourly-quota').value,
        daily_quota: document.getElementById('set-daily-quota').value,
        inactivity_warn_min: document.getElementById('set-warn-min').value,
        inactivity_alert_min: document.getElementById('set-alert-min').value,
      },
    });
    toast('Parámetros guardados');
  } catch (err) {
    toast(err.message, true);
  }
});

document.getElementById('import-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = document.getElementById('import-file').files[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  try {
    const res = await api('/api/import/xlsx', { method: 'POST', body: fd });
    const s = res.summary;
    const box = document.getElementById('import-result');
    box.hidden = false;
    box.innerHTML = `<strong>Importación completada:</strong> ${s.inserted} nuevos · ${s.mergedExisting} fusionados · ${s.sharedPhoneFlagged} tel. compartido · ${s.skipped} omitidos.`;
    toast('Lote importado');
  } catch (err) {
    toast(err.message, true);
  }
});

document.getElementById('reconcile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = document.getElementById('reconcile-file').files[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  try {
    const res = await api('/api/kobo/reconcile', { method: 'POST', body: fd });
    const r = res.report;
    const box = document.getElementById('reconcile-result');
    box.hidden = false;
    box.innerHTML = `
      <strong>Resumen Kobo vs Call Center:</strong> Kobo válidas: <b>${r.validKoboRows}</b> (rechazadas: ${r.rejectedConsent}) · Call Center efectivas: <b>${r.totalCcEffective}</b> · Diferencia: <b>${r.globalDiff}</b>
      <table class="data-table" style="margin-top:8px;">
        <thead><tr><th>Operador</th><th>Kobo</th><th>Call Center</th><th>Dif.</th></tr></thead>
        <tbody>${r.byOperator.map((o) => `<tr><td>${esc(o.operator)} (#${o.koboCode})</td><td>${o.koboValid}</td><td>${o.callCenterEffective}</td><td>${o.diff}</td></tr>`).join('')}</tbody>
      </table>
    `;
    toast('Conciliación calculada');
  } catch (err) {
    toast(err.message, true);
  }
});

bootstrap();

