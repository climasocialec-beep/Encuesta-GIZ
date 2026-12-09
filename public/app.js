const state = {
  user: null,
  token: sessionStorage.getItem('cs_oe2_token') || '',
  activeShift: null,
  activeContact: null,
  selectedOutcome: '',
  currentView: 'dashboard',
  dashTab: 'rescheduled',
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

function fmtPhone(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10) return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  return String(raw || '');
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
  loadPublicSummary();
}

async function loadPublicSummary() {
  const grid = document.getElementById('login-operators-grid');
  const provBox = document.getElementById('login-live-provinces');
  try {
    const data = await api('/api/auth/public-summary');
    provBox.innerHTML = data.provinces
      .map(
        (p) => `
        <div class="prov-stat-card">
          <span>${esc(p.provincia)}</span>
          <strong>${p.total} <small style="font-size:11px;font-weight:400;color:#b4a7c0;">(${p.effective} efect.)</small></strong>
        </div>
      `
      )
      .join('');

    grid.innerHTML = data.operators
      .map(
        (op) => `
        <button type="button" class="op-entry-btn" data-op-user="${esc(op.username)}">
          <div class="op-entry-avatar">${esc(op.initials)}</div>
          <div class="op-entry-meta">
            <strong>${esc(op.full_name)}</strong>
            <span>Código Kobo #${op.kobo_code} · ${op.onShift ? 'Turno activo' : 'Listo para iniciar'}</span>
          </div>
          <span class="op-entry-arrow">Ingresar ›</span>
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
    loadPublicSummary();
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
    dashboard: 'Resumen',
    cati: 'Mi jornada',
    contacts: 'Contactos',
    history: 'Historial',
    admin: 'Gestión y Kobo',
  };
  document.getElementById('view-title').textContent = titles[view] || 'Panel';

  if (view === 'dashboard') loadDashboard();
  if (view === 'cati') {
    renderCati();
    loadQueueOverview();
  }
  if (view === 'contacts') loadContacts();
  if (view === 'history') loadHistory();
  if (view === 'admin') loadAdmin();
}

// ============================================================
// DASHBOARD EDITORIAL + GRÁFICOS SVG
// ============================================================
function renderDonutChart(breakdown, total) {
  const wrap = document.getElementById('dash-donut-wrap');
  const segments = [
    { label: 'Efectivas', value: breakdown.effective || 0, color: '#0f8a65' },
    { label: 'En seguimiento', value: (breakdown.rescheduled || 0) + (breakdown.noAnswer || 0) + (breakdown.unreachable || 0), color: '#f0a200' },
    { label: 'Sin llamar', value: breakdown.uncalled || 0, color: '#3b6d7f' },
    { label: 'Cerrados no efect.', value: (breakdown.refused || 0) + (breakdown.wrong || 0) + (breakdown.discarded || 0), color: '#c23b49' },
  ];
  const r = 64;
  const c = 2 * Math.PI * r;
  let offset = 0;

  const circles = segments
    .filter((s) => s.value > 0 && total > 0)
    .map((s) => {
      const len = (s.value / total) * c;
      const svgEl = `<circle cx="85" cy="85" r="${r}" fill="none" stroke="${s.color}" stroke-width="18" stroke-dasharray="${len.toFixed(2)} ${(c - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 85 85)" />`;
      offset += len;
      return svgEl;
    })
    .join('');

  wrap.innerHTML = `
    <svg viewBox="0 0 170 170" class="donut-svg">
      <circle cx="85" cy="85" r="${r}" fill="none" stroke="#e5ded0" stroke-width="18" />
      ${circles}
      <text x="85" y="81" text-anchor="middle" font-size="24" font-weight="700" fill="#3e0f49">${total}</text>
      <text x="85" y="100" text-anchor="middle" font-size="11" fill="#574963">contactos</text>
    </svg>
    <div class="donut-legend">
      ${segments
        .map((s) => {
          const pct = total > 0 ? ((s.value / total) * 100).toFixed(1) : '0.0';
          return `
          <div class="donut-legend-row">
            <span class="legend-item"><span class="legend-dot" style="background:${s.color}"></span>${s.label}</span>
            <strong class="mono">${s.value} <span class="muted">(${pct}%)</span></strong>
          </div>`;
        })
        .join('')}
    </div>
  `;
}

function renderQuotasTable(q) {
  if (!q) return;
  const picker = document.getElementById('quota-date-picker');
  if (picker && !picker.value) picker.value = q.date;

  const six = q.sixDaySummary || { gestiones: 0, efectivas: 0 };
  document.getElementById('quota-six-day-summary').textContent =
    `Plan ${q.campaignDays} días: ${six.gestiones} / ${q.sixDayQuota} gestiones (${six.efectivas} efectivas)`;

  const tbody = document.querySelector('#dash-quotas-table tbody');
  const rowsHtml = q.slots
    .map((s) => {
      if (s.isLunch) {
        return `
          <tr class="row-lunch">
            <td>${esc(s.label)}</td>
            <td colspan="4" style="text-align:center;">ALMUERZO (13h00 – 14h00)</td>
          </tr>
        `;
      }
      const rowCls = s.isCurrent ? 'row-current' : '';
      return `
        <tr class="${rowCls}">
          <td class="mono">${esc(s.label)}${s.isCurrent ? ' · Actual' : ''}</td>
          <td class="num quota-cell quota-${s.op1.status}">${s.op1.gestiones} / ${q.hourlyQuota} <span class="muted">(${s.op1.efectivas} ef.)</span></td>
          <td class="num quota-cell quota-${s.op2.status}">${s.op2.gestiones} / ${q.hourlyQuota} <span class="muted">(${s.op2.efectivas} ef.)</span></td>
          <td class="num mono"><strong>${s.teamGestiones}</strong> / ${q.hourlyQuota * 2}</td>
          <td class="num mono">${s.teamEfectivas}</td>
        </tr>
      `;
    })
    .join('');

  const dt = q.dailyTotals;
  const totalHtml = `
    <tr class="row-total">
      <td>TOTAL DÍA</td>
      <td class="num mono">${dt.op1.gestiones} / ${q.dailyQuota}</td>
      <td class="num mono">${dt.op2.gestiones} / ${q.dailyQuota}</td>
      <td class="num mono">${dt.teamGestiones} / ${q.teamDailyQuota}</td>
      <td class="num mono">${dt.teamEfectivas}</td>
    </tr>
  `;
  tbody.innerHTML = rowsHtml + totalHtml;
}

async function loadDashboard() {
  try {
    const data = await api('/api/dashboard');
    const s = data.summary;
    const q = data.quotas;
    const pct = s.total > 0 ? ((s.effective / s.total) * 100).toFixed(1) : '0.0';

    document.getElementById('sidebar-progress-text').textContent = `${s.effective} de ${s.total} efectivas (${pct}%)`;
    document.getElementById('sidebar-progress-bar').style.width = `${Math.min(100, Number(pct))}%`;
    document.getElementById('dash-thresholds').textContent = `Umbrales: ${data.thresholds.warnMin}m atención · ${data.thresholds.alertMin}m alerta`;
    document.getElementById('hero-goal-text').textContent = `${q ? q.sixDaySummary.gestiones : s.totalCalls} / ${q ? q.sixDayQuota : 480}`;

    // Barra segmentada
    const tot = Math.max(1, s.total);
    const pEff = (s.effective / tot) * 100;
    const pFol = (s.followUp / tot) * 100;
    const pUnc = (s.uncalled / tot) * 100;
    const pCls = (s.closedNonEff / tot) * 100;

    document.getElementById('dash-segmented-bar').innerHTML = `
      <div class="seg-eff" style="width:${pEff}%" title="Efectivas: ${s.effective}"></div>
      <div class="seg-fol" style="width:${pFol}%" title="Seguimiento: ${s.followUp}"></div>
      <div class="seg-unc" style="width:${pUnc}%" title="Sin llamar: ${s.uncalled}"></div>
      <div class="seg-cls" style="width:${pCls}%" title="Cerrados: ${s.closedNonEff}"></div>
    `;
    document.getElementById('dash-segmented-legend').innerHTML = `
      <span class="legend-item"><span class="legend-dot seg-eff"></span>Efectivas: <strong>${s.effective}</strong></span>
      <span class="legend-item"><span class="legend-dot seg-fol"></span>Seguimiento: <strong>${s.followUp}</strong></span>
      <span class="legend-item"><span class="legend-dot seg-unc"></span>Sin llamar: <strong>${s.uncalled}</strong></span>
      <span class="legend-item"><span class="legend-dot seg-cls"></span>Cerrados no efect.: <strong>${s.closedNonEff}</strong></span>
    `;

    document.getElementById('dash-kpis').innerHTML = `
      <div class="kpi-card"><span>Base Única</span><strong>${s.total}</strong><small>${s.sharedPhone} tel. compartido</small></div>
      <div class="kpi-card kpi-uncalled"><span>Sin Llamar</span><strong>${s.uncalled}</strong><small>Pendientes vírgenes</small></div>
      <div class="kpi-card"><span>En Seguimiento</span><strong>${s.followUp}</strong><small>Reprogramados / reintentos</small></div>
      <div class="kpi-card kpi-effective"><span>Efectivas</span><strong style="color:var(--cs-emerald)">${s.effective}</strong><small>${pct}% sobre lote activo</small></div>
      <div class="kpi-card"><span>Gestiones</span><strong>${s.totalCalls}</strong><small>${s.outOfKobo} fuera de lista Kobo</small></div>
    `;

    // Monitor de operadores con botón Cerrar turno y cuotas
    document.getElementById('dash-operators').innerHTML = data.operators
      .map((op) => {
        const cls = op.healthStatus === 'offline' || op.healthStatus === 'lunch' || op.healthStatus === 'after_hours'
          ? ''
          : `state-${op.healthStatus}`;
        const dotCls =
          op.healthStatus === 'ok'
            ? 'dot-ok'
            : op.healthStatus === 'warn' || op.healthStatus === 'lunch'
            ? 'dot-warn'
            : op.healthStatus === 'alert'
            ? 'dot-alert'
            : 'dot-off';
        const badge = !op.activeShift
          ? 'Fuera de jornada'
          : op.healthStatus === 'lunch'
          ? 'Almuerzo (13h00–14h00)'
          : op.healthStatus === 'after_hours'
          ? 'Fuera de horario (08h00–17h00)'
          : op.idleMinutes === 0
          ? 'Activo ahora'
          : `Hace ${op.idleMinutes} min`;
        const dayPct = op.dailyQuota > 0 ? Math.min(100, Math.round((op.callsToday / op.dailyQuota) * 100)) : 0;
        return `
          <div class="op-card ${cls}">
            <div class="op-head">
              <div class="op-identity">
                <div class="op-avatar-sm">${esc(op.initials)}</div>
                <div>
                  <strong>${esc(op.full_name)}</strong>
                  <div class="muted">${esc(op.territoryLabel)} · ${op.assignedTotal} contactos (Kobo #${op.kobo_code})</div>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="op-status-text"><span class="status-dot-sm ${dotCls}"></span> ${badge}</span>
                ${op.activeShift ? `<button class="btn btn-outline btn-xs" data-force-close="${op.activeShift.id}">Cerrar turno</button>` : ''}
              </div>
            </div>
            <div class="muted">
              ${
                op.lockedContact
                  ? `En ficha: <strong>${esc(op.lockedContact.id)} · ${esc(op.lockedContact.participante)}</strong> (${esc(op.lockedContact.canton)})`
                  : op.activeShift
                  ? `Pendientes en cartera: ${op.assignedRemaining}`
                  : `Sin turno abierto · Pendientes en cartera: ${op.assignedRemaining}`
              }
            </div>
            <div class="op-quota-bar">
              <div class="op-quota-head">
                <span>Cuota diaria: <strong>${op.callsToday} / ${op.dailyQuota}</strong></span>
                <span>Hora actual: <strong>${op.currentHourCalls} / ${op.hourlyQuota}</strong></span>
              </div>
              <div class="progress-track"><span style="width:${dayPct}%"></span></div>
            </div>
            <div class="op-metrics">
              <div><span class="muted">Hoy</span><strong>${op.callsToday}/${op.dailyQuota}</strong></div>
              <div><span class="muted">Efect. hoy</span><strong style="color:var(--cs-emerald)">${op.effectiveToday}</strong></div>
              <div><span class="muted">Ritmo</span><strong>${op.callsPerHour}/h</strong></div>
              <div><span class="muted">Acum. efect.</span><strong>${op.effectiveCalls}</strong></div>
            </div>
          </div>
        `;
      })
      .join('');

    renderQuotasTable(q);

    document.querySelectorAll('button[data-force-close]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api(`/api/shifts/${b.dataset.forceClose}/force-close`, { method: 'POST' });
          toast('Turno cerrado por supervisión');
          loadDashboard();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    // Barras apiladas por provincia
    const provContainer = document.getElementById('dash-province-bars');
    provContainer.innerHTML = data.provinces
      .map((p) => {
        const t = Math.max(1, p.total);
        return `
          <div class="prov-bar-row" data-prov-jump="${esc(p.provincia)}">
            <div class="prov-bar-head">
              <strong>${esc(p.provincia)}</strong>
              <span class="mono muted">${p.effective} efect. / ${p.total} total</span>
            </div>
            <div class="prov-bar-track">
              <div class="seg-eff" style="width:${(p.effective / t) * 100}%"></div>
              <div class="seg-fol" style="width:${(p.followUp / t) * 100}%"></div>
              <div class="seg-unc" style="width:${(p.uncalled / t) * 100}%"></div>
              <div class="seg-cls" style="width:${(p.closedNonEff / t) * 100}%"></div>
            </div>
          </div>
        `;
      })
      .join('');

    provContainer.querySelectorAll('[data-prov-jump]').forEach((el) => {
      el.addEventListener('click', () => {
        const pv = el.dataset.provJump;
        document.getElementById('filter-prov').value = pv === '(Sin provincia)' ? '' : pv;
        switchView('contacts');
      });
    });

    // Donut SVG
    renderDonutChart(data.statusBreakdown || {}, s.total);

    // Tabla territorial
    const tbody = document.querySelector('#dash-territory-table tbody');
    tbody.innerHTML = data.territory
      .map((t) => {
        const av = t.total > 0 ? Math.round((t.effective / t.total) * 100) : 0;
        const warn = t.estado_kobo !== 'Válido en Kobo' ? ' <span class="muted">(Kobo)</span>' : '';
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

    // Reprogramados y Actividad Reciente
    const resBox = document.getElementById('dash-rescheduled');
    resBox.innerHTML = data.rescheduled.length === 0
      ? '<p class="muted">No hay reprogramados pendientes.</p>'
      : data.rescheduled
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

    const recBox = document.getElementById('dash-recent-calls');
    recBox.innerHTML = data.recentCalls.length === 0
      ? '<p class="muted">Aún no se registran llamadas en la base.</p>'
      : data.recentCalls
          .map(
            (rc) => `
            <div class="resched-item">
              <div>
                <strong>${esc(rc.contact_id)} · ${esc(rc.participante)}</strong>
                <div class="muted">${esc(rc.operator_name)} · ${fmtDate(rc.created_at)}</div>
              </div>
              <span class="status-label st-${esc(rc.outcome)}">${esc(OUTCOME_LABELS[rc.outcome] || rc.outcome)}</span>
            </div>
          `
          )
          .join('');
  } catch (err) {
    toast(err.message, true);
  }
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

    const hourLblEl = document.getElementById('cati-stat-hour-label');
    const hourValEl = document.getElementById('cati-stat-hour-val');
    const dayValEl = document.getElementById('cati-stat-day-val');
    const leftValEl = document.getElementById('cati-stat-left-val');
    if (hourLblEl && hourValEl) {
      if (data.isLunch) {
        hourLblEl.textContent = 'Almuerzo';
        hourValEl.textContent = '13h–14h';
      } else {
        hourLblEl.textContent = data.currentHourSlotLabel || 'Esta hora';
        hourValEl.textContent = `${data.currentHourCalls} / ${data.hourlyQuota}`;
      }
    }
    if (dayValEl) dayValEl.textContent = `${data.todayCallsCount} / ${data.dailyQuota}`;
    if (leftValEl) leftValEl.textContent = data.assignedRemaining;

    const dailyPct = data.dailyQuota > 0 ? Math.min(100, Math.round((data.todayCallsCount / data.dailyQuota) * 100)) : 0;
    const barEl = document.getElementById('cati-daily-bar');
    if (barEl) barEl.style.width = `${dailyPct}%`;
    document.getElementById('tray-resched-count').textContent = data.rescheduled.length;
    document.getElementById('tray-upcoming-count').textContent = data.upcoming.length;
    document.getElementById('tray-today-count').textContent = data.todayLogs.length;

    const rEl = document.getElementById('tray-rescheduled');
    rEl.innerHTML = data.rescheduled.length === 0
      ? '<span class="muted">Sin reprogramados pendientes.</span>'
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
      ? '<span class="muted">No quedan contactos vírgenes en este filtro.</span>'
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

    const tEl = document.getElementById('tray-today');
    tEl.innerHTML = data.todayLogs.length === 0
      ? '<span class="muted">Aún no registras llamadas hoy.</span>'
      : data.todayLogs
          .map(
            (l) => `
            <div class="tray-item">
              <div>
                <strong>${esc(l.contact_id)} · ${esc(l.participante)}</strong>
                <div class="muted">${fmtDate(l.created_at)}</div>
              </div>
              <span class="status-label st-${esc(l.outcome)}">${esc(OUTCOME_LABELS[l.outcome] || l.outcome)}</span>
            </div>`
          )
          .join('');

    document.querySelectorAll('button[data-tray-take]').forEach((b) => {
      b.addEventListener('click', () => takeSpecificContact(b.dataset.trayTake));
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
    btnShift.className = 'btn btn-outline';
    btnNext.hidden = false;
  } else {
    dot.classList.remove('active');
    lbl.textContent = 'Jornada no iniciada';
    sub.textContent = 'Inicia tu jornada para comenzar';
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
    ? `Abierto el ${fmtDate(c.kobo_opened_at)} · Código #${state.user.kobo_code}`
    : `Código #${state.user.kobo_code} · ${c.provincia || '—'} · ${c.canton || '—'}`;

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
    const assigned = document.getElementById('filter-assigned').value;
    const shared = document.getElementById('filter-shared').checked;

    if (q) p.set('q', q);
    if (prov) p.set('provincia', prov);
    if (state.contactsFilters.canton) {
      p.set('canton', state.contactsFilters.canton);
      state.contactsFilters.canton = '';
    }
    if (status) p.set('status', status);
    if (kobo) p.set('estado_kobo', kobo);
    if (assigned) p.set('assigned_to', assigned);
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
        const assignedCell = isSup
          ? `<select class="input-xs" data-reassign-id="${esc(c.id)}">
               <option value="operador1" ${c.assigned_to === 'operador1' ? 'selected' : ''}>Op. 1</option>
               <option value="operador2" ${c.assigned_to === 'operador2' ? 'selected' : ''}>Op. 2</option>
             </select>`
          : (c.assigned_to === 'operador1' ? 'Op. 1' : c.assigned_to === 'operador2' ? 'Op. 2' : '—');
        return `
          <tr>
            <td class="mono"><strong>${esc(c.id)}</strong></td>
            <td>
              <strong>${esc(c.participante)}</strong>
              ${c.tel_compartido ? '<div class="muted">Teléfono compartido</div>' : ''}
            </td>
            <td>${esc(c.provincia)} · ${esc(c.canton || '—')}<div class="muted">${esc(c.barrio || 'Sin barrio')}</div></td>
            <td class="mono">${esc(fmtPhone(c.celular))}</td>
            <td>${assignedCell}</td>
            <td><span class="status-label st-${esc(c.status)}">${esc(OUTCOME_LABELS[c.status] || c.status)}</span></td>
            <td class="num">${c.attempts}</td>
            <td>${esc(c.last_operator || '—')}</td>
            <td>${actionBtn}</td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('select[data-reassign-id]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        try {
          await api(`/api/contacts/${encodeURIComponent(sel.dataset.reassignId)}`, {
            method: 'PATCH',
            body: { assigned_to: sel.value },
          });
          toast('Contacto reasignado');
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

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
    document.getElementById('set-hourly-quota').value = s.hourly_quota || 5;
    document.getElementById('set-daily-quota').value = s.daily_quota || 40;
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

document.querySelectorAll('[data-dash-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-dash-tab]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const isResched = btn.dataset.dashTab === 'rescheduled';
    document.getElementById('dash-rescheduled').hidden = !isResched;
    document.getElementById('dash-recent-calls').hidden = isResched;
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
