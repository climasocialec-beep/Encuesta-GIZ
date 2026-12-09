const state = {
  user: null,
  token: sessionStorage.getItem('cs_oe2_token') || '',
  activeShift: null,
  activeContact: null,
  selectedOutcome: '',
  currentView: 'dashboard',
  timerInterval: null,
  contactLoadedAt: null,
  dashRefreshInterval: null,
  contactsFilters: { q: '', provincia: '', canton: '', status: '', estado_kobo: '', shared: false },
};

const CANTONS_BY_PROV = {
  Manabí: ['Portoviejo', 'Manta', 'Pedernales'],
  Esmeraldas: ['San Lorenzo', 'Eloy Alfaro', 'Rioverde', 'Esmeraldas', 'Quinindé'],
  Imbabura: ['Ibarra', 'Otavalo'],
  Carchi: ['Tulcán', 'Bolívar', 'Montúfar'],
};

const OUTCOME_LABELS = {
  pending: 'Sin llamar',
  effective: 'Efectiva',
  rescheduled: 'Reprogramado',
  'no-answer': 'No contesta',
  unreachable: 'Sin cobertura',
  refused: 'Rechaza',
  wrong: 'Equivocado',
  discarded: 'Descartado',
  reopened: 'Reabierto',
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(iso) {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('es-EC', {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: 'America/Guayaquil',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function toast(msg, isErr = false) {
  const box = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${isErr ? 'err' : ''}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

async function api(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, { ...opts, headers, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && url !== '/api/auth/login') {
      logoutLocal();
    }
    throw new Error(data.error || `Error ${res.status}`);
  }
  return data;
}

function logoutLocal() {
  state.user = null;
  state.token = '';
  sessionStorage.removeItem('cs_oe2_token');
  clearInterval(state.dashRefreshInterval);
  clearInterval(state.timerInterval);
  document.getElementById('app-shell').hidden = true;
  document.getElementById('login-screen').hidden = false;
  loadPublicOperators();
}

async function loadPublicOperators() {
  const grid = document.getElementById('login-operators-grid');
  try {
    const data = await api('/api/auth/public-operators');
    grid.innerHTML = data.operators
      .map(
        (op) => `
        <button type="button" class="op-entry-btn" data-op-user="${esc(op.username)}">
          <div class="op-entry-avatar">${esc(op.initials)}</div>
          <div class="op-entry-meta">
            <strong>${esc(op.full_name)}</strong>
            <span>Kobo #${op.kobo_code} · Ingreso directo</span>
          </div>
        </button>
      `
      )
      .join('');

    grid.querySelectorAll('.op-entry-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const errEl = document.getElementById('login-error');
        errEl.hidden = true;
        try {
          const res = await api('/api/auth/login', {
            method: 'POST',
            body: { username: btn.dataset.opUser },
          });
          state.token = res.token;
          sessionStorage.setItem('cs_oe2_token', res.token);
          await bootstrap();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      });
    });
  } catch {
    grid.innerHTML = '<div class="muted">No se pudieron cargar los operadores.</div>';
  }
}

async function bootstrap() {
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    state.activeShift = me.activeShift;
    state.activeContact = me.activeContact;
    enterApp();
  } catch {
    document.getElementById('login-screen').hidden = false;
    document.getElementById('app-shell').hidden = true;
    loadPublicOperators();
  }
}

function enterApp() {
  document.getElementById('login-screen').hidden = true;
  document.getElementById('app-shell').hidden = false;

  document.getElementById('user-avatar').textContent = state.user.initials;
  document.getElementById('user-name').textContent = state.user.full_name;
  document.getElementById('user-role').textContent =
    state.user.role === 'supervisor' ? 'Supervisor' : `Operador · Kobo #${state.user.kobo_code}`;

  const isSup = state.user.role === 'supervisor';
  document.querySelectorAll('[data-supervisor-only="true"]').forEach((el) => {
    el.hidden = !isSup;
  });

  switchView(isSup ? 'dashboard' : 'cati');
  clearInterval(state.dashRefreshInterval);
  state.dashRefreshInterval = setInterval(() => {
    if (state.currentView === 'dashboard') loadDashboard();
  }, 20000);
}

function switchView(view) {
  state.currentView = view;
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === view);
  });
  document.querySelectorAll('.view').forEach((s) => {
    s.hidden = s.id !== `view-${view}`;
  });

  const titles = {
    dashboard: ['Resumen y Monitor', 'Control territorial y seguimiento en tiempo real de operadores'],
    cati: ['Estación CATI', 'Cola inteligente, guion ProCohesión y encuesta Kobo pre-llenada'],
    contacts: ['Base de Contactos', 'Búsqueda y filtros sobre los 437 registros únicos'],
    history: ['Historial de Llamadas', 'Registro cronológico completo guardado en SQLite'],
    admin: ['Gestión y Kobo', 'Equipo, parámetros de campaña, importación y conciliación Kobo'],
  };
  const [t, sub] = titles[view] || ['Panel', ''];
  document.getElementById('view-title').textContent = t;
  document.getElementById('view-subtitle').textContent = sub;

  if (view === 'dashboard') loadDashboard();
  if (view === 'cati') renderCati();
  if (view === 'contacts') loadContacts();
  if (view === 'history') loadHistory();
  if (view === 'admin') loadAdmin();
}

// ============================================================
// DASHBOARD
// ============================================================
async function loadDashboard() {
  try {
    const data = await api('/api/dashboard');
    const s = data.summary;
    const pct = s.total > 0 ? ((s.effective / s.total) * 100).toFixed(1) : '0.0';

    document.getElementById('sidebar-progress-text').textContent = `${s.effective} de ${s.total} efectivas (${pct}%)`;
    document.getElementById('sidebar-progress-bar').style.width = `${Math.min(100, Number(pct))}%`;
    document.getElementById('dash-thresholds').textContent = `Umbrales: ${data.thresholds.warnMin}m atención · ${data.thresholds.alertMin}m alerta`;

    document.getElementById('dash-kpis').innerHTML = `
      <div class="kpi-card"><span>Base Única</span><strong>${s.total}</strong><small>${s.sharedPhone} tel. compartido</small></div>
      <div class="kpi-card"><span>Sin Llamar</span><strong>${s.uncalled}</strong><small>Pendientes vírgenes</small></div>
      <div class="kpi-card"><span>En Seguimiento</span><strong>${s.followUp}</strong><small>Reprogramados / reintentos</small></div>
      <div class="kpi-card"><span>Efectivas</span><strong style="color:var(--ok)">${s.effective}</strong><small>${pct}% sobre lote · Meta ${s.goal}</small></div>
      <div class="kpi-card"><span>Gestiones Totales</span><strong>${s.totalCalls}</strong><small>${s.closedNonEff} cerrados no efectivos</small></div>
    `;

    document.getElementById('dash-operators').innerHTML = data.operators
      .map((op) => {
        const cls = op.healthStatus === 'offline' ? '' : `state-${op.healthStatus}`;
        const dotCls =
          op.healthStatus === 'ok'
            ? 'dot-ok'
            : op.healthStatus === 'warn'
            ? 'dot-warn'
            : op.healthStatus === 'alert'
            ? 'dot-alert'
            : 'dot-off';
        const badge = !op.activeShift
          ? 'Fuera de jornada'
          : op.idleMinutes === 0
          ? 'Activo ahora'
          : `Hace ${op.idleMinutes} min`;
        return `
          <div class="op-card ${cls}">
            <div class="op-head">
              <div>
                <strong>${esc(op.full_name)}</strong>
                <span class="muted"> · Kobo #${op.kobo_code}</span>
              </div>
              <span class="op-status-text"><span class="status-dot-sm ${dotCls}"></span> ${badge}</span>
            </div>
            <div class="muted">
              ${
                op.lockedContact
                  ? `En llamada: <strong>${esc(op.lockedContact.id)} · ${esc(op.lockedContact.participante)}</strong> (${esc(op.lockedContact.canton)})`
                  : op.activeShift
                  ? 'Sin contacto tomado actualmente'
                  : 'Sin turno abierto'
              }
            </div>
            <div class="op-metrics">
              <div><span class="muted">Hoy</span><strong>${op.callsToday}</strong></div>
              <div><span class="muted">Efect. hoy</span><strong style="color:var(--ok)">${op.effectiveToday}</strong></div>
              <div><span class="muted">Ritmo</span><strong>${op.callsPerHour}/h</strong></div>
              <div><span class="muted">Acum. efect.</span><strong>${op.effectiveCalls}</strong></div>
            </div>
          </div>
        `;
      })
      .join('');

    const tbody = document.querySelector('#dash-territory-table tbody');
    tbody.innerHTML = data.territory
      .map((t) => {
        const av = t.total > 0 ? Math.round((t.effective / t.total) * 100) : 0;
        const warn = t.estado_kobo !== 'Válido en Kobo' ? ' <span class="muted" title="Revisar en Kobo">(Kobo)</span>' : '';
        return `
          <tr>
            <td>${esc(t.provincia)}</td>
            <td><strong>${esc(t.canton)}</strong>${warn}</td>
            <td class="num">${t.total}</td>
            <td class="num">${t.uncalled}</td>
            <td class="num">${t.followUp}</td>
            <td class="num"><strong>${t.effective}</strong></td>
            <td>
              <div class="mini-bar-wrap">
                <div class="mini-bar"><span style="width:${av}%"></span></div>
                <span class="mono" style="font-size:11px;">${av}%</span>
              </div>
            </td>
            <td><button class="btn btn-outline btn-xs" data-jump-prov="${esc(t.provincia)}" data-jump-canton="${esc(t.canton)}">Ver</button></td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('button[data-jump-prov]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.contactsFilters.provincia = btn.dataset.jumpProv === '(Sin provincia)' ? '' : btn.dataset.jumpProv;
        state.contactsFilters.canton = btn.dataset.jumpCanton;
        document.getElementById('filter-prov').value = state.contactsFilters.provincia;
        switchView('contacts');
      });
    });

    const resBox = document.getElementById('dash-rescheduled');
    if (data.rescheduled.length === 0) {
      resBox.innerHTML = '<p class="muted">No hay reprogramados pendientes.</p>';
    } else {
      resBox.innerHTML = data.rescheduled
        .map(
          (r) => `
          <div class="resched-item">
            <div>
              <strong>${esc(r.id)} · ${esc(r.participante)}</strong>
              <div class="muted">${esc(r.provincia)} / ${esc(r.canton)} · ${fmtDate(r.rescheduled_for)}</div>
            </div>
            <button class="btn btn-outline btn-xs" data-take-id="${esc(r.id)}">Tomar</button>
          </div>
        `
        )
        .join('');
      resBox.querySelectorAll('button[data-take-id]').forEach((b) => {
        b.addEventListener('click', () => takeSpecificContact(b.dataset.takeId));
      });
    }
  } catch (err) {
    toast(err.message, true);
  }
}

// ============================================================
// CATI STATION
// ============================================================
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
    btnShift.className = 'btn btn-outline';
    btnNext.hidden = false;
  } else {
    dot.classList.remove('active');
    lbl.textContent = 'Jornada no iniciada';
    sub.textContent = 'Inicia tu jornada para tomar contactos de la cola sin colisiones';
    btnShift.textContent = 'Iniciar jornada';
    btnShift.className = 'btn btn-primary';
    btnNext.hidden = true;
  }

  const emptyEl = document.getElementById('cati-empty');
  const workEl = document.getElementById('cati-workspace');

  if (!state.activeContact) {
    emptyEl.hidden = false;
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
  document.getElementById('cati-terr').textContent = `${c.provincia || '—'} · ${c.canton || '(Sin cantón)'} · ${c.barrio || '(Barrio por confirmar)'}`;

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

  document.getElementById('cati-phone').textContent = c.celular;
  document.getElementById('btn-tel-link').href = `tel:${c.celular}`;
  document.getElementById('cati-phone-alt').textContent = c.celular_alt ? `Alt: ${c.celular_alt}` : '';

  const waPhone = c.celular.startsWith('0') ? `593${c.celular.slice(1)}` : c.celular;
  const waInviteMsg = encodeURIComponent(
    `Hola ${c.participante}, le saluda ${state.user.full_name} del equipo de Clima Social (Programa ProCohesión - GIZ). En unos minutos le estaremos llamando para una breve encuesta de 7 minutos sobre cohesión social en su barrio. ¡Muchas gracias!`
  );
  const waNoAnsMsg = encodeURIComponent(
    `Hola ${c.participante}, le saluda ${state.user.full_name} de Clima Social (Programa ProCohesión - GIZ). Intentamos comunicarnos por teléfono para una breve encuesta. ¿En qué horario podríamos volver a llamarle?`
  );
  document.getElementById('btn-wa-invite').href = `https://wa.me/${waPhone}?text=${waInviteMsg}`;
  document.getElementById('btn-wa-noanswer').href = `https://wa.me/${waPhone}?text=${waNoAnsMsg}`;

  document.getElementById('cati-edit-canton').value = c.canton || '';
  document.getElementById('cati-edit-barrio').value = c.barrio || '';
  document.getElementById('cati-course').textContent = `Curso/Taller de referencia: ${c.curso || 'No especificado'}`;

  document.getElementById('cati-script-greeting').textContent = c.script.greeting;
  document.getElementById('cati-script-intro').textContent = c.script.intro;
  document.getElementById('cati-script-icebreaker').textContent = c.script.icebreaker;
  document.getElementById('cati-script-closing').textContent = c.script.closingNote;

  document.getElementById('btn-open-kobo').href = c.koboUrl;
  document.getElementById('cati-kobo-status').textContent = c.kobo_opened_at
    ? `Kobo abierto el ${fmtDate(c.kobo_opened_at)} (pre-llenado con Código #${state.user.kobo_code})`
    : `Pre-llenado automático: Código #${state.user.kobo_code} · ${c.provincia || '—'} · ${c.canton || '—'}`;

  state.selectedOutcome = '';
  document.querySelectorAll('.outcome-btn').forEach((b) => b.classList.remove('selected'));
  document.getElementById('reschedule-box').hidden = true;
  document.getElementById('cati-resched-input').value = '';
  document.getElementById('cati-notes').value = c.notes || '';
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

async function takeNextContact() {
  try {
    if (!state.activeShift) {
      const sh = await api('/api/shifts/start', { method: 'POST' });
      state.activeShift = sh.shift;
    }
    const provincia = document.getElementById('cati-filter-prov').value;
    const canton = document.getElementById('cati-filter-canton').value;
    const res = await api('/api/queue/next', { method: 'POST', body: { provincia, canton } });
    if (!res.contact) {
      toast(res.message || 'No hay contactos disponibles', true);
      return;
    }
    state.activeContact = res.contact;
    renderCati();
  } catch (err) {
    toast(err.message, true);
  }
}

async function takeSpecificContact(id) {
  try {
    if (!state.activeShift) {
      const sh = await api('/api/shifts/start', { method: 'POST' });
      state.activeShift = sh.shift;
    }
    const res = await api(`/api/contacts/${encodeURIComponent(id)}/lock`, { method: 'POST' });
    state.activeContact = res.contact;
    switchView('cati');
  } catch (err) {
    toast(err.message, true);
  }
}

// ============================================================
// CONTACTS & HISTORY
// ============================================================
async function loadContacts() {
  try {
    const p = new URLSearchParams();
    const q = document.getElementById('filter-q').value.trim();
    const prov = document.getElementById('filter-prov').value;
    const status = document.getElementById('filter-status').value;
    const kobo = document.getElementById('filter-kobo').value;
    const shared = document.getElementById('filter-shared').checked;

    if (q) p.set('q', q);
    if (prov) p.set('provincia', prov);
    if (state.contactsFilters.canton) {
      p.set('canton', state.contactsFilters.canton);
      state.contactsFilters.canton = '';
    }
    if (status) p.set('status', status);
    if (kobo) p.set('estado_kobo', kobo);
    if (shared) p.set('tel_compartido', '1');
    p.set('limit', '150');

    const data = await api(`/api/contacts?${p.toString()}`);
    document.getElementById('contacts-count').textContent = `Mostrando ${data.contacts.length} de ${data.total} contactos`;

    const isSup = state.user.role === 'supervisor';
    const tbody = document.querySelector('#contacts-table tbody');
    tbody.innerHTML = data.contacts
      .map((c) => {
        const closed = ['effective', 'refused', 'wrong', 'discarded'].includes(c.status);
        const actionBtn = !closed
          ? `<button class="btn btn-outline btn-xs" data-call-id="${esc(c.id)}">Llamar</button>`
          : isSup
          ? `<button class="btn btn-outline btn-xs" data-reopen-id="${esc(c.id)}">Reabrir</button>`
          : '—';
        return `
          <tr>
            <td class="mono"><strong>${esc(c.id)}</strong></td>
            <td>
              <strong>${esc(c.participante)}</strong>
              ${c.tel_compartido ? '<div class="muted">Teléfono compartido</div>' : ''}
            </td>
            <td>${esc(c.provincia)} · ${esc(c.canton || '—')}<div class="muted">${esc(c.barrio || 'Sin barrio')}</div></td>
            <td class="mono">${esc(c.celular)}</td>
            <td><span class="status-label st-${esc(c.status)}">${esc(OUTCOME_LABELS[c.status] || c.status)}</span></td>
            <td class="num">${c.attempts}</td>
            <td>${esc(c.last_operator || '—')}</td>
            <td>${actionBtn}</td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('button[data-call-id]').forEach((b) => {
      b.addEventListener('click', () => takeSpecificContact(b.dataset.callId));
    });
    tbody.querySelectorAll('button[data-reopen-id]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api(`/api/contacts/${encodeURIComponent(b.dataset.reopenId)}/reopen`, { method: 'POST' });
          toast('Contacto reabierto');
          loadContacts();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadHistory() {
  try {
    const p = new URLSearchParams();
    const q = document.getElementById('hist-q').value.trim();
    const outcome = document.getElementById('hist-outcome').value;
    if (q) p.set('q', q);
    if (outcome) p.set('outcome', outcome);

    const data = await api(`/api/history?${p.toString()}`);
    const tbody = document.querySelector('#history-table tbody');
    tbody.innerHTML = data.history
      .map(
        (h) => `
        <tr>
          <td>${fmtDate(h.created_at)}</td>
          <td class="mono"><strong>${esc(h.contact_id)}</strong></td>
          <td>${esc(h.participante)}</td>
          <td>${esc(h.provincia)} · ${esc(h.canton || '—')}</td>
          <td>${esc(h.operator_name)}</td>
          <td>#${h.attempt_number}</td>
          <td><span class="status-label st-${esc(h.outcome)}">${esc(OUTCOME_LABELS[h.outcome] || h.outcome)}</span></td>
          <td>${esc(h.notes || '')}</td>
        </tr>
      `
      )
      .join('');
  } catch (err) {
    toast(err.message, true);
  }
}

// ============================================================
// ADMIN (SUPERVISOR)
// ============================================================
async function loadAdmin() {
  try {
    const [teamData, setData] = await Promise.all([api('/api/team'), api('/api/settings')]);
    const list = document.getElementById('admin-team-list');
    list.innerHTML = teamData.users
      .map((u) => {
        const isSup = u.role === 'supervisor';
        return `
        <div class="team-card">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong>${esc(u.username)} · ${isSup ? 'Supervisión' : 'Operador (sin clave)'}</strong>
            <span class="muted">Último acceso: ${fmtDate(u.last_seen_at)}</span>
          </div>
          <div class="${isSup ? 'grid-3col' : 'grid-2col-sm'}">
            <input type="text" class="input-xs" data-u-name="${esc(u.username)}" value="${esc(u.full_name)}" placeholder="Nombre completo" />
            <input type="number" class="input-xs" data-u-code="${esc(u.username)}" value="${u.kobo_code}" placeholder="Código Kobo" />
            ${isSup ? `<input type="password" class="input-xs" data-u-pass="${esc(u.username)}" placeholder="Nueva clave supervisión" />` : ''}
          </div>
          <div>
            <button class="btn btn-outline btn-xs" data-save-user="${esc(u.username)}">Actualizar</button>
          </div>
        </div>
      `;
      })
      .join('');

    list.querySelectorAll('button[data-save-user]').forEach((b) => {
      b.addEventListener('click', async () => {
        const un = b.dataset.saveUser;
        const full_name = list.querySelector(`[data-u-name="${un}"]`).value;
        const kobo_code = list.querySelector(`[data-u-code="${un}"]`).value;
        const passInput = list.querySelector(`[data-u-pass="${un}"]`);
        const password = passInput ? passInput.value : '';
        try {
          await api(`/api/team/${encodeURIComponent(un)}`, {
            method: 'PATCH',
            body: { full_name, kobo_code, password },
          });
          toast(`Usuario ${un} actualizado`);
          loadAdmin();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    const s = setData.settings;
    document.getElementById('set-kobo-url').value = s.kobo_url || '';
    document.getElementById('set-max-attempts').value = s.max_attempts || 3;
    document.getElementById('set-cooldown').value = s.cooldown_hours || 3;
    document.getElementById('set-goal').value = s.campaign_goal || 2500;
    document.getElementById('set-warn-min').value = s.inactivity_warn_min || 15;
    document.getElementById('set-alert-min').value = s.inactivity_alert_min || 30;
  } catch (err) {
    toast(err.message, true);
  }
}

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

document.getElementById('cati-filter-prov').addEventListener('change', (e) => {
  const sel = document.getElementById('cati-filter-canton');
  const list = CANTONS_BY_PROV[e.target.value] || [];
  sel.innerHTML = '<option value="">Todos los cantones</option>' + list.map((c) => `<option value="${c}">${c}</option>`).join('');
});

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
  } catch (err) {
    toast(err.message, true);
  }
});

document.getElementById('btn-next-contact').addEventListener('click', takeNextContact);

document.getElementById('btn-copy-phone').addEventListener('click', () => {
  if (!state.activeContact) return;
  navigator.clipboard.writeText(state.activeContact.celular);
  toast('Teléfono copiado');
});

document.getElementById('btn-save-terr').addEventListener('click', async () => {
  if (!state.activeContact) return;
  try {
    const canton = document.getElementById('cati-edit-canton').value;
    const barrio = document.getElementById('cati-edit-barrio').value;
    const res = await api(`/api/contacts/${encodeURIComponent(state.activeContact.id)}`, {
      method: 'PATCH',
      body: { canton, barrio },
    });
    state.activeContact = res.contact;
    renderCati();
    toast('Territorio actualizado y Kobo re-generado');
  } catch (err) {
    toast(err.message, true);
  }
});

document.getElementById('btn-open-kobo').addEventListener('click', () => {
  if (!state.activeContact) return;
  api(`/api/contacts/${encodeURIComponent(state.activeContact.id)}/kobo-opened`, { method: 'POST' }).catch(() => {});
  state.activeContact.kobo_opened_at = new Date().toISOString();
  document.getElementById('cati-kobo-status').textContent = `Kobo abierto ahora (${fmtDate(state.activeContact.kobo_opened_at)})`;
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
        cantonConfirmed: document.getElementById('cati-edit-canton').value,
        barrioConfirmed: document.getElementById('cati-edit-barrio').value,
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
  toast('Contacto liberado');
});

['filter-q', 'filter-prov', 'filter-status', 'filter-kobo', 'filter-shared'].forEach((id) => {
  document.getElementById(id).addEventListener('input', loadContacts);
  document.getElementById(id).addEventListener('change', loadContacts);
});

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
