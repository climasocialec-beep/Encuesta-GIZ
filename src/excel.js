const ExcelJS = require('exceljs');
const { withTransaction, assignOperatorForTerritory } = require('./db');

const TDR_CANTONES = new Set([
  'San Lorenzo',
  'Eloy Alfaro',
  'Rioverde',
  'Esmeraldas',
  'Tulcán',
  'Montúfar',
  'Bolívar',
  'Ibarra',
  'Otavalo',
  'Manta',
  'Portoviejo',
]);

function normText(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function cellText(val) {
  if (val && typeof val === 'object') {
    return String(val.text || val.result || val.hyperlink || '').trim();
  }
  return String(val ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function parsePhones(raw) {
  const text = String(raw || '').replace(/[\u2013\u2014]/g, '/');
  const parts = text.split(/[/,;|\n]+/).map((p) => p.trim()).filter(Boolean);
  const nums = [];
  for (const p of parts) {
    let d = p.replace(/\D/g, '');
    if (!d) continue;
    if (d.length === 12 && d.startsWith('593')) d = `0${d.slice(3)}`;
    else if (d.length === 9 && d.startsWith('9')) d = `0${d}`;
    if (d.length >= 9 && !nums.includes(d)) nums.push(d);
  }
  return nums;
}

function normalizeTerritory(provRaw, cantonRaw, barrioRaw) {
  const provincia = cellText(provRaw);
  let canton = cellText(cantonRaw);
  let barrio = cellText(barrioRaw);
  if (canton === 'Ríoverde') canton = 'Rioverde';
  else if (canton === 'San Pablo') {
    canton = 'Portoviejo';
    if (!barrio) barrio = 'San Pablo';
  } else if (canton === 'San Gabriel') {
    canton = 'Montúfar';
    if (!barrio) barrio = 'San Gabriel';
  }

  let estado_kobo = 'Cantón por confirmar';
  if (canton) {
    estado_kobo = TDR_CANTONES.has(canton) ? 'Válido en Kobo' : 'Fuera de lista cantones Kobo';
  }
  return { provincia, canton, barrio, estado_kobo };
}

function samePersonHeuristic(nameA, nameB) {
  const t1 = new Set(normText(nameA).split(' ').filter((w) => w.length > 2));
  const t2 = new Set(normText(nameB).split(' ').filter((w) => w.length > 2));
  if (t1.size === 0 || t2.size === 0) return false;
  let inter = 0;
  for (const w of t1) if (t2.has(w)) inter += 1;
  return inter >= 2 || (inter >= 1 && Math.min(t1.size, t2.size) === 1);
}

async function importContactsWorkbook(buffer, db) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.getWorksheet('BASE CONSOLIDADA OE2') || wb.worksheets[0];
  if (!ws) throw new Error('El archivo Excel no contiene hojas');

  const headerMap = {};
  ws.getRow(1).eachCell((cell, colNum) => {
    headerMap[normText(cellText(cell.value))] = colNum;
  });

  const colOf = (...names) => {
    for (const n of names) {
      for (const [k, c] of Object.entries(headerMap)) {
        if (k === n || k.includes(n)) return c;
      }
    }
    return null;
  };

  const cNombre = colOf('participante', 'nombre');
  const cCel = colOf('celular', 'telefono', 'teléfono');
  const cProv = colOf('provincia');
  const cCant = colOf('canton', 'cantón');
  const cBarrio = colOf('parroquia/ barrio', 'parroquia', 'barrio');
  const cCurso = colOf('curso/ taller', 'curso');
  const cFase = colOf('fase');
  const cCorreo = colOf('correo', 'email');

  if (!cNombre || !cCel) {
    throw new Error('El Excel debe contener al menos columnas Participante y Celular');
  }

  const existing = db.prepare('SELECT id, participante, celular, curso, fase FROM contacts').all();
  const byPhone = new Map();
  let maxNum = 0;
  for (const row of existing) {
    const m = /^OE2-(\d+)$/.exec(row.id);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
    if (!byPhone.has(row.celular)) byPhone.set(row.celular, []);
    byPhone.get(row.celular).push(row);
  }

  const now = new Date().toISOString();
  let inserted = 0;
  let mergedExisting = 0;
  let sharedPhoneFlagged = 0;
  let skipped = 0;

  const insStmt = db.prepare(`
    INSERT INTO contacts (
      id, fase, curso, provincia, canton, barrio, participante, correo,
      celular, celular_alt, inicio, fin, tel_compartido, tel_compartido_con,
      estado_kobo, obs_depuracion, assigned_to, status, attempts, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
  `);
  const updCourseStmt = db.prepare('UPDATE contacts SET curso = ?, fase = ?, updated_at = ? WHERE id = ?');
  const markSharedStmt = db.prepare('UPDATE contacts SET tel_compartido = 1, tel_compartido_con = ?, updated_at = ? WHERE id = ?');

  withTransaction(() => {
    ws.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const participante = cellText(row.getCell(cNombre).value);
      const phones = parsePhones(row.getCell(cCel).value);
      if (!participante || phones.length === 0) {
        skipped += 1;
        return;
      }

      const primaryPhone = phones[0];
      const altPhone = phones.slice(1).join(' / ');
      const curso = cCurso ? cellText(row.getCell(cCurso).value) : '';
      const fase = cFase ? cellText(row.getCell(cFase).value) : 'Nuevo lote';
      const correo = cCorreo ? cellText(row.getCell(cCorreo).value).toLowerCase() : '';
      const { provincia, canton, barrio, estado_kobo } = normalizeTerritory(
        cProv ? row.getCell(cProv).value : '',
        cCant ? row.getCell(cCant).value : '',
        cBarrio ? row.getCell(cBarrio).value : ''
      );

      const matches = byPhone.get(primaryPhone) || [];
      const samePerson = matches.find((m) => samePersonHeuristic(m.participante, participante));

      if (samePerson) {
        const curList = samePerson.curso ? samePerson.curso.split(' | ') : [];
        if (curso && !curList.includes(curso)) curList.push(curso);
        const faseSet = new Set((samePerson.fase || '').split(' + ').filter(Boolean));
        if (fase) faseSet.add(fase);
        const newCurso = curList.join(' | ');
        const newFase = Array.from(faseSet).join(' + ');
        updCourseStmt.run(newCurso, newFase, now, samePerson.id);
        samePerson.curso = newCurso;
        samePerson.fase = newFase;
        mergedExisting += 1;
        return;
      }

      maxNum += 1;
      const newId = `OE2-${String(maxNum).padStart(3, '0')}`;
      let isShared = 0;
      let sharedWith = '';
      if (matches.length > 0) {
        isShared = 1;
        sharedWith = matches.map((m) => m.participante).join(', ');
        for (const m of matches) {
          markSharedStmt.run(participante, now, m.id);
        }
        sharedPhoneFlagged += 1;
      }

      insStmt.run(
        newId,
        fase,
        curso,
        provincia,
        canton,
        barrio,
        participante,
        correo,
        primaryPhone,
        altPhone,
        isShared,
        sharedWith,
        estado_kobo,
        'Importado en nuevo lote',
        assignOperatorForTerritory(provincia, canton),
        now,
        now
      );

      const created = { id: newId, participante, celular: primaryPhone, curso, fase };
      if (!byPhone.has(primaryPhone)) byPhone.set(primaryPhone, []);
      byPhone.get(primaryPhone).push(created);
      inserted += 1;
    });
  });

  return { inserted, mergedExisting, sharedPhoneFlagged, skipped };
}

function formatEcDate(iso) {
  if (!iso) return '';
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

async function exportReportWorkbook(db) {
  const wb = new ExcelJS.Workbook();
  const hdrFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3E0F49' } };
  const hdrFont = { name: 'Aptos Display', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  const bodyFont = { name: 'Aptos Display', size: 10, color: { argb: 'FF1E293B' } };
  const thinBorder = {
    top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  };

  function styleHeader(ws, widths) {
    const r = ws.getRow(1);
    r.height = 24;
    r.eachCell((c) => {
      c.fill = hdrFill;
      c.font = hdrFont;
      c.alignment = { horizontal: 'center', vertical: 'center', wrapText: true };
      c.border = thinBorder;
    });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });
  }

  // 1. Resumen Territorial
  const wsTerr = wb.addWorksheet('Resumen Territorial');
  wsTerr.addRow(['Provincia', 'Cantón', 'Total Base', 'Sin Llamar', 'En Seguimiento', 'Efectivas', 'Cerrados No Efectivos', '% Efectividad']);
  const terrRows = db.prepare(`
    SELECT
      COALESCE(NULLIF(provincia, ''), '(Sin provincia)') AS provincia,
      COALESCE(NULLIF(canton, ''), '(Sin cantón)') AS canton,
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'pending' AND attempts = 0 THEN 1 ELSE 0 END) AS uncalled,
      SUM(CASE WHEN status IN ('rescheduled', 'no-answer', 'unreachable') OR (status = 'pending' AND attempts > 0) THEN 1 ELSE 0 END) AS follow_up,
      SUM(CASE WHEN status = 'effective' THEN 1 ELSE 0 END) AS effective,
      SUM(CASE WHEN status IN ('refused', 'wrong', 'discarded') THEN 1 ELSE 0 END) AS closed_non_eff
    FROM contacts
    GROUP BY provincia, canton
    ORDER BY provincia, canton
  `).all();

  for (const r of terrRows) {
    const pct = r.total > 0 ? r.effective / r.total : 0;
    const row = wsTerr.addRow([r.provincia, r.canton, r.total, r.uncalled, r.follow_up, r.effective, r.closed_non_eff, pct]);
    row.eachCell((c, col) => {
      c.font = bodyFont;
      c.border = thinBorder;
      if (col === 8) c.numFmt = '0.0%';
    });
  }
  styleHeader(wsTerr, [16, 18, 13, 13, 16, 13, 22, 14]);

  // 2. Control Horario (Cuotas 5/h, 40/día, 80/equipo)
  const wsHor = wb.addWorksheet('Control Horario');
  wsHor.addRow(['Fecha', 'Horario', 'Darwin Olivo (Meta 5/h)', 'Tatiana Pasquel (Meta 5/h)', 'Total Equipo (Meta 10/h)', 'Efectivas Equipo']);
  const allLogs = db.prepare("SELECT operator_username, outcome, created_at FROM call_logs WHERE outcome != 'reopened' ORDER BY id ASC").all();
  const byDateHour = new Map();
  const datesSet = new Set();
  const ecFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false });
  for (const l of allLogs) {
    const parts = Object.fromEntries(ecFmt.formatToParts(new Date(l.created_at)).map((p) => [p.type, p.value]));
    const dStr = `${parts.year}-${parts.month}-${parts.day}`;
    const h = Number(parts.hour);
    datesSet.add(dStr);
    const k = `${dStr}|${h}|${l.operator_username}`;
    if (!byDateHour.has(k)) byDateHour.set(k, { g: 0, e: 0 });
    const cur = byDateHour.get(k);
    cur.g += 1;
    if (l.outcome === 'effective') cur.e += 1;
  }
  const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil' }).format(new Date());
  const datesList = datesSet.size > 0 ? Array.from(datesSet).sort() : [todayStr];
  const slotHours = [
    { h: 8, label: '08h00 - 09h00' },
    { h: 9, label: '09h00 - 10h00' },
    { h: 10, label: '10h00 - 11h00' },
    { h: 11, label: '11h00 - 12h00' },
    { h: 12, label: '12h00 - 13h00' },
    { h: 13, label: '13h00 - 14h00', lunch: true },
    { h: 14, label: '14h00 - 15h00' },
    { h: 15, label: '15h00 - 16h00' },
    { h: 16, label: '16h00 - 17h00' },
  ];
  const lunchFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF475569' } };
  const lunchFont = { name: 'Aptos Display', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  const totFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  for (const dStr of datesList) {
    let sum1 = 0; let sum2 = 0; let sumE = 0;
    for (const s of slotHours) {
      if (s.lunch) {
        const r = wsHor.addRow([dStr, `${s.label} · ALMUERZO`, 'ALMUERZO', 'ALMUERZO', '', '']);
        r.eachCell((c) => { c.fill = lunchFill; c.font = lunchFont; c.border = thinBorder; });
        continue;
      }
      const c1 = byDateHour.get(`${dStr}|${s.h}|operador1`) || { g: 0, e: 0 };
      const c2 = byDateHour.get(`${dStr}|${s.h}|operador2`) || { g: 0, e: 0 };
      sum1 += c1.g; sum2 += c2.g; sumE += c1.e + c2.e;
      const r = wsHor.addRow([dStr, s.label, c1.g, c2.g, c1.g + c2.g, c1.e + c2.e]);
      r.eachCell((c) => { c.font = bodyFont; c.border = thinBorder; });
    }
    const rt = wsHor.addRow([dStr, 'TOTAL DÍA (Meta 40 / 40 / 80)', sum1, sum2, sum1 + sum2, sumE]);
    rt.eachCell((c) => { c.font = { ...bodyFont, bold: true }; c.fill = totFill; c.border = thinBorder; });
  }
  styleHeader(wsHor, [13, 28, 22, 22, 24, 18]);

  // 3. Rendimiento Operadores
  const wsOp = wb.addWorksheet('Rendimiento Operadores');
  wsOp.addRow(['Operador', 'Usuario', 'Código Kobo', 'Jornadas', 'Gestiones', 'Efectivas', 'Tasa Efectividad']);
  const ops = db.prepare("SELECT username, full_name, kobo_code FROM users WHERE role = 'operator' ORDER BY kobo_code").all();
  for (const u of ops) {
    const shCount = db.prepare('SELECT COUNT(*) AS n FROM shifts WHERE operator_username = ?').get(u.username).n;
    const calls = db.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN outcome = \'effective\' THEN 1 ELSE 0 END) AS eff FROM call_logs WHERE operator_username = ?').get(u.username);
    const total = calls.total || 0;
    const eff = calls.eff || 0;
    const row = wsOp.addRow([u.full_name, u.username, u.kobo_code, shCount, total, eff, total > 0 ? eff / total : 0]);
    row.eachCell((c, col) => {
      c.font = bodyFont;
      c.border = thinBorder;
      if (col === 7) c.numFmt = '0.0%';
    });
  }
  styleHeader(wsOp, [24, 15, 14, 12, 13, 13, 17]);

  // 4. Base de Contactos
  const wsBase = wb.addWorksheet('Base de Contactos');
  wsBase.addRow(['ID', 'Asignado', 'Provincia', 'Cantón', 'Parroquia/ Barrio', 'Participante', 'Celular', 'Alt', 'Estado', 'Intentos', 'Último Resultado', 'Operador', 'Última Gestión', 'Reprogramado', 'Notas']);
  const allContacts = db.prepare('SELECT * FROM contacts ORDER BY id').all();
  for (const c of allContacts) {
    const row = wsBase.addRow([
      c.id,
      c.assigned_to || '',
      c.provincia,
      c.canton,
      c.barrio,
      c.participante,
      c.celular,
      c.celular_alt,
      c.status,
      c.attempts,
      c.last_outcome || '',
      c.last_operator || '',
      formatEcDate(c.last_attempt_at),
      c.rescheduled_for || '',
      c.notes || '',
    ]);
    row.eachCell((cell, col) => {
      cell.font = bodyFont;
      cell.border = thinBorder;
      if (col === 7 || col === 8) cell.numFmt = '@';
    });
  }
  styleHeader(wsBase, [10, 12, 14, 15, 22, 30, 14, 14, 14, 10, 16, 14, 18, 18, 36]);

  // 4. Historial de Llamadas
  const wsLog = wb.addWorksheet('Historial de Llamadas');
  wsLog.addRow(['#', 'Fecha/Hora', 'ID Contacto', 'Operador', 'Código Kobo', 'Intento', 'Resultado', 'Duración (s)', 'Cantón Conf.', 'Barrio Conf.', 'Notas']);
  const logs = db.prepare('SELECT * FROM call_logs ORDER BY id DESC').all();
  for (const l of logs) {
    const row = wsLog.addRow([
      l.id,
      formatEcDate(l.created_at),
      l.contact_id,
      l.operator_name,
      l.kobo_code,
      l.attempt_number,
      l.outcome,
      l.duration_sec,
      l.canton_confirmed || '',
      l.barrio_confirmed || '',
      l.notes || '',
    ]);
    row.eachCell((cell) => {
      cell.font = bodyFont;
      cell.border = thinBorder;
    });
  }
  styleHeader(wsLog, [8, 18, 12, 22, 13, 10, 15, 13, 16, 20, 40]);

  return wb.xlsx.writeBuffer();
}

module.exports = {
  importContactsWorkbook,
  exportReportWorkbook,
};
