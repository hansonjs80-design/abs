import { stripPatientPrescriptionTag } from './shockwaveSyncUtils.js';
import { toStatsPrescriptionCount } from './shockwaveStatsCountUtils.js';
import { isShinjangSprayPrescription } from './shinjangSprayStatsUtils.js';

function normalizeVisitName(value) {
  return stripPatientPrescriptionTag(String(value || ''))
    .replace(/\*/g, '')
    .replace(/\s+/g, '')
    .toLocaleLowerCase('ko-KR')
    .trim();
}

function getRowTimestamp(row) {
  const ts = Date.parse(row?.created_at || '');
  return Number.isFinite(ts) ? ts : 0;
}

export function buildVisitHistoryCacheKey(row) {
  const chart = String(row?.chart_number || '').trim();
  if (chart) return `chart:${chart}`;
  const name = normalizeVisitName(row?.patient_name);
  return name ? `name:${name}` : '';
}

export function matchesVisitHistoryPatient(candidateRow, targetRow) {
  const targetChart = String(targetRow?.chart_number || '').trim();
  const candidateChart = String(candidateRow?.chart_number || '').trim();
  const targetName = normalizeVisitName(targetRow?.patient_name);
  const candidateName = normalizeVisitName(candidateRow?.patient_name);

  if (targetChart && candidateChart) return targetChart === candidateChart;
  if (targetChart && !candidateChart && targetName && candidateName) return targetName === candidateName;
  if (targetName && candidateName) return targetName === candidateName;
  return false;
}

function dedupeHistoryRows(rows = []) {
  const byCellKey = new Map();
  const noCellKey = [];
  const seenIds = new Set();

  (Array.isArray(rows) ? rows : []).forEach((row) => {
    if (!row) return;
    const cellKey = String(row.scheduler_cell_key || '').trim();
    if (cellKey) {
      const existing = byCellKey.get(cellKey);
      if (!existing || getRowTimestamp(row) >= getRowTimestamp(existing)) {
        byCellKey.set(cellKey, row);
      }
      return;
    }
    const idKey = row.id != null ? `${row._table || ''}:${row.id}` : '';
    if (idKey && seenIds.has(idKey)) return;
    if (idKey) seenIds.add(idKey);
    noCellKey.push(row);
  });

  return [...byCellKey.values(), ...noCellKey];
}

export function buildVisitPrescriptionBreakdown({
  historyRows = [],
  targetRow = null,
  treatmentScope = 'all',
  getPrescriptionColorFn = null,
} = {}) {
  if (!targetRow) return { totalCount: 0, items: [] };
  const targetDate = String(targetRow.date || '').slice(0, 10);

  const matchingPatientRows = dedupeHistoryRows(historyRows).filter((row) => {
    if (!matchesVisitHistoryPatient(row, targetRow)) return false;
    const rowDate = String(row?.date || '').slice(0, 10);
    if (targetDate && rowDate && rowDate > targetDate) return false;
    return true;
  });

  const targetIsShinjang = isShinjangSprayPrescription(targetRow?.prescription);
  const scopeFiltered = matchingPatientRows.filter((row) => {
    if (treatmentScope === 'all') return true;
    const rowIsShinjang = isShinjangSprayPrescription(row?.prescription);
    if (treatmentScope === 'shinjang_spray' || targetIsShinjang) {
      return rowIsShinjang;
    }
    if (treatmentScope === 'manual_therapy') {
      return row._table === 'manual_therapy_patient_logs' && !rowIsShinjang;
    }
    if (treatmentScope === 'shockwave') {
      return row._table !== 'manual_therapy_patient_logs' && !rowIsShinjang;
    }
    return true;
  });

  const rowsToAggregate = scopeFiltered.length > 0 ? scopeFiltered : matchingPatientRows;
  const countsByLabel = new Map();

  rowsToAggregate.forEach((row) => {
    const label = String(row?.prescription || '').trim() || '처방 미지정';
    const count = toStatsPrescriptionCount(row?.prescription_count);
    countsByLabel.set(label, (countsByLabel.get(label) || 0) + count);
  });

  const items = [...countsByLabel.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'ko-KR'))
    .map(([label, count]) => ({
      label,
      count,
      prescriptionColor: typeof getPrescriptionColorFn === 'function'
        ? (getPrescriptionColorFn(label) || '')
        : '',
    }));

  const totalCount = items.reduce((sum, item) => sum + item.count, 0);
  return { totalCount, items };
}
