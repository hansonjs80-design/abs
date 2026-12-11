import { stripPatientPrescriptionTag } from './shockwaveSyncUtils.js';
import { toStatsPrescriptionCount } from './shockwaveStatsCountUtils.js';
import { resolveGridRowPatientHistoryTarget } from './statsPatientHistoryEvent.js';

export function normalizeNewPatientDisplayName(value) {
  return stripPatientPrescriptionTag(
    String(value || '')
      .replace(/\*/g, '')
      .replace(/([가-힣]{2,})\s+([a-zA-Z\d]+)$/, '$1$2')
      .trim()
  ).trim();
}

function normalizeNewPatientMatchName(value) {
  return normalizeNewPatientDisplayName(value)
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toLocaleLowerCase('ko-KR')
    .trim();
}

function parseExplicitVisitNumber(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw === '-') return null;
  if (raw === '*') return 1;
  const match = raw.match(/^\d+/);
  if (!match) return null;
  const parsed = parseInt(match[0], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function formatMonthDay(dateText) {
  const parts = String(dateText || '').split('-');
  if (parts.length !== 3) return '';
  return `${parts[1]}/${parts[2]}`;
}

function buildUniqueChartByNameMap(rows = []) {
  const chartsByName = new Map();
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const chart = String(row?.chart_number || '').trim();
    const name = normalizeNewPatientMatchName(row?.patient_name);
    if (!chart || !name) return;
    if (!chartsByName.has(name)) chartsByName.set(name, new Set());
    chartsByName.get(name).add(chart);
  });
  const uniqueMap = new Map();
  chartsByName.forEach((charts, name) => {
    if (charts.size === 1) {
      uniqueMap.set(name, [...charts][0]);
    }
  });
  return uniqueMap;
}

function getNewPatientIdentityKey(row, uniqueChartByName) {
  const chart = String(row?.chart_number || '').trim();
  if (chart) return `chart:${chart}`;
  const name = normalizeNewPatientMatchName(row?.patient_name);
  if (!name) return '';
  const mappedChart = uniqueChartByName?.get(name);
  if (mappedChart) return `chart:${mappedChart}`;
  return `name:${name}`;
}

function dedupeMonthlyLogs(rows = []) {
  const byCellKey = new Map();
  const noCellKey = [];
  const seenIds = new Set();

  (Array.isArray(rows) ? rows : []).forEach((row) => {
    if (!row) return;
    const cellKey = String(row.scheduler_cell_key || '').trim();
    if (cellKey) {
      const existing = byCellKey.get(cellKey);
      const existingTs = Date.parse(existing?.created_at || '') || 0;
      const nextTs = Date.parse(row?.created_at || '') || 0;
      if (!existing || nextTs >= existingTs) {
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

function resolveNewPatientVisitLabel({
  latestLogId,
  effectiveVisitCount,
  visitCountDisplay,
  visitCountStatus,
}) {
  if (visitCountStatus?.isLoading) return '확인 중…';
  const displayValue = latestLogId != null ? visitCountDisplay?.[latestLogId] : '';
  if (displayValue) {
    const match = String(displayValue).match(/^(\d+)회(.*)$/);
    if (match) {
      const displayedNum = parseInt(match[1], 10);
      const suffix = match[2] || '';
      if (Number.isFinite(displayedNum) && effectiveVisitCount > displayedNum) {
        return `${effectiveVisitCount}회${suffix}`;
      }
    }
    return displayValue;
  }
  return `${effectiveVisitCount}회`;
}

export function buildNewPatientsSummary({
  logs = [],
  displayTherapists = [],
  visitCountDisplay = null,
  visitCountStatus = null,
} = {}) {
  const dedupedAllLogs = dedupeMonthlyLogs(Array.isArray(logs) ? logs : []);
  const uniqueChartByName = buildUniqueChartByNameMap(dedupedAllLogs);

  // 모든 치료사 로그를 환자 식별자별로 모아두어 타 치료사 후속 내원/태그 변동도 정확히 집계
  const allLogsByPatientKey = new Map();
  dedupedAllLogs.forEach((log) => {
    const key = getNewPatientIdentityKey(log, uniqueChartByName);
    if (!key) return;
    if (!allLogsByPatientKey.has(key)) allLogsByPatientKey.set(key, []);
    allLogsByPatientKey.get(key).push(log);
  });

  const byTherapist = (Array.isArray(displayTherapists) ? displayTherapists : []).map((therapist) => {
    const therapistLogs = dedupedAllLogs.filter(
      (log) => log?.therapist_name === therapist.name && normalizeNewPatientDisplayName(log?.patient_name)
    );

    const grouped = new Map();

    therapistLogs.forEach((log) => {
      const displayName = normalizeNewPatientDisplayName(log?.patient_name);
      const identityKey = getNewPatientIdentityKey(log, uniqueChartByName);
      if (!displayName || !identityKey) return;

      const isNewMarked = String(log?.patient_name || '').includes('*');
      if (!isNewMarked) return;

      const nextDate = String(log?.date || '');
      const existing = grouped.get(identityKey);
      if (!existing) {
        grouped.set(identityKey, {
          identityKey,
          firstDate: nextDate,
          patientName: displayName,
          chartNumber: String(log?.chart_number || '').trim() || uniqueChartByName.get(normalizeNewPatientMatchName(displayName)) || '',
          bodyPart: String(log?.body_part || '').trim(),
          historyTarget: resolveGridRowPatientHistoryTarget(log),
        });
      } else {
        if (nextDate && (!existing.firstDate || nextDate < existing.firstDate)) {
          existing.firstDate = nextDate;
        }
        if (!existing.chartNumber && String(log?.chart_number || '').trim()) {
          existing.chartNumber = String(log.chart_number).trim();
        }
        if (!existing.bodyPart && String(log?.body_part || '').trim()) {
          existing.bodyPart = String(log.body_part).trim();
        }
      }
    });

    const patients = Array.from(grouped.values())
      .map((item) => {
        const patientAllLogs = allLogsByPatientKey.get(item.identityKey) || [];
        let latestDate = item.firstDate;
        let latestVisitNum = 0;
        let latestLogId = null;
        let maxRecordedVisit = 0;
        let monthlySessionCount = 0;
        let bodyPart = item.bodyPart;
        let chartNumber = item.chartNumber;

        patientAllLogs.forEach((log) => {
          const logDate = String(log?.date || '');
          const explicitVisit = parseExplicitVisitNumber(log?.visit_count);
          const sessionCount = toStatsPrescriptionCount(log?.prescription_count);
          monthlySessionCount += sessionCount;

          if (explicitVisit != null && explicitVisit > maxRecordedVisit) {
            maxRecordedVisit = explicitVisit;
          }
          if (!chartNumber && String(log?.chart_number || '').trim()) {
            chartNumber = String(log.chart_number).trim();
          }

          const visitForCompare = explicitVisit ?? 0;
          if (
            latestLogId == null
            || logDate > latestDate
            || (logDate === latestDate && visitForCompare >= latestVisitNum)
          ) {
            latestDate = logDate;
            latestVisitNum = visitForCompare;
            latestLogId = log.id;
            if (String(log?.body_part || '').trim()) {
              bodyPart = String(log.body_part).trim();
            }
          } else if (!bodyPart && String(log?.body_part || '').trim()) {
            bodyPart = String(log.body_part).trim();
          }
        });

        const effectiveVisitCount = Math.max(1, maxRecordedVisit, monthlySessionCount);
        const historyTarget = {
          patientName: item.patientName,
          chartNumber: chartNumber || '',
        };

        return {
          firstDate: item.firstDate,
          sortName: item.patientName,
          date: formatMonthDay(item.firstDate),
          patientName: `${item.patientName}*`,
          historyTarget,
          bodyPart: bodyPart || '-',
          effectiveVisitCount,
          visitLabel: resolveNewPatientVisitLabel({
            latestLogId,
            effectiveVisitCount,
            visitCountDisplay,
            visitCountStatus,
          }),
        };
      })
      .sort((a, b) => {
        if (a.firstDate !== b.firstDate) return a.firstDate.localeCompare(b.firstDate);
        return a.sortName.localeCompare(b.sortName, 'ko');
      });

    return {
      therapist: {
        ...therapist,
        id: therapist.key || therapist.id || therapist.name,
        name: therapist.displayName || therapist.name,
      },
      patients,
      totalCount: patients.length,
    };
  });

  const maxRows = byTherapist.reduce((max, item) => Math.max(max, item.patients.length), 0);
  const totalCount = byTherapist.reduce((sum, item) => sum + item.totalCount, 0);

  return {
    byTherapist,
    maxRows,
    totalCount,
  };
}
