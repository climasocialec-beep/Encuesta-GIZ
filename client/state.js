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
  retryCount: 0,
  queueMode: 'normal',
  catiTabTouched: false,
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

function getAvatarTone(username, role) {
  if (role === 'supervisor' || username === 'supervisor') return 'avatar-sup';
  if (username === 'operador1') return 'avatar-op1';
  if (username === 'operador2') return 'avatar-op2';
  const tones = ['avatar-op1', 'avatar-op2', 'avatar-op3', 'avatar-op4'];
  let hash = 0;
  const str = String(username || '');
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return tones[hash % tones.length];
}

async function api(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const method = String(opts.method || 'GET').toUpperCase();
  let res = await fetch(url, { ...opts, headers, credentials: 'same-origin' });
  if (method === 'GET' && (res.status === 502 || res.status === 503)) {
    await new Promise((r) => setTimeout(r, 500));
    res = await fetch(url, { ...opts, headers, credentials: 'same-origin' });
  }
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


async function copyTextToClipboard(text, successMsg) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(successMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast(successMsg);
  }
}
