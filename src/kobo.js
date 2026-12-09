const ExcelJS = require('exceljs');

const PROVINCE_CODE_MAP = {
  manabi: '100',
  esmeraldas: '200',
  carchi: '300',
  imbabura: '400',
};

const CANTON_CODE_MAP = {
  tulcan: '1',
  bolivar: '2',
  montufar: '3',
  'san lorenzo': '4',
  'eloy alfaro': '5',
  rioverde: '6',
  ibarra: '7',
  otavalo: '8',
  portoviejo: '9',
  manta: '10',
  esmeraldas: '11',
};

const CODE_TO_PROVINCE = {
  '100': 'Manabí',
  '200': 'Esmeraldas',
  '300': 'Carchi',
  '400': 'Imbabura',
  manabi: 'Manabí',
  esmeraldas: 'Esmeraldas',
  carchi: 'Carchi',
  imbabura: 'Imbabura',
};

const CODE_TO_CANTON = {
  '1': 'Tulcán',
  '2': 'Bolívar',
  '3': 'Montúfar',
  '4': 'San Lorenzo',
  '5': 'Eloy Alfaro',
  '6': 'Rioverde',
  '7': 'Ibarra',
  '8': 'Otavalo',
  '9': 'Portoviejo',
  '10': 'Manta',
  '11': 'Esmeraldas',
};

const NON_RESIDENTIAL_BARRIOS = new Set(['institución', 'institucion', 'universidad', 'municipal']);

function normKey(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function buildPrefilledKoboUrl(baseUrl, contact, koboCode) {
  const cleanBase = String(baseUrl || 'https://ee.kobotoolbox.org/x/DRaxxA3E').split('?')[0];
  const params = new URLSearchParams();

  if (koboCode && Number(koboCode) > 0) {
    params.set('d[codencu]', String(Number(koboCode)));
  }

  const pCode = PROVINCE_CODE_MAP[normKey(contact.provincia)];
  if (pCode) {
    params.set('d[group_he12h69/p4]', pCode);
  }

  const cCode = CANTON_CODE_MAP[normKey(contact.canton)];
  if (cCode && pCode) {
    params.set('d[group_he12h69/p5]', cCode);
  }

  const barrio = String(contact.barrio || '').trim();
  if (barrio && !NON_RESIDENTIAL_BARRIOS.has(normKey(barrio))) {
    params.set('d[group_he12h69/p6]', barrio);
  }

  const qs = params.toString();
  return qs ? `${cleanBase}?${qs}` : cleanBase;
}

function buildScriptForContact(contact, operatorName) {
  const nombre = contact.participante || '(nombre del participante)';
  const op = operatorName || '(nombre del operador/a)';
  const curso = contact.curso ? contact.curso.split(' | ')[0] : 'actividades del proyecto';
  return {
    greeting: `Buenos días/tardes, ¿me comunico con ${nombre}?`,
    intro: `Mi nombre es ${op} y formo parte del equipo de Clima Social, firma consultora que está apoyando al Programa ProCohesión de la Cooperación Alemana – GIZ.`,
    icebreaker: `Le llamamos porque usted participó en ${curso}. Como parte de las actividades del Programa junto con diferentes organizaciones, nos interesa conocer su opinión sobre la convivencia, la participación y las relaciones entre las personas de su barrio o comunidad.`,
    closingNote: `La encuesta dura aprox. 7 minutos. Su participación es voluntaria y confidencial (no solicitamos datos personales).`,
  };
}

function cellText(val) {
  if (val && typeof val === 'object') {
    return String(val.text || val.result || val.hyperlink || '').trim();
  }
  return String(val ?? '').replace(/\u00a0/g, ' ').trim();
}

async function reconcileKoboWorkbook(buffer, db) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('El archivo Excel de Kobo no contiene hojas');

  const headerRow = ws.getRow(1);
  const headers = {};
  headerRow.eachCell((cell, colNum) => {
    const raw = cellText(cell.value);
    const k = normKey(raw);
    headers[colNum] = { raw, k };
  });

  const findCol = (patterns) => {
    for (const [colNum, info] of Object.entries(headers)) {
      if (patterns.some((p) => info.k.includes(p) || info.raw.toLowerCase().includes(p))) {
        return Number(colNum);
      }
    }
    return null;
  };

  const colCod = findCol(['codencu', 'codigo de encuestador', 'código de encuestador']);
  const colConsent = findCol(['consent', 'colaboracion', 'colaboración']);
  const colProv = findCol(['group_he12h69/p4', '4. ¿en que provincia', '4. ¿en qué provincia', 'provincia']);
  const colCanton = findCol(['group_he12h69/p5', '5. ¿cual es el canton', '5. ¿cuál es el cantón', 'canton', 'cantón']);

  let totalKoboRows = 0;
  let validKoboRows = 0;
  let rejectedConsent = 0;
  const koboByCode = {};
  const koboByTerr = {};

  ws.eachRow((row, rowNum) => {
    if (rowNum === 1) return;
    const vals = [];
    row.eachCell((c) => vals.push(cellText(c.value)));
    if (!vals.some(Boolean)) return;
    totalKoboRows += 1;

    const consentVal = colConsent ? normKey(cellText(row.getCell(colConsent).value)) : '1';
    const isValidConsent = !colConsent || consentVal === '1' || consentVal === 'si' || consentVal === 'sí';
    if (!isValidConsent) {
      rejectedConsent += 1;
      return;
    }

    validKoboRows += 1;
    const cod = colCod ? cellText(row.getCell(colCod).value).replace(/\.0$/, '') : 'Sin código';
    koboByCode[cod] = (koboByCode[cod] || 0) + 1;

    const rawProv = colProv ? cellText(row.getCell(colProv).value) : '';
    const rawCant = colCanton ? cellText(row.getCell(colCanton).value) : '';
    const prov = CODE_TO_PROVINCE[normKey(rawProv)] || rawProv || 'Sin provincia';
    const canton = CODE_TO_CANTON[normKey(rawCant)] || rawCant || 'Sin cantón';
    const tKey = `${prov} · ${canton}`;
    koboByTerr[tKey] = (koboByTerr[tKey] || 0) + 1;
  });

  // Comparar contra Call Center SQLite
  const users = db.prepare("SELECT username, full_name, kobo_code FROM users WHERE role = 'operator'").all();
  const ccEffectiveByOp = {};
  const ccRows = db.prepare("SELECT last_operator, COUNT(*) AS n FROM contacts WHERE status = 'effective' GROUP BY last_operator").all();
  for (const r of ccRows) ccEffectiveByOp[r.last_operator || ''] = r.n;

  const byOperator = users.map((u) => {
    const koboCount = koboByCode[String(u.kobo_code)] || 0;
    const ccCount = ccEffectiveByOp[u.username] || 0;
    return {
      operator: u.full_name,
      koboCode: u.kobo_code,
      koboValid: koboCount,
      callCenterEffective: ccCount,
      diff: koboCount - ccCount,
    };
  });

  const ccTerrRows = db.prepare("SELECT provincia, canton, COUNT(*) AS n FROM contacts WHERE status = 'effective' GROUP BY provincia, canton").all();
  const ccByTerr = {};
  for (const r of ccTerrRows) {
    ccByTerr[`${r.provincia || 'Sin provincia'} · ${r.canton || 'Sin cantón'}`] = r.n;
  }

  const allTerrKeys = Array.from(new Set([...Object.keys(koboByTerr), ...Object.keys(ccByTerr)])).sort();
  const byTerritory = allTerrKeys.map((k) => {
    const kCount = koboByTerr[k] || 0;
    const cCount = ccByTerr[k] || 0;
    return { territory: k, koboValid: kCount, callCenterEffective: cCount, diff: kCount - cCount };
  });

  const totalCcEffective = db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE status = 'effective'").get().n;

  return {
    totalKoboRows,
    validKoboRows,
    rejectedConsent,
    totalCcEffective,
    globalDiff: validKoboRows - totalCcEffective,
    byOperator,
    byTerritory,
  };
}

module.exports = {
  PROVINCE_CODE_MAP,
  CANTON_CODE_MAP,
  buildPrefilledKoboUrl,
  buildScriptForContact,
  reconcileKoboWorkbook,
};
