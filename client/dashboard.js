// ============================================================
// DASHBOARD EDITORIAL + GRÁFICOS SVG
// ============================================================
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
    const tot = Math.max(1, s.total);
    const pendingTotal = (s.uncalled || 0) + (s.followUp || 0);

    document.getElementById('strip-total').textContent = s.total;
    document.getElementById('strip-pending').textContent = pendingTotal;
    document.getElementById('strip-effective').textContent = s.effective;
    document.getElementById('strip-sixday').textContent = `${q ? q.sixDaySummary.gestiones : s.totalCalls} / ${q ? q.sixDayQuota : 480}`;
    document.getElementById('strip-bar-eff').style.width = `${(s.effective / tot) * 100}%`;
    document.getElementById('strip-bar-fol').style.width = `${(s.followUp / tot) * 100}%`;
    document.getElementById('dash-thresholds').textContent = `Umbrales: ${data.thresholds.warnMin}m atención · ${data.thresholds.alertMin}m alerta`;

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
                <div class="op-avatar-sm ${getAvatarTone(op.username, 'operator')}">${esc(op.initials)}</div>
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

    // Barras compactas por provincia
    const provContainer = document.getElementById('dash-province-bars');
    provContainer.innerHTML = data.provinces
      .map((p) => {
        const t = Math.max(1, p.total);
        return `
          <div class="prov-bar-chip" data-prov-jump="${esc(p.provincia)}" style="cursor:pointer;">
            <div class="prov-top">
              <strong>${esc(p.provincia)}</strong>
              <span class="mono muted">${p.effective}/${p.total}</span>
            </div>
            <div class="prov-bar-track">
              <div class="seg-eff" style="width:${(p.effective / t) * 100}%"></div>
              <div class="seg-fol" style="width:${(p.followUp / t) * 100}%"></div>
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

