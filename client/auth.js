async function loadPublicSummary() {
  const grid = document.getElementById('login-operators-grid');
  try {
    const data = await api('/api/auth/public-summary');

    grid.innerHTML = data.operators
      .map(
        (op) => `
        <button type="button" class="op-entry-btn" data-op-user="${esc(op.username)}">
          <div class="op-entry-avatar ${getAvatarTone(op.username, 'operator')}">${esc(op.initials)}</div>
          <div class="op-entry-meta">
            <strong>${esc(op.full_name)}</strong>
            <span>${op.territoryLabel ? `${esc(op.territoryLabel)} · ` : ''}Kobo #${op.kobo_code} · ${op.onShift ? 'Turno activo' : 'Listo para iniciar'}</span>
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

function applySidebarState(collapsed) {
  const shell = document.getElementById('app-shell');
  const btn = document.getElementById('btn-toggle-sidebar');
  if (shell) shell.classList.toggle('sidebar-collapsed', collapsed);
  if (btn) btn.setAttribute('aria-expanded', String(!collapsed));
}

function enterApp() {
  document.getElementById('login-screen').hidden = true;
  document.getElementById('app-shell').hidden = false;

  const avatarEl = document.getElementById('user-avatar');
  avatarEl.textContent = state.user.initials;
  avatarEl.className = `avatar ${getAvatarTone(state.user.username, state.user.role)}`;
  document.getElementById('user-name').textContent = state.user.full_name;
  document.getElementById('user-role').textContent =
    state.user.role === 'supervisor' ? 'Supervisor' : `Operador · Kobo #${state.user.kobo_code}`;

  const isSup = state.user.role === 'supervisor';
  document.querySelectorAll('[data-supervisor-only="true"]').forEach((el) => {
    el.hidden = !isSup;
  });

  const savedSidebar = localStorage.getItem('cs_sidebar_collapsed');
  const shouldCollapse = savedSidebar !== null ? savedSidebar === '1' : !isSup;
  applySidebarState(shouldCollapse);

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
  const isSup = state.user?.role === 'supervisor';
  const hideExtra = !isSup || view === 'cati';
  const koboChip = document.getElementById('topbar-kobo-chip');
  const expLink = document.querySelector('.topbar-actions a[href="/api/export/xlsx"]');
  if (koboChip) koboChip.hidden = hideExtra;
  if (expLink) expLink.hidden = hideExtra;

  if (view === 'dashboard') loadDashboard();
  if (view === 'cati') {
    renderCati();
    loadQueueOverview();
  }
  if (view === 'contacts') loadContacts();
  if (view === 'history') loadHistory();
  if (view === 'admin') loadAdmin();
}

