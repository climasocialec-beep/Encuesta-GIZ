const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');

const {
  db,
  hashPassword,
  withTransaction,
  getSettingsMap,
  getSetting,
  exportBackupSnapshot,
  checkpointDatabase,
} = require('./src/db');
const {
  COOKIE_NAME,
  signToken,
  requireAuth,
  requireSupervisor,
} = require('./src/auth');
const {
  buildPrefilledKoboUrl,
  buildScriptForContact,
  reconcileKoboWorkbook,
} = require('./src/kobo');
const {
  importContactsWorkbook,
  exportReportWorkbook,
} = require('./src/excel');

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
const PORT = Number(process.env.PORT || 10000);
const LOCK_MINUTES = 15;
const CLOSED_STATUSES = new Set(['effective', 'refused', 'wrong', 'discarded']);

const WORK_SLOTS = [
  { hour: 8, label: '08h00 - 09h00', isLunch: false },
  { hour: 9, label: '09h00 - 10h00', isLunch: false },
  { hour: 10, label: '10h00 - 11h00', isLunch: false },
  { hour: 11, label: '11h00 - 12h00', isLunch: false },
  { hour: 12, label: '12h00 - 13h00', isLunch: false },
  { hour: 13, label: '13h00 - 14h00', isLunch: true },
  { hour: 14, label: '14h00 - 15h00', isLunch: false },
  { hour: 15, label: '15h00 - 16h00', isLunch: false },
  { hour: 16, label: '16h00 - 17h00', isLunch: false },
];

const TERRITORY_LABELS = {
  operador1: 'Manabí · Carchi · Otavalo',
  operador2: 'Esmeraldas · Ibarra',
};

const ecPartsFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Guayaquil',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function getEcDateTime(date = new Date()) {
  const parts = Object.fromEntries(ecPartsFmt.formatToParts(date).map((p) => [p.type, p.value]));
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
  };
}

function buildQuotasReport(targetDateStr) {
  const settings = getSettingsMap();
  const hourlyQuota = Number(settings.hourly_quota || 5);
  const dailyQuota = Number(settings.daily_quota || 40);
  const campaignDays = Number(settings.campaign_days || 6);
  const nowEc = getEcDateTime();
  const dateStr = targetDateStr || nowEc.dateStr;
  const isToday = dateStr === nowEc.dateStr;
  const isPastDate = dateStr < nowEc.dateStr;

  const logs = db.prepare("SELECT operator_username, outcome, created_at FROM call_logs WHERE outcome != 'reopened'").all();
  const counts = new Map();
  const dailyMap = new Map();
  const opDayMap = new Map();
  let sixDayGestiones = 0;
  let sixDayEfectivas = 0;

  for (const l of logs) {
    const ec = getEcDateTime(new Date(l.created_at));
    sixDayGestiones += 1;
    if (l.outcome === 'effective') sixDayEfectivas += 1;

    if (!dailyMap.has(ec.dateStr)) dailyMap.set(ec.dateStr, { date: ec.dateStr, gestiones: 0, efectivas: 0 });
    const dRec = dailyMap.get(ec.dateStr);
    dRec.gestiones += 1;
    if (l.outcome === 'effective') dRec.efectivas += 1;

    if (ec.dateStr === dateStr) {
      if (!opDayMap.has(l.operator_username)) opDayMap.set(l.operator_username, { gestiones: 0, efectivas: 0 });
      const opRec = opDayMap.get(l.operator_username);
      opRec.gestiones += 1;
      if (l.outcome === 'effective') opRec.efectivas += 1;

      const k = `${ec.hour}|${l.operator_username}`;
      if (!counts.has(k)) counts.set(k, { gestiones: 0, efectivas: 0 });
      const rec = counts.get(k);
      rec.gestiones += 1;
      if (l.outcome === 'effective') rec.efectivas += 1;
    }
  }

  const hasShiftOnDate = db
    .prepare('SELECT started_at FROM shifts')
    .all()
    .some((s) => getEcDateTime(new Date(s.started_at)).dateStr === dateStr);
  const dateWasWorked = (dailyMap.get(dateStr)?.gestiones || 0) > 0 || hasShiftOnDate;

  const slotStatus = (gestiones, hour) => {
    if (gestiones >= hourlyQuota) return 'met';
    if (dateWasWorked && (isPastDate || (isToday && hour < nowEc.hour))) return 'behind';
    if (isToday && hour === nowEc.hour) return 'in_progress';
    return 'upcoming';
  };

  let op1Total = 0;
  let op1Eff = 0;
  let op2Total = 0;
  let op2Eff = 0;

  const slots = WORK_SLOTS.map((s) => {
    if (s.isLunch) {
      return {
        hour: s.hour,
        label: s.label,
        isLunch: true,
        isCurrent: isToday && nowEc.hour === 13,
      };
    }
    const c1 = counts.get(`${s.hour}|operador1`) || { gestiones: 0, efectivas: 0 };
    const c2 = counts.get(`${s.hour}|operador2`) || { gestiones: 0, efectivas: 0 };
    op1Total += c1.gestiones;
    op1Eff += c1.efectivas;
    op2Total += c2.gestiones;
    op2Eff += c2.efectivas;

    return {
      hour: s.hour,
      label: s.label,
      isLunch: false,
      isCurrent: isToday && nowEc.hour === s.hour,
      op1: { gestiones: c1.gestiones, efectivas: c1.efectivas, status: slotStatus(c1.gestiones, s.hour) },
      op2: { gestiones: c2.gestiones, efectivas: c2.efectivas, status: slotStatus(c2.gestiones, s.hour) },
      teamGestiones: c1.gestiones + c2.gestiones,
      teamEfectivas: c1.efectivas + c2.efectivas,
    };
  });

  // Incluir llamadas fuera de 8..16 en el total del día si las hubiera
  const dayRec = dailyMap.get(dateStr) || { gestiones: 0, efectivas: 0 };
  const assignedRows = db.prepare(`
    SELECT assigned_to,
      COUNT(*) AS total,
      SUM(CASE WHEN status NOT IN ('effective', 'refused', 'wrong', 'discarded') THEN 1 ELSE 0 END) AS remaining,
      SUM(CASE WHEN status = 'effective' THEN 1 ELSE 0 END) AS effective
    FROM contacts
    GROUP BY assigned_to
  `).all();
  const assignedSummary = {};
  for (const r of assignedRows) {
    assignedSummary[r.assigned_to] = {
      assignedTotal: r.total,
      assignedRemaining: r.remaining,
      assignedEffective: r.effective,
      territoryLabel: TERRITORY_LABELS[r.assigned_to] || 'General',
    };
  }

  const op1Day = opDayMap.get('operador1') || { gestiones: 0, efectivas: 0 };
  const op2Day = opDayMap.get('operador2') || { gestiones: 0, efectivas: 0 };

  return {
    date: dateStr,
    nowEc,
    hourlyQuota,
    dailyQuota,
    teamDailyQuota: dailyQuota * 2,
    campaignDays,
    sixDayQuota: dailyQuota * 2 * campaignDays,
    slots,
    dailyTotals: {
      op1: op1Day,
      op2: op2Day,
      teamGestiones: dayRec.gestiones,
      teamEfectivas: dayRec.efectivas,
    },
    sixDaySummary: {
      gestiones: sixDayGestiones,
      efectivas: sixDayEfectivas,
      days: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    },
    assignedSummary,
  };
}

app.use(express.json({ limit: '4mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
});

function releaseExpiredLocks() {
  db.prepare(`
    UPDATE contacts
    SET locked_by = NULL, locked_until = NULL
    WHERE locked_until IS NOT NULL AND locked_until < ?
  `).run(new Date().toISOString());
}

function enrichContactForOperator(contact, user) {
  if (!contact) return null;
  const koboBase = getSetting('kobo_url', 'https://ee.kobotoolbox.org/x/DRaxxA3E');
  const history = db.prepare(`
    SELECT id, operator_name, attempt_number, outcome, duration_sec, rescheduled_for, notes, created_at
    FROM call_logs WHERE contact_id = ? ORDER BY id DESC LIMIT 10
  `).all(contact.id);

  return {
    ...contact,
    tel_compartido: Boolean(contact.tel_compartido),
    kobo_verified: Boolean(contact.kobo_verified),
    koboUrl: buildPrefilledKoboUrl(koboBase, contact, user.kobo_code),
    script: buildScriptForContact(contact, user.full_name),
    history,
  };
}

// ============================================================
// HEALTH
// ============================================================
app.get('/api/health', (_req, res) => {
  const count = db.prepare('SELECT COUNT(*) AS n FROM contacts').get().n;
  res.json({
    ok: true,
    db: 'sqlite-wal',
    contacts: count,
    time: new Date().toISOString(),
  });
});

// ============================================================
// AUTH
// ============================================================
app.get('/api/auth/public-operators', (_req, res) => {
  const operators = db.prepare(`
    SELECT username, full_name, initials, kobo_code
    FROM users
    WHERE role = 'operator' AND active = 1
    ORDER BY kobo_code ASC
  `).all();
  res.json({ operators });
});

app.get('/api/auth/public-summary', (_req, res) => {
  const counts = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'effective' THEN 1 ELSE 0 END) AS effective,
      SUM(CASE WHEN status = 'pending' AND attempts = 0 THEN 1 ELSE 0 END) AS uncalled
    FROM contacts
  `).get();

  const provinces = db.prepare(`
    SELECT
      COALESCE(NULLIF(provincia, ''), 'Sin provincia') AS provincia,
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'effective' THEN 1 ELSE 0 END) AS effective
    FROM contacts
    GROUP BY provincia
    ORDER BY total DESC
  `).all();

  const operators = db.prepare(`
    SELECT u.username, u.full_name, u.initials, u.kobo_code,
      EXISTS(SELECT 1 FROM shifts s WHERE s.operator_username = u.username AND s.ended_at IS NULL) AS onShift
    FROM users u
    WHERE u.role = 'operator' AND u.active = 1
    ORDER BY u.kobo_code ASC
  `).all().map((o) => ({
    ...o,
    onShift: Boolean(o.onShift),
    territoryLabel: TERRITORY_LABELS[o.username] || '',
  }));

  res.json({
    total: counts.total || 0,
    effective: counts.effective || 0,
    uncalled: counts.uncalled || 0,
    provinces,
    operators,
  });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username) {
    return res.status(400).json({ error: 'Selecciona un operador o ingresa supervisión' });
  }
  const user = db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)').get(String(username).trim());
  const { verifyPassword } = require('./src/db');
  if (!user || !user.active) {
    return res.status(401).json({ error: 'Usuario no encontrado o inactivo' });
  }
  if (user.role === 'supervisor') {
    if (!password || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Contraseña de supervisión incorrecta' });
    }
  }

  db.prepare('UPDATE users SET last_seen_at = ? WHERE username = ?').run(new Date().toISOString(), user.username);
  const token = signToken(user);

  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 18,
  });

  const safeUser = {
    username: user.username,
    full_name: user.full_name,
    initials: user.initials,
    role: user.role,
    kobo_code: user.kobo_code,
  };
  res.json({ token, user: safeUser });
});

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie(COOKIE_NAME);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const activeShift = db.prepare(`
    SELECT * FROM shifts WHERE operator_username = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1
  `).get(req.user.username);

  const lockedContact = db.prepare(`
    SELECT * FROM contacts WHERE locked_by = ? AND (locked_until IS NULL OR locked_until >= ?) LIMIT 1
  `).get(req.user.username, new Date().toISOString());

  res.json({
    user: req.user,
    activeShift: activeShift || null,
    activeContact: enrichContactForOperator(lockedContact, req.user),
    settings: {
      kobo_url: getSetting('kobo_url', 'https://ee.kobotoolbox.org/x/DRaxxA3E'),
      max_attempts: Number(getSetting('max_attempts', '3')),
      campaign_goal: Number(getSetting('campaign_goal', '2500')),
    },
  });
});

// ============================================================
// DASHBOARD & MONITOREO EN VIVO
// ============================================================
app.get('/api/quotas', requireAuth, (req, res) => {
  const dateParam = req.query.date ? String(req.query.date).trim() : '';
  res.json(buildQuotasReport(dateParam));
});

app.get('/api/dashboard', requireAuth, (_req, res) => {
  releaseExpiredLocks();
  const settings = getSettingsMap();
  const warnMin = Number(settings.inactivity_warn_min || 15);
  const alertMin = Number(settings.inactivity_alert_min || 30);
  const nowEc = getEcDateTime();
  const quotas = buildQuotasReport(nowEc.dateStr);

  const summary = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'pending' AND attempts = 0 THEN 1 ELSE 0 END) AS uncalled,
      SUM(CASE WHEN status IN ('rescheduled', 'no-answer', 'unreachable') OR (status = 'pending' AND attempts > 0) THEN 1 ELSE 0 END) AS followUp,
      SUM(CASE WHEN status = 'effective' THEN 1 ELSE 0 END) AS effective,
      SUM(CASE WHEN status IN ('refused', 'wrong', 'discarded') THEN 1 ELSE 0 END) AS closedNonEff,
      SUM(CASE WHEN tel_compartido = 1 THEN 1 ELSE 0 END) AS sharedPhone,
      SUM(CASE WHEN estado_kobo = 'Fuera de lista cantones Kobo' THEN 1 ELSE 0 END) AS outOfKobo
    FROM contacts
  `).get();

  const totalCalls = db.prepare('SELECT COUNT(*) AS n FROM call_logs').get().n;
  const todayPrefix = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil' }).format(new Date());

  // Territorio: Provincia -> Cantón
  const territory = db.prepare(`
    SELECT
      COALESCE(NULLIF(provincia, ''), '(Sin provincia)') AS provincia,
      COALESCE(NULLIF(canton, ''), '(Sin cantón)') AS canton,
      estado_kobo,
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'pending' AND attempts = 0 THEN 1 ELSE 0 END) AS uncalled,
      SUM(CASE WHEN status IN ('rescheduled', 'no-answer', 'unreachable') OR (status = 'pending' AND attempts > 0) THEN 1 ELSE 0 END) AS followUp,
      SUM(CASE WHEN status = 'effective' THEN 1 ELSE 0 END) AS effective,
      SUM(CASE WHEN status IN ('refused', 'wrong', 'discarded') THEN 1 ELSE 0 END) AS closedNonEff
    FROM contacts
    GROUP BY provincia, canton, estado_kobo
    ORDER BY provincia, canton
  `).all();

  // Monitor de operadores
  const operators = db.prepare("SELECT username, full_name, initials, kobo_code, active, last_seen_at FROM users WHERE role = 'operator' ORDER BY kobo_code").all();
  const nowMs = Date.now();

  const operatorCards = operators.map((op) => {
    const activeShift = db.prepare(`
      SELECT * FROM shifts WHERE operator_username = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1
    `).get(op.username);

    const lockedContact = db.prepare(`
      SELECT id, participante, provincia, canton, celular FROM contacts WHERE locked_by = ? LIMIT 1
    `).get(op.username);

    const lastCall = db.prepare(`
      SELECT created_at, outcome, contact_id FROM call_logs WHERE operator_username = ? ORDER BY id DESC LIMIT 1
    `).get(op.username);

    const statsAll = db.prepare(`
      SELECT COUNT(*) AS totalCalls, SUM(CASE WHEN outcome = 'effective' THEN 1 ELSE 0 END) AS effectiveCalls
      FROM call_logs WHERE operator_username = ?
    `).get(op.username);

    const statsToday = db.prepare(`
      SELECT COUNT(*) AS callsToday, SUM(CASE WHEN outcome = 'effective' THEN 1 ELSE 0 END) AS effectiveToday
      FROM call_logs WHERE operator_username = ? AND substr(created_at, 1, 10) = ?
    `).get(op.username, todayPrefix);

    let idleMinutes = null;
    let healthStatus = 'offline';
    if (activeShift) {
      const refIso = lastCall && lastCall.created_at > activeShift.started_at
        ? lastCall.created_at
        : activeShift.started_at;
      const refDate = new Date(refIso);
      const refEc = getEcDateTime(refDate);
      let rawIdle = Math.max(0, Math.floor((nowMs - refDate.getTime()) / 60000));
      if (refEc.dateStr === nowEc.dateStr && refEc.hour < 13 && nowEc.hour >= 14) {
        rawIdle = Math.max(0, rawIdle - 60);
      }
      idleMinutes = rawIdle;
      if (nowEc.hour === 13) healthStatus = 'lunch';
      else if (nowEc.hour < 8 || nowEc.hour >= 17) healthStatus = 'after_hours';
      else if (idleMinutes >= alertMin) healthStatus = 'alert';
      else if (idleMinutes >= warnMin) healthStatus = 'warn';
      else healthStatus = 'ok';
    }

    const currentSlot = quotas.slots.find((s) => !s.isLunch && s.hour === nowEc.hour);
    const currentHourCalls = currentSlot ? (currentSlot[op.username === 'operador1' ? 'op1' : 'op2']?.gestiones || 0) : 0;
    const assigned = quotas.assignedSummary[op.username] || {
      assignedTotal: 0,
      assignedRemaining: 0,
      territoryLabel: TERRITORY_LABELS[op.username] || 'General',
    };

    let callsPerHour = 0;
    if (activeShift) {
      const hoursElapsed = Math.max(0.25, (nowMs - new Date(activeShift.started_at).getTime()) / 3600000);
      const shiftCalls = db.prepare('SELECT COUNT(*) AS n FROM call_logs WHERE operator_username = ? AND created_at >= ?').get(op.username, activeShift.started_at).n;
      callsPerHour = Number((shiftCalls / hoursElapsed).toFixed(1));
    }

    return {
      username: op.username,
      full_name: op.full_name,
      initials: op.initials,
      kobo_code: op.kobo_code,
      activeShift: activeShift || null,
      lockedContact: lockedContact || null,
      lastCallAt: lastCall ? lastCall.created_at : null,
      idleMinutes,
      healthStatus,
      totalCalls: statsAll.totalCalls || 0,
      effectiveCalls: statsAll.effectiveCalls || 0,
      callsToday: statsToday.callsToday || 0,
      effectiveToday: statsToday.effectiveToday || 0,
      callsPerHour,
      currentHourCalls,
      hourlyQuota: quotas.hourlyQuota,
      dailyQuota: quotas.dailyQuota,
      assignedTotal: assigned.assignedTotal,
      assignedRemaining: assigned.assignedRemaining,
      territoryLabel: assigned.territoryLabel,
    };
  });

  // Reprogramados pendientes/vencidos
  const rescheduled = db.prepare(`
    SELECT id, participante, provincia, canton, celular, rescheduled_for, last_operator, notes
    FROM contacts
    WHERE status = 'rescheduled'
    ORDER BY rescheduled_for ASC
    LIMIT 25
  `).all();

  // Agregado por provincia para barras apiladas
  const provinces = db.prepare(`
    SELECT
      COALESCE(NULLIF(provincia, ''), '(Sin provincia)') AS provincia,
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'pending' AND attempts = 0 THEN 1 ELSE 0 END) AS uncalled,
      SUM(CASE WHEN status IN ('rescheduled', 'no-answer', 'unreachable') OR (status = 'pending' AND attempts > 0) THEN 1 ELSE 0 END) AS followUp,
      SUM(CASE WHEN status = 'effective' THEN 1 ELSE 0 END) AS effective,
      SUM(CASE WHEN status IN ('refused', 'wrong', 'discarded') THEN 1 ELSE 0 END) AS closedNonEff
    FROM contacts
    GROUP BY provincia
    ORDER BY total DESC
  `).all();

  // Desglose por estado para Donut SVG
  const statusBreakdown = db.prepare(`
    SELECT
      SUM(CASE WHEN status = 'pending' AND attempts = 0 THEN 1 ELSE 0 END) AS uncalled,
      SUM(CASE WHEN status = 'effective' THEN 1 ELSE 0 END) AS effective,
      SUM(CASE WHEN status = 'rescheduled' THEN 1 ELSE 0 END) AS rescheduled,
      SUM(CASE WHEN status = 'no-answer' THEN 1 ELSE 0 END) AS noAnswer,
      SUM(CASE WHEN status = 'unreachable' THEN 1 ELSE 0 END) AS unreachable,
      SUM(CASE WHEN status = 'refused' THEN 1 ELSE 0 END) AS refused,
      SUM(CASE WHEN status = 'wrong' THEN 1 ELSE 0 END) AS wrong,
      SUM(CASE WHEN status = 'discarded' THEN 1 ELSE 0 END) AS discarded
    FROM contacts
  `).get();

  // Actividad reciente
  const recentCalls = db.prepare(`
    SELECT l.id, l.contact_id, c.participante, c.provincia, c.canton, l.operator_name, l.outcome, l.notes, l.created_at
    FROM call_logs l
    JOIN contacts c ON c.id = l.contact_id
    ORDER BY l.id DESC
    LIMIT 10
  `).all();

  res.json({
    summary: { ...summary, totalCalls, goal: Number(settings.campaign_goal || 2500) },
    quotas,
    provinces,
    statusBreakdown,
    territory,
    operators: operatorCards,
    rescheduled,
    recentCalls,
    thresholds: { warnMin, alertMin },
  });
});

// ============================================================
// JORNADAS (SHIFTS)
// ============================================================
app.get('/api/shifts', requireAuth, (req, res) => {
  const rows = req.user.role === 'supervisor'
    ? db.prepare('SELECT * FROM shifts ORDER BY id DESC LIMIT 60').all()
    : db.prepare('SELECT * FROM shifts WHERE operator_username = ? ORDER BY id DESC LIMIT 20').all(req.user.username);
  res.json({ shifts: rows });
});

app.post('/api/shifts/start', requireAuth, (req, res) => {
  const existing = db.prepare(`
    SELECT * FROM shifts WHERE operator_username = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1
  `).get(req.user.username);
  if (existing) return res.json({ shift: existing });

  const now = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO shifts (operator_username, operator_name, started_at, last_activity_at, notes)
    VALUES (?, ?, ?, ?, ?)
  `).run(req.user.username, req.user.full_name, now, now, (req.body && req.body.notes) || '');

  const shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(info.lastInsertRowid);
  res.json({ shift });
});

app.post('/api/shifts/end', requireAuth, (req, res) => {
  const active = db.prepare(`
    SELECT * FROM shifts WHERE operator_username = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1
  `).get(req.user.username);
  if (!active) return res.status(404).json({ error: 'No hay jornada activa' });

  const now = new Date().toISOString();
  withTransaction(() => {
    db.prepare('UPDATE shifts SET ended_at = ?, last_activity_at = ?, closed_by = ? WHERE id = ?')
      .run(now, now, req.user.username, active.id);
    db.prepare('UPDATE contacts SET locked_by = NULL, locked_until = NULL WHERE locked_by = ?')
      .run(req.user.username);
  });

  const updated = db.prepare('SELECT * FROM shifts WHERE id = ?').get(active.id);
  res.json({ shift: updated });
});

app.post('/api/shifts/:id/force-close', requireAuth, requireSupervisor, (req, res) => {
  const shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(Number(req.params.id));
  if (!shift) return res.status(404).json({ error: 'Jornada no encontrada' });
  const now = new Date().toISOString();
  withTransaction(() => {
    db.prepare('UPDATE shifts SET ended_at = ?, closed_by = ? WHERE id = ?')
      .run(now, req.user.username, shift.id);
    db.prepare('UPDATE contacts SET locked_by = NULL, locked_until = NULL WHERE locked_by = ?')
      .run(shift.operator_username);
  });
  res.json({ ok: true });
});

// ============================================================
// COLA INTELIGENTE Y BLOQUEO ANTI-COLISIÓN
// ============================================================
const SIERRA_PRIORITY_SQL = "CASE WHEN provincia IN ('Carchi', 'Imbabura') THEN 0 ELSE 1 END";

app.post('/api/queue/next', requireAuth, (req, res) => {
  const { provincia, canton, onlyRetries } = req.body || {};
  const cooldownHours = Number(getSetting('cooldown_hours', '3'));
  const maxAttempts = Number(getSetting('max_attempts', '3'));

  const result = withTransaction(() => {
    const nowIso = new Date().toISOString();
    const lockUntil = new Date(Date.now() + LOCK_MINUTES * 60000).toISOString();
    const cooldownCutoff = new Date(Date.now() - cooldownHours * 3600000).toISOString();

    // Limpiar locks vencidos
    db.prepare('UPDATE contacts SET locked_by = NULL, locked_until = NULL WHERE locked_until IS NOT NULL AND locked_until < ?').run(nowIso);

    // Si el usuario ya tiene un contacto bloqueado vigente, devolverlo (o liberarlo si pidió solo reintentos y no es reintento)
    const currentLocked = db.prepare(`
      SELECT * FROM contacts WHERE locked_by = ? AND locked_until >= ? LIMIT 1
    `).get(req.user.username, nowIso);
    if (currentLocked) {
      if (!onlyRetries || ['no-answer', 'unreachable'].includes(currentLocked.status)) {
        return currentLocked;
      }
      db.prepare('UPDATE contacts SET locked_by = NULL, locked_until = NULL WHERE locked_by = ?').run(req.user.username);
    }

    const filterClauses = ["locked_by IS NULL", "status NOT IN ('effective', 'refused', 'wrong', 'discarded')", 'attempts < ?'];
    const params = [maxAttempts];
    if (req.user.role === 'operator') {
      filterClauses.push('assigned_to = ?');
      params.push(req.user.username);
    }
    if (provincia) {
      filterClauses.push('provincia = ?');
      params.push(provincia);
    }
    if (canton) {
      filterClauses.push('canton = ?');
      params.push(canton);
    }
    const whereBase = filterClauses.join(' AND ');

    let candidate = null;

    if (onlyRetries) {
      candidate = db.prepare(`
        SELECT * FROM contacts
        WHERE ${whereBase}
          AND status IN ('no-answer', 'unreachable')
        ORDER BY ${SIERRA_PRIORITY_SQL}, attempts ASC, last_attempt_at ASC, id ASC
        LIMIT 1
      `).get(...params);
    } else {
      // 1. Sierra (Carchi e Imbabura) sin llamar
      candidate = db.prepare(`
        SELECT * FROM contacts
        WHERE ${whereBase}
          AND provincia IN ('Carchi', 'Imbabura')
          AND status = 'pending' AND attempts = 0
        ORDER BY
          CASE WHEN estado_kobo = 'Válido en Kobo' THEN 0 ELSE 1 END,
          id ASC
        LIMIT 1
      `).get(...params);

      // 2. Sierra en reintento tras enfriamiento
      if (!candidate) {
        candidate = db.prepare(`
          SELECT * FROM contacts
          WHERE ${whereBase}
            AND provincia IN ('Carchi', 'Imbabura')
            AND status IN ('no-answer', 'unreachable', 'pending')
            AND (last_attempt_at IS NULL OR last_attempt_at <= ?)
          ORDER BY attempts ASC, last_attempt_at ASC, id ASC
          LIMIT 1
        `).get(...params, cooldownCutoff);
      }

      // 3. Costa sin llamar (priorizando los válidos en Kobo)
      if (!candidate) {
        candidate = db.prepare(`
          SELECT * FROM contacts
          WHERE ${whereBase}
            AND status = 'pending' AND attempts = 0
          ORDER BY
            CASE WHEN estado_kobo = 'Válido en Kobo' THEN 0 ELSE 1 END,
            id ASC
          LIMIT 1
        `).get(...params);
      }

      // 4. Costa en reintento tras enfriamiento
      if (!candidate) {
        candidate = db.prepare(`
          SELECT * FROM contacts
          WHERE ${whereBase}
            AND status IN ('no-answer', 'unreachable', 'pending')
            AND (last_attempt_at IS NULL OR last_attempt_at <= ?)
          ORDER BY attempts ASC, last_attempt_at ASC, id ASC
          LIMIT 1
        `).get(...params, cooldownCutoff);
      }

      // 5. Reprogramados (Sierra primero, luego fecha)
      if (!candidate) {
        candidate = db.prepare(`
          SELECT * FROM contacts
          WHERE ${whereBase}
            AND status = 'rescheduled'
            AND (rescheduled_for IS NULL OR rescheduled_for = '' OR rescheduled_for <= ?)
          ORDER BY ${SIERRA_PRIORITY_SQL}, rescheduled_for ASC, id ASC
          LIMIT 1
        `).get(...params, nowIso);
      }
    }

    if (!candidate) return null;

    db.prepare('UPDATE contacts SET locked_by = ?, locked_until = ? WHERE id = ?')
      .run(req.user.username, lockUntil, candidate.id);

    return db.prepare('SELECT * FROM contacts WHERE id = ?').get(candidate.id);
  });

  if (!result) {
    return res.json({ contact: null, message: 'No hay contactos disponibles con los filtros actuales' });
  }
  res.json({ contact: enrichContactForOperator(result, req.user) });
});

app.post('/api/queue/release', requireAuth, (req, res) => {
  db.prepare('UPDATE contacts SET locked_by = NULL, locked_until = NULL WHERE locked_by = ?').run(req.user.username);
  res.json({ ok: true });
});

app.get('/api/queue/overview', requireAuth, (req, res) => {
  releaseExpiredLocks();
  const { provincia, canton } = req.query;
  const isOp = req.user.role === 'operator';
  const clauses = ["locked_by IS NULL", "status = 'pending'", 'attempts = 0'];
  const params = [];
  if (isOp) {
    clauses.push('assigned_to = ?');
    params.push(req.user.username);
  }
  if (provincia) {
    clauses.push('provincia = ?');
    params.push(provincia);
  }
  if (canton) {
    clauses.push('canton = ?');
    params.push(canton);
  }

  const reschedExtra = isOp ? 'AND assigned_to = ?' : '';
  const reschedParams = isOp ? [req.user.username, req.user.username] : [req.user.username];
  const rescheduled = db.prepare(`
    SELECT id, participante, provincia, canton, barrio, celular, rescheduled_for, notes
    FROM contacts
    WHERE status = 'rescheduled' AND (locked_by IS NULL OR locked_by = ?) ${reschedExtra}
    ORDER BY ${SIERRA_PRIORITY_SQL}, rescheduled_for ASC, id ASC
    LIMIT 8
  `).all(...reschedParams);

  const upcoming = db.prepare(`
    SELECT id, participante, provincia, canton, barrio, celular, tel_compartido, estado_kobo
    FROM contacts
    WHERE ${clauses.join(' AND ')}
    ORDER BY ${SIERRA_PRIORITY_SQL}, CASE WHEN estado_kobo = 'Válido en Kobo' THEN 0 ELSE 1 END, id ASC
    LIMIT 6
  `).all(...params);

  const maxAttempts = Number(getSetting('max_attempts', '3'));
  const retryClauses = ["status IN ('no-answer', 'unreachable')", 'attempts < ?', '(locked_by IS NULL OR locked_by = ?)'];
  const retryParams = [maxAttempts, req.user.username];
  if (isOp) {
    retryClauses.push('assigned_to = ?');
    retryParams.push(req.user.username);
  }
  if (provincia) {
    retryClauses.push('provincia = ?');
    retryParams.push(provincia);
  }
  if (canton) {
    retryClauses.push('canton = ?');
    retryParams.push(canton);
  }
  const retries = db.prepare(`
    SELECT id, participante, provincia, canton, barrio, celular, status, attempts, last_attempt_at, notes
    FROM contacts
    WHERE ${retryClauses.join(' AND ')}
    ORDER BY ${SIERRA_PRIORITY_SQL}, attempts ASC, last_attempt_at ASC, id ASC
    LIMIT 40
  `).all(...retryParams);

  const nowEc = getEcDateTime();
  const todayPrefix = nowEc.dateStr;
  const todayLogs = db.prepare(`
    SELECT l.id, l.contact_id, c.participante, c.canton, c.status AS current_status, c.attempts, l.outcome, l.notes, l.created_at
    FROM call_logs l
    JOIN contacts c ON c.id = l.contact_id
    WHERE l.id IN (
      SELECT MAX(id)
      FROM call_logs
      WHERE operator_username = ? AND substr(created_at, 1, 10) = ?
      GROUP BY contact_id
    )
    ORDER BY l.id DESC
    LIMIT 40
  `).all(req.user.username, todayPrefix);

  const quotas = buildQuotasReport(todayPrefix);
  const opSlotKey = req.user.username === 'operador1' ? 'op1' : 'op2';
  const currentSlot = quotas.slots.find((s) => !s.isLunch && s.hour === nowEc.hour);
  const currentHourCalls = currentSlot ? (currentSlot[opSlotKey]?.gestiones || 0) : 0;
  const todayDayCalls = quotas.dailyTotals[opSlotKey]?.gestiones || 0;
  const todayDayEff = quotas.dailyTotals[opSlotKey]?.efectivas || 0;
  let assignedInfo = quotas.assignedSummary[req.user.username];
  if (!assignedInfo) {
    const supTotals = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status NOT IN ('effective', 'refused', 'wrong', 'discarded') THEN 1 ELSE 0 END) AS remaining
      FROM contacts
    `).get();
    assignedInfo = {
      assignedTotal: supTotals?.total || 0,
      assignedRemaining: supTotals?.remaining || 0,
      territoryLabel: 'Toda la base',
    };
  }
  const assignedProvinces = isOp
    ? db.prepare("SELECT DISTINCT provincia FROM contacts WHERE assigned_to = ? AND provincia != '' ORDER BY provincia").all(req.user.username).map((r) => r.provincia)
    : ['Manabí', 'Esmeraldas', 'Imbabura', 'Carchi'];

  res.json({
    rescheduled,
    retries,
    maxAttempts,
    upcoming,
    todayLogs,
    todayCallsCount: todayDayCalls,
    todayEffectiveCount: todayDayEff,
    currentHourSlotLabel: currentSlot ? currentSlot.label : (nowEc.hour === 13 ? '13h00 - 14h00 (Almuerzo)' : 'Fuera de horario'),
    currentHourCalls,
    hourlyQuota: quotas.hourlyQuota,
    dailyQuota: quotas.dailyQuota,
    isLunch: nowEc.hour === 13,
    assignedTotal: assignedInfo.assignedTotal,
    assignedRemaining: assignedInfo.assignedRemaining,
    territoryLabel: assignedInfo.territoryLabel,
    assignedProvinces,
  });
});

app.post('/api/contacts/:id/lock', requireAuth, (req, res) => {
  const contactId = req.params.id;
  const out = withTransaction(() => {
    const nowIso = new Date().toISOString();
    const lockUntil = new Date(Date.now() + LOCK_MINUTES * 60000).toISOString();
    db.prepare('UPDATE contacts SET locked_by = NULL, locked_until = NULL WHERE locked_until IS NOT NULL AND locked_until < ?').run(nowIso);

    const c = db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
    if (!c) return { status: 404, error: 'Contacto no encontrado' };
    if (CLOSED_STATUSES.has(c.status)) return { status: 409, error: 'Este contacto ya está cerrado' };
    if (c.locked_by && c.locked_by !== req.user.username) {
      return { status: 409, error: `Contacto en gestión por ${c.locked_by}` };
    }

    db.prepare('UPDATE contacts SET locked_by = NULL, locked_until = NULL WHERE locked_by = ?').run(req.user.username);
    db.prepare('UPDATE contacts SET locked_by = ?, locked_until = ? WHERE id = ?').run(req.user.username, lockUntil, contactId);
    return { status: 200, contact: db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId) };
  });

  if (out.error) return res.status(out.status).json({ error: out.error });
  res.json({ contact: enrichContactForOperator(out.contact, req.user) });
});

app.post('/api/contacts/:id/kobo-opened', requireAuth, (req, res) => {
  const now = new Date().toISOString();
  db.prepare('UPDATE contacts SET kobo_opened_at = ?, updated_at = ? WHERE id = ?').run(now, now, req.params.id);
  res.json({ ok: true, kobo_opened_at: now });
});

// ============================================================
// REGISTRO DE LLAMADAS
// ============================================================
app.post('/api/calls', requireAuth, (req, res) => {
  const {
    contactId,
    outcome,
    notes,
    rescheduledFor,
    durationSec,
    cantonConfirmed,
    barrioConfirmed,
    koboOpened,
  } = req.body || {};

  const allowedOutcomes = new Set(['effective', 'rescheduled', 'no-answer', 'unreachable', 'refused', 'wrong']);
  if (!contactId || !allowedOutcomes.has(outcome)) {
    return res.status(400).json({ error: 'Parámetros inválidos (contactId / outcome)' });
  }

  const maxAttempts = Number(getSetting('max_attempts', '3'));

  const result = withTransaction(() => {
    const contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
    if (!contact) return { status: 404, error: 'Contacto no encontrado' };
    if (contact.status === 'effective') {
      return { status: 409, error: 'Este contacto ya tiene encuesta efectiva registrada' };
    }

    const now = new Date().toISOString();
    const attemptNumber = (contact.attempts || 0) + 1;
    const shouldDiscard = attemptNumber >= maxAttempts && !['effective', 'refused', 'wrong'].includes(outcome);
    const nextStatus = shouldDiscard ? 'discarded' : outcome;

    const nextCanton = cantonConfirmed !== undefined && String(cantonConfirmed).trim() !== ''
      ? String(cantonConfirmed).trim()
      : contact.canton;
    const nextBarrio = barrioConfirmed !== undefined && String(barrioConfirmed).trim() !== ''
      ? String(barrioConfirmed).trim()
      : contact.barrio;

    db.prepare(`
      INSERT INTO call_logs (
        contact_id, operator_username, operator_name, kobo_code, attempt_number,
        outcome, duration_sec, rescheduled_for, notes, canton_confirmed, barrio_confirmed,
        kobo_opened, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      contact.id,
      req.user.username,
      req.user.full_name,
      req.user.kobo_code,
      attemptNumber,
      outcome,
      Number(durationSec || 0),
      rescheduledFor || '',
      String(notes || '').trim(),
      nextCanton,
      nextBarrio,
      koboOpened ? 1 : 0,
      now
    );

    db.prepare(`
      UPDATE contacts
      SET status = ?,
          attempts = ?,
          last_outcome = ?,
          last_attempt_at = ?,
          last_operator = ?,
          rescheduled_for = ?,
          notes = ?,
          canton = ?,
          barrio = ?,
          locked_by = NULL,
          locked_until = NULL,
          updated_at = ?
      WHERE id = ?
    `).run(
      nextStatus,
      attemptNumber,
      outcome,
      now,
      req.user.username,
      outcome === 'rescheduled' ? (rescheduledFor || '') : '',
      String(notes || '').trim(),
      nextCanton,
      nextBarrio,
      now,
      contact.id
    );

    db.prepare('UPDATE shifts SET last_activity_at = ? WHERE operator_username = ? AND ended_at IS NULL')
      .run(now, req.user.username);

    return {
      status: 200,
      contact: db.prepare('SELECT * FROM contacts WHERE id = ?').get(contact.id),
    };
  });

  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json({ ok: true, contact: result.contact });
});

// ============================================================
// CONTACTOS E HISTORIAL
// ============================================================
app.get('/api/contacts', requireAuth, (req, res) => {
  const { q, provincia, canton, status, estado_kobo, tel_compartido, fase, assigned_to, limit = '100', offset = '0' } = req.query;
  const clauses = [];
  const params = [];

  if (assigned_to) {
    clauses.push('assigned_to = ?');
    params.push(assigned_to);
  }

  if (q) {
    const like = `%${String(q).trim()}%`;
    clauses.push('(id LIKE ? OR participante LIKE ? OR celular LIKE ? OR barrio LIKE ? OR curso LIKE ?)');
    params.push(like, like, like, like, like);
  }
  if (provincia) {
    clauses.push('provincia = ?');
    params.push(provincia);
  }
  if (canton) {
    if (canton === '(Sin cantón)') clauses.push("(canton IS NULL OR canton = '')");
    else {
      clauses.push('canton = ?');
      params.push(canton);
    }
  }
  if (status) {
    if (status === 'uncalled') clauses.push("status = 'pending' AND attempts = 0");
    else if (status === 'follow_up') clauses.push("(status IN ('rescheduled', 'no-answer', 'unreachable') OR (status = 'pending' AND attempts > 0))");
    else {
      clauses.push('status = ?');
      params.push(status);
    }
  }
  if (estado_kobo) {
    clauses.push('estado_kobo = ?');
    params.push(estado_kobo);
  }
  if (tel_compartido === '1') {
    clauses.push('tel_compartido = 1');
  }
  if (fase) {
    clauses.push('fase LIKE ?');
    params.push(`%${fase}%`);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM contacts ${where}`).get(...params).n;
  const rows = db.prepare(`
    SELECT * FROM contacts ${where}
    ORDER BY
      CASE WHEN status = 'rescheduled' THEN 0 WHEN status = 'pending' AND attempts = 0 THEN 1 WHEN status = 'effective' THEN 3 ELSE 2 END,
      id ASC
    LIMIT ? OFFSET ?
  `).all(...params, Math.min(Number(limit) || 100, 500), Number(offset) || 0);

  res.json({ total, contacts: rows });
});

app.patch('/api/contacts/:id', requireAuth, (req, res) => {
  const { canton, barrio, celular, celular_alt, notes, assigned_to } = req.body || {};
  const existing = db.prepare('SELECT * FROM contacts WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Contacto no encontrado' });

  const now = new Date().toISOString();
  const nextCanton = canton !== undefined ? String(canton).trim() : existing.canton;
  const nextBarrio = barrio !== undefined ? String(barrio).trim() : existing.barrio;
  const nextCel = celular !== undefined && String(celular).trim() ? String(celular).trim() : existing.celular;
  const nextAlt = celular_alt !== undefined ? String(celular_alt).trim() : existing.celular_alt;
  const nextNotes = notes !== undefined ? String(notes).trim() : existing.notes;
  const nextAssigned = (assigned_to !== undefined && req.user.role === 'supervisor')
    ? String(assigned_to).trim()
    : existing.assigned_to;

  db.prepare(`
    UPDATE contacts
    SET canton = ?, barrio = ?, celular = ?, celular_alt = ?, notes = ?, assigned_to = ?, updated_at = ?
    WHERE id = ?
  `).run(nextCanton, nextBarrio, nextCel, nextAlt, nextNotes, nextAssigned, now, existing.id);

  res.json({ contact: enrichContactForOperator(db.prepare('SELECT * FROM contacts WHERE id = ?').get(existing.id), req.user) });
});

app.post('/api/contacts/:id/reopen', requireAuth, requireSupervisor, (req, res) => {
  const existing = db.prepare('SELECT * FROM contacts WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Contacto no encontrado' });

  const now = new Date().toISOString();
  withTransaction(() => {
    db.prepare(`
      UPDATE contacts
      SET status = 'pending', attempts = 0, rescheduled_for = '', locked_by = NULL, locked_until = NULL, updated_at = ?
      WHERE id = ?
    `).run(now, existing.id);

    db.prepare(`
      INSERT INTO call_logs (contact_id, operator_username, operator_name, kobo_code, attempt_number, outcome, notes, created_at)
      VALUES (?, ?, ?, ?, 0, 'reopened', 'Reabierto por supervisión', ?)
    `).run(existing.id, req.user.username, req.user.full_name, req.user.kobo_code, now);
  });
  res.json({ ok: true });
});

app.get('/api/history', requireAuth, (req, res) => {
  const { operator, outcome, q, limit = '150' } = req.query;
  const clauses = [];
  const params = [];
  if (req.user.role === 'operator') {
    clauses.push('l.operator_username = ?');
    params.push(req.user.username);
  } else if (operator) {
    clauses.push('l.operator_username = ?');
    params.push(operator);
  }
  if (outcome) {
    clauses.push('l.outcome = ?');
    params.push(outcome);
  }
  if (q) {
    const like = `%${String(q).trim()}%`;
    clauses.push('(l.contact_id LIKE ? OR c.participante LIKE ? OR c.canton LIKE ? OR l.notes LIKE ?)');
    params.push(like, like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT l.*, c.participante, c.provincia, c.canton, c.barrio, c.celular
    FROM call_logs l
    JOIN contacts c ON c.id = l.contact_id
    ${where}
    ORDER BY l.id DESC
    LIMIT ?
  `).all(...params, Math.min(Number(limit) || 150, 500));

  res.json({ history: rows });
});

// ============================================================
// EQUIPO Y CONFIGURACIÓN (SUPERVISOR)
// ============================================================
app.get('/api/team', requireAuth, (_req, res) => {
  const users = db.prepare('SELECT username, full_name, initials, role, kobo_code, active, last_seen_at FROM users ORDER BY role DESC, kobo_code ASC').all();
  res.json({ users });
});

app.patch('/api/team/:username', requireAuth, requireSupervisor, (req, res) => {
  const { full_name, kobo_code, password, active } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });

  const nextName = full_name ? String(full_name).trim() : user.full_name;
  const nextInitials = nextName.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || user.initials;
  const nextCode = kobo_code !== undefined ? Number(kobo_code) : user.kobo_code;
  const nextActive = active !== undefined ? (active ? 1 : 0) : user.active;
  const nextHash = password && String(password).trim() ? hashPassword(String(password).trim()) : user.password_hash;

  db.prepare(`
    UPDATE users SET full_name = ?, initials = ?, kobo_code = ?, active = ?, password_hash = ?
    WHERE username = ?
  `).run(nextName, nextInitials, nextCode, nextActive, nextHash, user.username);

  res.json({
    user: db.prepare('SELECT username, full_name, initials, role, kobo_code, active, last_seen_at FROM users WHERE username = ?').get(user.username),
  });
});

app.get('/api/settings', requireAuth, requireSupervisor, (_req, res) => {
  const s = getSettingsMap();
  delete s.auth_secret;
  res.json({ settings: s });
});

app.patch('/api/settings', requireAuth, requireSupervisor, (req, res) => {
  const allowed = ['kobo_url', 'max_attempts', 'cooldown_hours', 'inactivity_warn_min', 'inactivity_alert_min', 'campaign_goal', 'hourly_quota', 'daily_quota', 'campaign_days'];
  const upd = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  withTransaction(() => {
    for (const k of allowed) {
      if (req.body && req.body[k] !== undefined) {
        upd.run(k, String(req.body[k]).trim());
      }
    }
  });
  const s = getSettingsMap();
  delete s.auth_secret;
  res.json({ settings: s });
});

// ============================================================
// IMPORTACIÓN, CONCILIACIÓN KOBO, EXPORTACIÓN Y BACKUP
// ============================================================
app.post('/api/import/xlsx', requireAuth, requireSupervisor, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Adjunta un archivo .xlsx' });
    const summary = await importContactsWorkbook(req.file.buffer, db);
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/kobo/reconcile', requireAuth, requireSupervisor, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Adjunta el archivo .xlsx exportado de Kobo' });
    const report = await reconcileKoboWorkbook(req.file.buffer, db);
    res.json({ ok: true, report });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/export/xlsx', requireAuth, async (_req, res) => {
  try {
    const buffer = await exportReportWorkbook(db);
    const dateTag = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Reporte_CallCenter_ProCohesion_OE2_${dateTag}.xlsx"`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/backup/json', requireAuth, requireSupervisor, (_req, res) => {
  const snapshot = exportBackupSnapshot();
  const dateTag = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="backup_procohesion_oe2_${dateTag}.json"`);
  res.send(JSON.stringify(snapshot, null, 2));
});

app.get('/api/backup/sqlite', requireAuth, requireSupervisor, (_req, res) => {
  const dbPath = checkpointDatabase();
  const dateTag = new Date().toISOString().slice(0, 10);
  res.download(dbPath, `procohesion_oe2_${dateTag}.sqlite`);
});

app.post('/api/admin/reset-campaign', requireAuth, requireSupervisor, (req, res) => {
  if (!req.body || req.body.confirm !== 'LIMPIAR_BASE') {
    return res.status(400).json({ error: 'Confirmación requerida: { "confirm": "LIMPIAR_BASE" }' });
  }
  const nowIso = new Date().toISOString();
  const contacts = withTransaction(() => {
    db.prepare('DELETE FROM call_logs').run();
    db.prepare('DELETE FROM shifts').run();
    try {
      db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('call_logs', 'shifts')").run();
    } catch (_) {}
    db.prepare(`
      UPDATE contacts
      SET status = 'pending',
          attempts = 0,
          last_outcome = NULL,
          last_attempt_at = NULL,
          last_operator = NULL,
          rescheduled_for = NULL,
          notes = NULL,
          kobo_opened_at = NULL,
          kobo_verified = 0,
          locked_by = NULL,
          locked_until = NULL,
          updated_at = ?
    `).run(nowIso);
    return db.prepare('SELECT COUNT(*) AS n FROM contacts').get().n;
  });
  checkpointDatabase();
  res.json({ ok: true, contacts, callLogs: 0, shifts: 0 });
});

// Fallback SPA
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Call Center ProCohesión OE2 escuchando en http://localhost:${PORT}`);
});
