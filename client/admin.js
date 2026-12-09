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

