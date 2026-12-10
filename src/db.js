const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STATE_DIR = process.env.STATE_DIR || DATA_DIR;
const DB_PATH = path.join(STATE_DIR, 'procohesion_oe2.sqlite');
const SEED_PATH = path.join(DATA_DIR, 'seed_contacts.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(STATE_DIR)) fs.mkdirSync(STATE_DIR, { recursive: true });

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    initials TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('supervisor', 'operator')),
    kobo_code INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    last_seen_at TEXT
  );

  CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    fase TEXT,
    curso TEXT,
    provincia TEXT,
    canton TEXT,
    barrio TEXT,
    participante TEXT NOT NULL,
    correo TEXT,
    celular TEXT NOT NULL,
    celular_alt TEXT,
    inicio TEXT,
    fin TEXT,
    tel_compartido INTEGER NOT NULL DEFAULT 0,
    tel_compartido_con TEXT,
    estado_kobo TEXT,
    obs_depuracion TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_outcome TEXT,
    last_attempt_at TEXT,
    last_operator TEXT,
    rescheduled_for TEXT,
    notes TEXT,
    kobo_opened_at TEXT,
    kobo_verified INTEGER NOT NULL DEFAULT 0,
    locked_by TEXT,
    locked_until TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS call_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id TEXT NOT NULL REFERENCES contacts(id),
    operator_username TEXT NOT NULL,
    operator_name TEXT NOT NULL,
    kobo_code INTEGER,
    attempt_number INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    duration_sec INTEGER DEFAULT 0,
    rescheduled_for TEXT,
    notes TEXT,
    canton_confirmed TEXT,
    barrio_confirmed TEXT,
    kobo_opened INTEGER DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS shifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_username TEXT NOT NULL,
    operator_name TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    last_activity_at TEXT NOT NULL,
    notes TEXT,
    closed_by TEXT
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_contacts_status ON contacts(status);
  CREATE INDEX IF NOT EXISTS idx_contacts_terr ON contacts(provincia, canton);
  CREATE INDEX IF NOT EXISTS idx_contacts_locked ON contacts(locked_by, locked_until);
  CREATE INDEX IF NOT EXISTS idx_call_logs_contact ON call_logs(contact_id);
  CREATE INDEX IF NOT EXISTS idx_call_logs_operator ON call_logs(operator_username, created_at);
  CREATE INDEX IF NOT EXISTS idx_shifts_operator ON shifts(operator_username, ended_at);
`);

function withTransaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch (_) {}
    throw err;
  }
}

function seedInitialData() {
  const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (userCount === 0) {
    const insUser = db.prepare(`
      INSERT INTO users (username, password_hash, full_name, initials, role, kobo_code, active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    withTransaction(() => {
      insUser.run('supervisor', hashPassword(process.env.SUPERVISOR_PASS || 'cs2026'), 'Alejandro · Supervisor', 'AS', 'supervisor', 99);
      insUser.run('operador1', hashPassword(process.env.OP1_PASS || 'op12026'), 'Darwin Olivo', 'DO', 'operator', 1);
      insUser.run('operador2', hashPassword(process.env.OP2_PASS || 'op22026'), 'Tatiana Pasquel', 'TP', 'operator', 2);
    });
  }

  const settingCount = db.prepare('SELECT COUNT(*) AS n FROM settings').get().n;
  if (settingCount === 0) {
    const insSet = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
    withTransaction(() => {
      insSet.run('kobo_url', 'https://ee.kobotoolbox.org/x/DRaxxA3E');
      insSet.run('max_attempts', '3');
      insSet.run('cooldown_hours', '3');
      insSet.run('inactivity_warn_min', '15');
      insSet.run('inactivity_alert_min', '30');
      insSet.run('campaign_goal', '2500');
      insSet.run('auth_secret', process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex'));
    });
  }

  const contactCount = db.prepare('SELECT COUNT(*) AS n FROM contacts').get().n;
  if (contactCount === 0 && fs.existsSync(SEED_PATH)) {
    const seed = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
    const now = new Date().toISOString();
    const insContact = db.prepare(`
      INSERT INTO contacts (
        id, fase, curso, provincia, canton, barrio, participante, correo,
        celular, celular_alt, inicio, fin, tel_compartido, tel_compartido_con,
        estado_kobo, obs_depuracion, status, attempts, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
    `);
    withTransaction(() => {
      for (const c of seed) {
        insContact.run(
          c.id,
          c.fase || '',
          c.curso || '',
          c.provincia || '',
          c.canton || '',
          c.barrio || '',
          c.participante,
          c.correo || '',
          c.celular,
          c.celular_alt || '',
          c.inicio || '',
          c.fin || '',
          c.tel_compartido ? 1 : 0,
          c.tel_compartido_con || '',
          c.estado_kobo || 'Válido en Kobo',
          c.obs_depuracion || '',
          now,
          now
        );
      }
    });
  }
}

function assignOperatorForTerritory(provincia, canton) {
  const p = String(provincia || '').trim();
  const c = String(canton || '').trim();
  if (p === 'Manabí' || p === 'Carchi' || (p === 'Imbabura' && c === 'Otavalo')) {
    return 'operador1';
  }
  if (p === 'Esmeraldas' || (p === 'Imbabura' && c === 'Ibarra')) {
    return 'operador2';
  }
  return 'operador1';
}

function runMigrations() {
  const cols = db.prepare('PRAGMA table_info(contacts)').all().map((r) => r.name);
  if (!cols.includes('assigned_to')) {
    db.exec("ALTER TABLE contacts ADD COLUMN assigned_to TEXT NOT NULL DEFAULT ''");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_assigned ON contacts(assigned_to, status)');

  const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  withTransaction(() => {
    insSetting.run('hourly_quota', '5');
    insSetting.run('daily_quota', '40');
    insSetting.run('campaign_days', '6');
  });

  const assignedCount = db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE assigned_to != ''").get().n;
  if (assignedCount === 0) {
    const all = db.prepare('SELECT id, provincia, canton FROM contacts ORDER BY id').all();
    const upd = db.prepare('UPDATE contacts SET assigned_to = ? WHERE id = ?');
    withTransaction(() => {
      for (const row of all) {
        upd.run(assignOperatorForTerritory(row.provincia, row.canton), row.id);
      }
    });
  }
}

seedInitialData();
runMigrations();

function getSettingsMap() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function exportBackupSnapshot() {
  const settings = getSettingsMap();
  delete settings.auth_secret;
  return {
    exportedAt: new Date().toISOString(),
    campaign: 'ProCohesión · OE2 (Clima Social & GIZ)',
    settings,
    users: db.prepare('SELECT username, full_name, initials, role, kobo_code, active, last_seen_at FROM users').all(),
    contacts: db.prepare('SELECT * FROM contacts ORDER BY id').all(),
    call_logs: db.prepare('SELECT * FROM call_logs ORDER BY id DESC').all(),
    shifts: db.prepare('SELECT * FROM shifts ORDER BY id DESC').all(),
  };
}

function checkpointDatabase() {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  return DB_PATH;
}

module.exports = {
  db,
  DB_PATH,
  STATE_DIR,
  hashPassword,
  verifyPassword,
  withTransaction,
  getSettingsMap,
  getSetting,
  assignOperatorForTerritory,
  exportBackupSnapshot,
  checkpointDatabase,
};
