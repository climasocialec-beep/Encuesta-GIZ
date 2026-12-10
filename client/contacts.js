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
               <option value="operador1" ${c.assigned_to === 'operador1' ? 'selected' : ''}>Darwin Olivo</option>
               <option value="operador2" ${c.assigned_to === 'operador2' ? 'selected' : ''}>Tatiana Pasquel</option>
             </select>`
          : (c.assigned_to === 'operador1' ? 'Darwin Olivo' : c.assigned_to === 'operador2' ? 'Tatiana Pasquel' : '—');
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

