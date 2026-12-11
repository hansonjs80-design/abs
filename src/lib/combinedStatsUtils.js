import { buildRecentTreatmentSummary } from './recentTreatmentSummary.js';
import { getEffectiveSettlementSettings, getEffectiveShinjangSpraySettings } from './settlementSettings.js';
import { buildDisplayTherapists } from './therapistDisplayUtils.js';
import {
  buildCryoAdjustedPrescriptionPrices,
  buildManualTherapySettlementSummary,
  normalizePrescriptionKey,
} from './shockwaveStatsCountUtils.js';
import {
  applyMonthlyShinjangSprayTherapists,
  buildShinjangSprayDefaultTherapists,
  buildShinjangSprayPrescriptions,
  buildShinjangSpraySettlementSummary,
  isShinjangSprayPrescription,
  mergeShinjangSprayLogs,
} from './shinjangSprayStatsUtils.js';

export const COMBINED_STATS_TREATMENTS = Object.freeze([
  { key: 'shockwave', label: '충격파' },
  { key: 'shinjang_spray', label: '신장분사' },
  { key: 'manual_therapy', label: '도수치료' },
]);

function getMapValue(values, prescription) {
  const normalizedPrescription = normalizePrescriptionKey(prescription);
  const match = Object.entries(values || {}).find(([key]) => (
    normalizePrescriptionKey(key) === normalizedPrescription
  ));
  return match?.[1];
}

function getVisibleStandardPrescriptions(settings) {
  const hiddenKeys = new Set(
    (Array.isArray(settings?.hidden_prescriptions) ? settings.hidden_prescriptions : [])
      .map(normalizePrescriptionKey)
      .filter(Boolean)
  );

  return (Array.isArray(settings?.prescriptions) ? settings.prescriptions : [])
    .filter((prescription) => {
      const key = normalizePrescriptionKey(prescription);
      return key && !hiddenKeys.has(key) && !isShinjangSprayPrescription(prescription);
    });
}

function normalizeIncentiveRates(values) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map(Number)
      .filter((value) => Number.isFinite(value) && value >= 0)
  )].sort((left, right) => left - right);
}

function buildStandardIncentiveRates(settings) {
  return getVisibleStandardPrescriptions(settings).length > 0
    ? normalizeIncentiveRates([settings?.incentive_percentage])
    : [];
}

function getSettlementPrescriptionPrices(settings, applyCryoDeduction) {
  return applyCryoDeduction ? buildCryoAdjustedPrescriptionPrices({
    prescriptionPrices: settings?.prescription_prices,
    cryoPrescriptions: settings?.cryo_prescriptions,
    cryoPrices: settings?.cryo_prices,
  }) : settings?.prescription_prices;
}

function addShinjangIncentiveGroup(groupsByRate, rateValue, value = {}) {
  const rate = Math.max(0, Number(rateValue) || 0);
  const current = groupsByRate.get(rate) || {
    rate,
    count: 0,
    amount: 0,
    incentive: 0,
  };
  current.count += Math.max(0, Number(value?.count) || 0);
  current.amount += Math.max(0, Number(value?.amount) || 0);
  current.incentive += Math.max(0, Number(value?.incentive) || 0);
  groupsByRate.set(rate, current);
}

function sortShinjangIncentiveGroups(groupsByRate) {
  return [...groupsByRate.values()].sort((left, right) => left.rate - right.rate);
}

function buildShinjangIncentiveGroups(summary, initialRates = []) {
  const groupsByRate = new Map();
  normalizeIncentiveRates(initialRates).forEach((rate) => {
    addShinjangIncentiveGroup(groupsByRate, rate);
  });
  (Array.isArray(summary?.detailRows) ? summary.detailRows : []).forEach((row) => {
    if (Math.max(0, Number(row?.count) || 0) === 0) return;
    addShinjangIncentiveGroup(groupsByRate, row?.incentivePercentage, row);
  });
  return sortShinjangIncentiveGroups(groupsByRate);
}

function buildShinjangIncentiveGroupsByTherapist(summary) {
  const groupsByTherapist = new Map();
  (Array.isArray(summary?.detailRows) ? summary.detailRows : []).forEach((row) => {
    if (Math.max(0, Number(row?.count) || 0) === 0) return;
    const name = String(row?.therapist?.name || row?.therapist?.displayName || '').trim();
    if (!name) return;
    const groupsByRate = groupsByTherapist.get(name) || new Map();
    addShinjangIncentiveGroup(groupsByRate, row?.incentivePercentage, row);
    groupsByTherapist.set(name, groupsByRate);
  });
  return new Map(
    [...groupsByTherapist.entries()].map(([name, groupsByRate]) => [
      name,
      sortShinjangIncentiveGroups(groupsByRate),
    ])
  );
}

function addTherapist(therapistsByName, therapist, index) {
  const name = String(therapist?.name || therapist?.therapist_name || '').trim();
  if (!name || therapistsByName.has(name)) return;
  therapistsByName.set(name, {
    ...therapist,
    id: therapist?.key || therapist?.id || `combined-therapist-${index}-${name}`,
    key: therapist?.key || therapist?.id || `combined-therapist-${index}-${name}`,
    name,
    displayName: therapist?.displayName || name,
  });
}

function buildMonthlyDisplayTherapists(baseTherapists, monthlyTherapists) {
  const configs = (Array.isArray(monthlyTherapists) ? monthlyTherapists : [])
    .filter((item) => String(item?.therapist_name || '').trim())
    .map((item) => ({ ...item, slot_index: Number(item.slot_index) }));
  const names = new Set(configs.map((item) => String(item.therapist_name).trim()));
  return buildDisplayTherapists(baseTherapists, configs)
    .filter((item) => configs.length === 0 || names.has(item.name));
}

export function buildCombinedStatsTherapists({
  shockwaveTherapists = [],
  manualTherapists = [],
  monthlyShockwaveTherapists = [],
  monthlyManualTherapists = [],
  monthlyShinjangTherapists = [],
  shinjangTherapistNames = null,
  shinjangRows = [],
  includeLogOnlyTherapists = true,
  includeShockwave = true,
  includeShinjang = true,
  includeManual = true,
} = {}) {
  const therapistsByName = new Map();
  const defaultShinjangTherapists = buildShinjangSprayDefaultTherapists({
    shockwaveTherapists,
    manualTherapists,
  });
  const standardCandidates = [
    ...(includeShockwave ? buildMonthlyDisplayTherapists(shockwaveTherapists, monthlyShockwaveTherapists) : []),
    ...(includeManual ? buildMonthlyDisplayTherapists(manualTherapists, monthlyManualTherapists) : []),
  ];
  const configuredShinjangNames = Array.isArray(shinjangTherapistNames) && shinjangTherapistNames.length > 0
    ? new Set(shinjangTherapistNames.map((name) => String(name || '').trim()).filter(Boolean))
    : null;
  const shinjangFallbackCandidates = [
    ...buildMonthlyDisplayTherapists(shockwaveTherapists, monthlyShockwaveTherapists),
    ...buildMonthlyDisplayTherapists(manualTherapists, monthlyManualTherapists),
  ];
  const shinjangCandidates = includeShinjang
    ? [
        ...(monthlyShinjangTherapists.length > 0
          ? buildMonthlyDisplayTherapists(defaultShinjangTherapists, monthlyShinjangTherapists)
          : shinjangFallbackCandidates),
        ...(includeLogOnlyTherapists && Array.isArray(shinjangRows)
          ? shinjangRows.map((row) => ({ name: row?.therapist_name }))
          : []),
      ].filter((therapist) => (
        !configuredShinjangNames
        || configuredShinjangNames.has(String(therapist?.name || therapist?.therapist_name || '').trim())
      ))
    : [];

  [...standardCandidates, ...shinjangCandidates]
    .forEach((therapist, index) => addTherapist(therapistsByName, therapist, index));
  return [...therapistsByName.values()];
}

function buildStandardTreatmentSummary({
  rows,
  therapists,
  settings,
  applyCryoDeduction = true,
}) {
  const prescriptions = getVisibleStandardPrescriptions(settings);
  const prescriptionKeys = new Set(prescriptions.map(normalizePrescriptionKey));
  const visibleRows = (Array.isArray(rows) ? rows : []).filter((row) => (
    !isShinjangSprayPrescription(row?.prescription)
    && prescriptionKeys.has(normalizePrescriptionKey(row?.prescription))
  ));
  const prescriptionPrices = getSettlementPrescriptionPrices(settings, applyCryoDeduction);

  const settlement = buildManualTherapySettlementSummary({
    rows: visibleRows,
    prescriptions,
    therapists,
    prescriptionPrices,
    incentivePercentage: settings?.incentive_percentage,
  });

  return {
    ...settlement,
    prescriptions,
  };
}

function buildShinjangTreatmentSummary({
  shockwaveRows,
  manualTherapyRows,
  reassignedRows: precomputedReassignedRows = null,
  therapists,
  monthlyShinjangTherapists,
  settings,
  isAdmin,
  applyCryoDeduction = true,
}) {
  const reassignedRows = Array.isArray(precomputedReassignedRows)
    ? precomputedReassignedRows
    : applyMonthlyShinjangSprayTherapists(
        mergeShinjangSprayLogs({
          shockwaveRows,
          manualTherapyRows,
          shockwavePrescriptionPrices: settings?.prescription_prices,
          manualTherapyPrescriptionPrices: settings?.prescription_prices,
          shockwaveCryoPrescriptions: settings?.cryo_prescriptions,
          shockwaveCryoPrices: settings?.cryo_prices,
          manualTherapyCryoPrescriptions: settings?.cryo_prescriptions,
          manualTherapyCryoPrices: settings?.cryo_prices,
        }),
        monthlyShinjangTherapists
      );
  const hiddenKeys = new Set(
    (Array.isArray(settings?.hidden_prescriptions) ? settings.hidden_prescriptions : [])
      .map(normalizePrescriptionKey)
      .filter(Boolean)
  );
  const prescriptions = buildShinjangSprayPrescriptions({
    configuredPrescriptions: settings?.prescriptions,
    rows: reassignedRows,
  }).filter((prescription) => {
    if (hiddenKeys.has(normalizePrescriptionKey(prescription))) return false;
    const incentivePercentage = Math.max(
      0,
      Number(getMapValue(settings?.prescription_incentive_percentages, prescription)) || 0
    );
    return isAdmin || incentivePercentage !== 15;
  });
  const visiblePrescriptionKeys = new Set(prescriptions.map(normalizePrescriptionKey));
  const configuredTherapistNames = Array.isArray(settings?.therapist_names) && settings.therapist_names.length > 0
    ? new Set(settings.therapist_names.map((name) => String(name || '').trim()).filter(Boolean))
    : null;
  const visibleRows = reassignedRows.filter((row) => (
    visiblePrescriptionKeys.has(normalizePrescriptionKey(row?.prescription))
    && (!configuredTherapistNames || configuredTherapistNames.has(String(row?.therapist_name || '').trim()))
  ));

  return {
    rows: visibleRows,
    prescriptions,
    settlement: buildShinjangSpraySettlementSummary({
      rows: visibleRows,
      prescriptions,
      therapists,
      prescriptionPrices: settings?.prescription_prices,
      incentivePercentages: settings?.prescription_incentive_percentages,
      isCryoAdjusted: applyCryoDeduction,
    }),
  };
}

function toTreatmentMap(summary, { sumPrescriptionIncentives = false } = {}) {
  return new Map(
    (Array.isArray(summary?.summaryByTherapist) ? summary.summaryByTherapist : [])
      .map((item) => [String(item?.therapist?.name || '').trim(), {
        count: Math.max(0, Number(item?.totalCount) || 0),
        amount: Math.max(0, Number(item?.amount) || 0),
        incentive: Math.max(
          0,
          sumPrescriptionIncentives
            ? Object.values(item?.incentivesByPrescription || {}).reduce(
                (sum, value) => sum + (Number(value) || 0),
                0
              )
            : Number(item?.incentive) || 0
        ),
      }])
      .filter(([name]) => name)
  );
}

function toShinjangTreatmentMap(summary) {
  const values = new Map();
  (Array.isArray(summary?.detailRows) ? summary.detailRows : []).forEach((row) => {
    const name = String(row?.therapist?.name || row?.therapist?.displayName || '').trim();
    if (!name) return;
    const current = values.get(name) || { count: 0, amount: 0, incentive: 0 };
    current.count += Math.max(0, Number(row?.count) || 0);
    current.amount += Math.max(0, Number(row?.amount) || 0);
    current.incentive += Math.max(0, Number(row?.incentive) || 0);
    values.set(name, current);
  });
  return values;
}

function addTreatmentValues(values) {
  return values.reduce((total, item) => ({
    count: total.count + (Number(item?.count) || 0),
    amount: total.amount + (Number(item?.amount) || 0),
    incentive: total.incentive + (Number(item?.incentive) || 0),
  }), { count: 0, amount: 0, incentive: 0 });
}

export function buildCombinedStatsMonthSummary({
  year,
  month,
  shockwaveRows = [],
  manualTherapyRows = [],
  shockwaveTherapists = [],
  manualTherapists = [],
  monthlyShockwaveTherapists = [],
  monthlyManualTherapists = [],
  monthlyShinjangTherapists = [],
  settings = {},
  isAdmin = false,
  applyCryoDeduction = true,
  includeLogOnlyTherapists = true,
  includedTreatments = null,
} = {}) {
  const includeShockwave = includedTreatments?.shockwave !== false;
  const includeShinjang = includedTreatments?.shinjang_spray !== false;
  const includeManual = Boolean(isAdmin) && includedTreatments?.manual_therapy !== false;
  const shockwaveSettings = getEffectiveSettlementSettings(settings, year, month, 'shockwave');
  const manualSettings = getEffectiveSettlementSettings(settings, year, month, 'manual_therapy');
  const shinjangSettings = getEffectiveShinjangSpraySettings(settings, year, month);
  const shinjangSourceRows = includeShinjang
    ? applyMonthlyShinjangSprayTherapists(
        mergeShinjangSprayLogs({
          shockwaveRows,
          manualTherapyRows,
          shockwavePrescriptionPrices: shinjangSettings.prescription_prices,
          manualTherapyPrescriptionPrices: shinjangSettings.prescription_prices,
          shockwaveCryoPrescriptions: shinjangSettings.cryo_prescriptions,
          shockwaveCryoPrices: shinjangSettings.cryo_prices,
          manualTherapyCryoPrescriptions: shinjangSettings.cryo_prescriptions,
          manualTherapyCryoPrices: shinjangSettings.cryo_prices,
        }),
        monthlyShinjangTherapists
      )
    : [];
  const therapists = buildCombinedStatsTherapists({
    shockwaveTherapists,
    manualTherapists,
    monthlyShockwaveTherapists,
    monthlyManualTherapists,
    monthlyShinjangTherapists,
    shinjangTherapistNames: shinjangSettings.therapist_names,
    shinjangRows: shinjangSourceRows,
    includeLogOnlyTherapists,
    includeShockwave,
    includeShinjang,
    includeManual,
  });
  const shockwaveSettlement = includeShockwave
    ? buildStandardTreatmentSummary({
        rows: shockwaveRows,
        therapists,
        settings: shockwaveSettings,
        applyCryoDeduction,
      })
    : { summaryByTherapist: [], prescriptions: [] };
  const manualSettlement = includeManual
    ? buildStandardTreatmentSummary({
        rows: manualTherapyRows,
        therapists,
        settings: manualSettings,
        applyCryoDeduction,
      })
    : { summaryByTherapist: [], prescriptions: [] };
  const shinjangResult = includeShinjang
    ? buildShinjangTreatmentSummary({
        shockwaveRows,
        manualTherapyRows,
        reassignedRows: shinjangSourceRows,
        therapists,
        monthlyShinjangTherapists,
        settings: shinjangSettings,
        isAdmin,
        applyCryoDeduction,
      })
    : { rows: [], prescriptions: [], settlement: { detailRows: [] } };
  const treatmentMaps = {
    // 충격파 결산은 기존 탭과 동일하게 처방별 인센티브를 반올림한 뒤 합산한다.
    shockwave: includeShockwave ? toTreatmentMap(shockwaveSettlement, { sumPrescriptionIncentives: true }) : new Map(),
    shinjang_spray: includeShinjang ? toShinjangTreatmentMap(shinjangResult.settlement) : new Map(),
    // 전체 통계의 도수치료 결산은 관리자에게만 공개하며, 설정에서 숨김 탭 제외 시 함께 제외한다.
    manual_therapy: includeManual ? toTreatmentMap(manualSettlement) : new Map(),
  };
  const shockwaveIncentiveRates = includeShockwave ? buildStandardIncentiveRates(shockwaveSettings) : [];
  const manualIncentiveRates = includeManual ? buildStandardIncentiveRates(manualSettings) : [];
  const shinjangConfiguredRates = includeShinjang
    ? shinjangResult.prescriptions
        .map((prescription) => (
          getMapValue(shinjangSettings?.prescription_incentive_percentages, prescription)
        ))
        .filter((rate) => isAdmin || Number(rate) !== 15)
    : [];
  const shinjangIncentiveGroups = includeShinjang
    ? buildShinjangIncentiveGroups(
        shinjangResult.settlement,
        shinjangConfiguredRates
      )
    : [];
  const shinjangIncentiveGroupsByTherapist = includeShinjang
    ? buildShinjangIncentiveGroupsByTherapist(
        shinjangResult.settlement,
        shinjangConfiguredRates
      )
    : new Map();
  // 각 치료사별 신장분사 처방목록 이름(prescription)별 실적 매핑
  const shinjangDetailByTherapistAndPrescription = new Map();
  (Array.isArray(shinjangResult.settlement?.detailRows) ? shinjangResult.settlement.detailRows : []).forEach((row) => {
    const name = String(row?.therapist?.name || row?.therapist?.displayName || '').trim();
    if (!name) return;
    const key = `${name}:::${normalizePrescriptionKey(row?.prescription)}`;
    shinjangDetailByTherapistAndPrescription.set(key, row);
  });
  const therapistSummaries = therapists.map((therapist) => {
    const treatments = Object.fromEntries(COMBINED_STATS_TREATMENTS.map(({ key }) => [
      key,
      treatmentMaps[key].get(therapist.name) || { count: 0, amount: 0, incentive: 0 },
    ]));
    const shockwaveTherapistData = (shockwaveSettlement?.summaryByTherapist || []).find((item) => (
      String(item?.therapist?.name || '').trim() === therapist.name
      || String(item?.therapist?.displayName || '').trim() === therapist.name
      || item?.therapist?.key === therapist.key
      || item?.therapist?.id === therapist.id
    ));
    const shockwaveRate = Number(shockwaveSettings?.incentive_percentage) || 7;
    const shockwavePrescriptionGroups = (shockwaveSettlement?.prescriptions || []).map((prescription) => {
      const count = Math.max(0, Number(shockwaveTherapistData?.countsByPrescription?.[prescription]) || 0);
      const amount = Math.max(0, Number(shockwaveTherapistData?.amountsByPrescription?.[prescription]) || 0);
      const incentive = Math.max(0, Number(shockwaveTherapistData?.incentivesByPrescription?.[prescription]) || 0);
      return {
        prescription,
        rate: shockwaveRate,
        count,
        amount,
        incentive,
        rates: [shockwaveRate],
      };
    });
    const manualTherapistData = includeManual
      ? (manualSettlement?.summaryByTherapist || []).find((item) => (
          String(item?.therapist?.name || '').trim() === therapist.name
          || String(item?.therapist?.displayName || '').trim() === therapist.name
          || item?.therapist?.key === therapist.key
          || item?.therapist?.id === therapist.id
        ))
      : null;
    const manualRate = Number(manualSettings?.incentive_percentage) || 15;
    const manualPrescriptionGroups = includeManual
      ? (manualSettlement?.prescriptions || []).map((prescription) => {
          const count = Math.max(0, Number(manualTherapistData?.countsByPrescription?.[prescription]) || 0);
          const amount = Math.max(0, Number(manualTherapistData?.amountsByPrescription?.[prescription]) || 0);
          const incentive = Math.max(0, Number(manualTherapistData?.incentivesByPrescription?.[prescription]) || 0);
          return {
            prescription,
            rate: manualRate,
            count,
            amount,
            incentive,
            rates: [manualRate],
          };
        })
      : [];
    const shinjangPrescriptionGroups = shinjangResult.prescriptions.map((prescription) => {
      const key = `${therapist.name}:::${normalizePrescriptionKey(prescription)}`;
      const found = shinjangDetailByTherapistAndPrescription.get(key);
      const configuredRate = Math.max(
        0,
        Number(getMapValue(shinjangSettings?.prescription_incentive_percentages, prescription)) || 0
      );
      const rate = found?.incentivePercentage !== undefined ? Number(found.incentivePercentage) : configuredRate;
      return {
        prescription,
        rate,
        count: Math.max(0, Number(found?.count) || 0),
        amount: Math.max(0, Number(found?.amount) || 0),
        incentive: Math.max(0, Number(found?.incentive) || 0),
        rates: [rate],
      };
    });
    return {
      therapist,
      treatments,
      incentiveRates: {
        shockwave: includeShockwave && treatments.shockwave.count > 0 ? shockwaveIncentiveRates : [],
        shinjang_spray: includeShinjang
          ? (shinjangIncentiveGroupsByTherapist.get(therapist.name) || []).map((group) => group.rate)
          : [],
        manual_therapy: includeManual && treatments.manual_therapy.count > 0
          ? manualIncentiveRates
          : [],
      },
      shinjangIncentiveGroups: includeShinjang ? (shinjangIncentiveGroupsByTherapist.get(therapist.name) || []) : [],
      shinjangPrescriptionGroups,
      prescriptionGroups: {
        shockwave: shockwavePrescriptionGroups,
        shinjang_spray: shinjangPrescriptionGroups,
        manual_therapy: manualPrescriptionGroups,
      },
      configuredShinjangRates: shinjangConfiguredRates,
      includedTreatments: {
        shockwave: includeShockwave,
        shinjang_spray: includeShinjang,
        manual_therapy: includeManual,
      },
      total: addTreatmentValues(Object.values(treatments)),
    };
  });
  const treatmentTotals = Object.fromEntries(COMBINED_STATS_TREATMENTS.map(({ key }) => [
    key,
    addTreatmentValues(therapistSummaries.map((item) => item.treatments[key])),
  ]));
  const grandTotal = addTreatmentValues(Object.values(treatmentTotals));

  const shockwaveRecentBase = includeShockwave
    ? buildRecentTreatmentSummary(
        shockwaveRows,
        getVisibleStandardPrescriptions(shockwaveSettings),
        getSettlementPrescriptionPrices(shockwaveSettings, applyCryoDeduction)
      )
    : buildRecentTreatmentSummary();
  const manualRecentBase = includeManual
    ? buildRecentTreatmentSummary(
        manualTherapyRows,
        getVisibleStandardPrescriptions(manualSettings),
        getSettlementPrescriptionPrices(manualSettings, applyCryoDeduction)
      )
    : buildRecentTreatmentSummary();
  const shinjangRecentBase = includeShinjang
    ? buildRecentTreatmentSummary(
        shinjangSourceRows,
        shinjangResult.prescriptions,
        {},
        (row) => (applyCryoDeduction && row.is_cryo ? row.cryo_adjusted_unit_price : row.unit_price)
      )
    : buildRecentTreatmentSummary();
  const getShinjangRatePrescriptions = (targetRate) => (
    (shinjangResult.prescriptions || []).filter((prescription) => (
      Math.max(0, Number(getMapValue(shinjangSettings?.prescription_incentive_percentages, prescription)) || 0) === targetRate
    ))
  );
  const shinjang7Prescriptions = getShinjangRatePrescriptions(7);
  const shinjang15Prescriptions = getShinjangRatePrescriptions(15);
  const mergeRecentSummaries = (baseSummary, extraSummary) => {
    const details = [
      ...(Array.isArray(baseSummary?.details) ? baseSummary.details : []),
      ...(Array.isArray(extraSummary?.details) ? extraSummary.details : []),
    ];
    return {
      count: (Number(baseSummary?.count) || 0) + (Number(extraSummary?.count) || 0),
      amount: (Number(baseSummary?.amount) || 0) + (Number(extraSummary?.amount) || 0),
      newPatientCount: (Number(baseSummary?.newPatientCount) || 0) + (Number(extraSummary?.newPatientCount) || 0),
      details,
    };
  };
  const shinjang7RecentSummary = shinjang7Prescriptions.length > 0
    ? buildRecentTreatmentSummary(
        shinjangSourceRows,
        shinjang7Prescriptions,
        {},
        (row) => (applyCryoDeduction && row.is_cryo ? row.cryo_adjusted_unit_price : row.unit_price)
      )
    : buildRecentTreatmentSummary();
  const shinjang15RecentSummary = shinjang15Prescriptions.length > 0
    ? buildRecentTreatmentSummary(
        shinjangSourceRows,
        shinjang15Prescriptions,
        {},
        (row) => (applyCryoDeduction && row.is_cryo ? row.cryo_adjusted_unit_price : row.unit_price)
      )
    : buildRecentTreatmentSummary();

  return {
    monthKey: `${Number(year)}-${String(Number(month)).padStart(2, '0')}`,
    label: `${Number(year)}년 ${String(Number(month)).padStart(2, '0')}월`,
    therapists: therapistSummaries,
    treatmentTotals,
    includedTreatments: {
      shockwave: includeShockwave,
      shinjang_spray: includeShinjang,
      manual_therapy: includeManual,
    },
    recentTreatments: {
      shockwave: shockwaveRecentBase,
      shinjang_spray: shinjangRecentBase,
      manual_therapy: manualRecentBase,
    },
    recentTreatmentsWithShinjang: {
      shockwave: includeShockwave
        ? mergeRecentSummaries(shockwaveRecentBase, shinjang7RecentSummary)
        : buildRecentTreatmentSummary(),
      manual_therapy: includeManual
        ? mergeRecentSummaries(manualRecentBase, shinjang15RecentSummary)
        : buildRecentTreatmentSummary(),
    },
    shinjangIncentiveGroups,
    total: grandTotal,
    totalCount: grandTotal.count,
    amount: grandTotal.amount,
    incentive: grandTotal.incentive,
  };
}

export function buildCombinedStatsRecentBreakdown(monthSummaries = []) {
  const summaries = Array.isArray(monthSummaries) ? monthSummaries : [];
  const treatmentTotals = Object.fromEntries(COMBINED_STATS_TREATMENTS.map(({ key }) => [
    key,
    addTreatmentValues(summaries.map((summary) => summary?.treatmentTotals?.[key])),
  ]));
  const shinjangGroupsByRate = new Map();
  summaries.forEach((summary) => {
    (Array.isArray(summary?.shinjangIncentiveGroups)
      ? summary.shinjangIncentiveGroups
      : []
    ).forEach((group) => {
      addShinjangIncentiveGroup(shinjangGroupsByRate, group?.rate, group);
    });
  });

  return {
    treatmentTotals,
    shinjangIncentiveGroups: sortShinjangIncentiveGroups(shinjangGroupsByRate),
    total: addTreatmentValues(Object.values(treatmentTotals)),
  };
}

export function buildCombinedStatsRecentTotal(monthSummaries = []) {
  return addTreatmentValues(
    (Array.isArray(monthSummaries) ? monthSummaries : []).map((summary) => ({
      count: summary?.totalCount,
      amount: summary?.amount,
      incentive: summary?.incentive,
    }))
  );
}
