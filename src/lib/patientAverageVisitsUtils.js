import { getEffectiveSettlementSettings, getEffectiveShinjangSpraySettings } from './settlementSettings.js';
import { normalizePrescriptionKey, toStatsPrescriptionCount } from './shockwaveStatsCountUtils.js';
import { isShinjangSprayPrescription, mergeShinjangSprayLogs } from './shinjangSprayStatsUtils.js';
import { getScheduleItemTreatmentGroup } from './prescriptionScheduleSettings.js';

function normalizePatientNameForAverage(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/\*/g, '')
    .replace(/\s+/g, '')
    .toLocaleLowerCase('ko-KR')
    .trim();
}

function getNormalizedMapValue(values, prescription) {
  const normalizedTarget = normalizePrescriptionKey(prescription);
  if (!normalizedTarget || !values || typeof values !== 'object') return undefined;
  const match = Object.entries(values).find(
    ([key]) => normalizePrescriptionKey(key) === normalizedTarget
  );
  return match?.[1];
}

function buildUniqueChartByNameMap(rows = []) {
  const chartsByName = new Map();
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const chart = String(row?.chart_number || '').trim();
    const name = normalizePatientNameForAverage(row?.patient_name);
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

export function buildPatientIdentityKey(row, uniqueChartByName = null) {
  const chart = String(row?.chart_number || '').trim();
  if (chart) return `chart:${chart}`;
  const name = normalizePatientNameForAverage(row?.patient_name);
  if (!name) return '';
  const mappedChart = uniqueChartByName?.get(name);
  if (mappedChart) return `chart:${mappedChart}`;
  return `name:${name}`;
}

export function summarizeTreatmentAverage(rows = [], uniqueChartByName = null, { excludeNewPatients = false } = {}) {
  const safeRows = Array.isArray(rows) ? rows.filter(Boolean) : [];
  const newPatientKeys = new Set();
  safeRows.forEach((row) => {
    if (!String(row?.patient_name || '').includes('*')) return;
    const patientKey = buildPatientIdentityKey(row, uniqueChartByName);
    if (patientKey) newPatientKeys.add(patientKey);
  });

  const targetRows = (excludeNewPatients && newPatientKeys.size > 0)
    ? safeRows.filter((row) => {
        const patientKey = buildPatientIdentityKey(row, uniqueChartByName);
        return patientKey && !newPatientKeys.has(patientKey);
      })
    : safeRows;

  const patients = new Set();
  let totalSessions = 0;

  targetRows.forEach((row) => {
    const patientKey = buildPatientIdentityKey(row, uniqueChartByName);
    if (!patientKey) return;
    patients.add(patientKey);
    totalSessions += toStatsPrescriptionCount(row?.prescription_count);
  });

  const uniquePatients = patients.size;
  return {
    totalSessions,
    uniquePatients,
    newPatients: newPatientKeys.size,
    averageVisits: uniquePatients > 0 ? totalSessions / uniquePatients : 0,
  };
}

function getRowYearMonth(row) {
  const dateStr = String(row?.date || '').slice(0, 10);
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return {
    date: dateStr,
    year: Number(match[1]),
    month: Number(match[2]),
    monthKey: `${match[1]}-${match[2]}`,
    yearKey: match[1],
  };
}

function createMonthSettingsResolver(settings = {}) {
  const cache = new Map();
  return (year, month) => {
    const key = `${year}-${month}`;
    if (!cache.has(key)) {
      const shockwave = getEffectiveSettlementSettings(settings, year, month, 'shockwave');
      const manual = getEffectiveSettlementSettings(settings, year, month, 'manual_therapy');
      const shinjang = getEffectiveShinjangSpraySettings(settings, year, month);
      const buildHiddenSet = (list) => new Set(
        (Array.isArray(list) ? list : []).map(normalizePrescriptionKey).filter(Boolean)
      );
      const buildVisibleSet = (list, hiddenSet) => new Set(
        (Array.isArray(list) ? list : [])
          .map(normalizePrescriptionKey)
          .filter((item) => item && !hiddenSet.has(item))
      );
      const shockwaveHidden = buildHiddenSet(shockwave?.hidden_prescriptions);
      const manualHidden = buildHiddenSet(manual?.hidden_prescriptions);
      const shinjangHidden = buildHiddenSet(shinjang?.hidden_prescriptions);
      cache.set(key, {
        shockwave,
        manual,
        shinjang,
        shockwaveHidden,
        manualHidden,
        shinjangHidden,
        shockwaveVisible: buildVisibleSet(shockwave?.prescriptions, shockwaveHidden),
        manualVisible: buildVisibleSet(manual?.prescriptions, manualHidden),
      });
    }
    return cache.get(key);
  };
}

export function classifyLogsForPatientAverage({
  shockwaveRows = [],
  manualTherapyRows = [],
  settings = {},
  isAdmin = true,
  startDate = '',
  endDate = '',
} = {}) {
  const resolveMonth = createMonthSettingsResolver(settings);
  const inDateRange = (dateStr) => {
    if (!dateStr) return false;
    if (startDate && dateStr < startDate) return false;
    if (endDate && dateStr > endDate) return false;
    return true;
  };

  const filteredShockwaveInput = (Array.isArray(shockwaveRows) ? shockwaveRows : []).filter((row) => {
    const ym = getRowYearMonth(row);
    return Boolean(ym && inDateRange(ym.date));
  });
  const filteredManualInput = (Array.isArray(manualTherapyRows) ? manualTherapyRows : []).filter((row) => {
    const ym = getRowYearMonth(row);
    return Boolean(ym && inDateRange(ym.date));
  });

  const shockwave = [];
  filteredShockwaveInput.forEach((row) => {
    const ym = getRowYearMonth(row);
    if (!ym) return;
    if (isShinjangSprayPrescription(row?.prescription)) return;
    const monthCfg = resolveMonth(ym.year, ym.month);
    const key = normalizePrescriptionKey(row?.prescription);
    if (key && monthCfg.shockwaveHidden.has(key)) return;
    if (
      key
      && getScheduleItemTreatmentGroup({ prescription: row?.prescription }, settings, ym.year, ym.month) === 'manual_therapy'
    ) {
      return;
    }
    if (monthCfg.shockwaveVisible.size > 0 && key && !monthCfg.shockwaveVisible.has(key)) {
      return;
    }
    shockwave.push({ ...row, _ym: ym });
  });

  const manual_therapy = [];
  if (isAdmin) {
    filteredManualInput.forEach((row) => {
      const ym = getRowYearMonth(row);
      if (!ym) return;
      if (isShinjangSprayPrescription(row?.prescription)) return;
      const monthCfg = resolveMonth(ym.year, ym.month);
      const key = normalizePrescriptionKey(row?.prescription);
      if (key && monthCfg.manualHidden.has(key)) return;
      if (monthCfg.manualVisible.size > 0 && key && !monthCfg.manualVisible.has(key)) {
        return;
      }
      manual_therapy.push({ ...row, _ym: ym });
    });
  }

  const mergedShinjang = mergeShinjangSprayLogs({
    shockwaveRows: filteredShockwaveInput,
    manualTherapyRows: isAdmin ? filteredManualInput : [],
  });
  const shinjang_spray = [];
  mergedShinjang.forEach((row) => {
    const ym = getRowYearMonth(row);
    if (!ym) return;
    if (!isShinjangSprayPrescription(row?.prescription)) return;
    const monthCfg = resolveMonth(ym.year, ym.month);
    const key = normalizePrescriptionKey(row?.prescription);
    if (key && monthCfg.shinjangHidden.has(key)) return;
    const incentiveRate = Math.max(
      0,
      Number(getNormalizedMapValue(monthCfg.shinjang?.prescription_incentive_percentages, row?.prescription)) || 0
    );
    if (!isAdmin && incentiveRate === 15) return;
    shinjang_spray.push({
      ...row,
      _ym: ym,
      _incentiveRate: incentiveRate,
    });
  });

  return {
    shockwave,
    manual_therapy,
    shinjang_spray,
  };
}

function listMonthKeysInRange(startDate, endDate) {
  const startMatch = String(startDate || '').match(/^(\d{4})-(\d{2})/);
  const endMatch = String(endDate || '').match(/^(\d{4})-(\d{2})/);
  if (!startMatch || !endMatch) return [];
  let y = Number(startMatch[1]);
  let m = Number(startMatch[2]);
  const endY = Number(endMatch[1]);
  const endM = Number(endMatch[2]);
  const result = [];
  let guard = 0;
  while ((y < endY || (y === endY && m <= endM)) && guard < 240) {
    result.push({
      key: `${y}-${String(m).padStart(2, '0')}`,
      label: `${y}년 ${String(m).padStart(2, '0')}월`,
    });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    guard += 1;
  }
  return result.reverse();
}

export function buildPatientAverageStats({
  shockwaveRows = [],
  manualTherapyRows = [],
  settings = {},
  isAdmin = true,
  mode = 'monthly',
  year,
  startDate = '',
  endDate = '',
  includeShinjangInShockwave = false,
  includeShinjangInManual = false,
  excludeNewPatients = false,
} = {}) {
  const effectiveStartDate = mode === 'monthly' && year
    ? `${year}-01-01`
    : (mode === 'period' ? startDate : '');
  const effectiveEndDate = mode === 'monthly' && year
    ? `${year}-12-31`
    : (mode === 'period' ? endDate : '');

  const classified = classifyLogsForPatientAverage({
    shockwaveRows,
    manualTherapyRows,
    settings,
    isAdmin,
    startDate: effectiveStartDate,
    endDate: effectiveEndDate,
  });

  const uniqueChartByName = buildUniqueChartByNameMap([
    ...classified.shockwave,
    ...classified.manual_therapy,
    ...classified.shinjang_spray,
  ]);

  const shinjang7 = classified.shinjang_spray.filter((row) => Number(row._incentiveRate) === 7);
  const shinjang15 = classified.shinjang_spray.filter((row) => Number(row._incentiveRate) === 15);

  const effectiveShockwaveRows = includeShinjangInShockwave
    ? [...classified.shockwave, ...shinjang7]
    : classified.shockwave;
  const effectiveManualRows = includeShinjangInManual
    ? [...classified.manual_therapy, ...shinjang15]
    : classified.manual_therapy;
  const effectiveShinjangRows = classified.shinjang_spray;

  const summaryOptions = { excludeNewPatients: Boolean(excludeNewPatients) };
  const overall = {
    shockwave: summarizeTreatmentAverage(effectiveShockwaveRows, uniqueChartByName, summaryOptions),
    manual_therapy: summarizeTreatmentAverage(effectiveManualRows, uniqueChartByName, summaryOptions),
    shinjang_spray: summarizeTreatmentAverage(effectiveShinjangRows, uniqueChartByName, summaryOptions),
  };

  let bucketDescriptors = [];
  if (mode === 'monthly' && year) {
    for (let m = 12; m >= 1; m -= 1) {
      bucketDescriptors.push({
        key: `${year}-${String(m).padStart(2, '0')}`,
        label: `${year}년 ${String(m).padStart(2, '0')}월`,
      });
    }
  } else if (mode === 'period' && effectiveStartDate && effectiveEndDate) {
    bucketDescriptors = listMonthKeysInRange(effectiveStartDate, effectiveEndDate);
  } else {
    const yearsSet = new Set();
    [...effectiveShockwaveRows, ...effectiveManualRows, ...effectiveShinjangRows].forEach((row) => {
      if (row?._ym?.yearKey) yearsSet.add(row._ym.yearKey);
    });
    if (year) yearsSet.add(String(year));
    bucketDescriptors = [...yearsSet]
      .sort((a, b) => b.localeCompare(a))
      .map((yearKey) => ({ key: yearKey, label: `${yearKey}년` }));
  }

  const getBucketKey = (row) => (mode === 'yearly' ? row?._ym?.yearKey : row?._ym?.monthKey);
  const groupRows = (rows) => {
    const map = new Map();
    rows.forEach((row) => {
      const key = getBucketKey(row);
      if (!key) return;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    });
    return map;
  };

  const shockwaveByBucket = groupRows(effectiveShockwaveRows);
  const manualByBucket = groupRows(effectiveManualRows);
  const shinjangByBucket = groupRows(effectiveShinjangRows);

  const buckets = bucketDescriptors.map((descriptor) => ({
    key: descriptor.key,
    label: descriptor.label,
    shockwave: summarizeTreatmentAverage(shockwaveByBucket.get(descriptor.key) || [], uniqueChartByName, summaryOptions),
    manual_therapy: summarizeTreatmentAverage(manualByBucket.get(descriptor.key) || [], uniqueChartByName, summaryOptions),
    shinjang_spray: summarizeTreatmentAverage(shinjangByBucket.get(descriptor.key) || [], uniqueChartByName, summaryOptions),
  }));

  const summarizeBucketAverage = (treatmentKey) => {
    let totalSessions = 0;
    let totalUniquePatients = 0;
    let totalNewPatients = 0;
    let activeBucketCount = 0;
    buckets.forEach((bucket) => {
      const metric = bucket?.[treatmentKey];
      if (!metric || (metric.uniquePatients <= 0 && (metric.newPatients || 0) <= 0)) return;
      totalSessions += Number(metric.totalSessions) || 0;
      totalUniquePatients += Number(metric.uniquePatients) || 0;
      totalNewPatients += Number(metric.newPatients) || 0;
      activeBucketCount += 1;
    });
    return {
      totalSessions,
      uniquePatients: totalUniquePatients,
      totalNewPatients,
      averageNewPatients: activeBucketCount > 0 ? totalNewPatients / activeBucketCount : 0,
      activeBucketCount,
      averageVisits: totalUniquePatients > 0 ? totalSessions / totalUniquePatients : 0,
    };
  };

  const bucketAverage = {
    shockwave: summarizeBucketAverage('shockwave'),
    manual_therapy: summarizeBucketAverage('manual_therapy'),
    shinjang_spray: summarizeBucketAverage('shinjang_spray'),
  };

  return {
    overall,
    bucketAverage,
    buckets,
  };
}
