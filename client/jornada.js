function syncRetryButton() {
  const btnRetry = document.getElementById('btn-next-retry');
  const countEl = document.getElementById('btn-retry-count');
  if (countEl) countEl.textContent = state.retryCount || 0;
  if (btnRetry) btnRetry.hidden = !(state.activeShift && (state.retryCount || 0) > 0);
}

function setCatiTrayTab(tab) {
  document.querySelectorAll('[data-cati-tab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.catiTab === tab);
  });
  document.getElementById('tray-rescheduled').hidden = tab !== 'rescheduled';
  const retEl = document.getElementById('tray-retries');
  if (retEl) retEl.hidden = tab !== 'retries';
  document.getElementById('tray-today').hidden = tab !== 'today';
}

// ============================================================
// CATI STATION + 3 BANDEJAS OPERATIVAS
// ============================================================
async function loadQueueOverview() {
  try {
    const p = new URLSearchParams();
    const prov = document.getElementById('cati-filter-prov').value;
    const canton = document.getElementById('cati-filter-canton').value;
    if (prov) p.set('provincia', prov);
    if (canton) p.set('canton', canton);

    const data = await api(`/api/queue/overview?${p.toString()}`);
    if (Array.isArray(data.assignedProvinces)) {
      const provSel = document.getElementById('cati-filter-prov');
      const curProv = provSel.value;
      provSel.innerHTML = '<option value="">Todas mis provincias</option>' +
        data.assignedProvinces.map((pv) => `<option value="${esc(pv)}">${esc(pv)}</option>`).join('');
      if (data.assignedProvinces.includes(curProv)) provSel.value = curProv;
    }

    const leftValEl = document.getElementById('cati-stat-left-val');
    if (leftValEl) leftValEl.textContent = data.assignedRemaining;

    const retries = Array.isArray(data.retries) ? data.retries : [];
    const maxAtt = data.maxAttempts || 3;
    state.retryCount = retries.length;
    syncRetryButton();

    if (!state.catiTabTouched && data.rescheduled.length === 0 && retries.length > 0) {
      setCatiTrayTab('retries');
    }

    document.getElementById('tray-resched-count').textContent = data.rescheduled.length;
    const retCountEl = document.getElementById('tray-retries-count');
    if (retCountEl) retCountEl.textContent = retries.length;
    document.getElementById('tray-upcoming-count').textContent = data.upcoming.length;
    document.getElementById('tray-today-count').textContent = data.todayLogs.length;

    const rEl = document.getElementById('tray-rescheduled');
    rEl.innerHTML = data.rescheduled.length === 0
      ? '<div class="tray-empty">Sin reprogramados pendientes.</div>'
      : data.rescheduled
          .map(
            (r) => `
            <div class="tray-item">
              <div>
                <strong>${esc(r.id)} · ${esc(r.participante)}</strong>
                <div class="muted">${esc(r.canton || r.provincia)} · ${fmtDate(r.rescheduled_for)}</div>
              </div>
              <button class="btn btn-outline btn-xs" data-tray-take="${esc(r.id)}">Tomar</button>
            </div>`
          )
          .join('');

    const uEl = document.getElementById('tray-upcoming');
    uEl.innerHTML = data.upcoming.length === 0
      ? '<div class="tray-empty">No quedan contactos disponibles en este filtro.</div>'
      : data.upcoming
          .map(
            (u) => `
            <div class="tray-item">
              <div>
                <strong>${esc(u.id)} · ${esc(u.participante)}</strong>
                <div class="muted">${esc(u.provincia)} · ${esc(u.canton || 'Sin cantón')}</div>
              </div>
              <button class="btn btn-outline btn-xs" data-tray-take="${esc(u.id)}">Tomar</button>
            </div>`
          )
          .join('');

    const retEl = document.getElementById('tray-retries');
    if (retEl) {
      retEl.innerHTML = retries.length === 0
        ? '<div class="tray-empty">Sin contactos pendientes de reintento.</div>'
        : retries
            .map(
              (r) => `
              <div class="tray-item">
                <div>
                  <strong>${esc(r.id)} · ${esc(r.participante)}</strong>
                  <div class="muted">${esc(r.canton || r.provincia)} · Intento ${r.attempts}/${maxAtt} · ${fmtDate(r.last_attempt_at)}</div>
                </div>
                <button class="btn btn-outline btn-xs" data-tray-take="${esc(r.id)}" data-tray-mode="retries">Reintentar</button>
              </div>`
            )
            .join('');
    }

    const tEl = document.getElementById('tray-today');
    tEl.innerHTML = data.todayLogs.length === 0
      ? '<div class="tray-empty">Aún no registras llamadas hoy.</div>'
      : data.todayLogs
          .map((l) => {
            const st = l.current_status || l.outcome;
            const isOpen = !['effective', 'refused', 'wrong', 'discarded'].includes(st);
            return `
            <div class="tray-item">
              <div>
                <strong>${esc(l.contact_id)} · ${esc(l.participante)}</strong>
                <div class="muted">${fmtDate(l.created_at)}</div>
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="status-label st-${esc(st)}">${esc(OUTCOME_LABELS[st] || st)}</span>
                ${isOpen ? `<button class="btn btn-outline btn-xs" data-tray-take="${esc(l.contact_id)}">Reintentar</button>` : ''}
              </div>
            </div>`;
          })
          .join('');

    document.querySelectorAll('button[data-tray-take]').forEach((b) => {
      b.addEventListener('click', () => takeSpecificContact(b.dataset.trayTake, b.dataset.trayMode || 'normal'));
    });
  } catch {}
}

function renderCati() {
  const dot = document.getElementById('shift-dot');
  const lbl = document.getElementById('shift-label');
  const sub = document.getElementById('shift-sub');
  const btnShift = document.getElementById('btn-shift-toggle');
  const btnNext = document.getElementById('btn-next-contact');

  if (state.activeShift) {
    dot.classList.add('active');
    lbl.textContent = `Jornada activa desde ${fmtDate(state.activeShift.started_at)}`;
    sub.textContent = `Operador: ${state.user.full_name} · Código Kobo #${state.user.kobo_code}`;
    btnShift.textContent = 'Cerrar jornada';
    btnShift.className = 'btn btn-danger btn-sm';
    btnNext.hidden = false;
  } else {
    dot.classList.remove('active');
    lbl.textContent = 'Jornada no iniciada';
    sub.textContent = 'Inicia tu jornada para comenzar';
    btnShift.textContent = 'Iniciar jornada';
    btnShift.className = 'btn btn-amber btn-sm';
    btnNext.hidden = true;
  }
  syncRetryButton();

  const emptyEl = document.getElementById('cati-empty');
  const workEl = document.getElementById('cati-workspace');

  if (!state.activeContact) {
    emptyEl.hidden = Boolean(state.activeShift);
    workEl.hidden = true;
    clearInterval(state.timerInterval);
    return;
  }

  emptyEl.hidden = true;
  workEl.hidden = false;
  const c = state.activeContact;

  document.getElementById('cati-badges').innerHTML = `
    <span class="mono">${esc(c.id)}</span>
    <span>·</span>
    <span>${esc(c.fase || 'OE2')}</span>
    <span>·</span>
    <span>Intentos: ${c.attempts}</span>
  `;
  document.getElementById('cati-name').textContent = c.participante;
  document.getElementById('cati-terr').textContent = `${c.provincia || '—'} › ${c.canton || '(Sin cantón)'} › ${c.barrio || '(Barrio por confirmar)'}`;

  const alerts = [];
  if (c.tel_compartido) {
    alerts.push(
      `<div class="alert-banner alert-warn"><strong>Teléfono compartido:</strong> este número también pertenece a <strong>${esc(c.tel_compartido_con || 'otro participante')}</strong>. Confirma que estás hablando con <strong>${esc(c.participante)}</strong> antes de iniciar.</div>`
    );
  }
  if (c.estado_kobo !== 'Válido en Kobo') {
    alerts.push(
      `<div class="alert-banner alert-danger"><strong>Alerta Kobo (${esc(c.estado_kobo)}):</strong> confirma en llamada su cantón de residencia actual antes de abrir el formulario.</div>`
    );
  }
  document.getElementById('cati-alerts').innerHTML = alerts.join('');

  document.getElementById('cati-phone').textContent = fmtPhone(c.celular);
  document.getElementById('btn-tel-link').href = `tel:${c.celular}`;
  document.getElementById('cati-phone-alt').textContent = c.celular_alt ? `Alt: ${fmtPhone(c.celular_alt)}` : '';

  state.waInviteText = `Hola ${c.participante}, le saluda ${state.user.full_name} del equipo de Clima Social (Programa ProCohesión - GIZ). En unos minutos le estaremos llamando para una breve encuesta de 7 minutos sobre cohesión social en su barrio. ¡Muchas gracias!`;
  state.waNoAnswerText = `Hola ${c.participante}, le saluda ${state.user.full_name} del equipo de Clima Social (Programa ProCohesión - GIZ). Intentamos comunicarnos por teléfono para una breve encuesta. ¿En qué horario podríamos volver a llamarle?`;

  document.getElementById('cati-course').textContent = c.curso || 'No especificado';

  document.getElementById('cati-script-greeting').textContent = c.script.greeting;
  document.getElementById('cati-script-intro').textContent = c.script.intro;
  document.getElementById('cati-script-icebreaker').textContent = c.script.icebreaker;
  document.getElementById('cati-script-closing').textContent = c.script.closingNote;

  document.getElementById('btn-open-kobo').href = c.koboUrl;
  const koboStatusEl = document.getElementById('cati-kobo-status');
  if (c.kobo_opened_at) {
    koboStatusEl.textContent = `Abierto el ${fmtDate(c.kobo_opened_at)}`;
    koboStatusEl.hidden = false;
  } else {
    koboStatusEl.textContent = '';
    koboStatusEl.hidden = true;
  }

  state.selectedOutcome = '';
  document.querySelectorAll('.outcome-btn').forEach((b) => b.classList.remove('selected'));
  document.getElementById('reschedule-box').hidden = true;
  document.getElementById('cati-resched-input').value = '';

  const nextAttempt = (c.attempts || 0) + 1;
  const notesEl = document.getElementById('cati-notes');
  const notesLabelEl = document.getElementById('cati-notes-label');
  const prevNotesEl = document.getElementById('cati-prev-notes');

  notesEl.value = '';
  notesEl.placeholder = `Escribe el comentario del intento #${nextAttempt}...`;
  if (notesLabelEl) notesLabelEl.textContent = `Comentario del intento #${nextAttempt}`;

  if (prevNotesEl) {
    if (Array.isArray(c.history) && c.history.length > 0) {
      const ordered = [...c.history].reverse();
      prevNotesEl.innerHTML =
        '<div class="prev-notes-title">Comentarios anteriores</div>' +
        ordered
          .map(
            (h) => `
            <div class="prev-note-item">
              <div class="prev-note-head">Intento #${h.attempt_number} · ${esc(OUTCOME_LABELS[h.outcome] || h.outcome)}</div>
              <div>${h.notes ? esc(h.notes) : '<span class="muted">Sin comentario</span>'}</div>
            </div>`
          )
          .join('');
      prevNotesEl.hidden = false;
    } else {
      prevNotesEl.hidden = true;
      prevNotesEl.innerHTML = '';
    }
  }

  document.getElementById('btn-save-call').disabled = true;

  const histEl = document.getElementById('cati-contact-history');
  if (!c.history || c.history.length === 0) {
    histEl.innerHTML = '<span class="muted">Sin gestiones previas.</span>';
  } else {
    histEl.innerHTML = c.history
      .map(
        (h) => `
        <div class="mini-history-item">
          <strong>Intento #${h.attempt_number} · ${esc(OUTCOME_LABELS[h.outcome] || h.outcome)}</strong>
          <div class="muted">${esc(h.operator_name)} · ${fmtDate(h.created_at)}</div>
          ${h.notes ? `<div>${esc(h.notes)}</div>` : ''}
        </div>
      `
      )
      .join('');
  }

  state.contactLoadedAt = Date.now();
  clearInterval(state.timerInterval);
  state.timerInterval = setInterval(() => {
    const sec = Math.floor((Date.now() - state.contactLoadedAt) / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    document.getElementById('cati-timer').textContent = `${mm}:${ss}`;
  }, 1000);
}

async function takeNextContact(opts = {}) {
  try {
    if (!state.activeShift) {
      const sh = await api('/api/shifts/start', { method: 'POST' });
      state.activeShift = sh.shift;
    }
    const onlyRetries = Boolean(opts.onlyRetries);
    state.queueMode = onlyRetries ? 'retries' : 'normal';
    const provincia = document.getElementById('cati-filter-prov').value;
    const canton = document.getElementById('cati-filter-canton').value;
    const res = await api('/api/queue/next', { method: 'POST', body: { provincia, canton, onlyRetries } });
    if (!res.contact) {
      if (onlyRetries && opts.fallbackNormal) {
        toast('No quedan contactos en No contesta; pasando a cola normal');
        return takeNextContact({ onlyRetries: false });
      }
      toast(onlyRetries ? 'No hay contactos pendientes en No contesta' : (res.message || 'No hay contactos disponibles'), true);
      renderCati();
      loadQueueOverview();
      return;
    }
    state.activeContact = res.contact;
    renderCati();
    loadQueueOverview();
  } catch (err) {
    toast(err.message, true);
  }
}

async function takeSpecificContact(id, mode = 'normal') {
  try {
    if (!state.activeShift) {
      const sh = await api('/api/shifts/start', { method: 'POST' });
      state.activeShift = sh.shift;
    }
    state.queueMode = mode;
    const res = await api(`/api/contacts/${encodeURIComponent(id)}/lock`, { method: 'POST' });
    state.activeContact = res.contact;
    switchView('cati');
  } catch (err) {
    toast(err.message, true);
  }
}

