import {
  normalizePrescriptionKey,
  statsPrescriptionsMatch,
  toStatsPrescriptionCount,
} from './shockwaveStatsCountUtils.js';
import { parseSchedulerCellKey } from './schedulerHistoryCandidateUtils.js';
import { buildDisplayTherapists } from './therapistDisplayUtils.js';

function normalizeMarkerText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLocaleLowerCase('ko-KR')
    .replace(/\s+/g, '');
}

function getTimestamp(row) {
  const value = Date.parse(row?.created_at || '');
  return Number.isFinite(value) ? value : 0;
}

function buildFallbackRowKey(row, sourceType, index) {
  if (row?.id !== undefined && row?.id !== null && String(row.id).trim()) {
    return `${sourceType}:id:${row.id}`;
  }
  return [
    sourceType,
    row?.date,
    row?.therapist_name,
    row?.chart_number || row?.patient_name,
    normalizePrescriptionKey(row?.prescription),
    index,
  ].join(':');
}

function getNormalizedMapValue(values, prescription) {
  const entries = values && typeof values === 'object' && !Array.isArray(values)
    ? Object.entries(values)
    : [];
  const match = entries.find(([configuredPrescription]) => (
    statsPrescriptionsMatch(configuredPrescription, prescription)
  ));
  return match?.[1];
}

function getTherapistSlotMap(therapists) {
  const slots = new Map();
  (Array.isArray(therapists) ? therapists : []).forEach((therapist, index) => {
    if (!therapist) return;
    const configuredSlot = Number(therapist.slot_index);
    const slotIndex = Number.isInteger(configuredSlot) && configuredSlot >= 0
      ? configuredSlot
      : index;
    if (!slots.has(slotIndex)) slots.set(slotIndex, therapist);
  });
  return slots;
}

export function buildShinjangSprayDefaultTherapists({
  shockwaveTherapists = [],
  manualTherapists = [],
} = {}) {
  const shockwaveSlots = getTherapistSlotMap(shockwaveTherapists);
  const manualSlots = getTherapistSlotMap(manualTherapists);
  const maxSlotIndex = Math.max(
    -1,
    ...shockwaveSlots.keys(),
    ...manualSlots.keys()
  );

  return Array.from({ length: maxSlotIndex + 1 }, (_, slotIndex) => {
    const source = shockwaveSlots.get(slotIndex) || manualSlots.get(slotIndex) || {};
    return {
      ...source,
      id: source.id || `shinjang-spray-slot-${slotIndex}`,
      slot_index: slotIndex,
      name: String(source.name || source.therapist_name || '').trim(),
    };
  });
}

export function buildShinjangSprayDisplayTherapists({
  currentMonthKey,
  loadedMonthKey,
  rows,
  shinjangSprayTherapists,
  monthlyShinjangSprayTherapists,
}) {
  if (!loadedMonthKey || loadedMonthKey !== currentMonthKey) return [];

  const therapistsByName = new Map();
  const add = (therapist) => {
    const name = String(therapist?.name || therapist?.therapist_name || '').trim();
    if (!name || therapistsByName.has(name)) return;
    therapistsByName.set(name, {
      ...therapist,
      id: therapist?.key || therapist?.id || name,
      key: therapist?.key || therapist?.id || name,
      name,
      displayName: therapist?.displayName || name,
    });
  };

  buildDisplayTherapists(
    shinjangSprayTherapists,
    monthlyShinjangSprayTherapists
  ).forEach(add);
  (Array.isArray(rows) ? rows : []).forEach(add);
  return [...therapistsByName.values()];
}

export function applyMonthlyShinjangSprayTherapists(rows, monthlyTherapists) {
  const safeRows = Array.isArray(rows) ? rows.filter(Boolean) : [];
  const configs = Array.isArray(monthlyTherapists) ? monthlyTherapists.filter(Boolean) : [];
  if (configs.length === 0) return safeRows;

  const configsBySlot = new Map();
  configs.forEach((config) => {
    const slotIndex = Number(config.slot_index);
    if (!Number.isInteger(slotIndex) || slotIndex < 0) return;
    if (!configsBySlot.has(slotIndex)) configsBySlot.set(slotIndex, []);
    configsBySlot.get(slotIndex).push(config);
  });

  return safeRows.map((row) => {
    const cell = parseSchedulerCellKey(row?.scheduler_cell_key);
    if (!cell) return row;

    const dateMatch = String(row?.date || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!dateMatch) return row;
    const [, dateYear, dateMonth, dateDay] = dateMatch.map(Number);
    if (dateYear !== cell.year || dateMonth !== cell.month) return row;

    const match = (configsBySlot.get(cell.col_index) || []).find((config) => (
      dateDay >= Number(config.start_day)
      && dateDay <= Number(config.end_day)
    ));
    if (match === undefined) return row;

    return {
      ...row,
      therapist_name: String(match.therapist_name || '').trim(),
    };
  });
}

function isConfiguredPrescription(values, prescription) {
  return (Array.isArray(values) ? values : []).some((configuredPrescription) => (
    statsPrescriptionsMatch(configuredPrescription, prescription)
  ));
}

function buildSourceRow({
  row,
  treatmentType,
  prescriptionPrices,
  cryoPrescriptions,
  cryoPrices,
}) {
  const unitPrice = Math.max(
    0,
    Number(getNormalizedMapValue(prescriptionPrices, row?.prescription)) || 0
  );
  const isCryo = isConfiguredPrescription(cryoPrescriptions, row?.prescription);
  const cryoPrice = isCryo
    ? Math.max(0, Number(getNormalizedMapValue(cryoPrices, row?.prescription)) || 0)
    : 0;

  return {
    ...row,
    treatment_type: treatmentType,
    unit_price: unitPrice,
    is_cryo: isCryo,
    cryo_price: cryoPrice,
    cryo_adjusted_unit_price: Math.max(0, unitPrice - cryoPrice),
  };
}

export function isShinjangSprayPrescription(value) {
  return normalizeMarkerText(value).includes('신장분사');
}

export function isWholeNumberShinjangSprayPrescription(value) {
  const doseMatch = String(value || '')
    .normalize('NFKC')
    .trim()
    .match(/신장분사\s*(\d+(?:\.\d+)?)/);
  return Boolean(doseMatch && !doseMatch[1].includes('.'));
}

export function getShinjangSprayPrescriptionsByIncentiveRate(spraySettings = {}, targetRate) {
  const rate = Number(targetRate);
  if (!Number.isFinite(rate)) return [];
  const hiddenPrescriptions = Array.isArray(spraySettings?.hidden_prescriptions)
    ? spraySettings.hidden_prescriptions
    : [];
  const configured = Array.isArray(spraySettings?.prescriptions)
    ? spraySettings.prescriptions.filter(Boolean)
    : [];
  const seen = new Set();
  const matched = [];
  configured.forEach((prescription) => {
    if (!isShinjangSprayPrescription(prescription)) return;
    if (isConfiguredPrescription(hiddenPrescriptions, prescription)) return;
    const key = normalizePrescriptionKey(prescription);
    if (!key || seen.has(key)) return;
    const configuredRate = Math.max(
      0,
      Number(getNormalizedMapValue(spraySettings?.prescription_incentive_percentages, prescription)) || 0
    );
    if (configuredRate !== rate) return;
    seen.add(key);
    matched.push(prescription);
  });
  return matched;
}

export function filterShinjangSprayRowsByIncentiveRate({
  shockwaveRows = [],
  manualTherapyRows = [],
  spraySettings = {},
  monthlyShinjangTherapists = [],
  targetRate,
} = {}) {
  const rate = Number(targetRate);
  if (!Number.isFinite(rate)) return { prescriptions: [], rows: [] };
  const merged = applyMonthlyShinjangSprayTherapists(
    mergeShinjangSprayLogs({
      shockwaveRows,
      manualTherapyRows,
      shockwavePrescriptionPrices: spraySettings?.prescription_prices,
      manualTherapyPrescriptionPrices: spraySettings?.prescription_prices,
      shockwaveCryoPrescriptions: spraySettings?.cryo_prescriptions,
      shockwaveCryoPrices: spraySettings?.cryo_prices,
      manualTherapyCryoPrescriptions: spraySettings?.cryo_prescriptions,
      manualTherapyCryoPrices: spraySettings?.cryo_prices,
    }),
    monthlyShinjangTherapists
  );
  const hiddenPrescriptions = Array.isArray(spraySettings?.hidden_prescriptions)
    ? spraySettings.hidden_prescriptions
    : [];
  const allPrescriptions = buildShinjangSprayPrescriptions({
    configuredPrescriptions: spraySettings?.prescriptions,
    rows: merged,
  });
  const matchingPrescriptions = allPrescriptions.filter((prescription) => {
    if (isConfiguredPrescription(hiddenPrescriptions, prescription)) return false;
    const configuredRate = Math.max(
      0,
      Number(getNormalizedMapValue(spraySettings?.prescription_incentive_percentages, prescription)) || 0
    );
    return configuredRate === rate;
  });
  const matchingKeys = new Set(matchingPrescriptions.map(normalizePrescriptionKey));
  const configuredTherapistNames = Array.isArray(spraySettings?.therapist_names) && spraySettings.therapist_names.length > 0
    ? new Set(spraySettings.therapist_names.map((name) => String(name || '').trim()).filter(Boolean))
    : null;
  const rows = merged.filter((row) => (
    matchingKeys.has(normalizePrescriptionKey(row?.prescription))
    && (!configuredTherapistNames || configuredTherapistNames.has(String(row?.therapist_name || '').trim()))
  ));
  return { prescriptions: matchingPrescriptions, rows };
}

export function mergeShinjangSprayLogs({
  shockwaveRows = [],
  manualTherapyRows = [],
  shockwavePrescriptionPrices = {},
  manualTherapyPrescriptionPrices = {},
  shockwaveCryoPrescriptions = [],
  shockwaveCryoPrices = {},
  manualTherapyCryoPrescriptions = [],
  manualTherapyCryoPrices = {},
} = {}) {
  const candidates = [
    ...(Array.isArray(shockwaveRows) ? shockwaveRows : []).map((row) => buildSourceRow({
      row,
      treatmentType: 'shockwave',
      prescriptionPrices: shockwavePrescriptionPrices,
      cryoPrescriptions: shockwaveCryoPrescriptions,
      cryoPrices: shockwaveCryoPrices,
    })),
    ...(Array.isArray(manualTherapyRows) ? manualTherapyRows : []).map((row) => buildSourceRow({
      row,
      treatmentType: 'manual_therapy',
      prescriptionPrices: manualTherapyPrescriptionPrices,
      cryoPrescriptions: manualTherapyCryoPrescriptions,
      cryoPrices: manualTherapyCryoPrices,
    })),
  ].filter((row) => (
    isShinjangSprayPrescription(row?.prescription)
    || getNormalizedMapValue(shockwavePrescriptionPrices, row?.prescription) !== undefined
    || getNormalizedMapValue(manualTherapyPrescriptionPrices, row?.prescription) !== undefined
  ));
  const rowsByKey = new Map();

  candidates.forEach((row, index) => {
    const schedulerCellKey = String(row?.scheduler_cell_key || '').trim();
    const key = schedulerCellKey
      ? `schedule:${schedulerCellKey}`
      : buildFallbackRowKey(row, row.treatment_type, index);
    const existing = rowsByKey.get(key);
    if (!existing || getTimestamp(row) >= getTimestamp(existing)) {
      rowsByKey.set(key, row);
    }
  });

  return [...rowsByKey.values()].sort((a, b) => (
    String(a?.date || '').localeCompare(String(b?.date || ''))
      || String(a?.therapist_name || '').localeCompare(String(b?.therapist_name || ''), 'ko-KR')
      || getTimestamp(a) - getTimestamp(b)
  ));
}

export function buildShinjangSprayPrescriptions({
  configuredPrescriptions = [],
  rows = [],
} = {}) {
  const configuredOrder = new Map(
    (Array.isArray(configuredPrescriptions) ? configuredPrescriptions : [])
      .map((prescription, index) => [normalizePrescriptionKey(prescription), index])
  );
  const prescriptionsByKey = new Map();
  const add = (value) => {
    const prescription = String(value || '').trim();
    if (!isShinjangSprayPrescription(prescription)) return;
    const key = normalizePrescriptionKey(prescription);
    if (!key || prescriptionsByKey.has(key)) return;
    prescriptionsByKey.set(key, prescription);
  };

  (Array.isArray(rows) ? rows : []).forEach((row) => add(row?.prescription));
  if (prescriptionsByKey.size === 0) return ['신장분사'];
  return [...prescriptionsByKey.entries()]
    .sort(([leftKey], [rightKey]) => (
      (configuredOrder.get(leftKey) ?? Number.MAX_SAFE_INTEGER)
      - (configuredOrder.get(rightKey) ?? Number.MAX_SAFE_INTEGER)
    ))
    .map(([, prescription]) => prescription);
}

export function buildShinjangSprayRecentMonthlySummaries({
  monthTargets = [],
  currentMonthKey = '',
  currentMonthRows = [],
  shockwaveRows = [],
  manualTherapyRows = [],
  monthlySettingsByMonth = {},
  monthlyTherapistsByMonth = {},
  hiddenIncentivePercentages = [],
} = {}) {
  const hiddenIncentiveSet = new Set(
    (Array.isArray(hiddenIncentivePercentages) ? hiddenIncentivePercentages : [])
      .map((percentage) => Number(percentage))
      .filter(Number.isFinite)
  );

  return [...(Array.isArray(monthTargets) ? monthTargets : [])]
    .reverse()
    .map((target) => {
      const year = Number(target?.year);
      const month = Number(target?.month);
      const monthKey = `${year}-${String(month).padStart(2, '0')}`;
      const monthSettings = monthlySettingsByMonth?.[monthKey] || {};
      const isCurrentMonth = monthKey === currentMonthKey;
      const sourceRows = isCurrentMonth
        ? (Array.isArray(currentMonthRows) ? currentMonthRows : [])
        : mergeShinjangSprayLogs({
            shockwaveRows: (Array.isArray(shockwaveRows) ? shockwaveRows : []).filter(
              (row) => String(row?.date || '').startsWith(monthKey)
            ),
            manualTherapyRows: (Array.isArray(manualTherapyRows) ? manualTherapyRows : []).filter(
              (row) => String(row?.date || '').startsWith(monthKey)
            ),
            shockwavePrescriptionPrices: monthSettings.prescription_prices,
            manualTherapyPrescriptionPrices: monthSettings.prescription_prices,
            shockwaveCryoPrescriptions: monthSettings.cryo_prescriptions,
            shockwaveCryoPrices: monthSettings.cryo_prices,
            manualTherapyCryoPrescriptions: monthSettings.cryo_prescriptions,
            manualTherapyCryoPrices: monthSettings.cryo_prices,
          });
      const reassignedRows = applyMonthlyShinjangSprayTherapists(
        sourceRows,
        monthlyTherapistsByMonth?.[monthKey]
      );
      const hiddenPrescriptions = Array.isArray(monthSettings.hidden_prescriptions)
        ? monthSettings.hidden_prescriptions
        : [];
      const visiblePrescriptions = buildShinjangSprayPrescriptions({
        configuredPrescriptions: monthSettings.prescriptions,
        rows: reassignedRows,
      }).filter((prescription) => {
        if (isConfiguredPrescription(hiddenPrescriptions, prescription)) return false;
        const incentivePercentage = Math.max(
          0,
          Number(getNormalizedMapValue(
            monthSettings.prescription_incentive_percentages,
            prescription
          )) || 0
        );
        return !hiddenIncentiveSet.has(incentivePercentage);
      });
      const visiblePrescriptionKeys = new Set(
        visiblePrescriptions.map(normalizePrescriptionKey)
      );
      const visibleRows = reassignedRows.filter((row) => (
        visiblePrescriptionKeys.has(normalizePrescriptionKey(row?.prescription))
      ));
      const totalCount = visibleRows.reduce(
        (sum, row) => sum + toStatsPrescriptionCount(row?.prescription_count),
        0
      );
      const amount = visibleRows.reduce((sum, row) => {
        const unitPrice = Math.max(0, Number(row?.unit_price) || 0);
        return sum + (toStatsPrescriptionCount(row?.prescription_count) * unitPrice);
      }, 0);
      const cryoAdjustedAmount = visibleRows.reduce((sum, row) => {
        const unitPrice = row?.is_cryo
          ? Math.max(0, Number(row?.cryo_adjusted_unit_price) || 0)
          : Math.max(0, Number(row?.unit_price) || 0);
        return sum + (toStatsPrescriptionCount(row?.prescription_count) * unitPrice);
      }, 0);

      return {
        monthKey,
        label: `${year}년 ${String(month).padStart(2, '0')}월`,
        totalCount,
        amount,
        cryoAdjustedAmount,
        newPatientCount: visibleRows.filter(
          (row) => String(row?.patient_name || '').includes('*')
        ).length,
      };
    });
}

export function buildShinjangSpraySettlementSummary({
  rows = [],
  prescriptions = [],
  therapists = [],
  prescriptionPrices = {},
  incentivePercentages = {},
  isCryoAdjusted = false,
} = {}) {
  const safeRows = Array.isArray(rows) ? rows.filter(Boolean) : [];
  const safePrescriptions = Array.isArray(prescriptions) ? prescriptions.filter(Boolean) : [];
  const safeTherapists = Array.isArray(therapists)
    ? therapists.filter((therapist) => therapist?.name)
    : [];
  const detailRows = [];

  safeTherapists.forEach((therapist) => {
    safePrescriptions.forEach((prescription) => {
      const matchingRows = safeRows.filter((row) => (
        row?.therapist_name === therapist.name
        && statsPrescriptionsMatch(row?.prescription, prescription)
      ));
      const count = matchingRows.reduce(
        (sum, row) => sum + toStatsPrescriptionCount(row?.prescription_count),
        0
      );
      if (count <= 0) return;

      const configuredUnitPrice = Math.max(
        0,
        Number(getNormalizedMapValue(prescriptionPrices, prescription)) || 0
      );
      const baseAmount = matchingRows.reduce((sum, row) => {
        const rowCount = toStatsPrescriptionCount(row?.prescription_count);
        const baseUnitPrice = Number.isFinite(Number(row?.unit_price))
          ? Math.max(0, Number(row.unit_price))
          : configuredUnitPrice;
        return sum + (rowCount * baseUnitPrice);
      }, 0);
      const amount = matchingRows.reduce((sum, row) => {
        const rowCount = toStatsPrescriptionCount(row?.prescription_count);
        const baseUnitPrice = Number.isFinite(Number(row?.unit_price))
          ? Math.max(0, Number(row.unit_price))
          : configuredUnitPrice;
        const appliedUnitPrice = isCryoAdjusted && row?.is_cryo
          ? Math.max(0, Number(row?.cryo_adjusted_unit_price) || 0)
          : baseUnitPrice;
        return sum + (rowCount * appliedUnitPrice);
      }, 0);
      const incentivePercentage = Math.max(
        0,
        Number(getNormalizedMapValue(incentivePercentages, prescription)) || 0
      );
      const incentive = Math.round(amount * incentivePercentage / 100);
      const treatmentTypes = [...new Set(
        matchingRows.map((row) => row?.treatment_type).filter(Boolean)
      )];
      const rowUnitPrices = [...new Set(
        matchingRows.map((row) => (
          isCryoAdjusted && row?.is_cryo
            ? Math.max(0, Number(row?.cryo_adjusted_unit_price) || 0)
            : Number.isFinite(Number(row?.unit_price))
              ? Math.max(0, Number(row.unit_price))
              : configuredUnitPrice
        ))
      )];
      const baseUnitPrices = [...new Set(
        matchingRows.map((row) => (
          Number.isFinite(Number(row?.unit_price))
            ? Math.max(0, Number(row.unit_price))
            : configuredUnitPrice
        ))
      )];
      const cryoPriceValues = [...new Set(
        matchingRows.filter((row) => row?.is_cryo).map((row) => (
          Math.max(0, Number(row?.cryo_price) || 0)
        ))
      )];

      detailRows.push({
        therapist: {
          ...therapist,
          id: therapist.key || therapist.id || therapist.name,
          displayName: therapist.displayName || therapist.name,
        },
        prescription,
        count,
        treatmentTypes,
        unitPrice: rowUnitPrices.length === 1 ? rowUnitPrices[0] : configuredUnitPrice,
        hasMixedUnitPrices: rowUnitPrices.length > 1,
        baseUnitPrice: baseUnitPrices.length === 1 ? baseUnitPrices[0] : configuredUnitPrice,
        cryoPrice: cryoPriceValues.length === 1 ? cryoPriceValues[0] : 0,
        hasMixedCryoPrices: cryoPriceValues.length > 1,
        isCryo: matchingRows.some((row) => row?.is_cryo),
        baseAmount,
        cryoDeduction: Math.max(0, baseAmount - amount),
        amount,
        incentivePercentage,
        incentive,
      });
    });
  });

  return {
    detailRows,
    grandTotalCount: detailRows.reduce((sum, row) => sum + row.count, 0),
    grandAmount: detailRows.reduce((sum, row) => sum + row.amount, 0),
    grandBaseAmount: detailRows.reduce((sum, row) => sum + row.baseAmount, 0),
    grandCryoDeduction: detailRows.reduce((sum, row) => sum + row.cryoDeduction, 0),
    grandIncentive: detailRows.reduce((sum, row) => sum + row.incentive, 0),
  };
}
