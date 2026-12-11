import React, { useCallback, useMemo, useState } from 'react';
import { getConsecutiveRowSpan } from '../../lib/settlementRowLayoutUtils';
import { buildDisplayTherapists } from '../../lib/therapistDisplayUtils';
import {
  buildCryoAdjustedPrescriptionPrices,
  buildIncentiveRatePrescriptionGroups,
  buildSettlementIncentiveRateBreakdown,
  buildShockwaveSettlementPrintColumnWidths,
  buildTherapistCompletedPrescriptionGroups,
  buildTherapistPrescriptionDisplayGroups,
  filterVisibleSettlementPrescriptions,
  getIncentiveRateBadgeStyle,
  getTherapistCompletedPrescriptions,
  normalizePrescriptionKey,
  toStatsPrescriptionCount,
} from '../../lib/shockwaveStatsCountUtils';
import ShockwaveSettlementHorizontalCompactView from './ShockwaveSettlementHorizontalCompactView';
import '../../styles/shinjang_settlement_rate_column.css';

const SETTLEMENT_VIEW_MODE_STORAGE_KEY = 'shockwave:settlement:viewMode';
const VIEW_MODES = new Set(['horizontal', 'horizontal2', 'vertical']);

function readStoredViewMode(storageKey = SETTLEMENT_VIEW_MODE_STORAGE_KEY) {
  if (typeof window === 'undefined') return 'horizontal';
  try {
    const stored = window.localStorage.getItem(storageKey);
    return VIEW_MODES.has(stored) ? stored : 'horizontal';
  } catch {
    return 'horizontal';
  }
}

function writeStoredViewMode(nextViewMode, storageKey = SETTLEMENT_VIEW_MODE_STORAGE_KEY) {
  if (typeof window === 'undefined' || !VIEW_MODES.has(nextViewMode)) return;
  try {
    window.localStorage.setItem(storageKey, nextViewMode);
  } catch {
    // localStorage may be unavailable in private browsing or restricted contexts.
  }
}

function formatCount(value) {
  return `${value}건`;
}

function formatCurrency(value) {
  return `${Number(value || 0).toLocaleString('ko-KR')}원`;
}

function formatPercentage(value) {
  return `${Math.max(0, Number(value) || 0).toLocaleString('ko-KR', {
    maximumFractionDigits: 2,
  })}%`;
}

function getIncentiveRateSummary(summaries, percentage) {
  return (Array.isArray(summaries) ? summaries : []).find(
    (summary) => Number(summary?.percentage) === Number(percentage)
  ) || { percentage, count: 0, amount: 0, incentive: 0 };
}

function getIncentiveRateToneClass(value) {
  const rate = Number(value);
  if (rate === 7) return 'settlement-rate-subtotal-row--7';
  if (rate === 15) return 'settlement-rate-subtotal-row--15';
  return '';
}

export default function ShockwaveSettlementView({
  logs,
  therapists,
  currentMonth,
  prescriptions,
  prescriptionPrices,
  cryoPrescriptions = [],
  cryoPrices = {},
  extraCryoPrescriptions = [],
  extraCryoPrices = {},
  incentivePercentage,
  incentivePercentages,
  hiddenIncentivePercentages = [],
  recentMonthlySummaries = [],
  recentPeriodInput = '최근 6개월',
  recentPeriodLabel = '최근 6개월',
  onRecentPeriodInputChange,
  monthlyTherapists,
  selectedTherapistNames,
  recentSummariesLoading = false,
  treatmentLabel = '충격파',
  showRecentSummaries: allowRecentSummaries = true,
  showOnlyTherapistPrescriptions = false,
  viewModeStorageKey = SETTLEMENT_VIEW_MODE_STORAGE_KEY,
  pricingMode: controlledPricingMode,
  onPricingModeChange,
  headerControls = null,
}) {
  const [recentSummariesVisible, setRecentSummariesVisible] = useState(true);
  const showRecentSummaries = allowRecentSummaries && recentSummariesVisible;
  const [viewMode, setViewMode] = useState(() => readStoredViewMode(viewModeStorageKey)); // 'horizontal' | 'horizontal2' | 'vertical'
  const [internalPricingMode, setInternalPricingMode] = useState('standard'); // 'standard' | 'cryo'
  const pricingMode = controlledPricingMode !== undefined ? controlledPricingMode : internalPricingMode;
  const setPricingMode = useCallback((nextMode) => {
    const normalized = nextMode === 'cryo' ? 'cryo' : 'standard';
    if (typeof onPricingModeChange === 'function') {
      onPricingModeChange(normalized);
    } else {
      setInternalPricingMode(normalized);
    }
  }, [onPricingModeChange]);
  const handleViewModeChange = useCallback((nextViewMode, nextPricingMode = 'standard') => {
    if (!VIEW_MODES.has(nextViewMode)) return;
    setViewMode(nextViewMode);
    setPricingMode(nextPricingMode === 'cryo' ? 'cryo' : 'standard');
    writeStoredViewMode(nextViewMode, viewModeStorageKey);
  }, [setPricingMode, viewModeStorageKey]);
  const isCryoAdjusted = pricingMode === 'cryo';
  const safeLogs = useMemo(() => (Array.isArray(logs) ? logs.filter(Boolean) : []), [logs]);
  const safeTherapists = useMemo(() => (Array.isArray(therapists) ? therapists.filter(Boolean) : []), [therapists]);
  const allDisplayTherapists = useMemo(
    () => buildDisplayTherapists(safeTherapists, monthlyTherapists),
    [safeTherapists, monthlyTherapists]
  );
  const displayTherapists = useMemo(() => {
    if (!selectedTherapistNames || selectedTherapistNames.length === 0) return allDisplayTherapists;
    const nameSet = new Set(selectedTherapistNames);
    return allDisplayTherapists.filter((t) => nameSet.has(t.name));
  }, [allDisplayTherapists, selectedTherapistNames]);
  const safePrescriptions = useMemo(() => (Array.isArray(prescriptions) ? prescriptions.filter((p) => p && String(p).trim() !== '') : []), [prescriptions]);
  const safeRecentMonthlySummaries = useMemo(
    () => (Array.isArray(recentMonthlySummaries) ? recentMonthlySummaries.filter(Boolean) : []),
    [recentMonthlySummaries]
  );
  const displayedRecentMonthlySummaries = useMemo(() => {
    if (!isCryoAdjusted) return safeRecentMonthlySummaries;
    return safeRecentMonthlySummaries.map((item) => ({
      ...item,
      amount: item.cryoAdjustedAmount ?? item.amount,
    }));
  }, [isCryoAdjusted, safeRecentMonthlySummaries]);

  const mergedCryoPrescriptions = useMemo(() => (
    Array.from(new Set([
      ...(Array.isArray(cryoPrescriptions) ? cryoPrescriptions : []),
      ...(Array.isArray(extraCryoPrescriptions) ? extraCryoPrescriptions : []),
    ]))
  ), [cryoPrescriptions, extraCryoPrescriptions]);
  const mergedCryoPrices = useMemo(() => ({
    ...(cryoPrices || {}),
    ...(extraCryoPrices || {}),
  }), [cryoPrices, extraCryoPrices]);
  const effectivePrescriptionPrices = useMemo(() => (
    isCryoAdjusted
      ? buildCryoAdjustedPrescriptionPrices({
        prescriptionPrices,
        cryoPrescriptions: mergedCryoPrescriptions,
        cryoPrices: mergedCryoPrices,
      })
      : prescriptionPrices || {}
  ), [isCryoAdjusted, mergedCryoPrescriptions, mergedCryoPrices, prescriptionPrices]);

  const normalizedPriceMap = useMemo(() => {
    const entries = Object.entries(effectivePrescriptionPrices).map(([key, amount]) => [
      normalizePrescriptionKey(key),
      Number(amount) || 0,
    ]);
    return Object.fromEntries(entries);
  }, [effectivePrescriptionPrices]);
  const normalizedIncentiveMap = useMemo(() => Object.fromEntries(
    Object.entries(
      incentivePercentages && typeof incentivePercentages === 'object'
        ? incentivePercentages
        : {}
    ).map(([prescription, percentage]) => [
      normalizePrescriptionKey(prescription),
      Math.max(0, Number(percentage) || 0),
    ])
  ), [incentivePercentages]);
  const usesPrescriptionIncentives = Object.keys(normalizedIncentiveMap).length > 0;
  const getIncentivePercentage = useCallback((prescription) => (
    normalizedIncentiveMap[normalizePrescriptionKey(prescription)]
      ?? Math.max(0, Number(incentivePercentage) || 0)
  ), [incentivePercentage, normalizedIncentiveMap]);
  const settlementPrescriptions = useMemo(() => filterVisibleSettlementPrescriptions({
    prescriptions: safePrescriptions,
    incentivePercentages: normalizedIncentiveMap,
    hiddenIncentivePercentages,
    fallbackIncentivePercentage: incentivePercentage,
  }), [
    hiddenIncentivePercentages,
    incentivePercentage,
    normalizedIncentiveMap,
    safePrescriptions,
  ]);
  const incentiveLabel = usesPrescriptionIncentives
    ? '처방별 인센티브'
    : `인센티브 ${Number(incentivePercentage) || 0}%`;
  const incentiveRowLabel = usesPrescriptionIncentives
    ? '인센티브 (처방별)'
    : `인센티브 (${Number(incentivePercentage) || 0}%)`;
  const showIncentiveColumn = treatmentLabel === '신장분사' && usesPrescriptionIncentives;
  const renderIncentiveBadge = (prescription) => prescription ? (
    <span className="sw-prescription-incentive-rate" style={getIncentiveRateBadgeStyle(getIncentivePercentage(prescription))}>
      {formatPercentage(getIncentivePercentage(prescription))}
    </span>
  ) : '—';
  const renderPrescriptionLabel = (prescription, showRate = true) => {
    if (!prescription) return '—';
    const prescriptionIncentivePercentage = getIncentivePercentage(prescription);
    const displayPrescription = (viewMode === 'horizontal' && treatmentLabel === '신장분사')
      ? prescription.replace(/신장분사/g, '신장')
      : prescription;
    return (
      <span className="sw-prescription-incentive-label">
        <span>{displayPrescription}</span>
        {usesPrescriptionIncentives && showRate && (
          <span
            className="sw-prescription-incentive-rate"
            style={getIncentiveRateBadgeStyle(prescriptionIncentivePercentage)}
          >
            인센 {formatPercentage(prescriptionIncentivePercentage)}
          </span>
        )}
      </span>
    );
  };

  const settlement = useMemo(() => {
    const summaryByTherapist = displayTherapists.map((therapist) => {
      const countsByPrescription = Object.fromEntries(
        settlementPrescriptions.map((prescription) => [prescription, 0])
      );

      const therapistLogs = safeLogs.filter((log) => log?.therapist_name === therapist.name);

      therapistLogs.forEach((log) => {
        const normalizedLogPrescription = normalizePrescriptionKey(log?.prescription);
        const matchedPrescription = settlementPrescriptions.find(
          (prescription) => normalizePrescriptionKey(prescription) === normalizedLogPrescription
        );
        if (!matchedPrescription) return;
        countsByPrescription[matchedPrescription] += toStatsPrescriptionCount(log?.prescription_count);
      });

      const totalCount = settlementPrescriptions.reduce(
        (sum, prescription) => sum + (countsByPrescription[prescription] || 0),
        0
      );

      const amount = settlementPrescriptions.reduce((sum, prescription) => {
        const unitPrice = normalizedPriceMap[normalizePrescriptionKey(prescription)] || 0;
        return sum + (countsByPrescription[prescription] || 0) * unitPrice;
      }, 0);

      const incentive = settlementPrescriptions.reduce((sum, prescription) => {
        const unitPrice = normalizedPriceMap[normalizePrescriptionKey(prescription)] || 0;
        const prescriptionAmount = (countsByPrescription[prescription] || 0) * unitPrice;
        return sum + Math.round(
          prescriptionAmount * (getIncentivePercentage(prescription) / 100)
        );
      }, 0);

      const incentiveRateBreakdown = buildSettlementIncentiveRateBreakdown({
        countsByPrescription,
        prescriptions: settlementPrescriptions,
        prescriptionPrices: normalizedPriceMap,
        incentivePercentages: normalizedIncentiveMap,
        fallbackIncentivePercentage: incentivePercentage,
      });

      return {
        therapist: { ...therapist, id: therapist.key || therapist.id || therapist.name, name: therapist.displayName || therapist.name },
        countsByPrescription,
        totalCount,
        amount,
        incentive,
        incentiveRateBreakdown,
      };
    });

    const grandPrescriptionCounts = Object.fromEntries(
      settlementPrescriptions.map((prescription) => [
        prescription,
        summaryByTherapist.reduce(
          (sum, item) => sum + (item.countsByPrescription[prescription] || 0),
          0
        ),
      ])
    );

    const grandTotalCount = summaryByTherapist.reduce((sum, item) => sum + item.totalCount, 0);
    const grandAmount = summaryByTherapist.reduce((sum, item) => sum + item.amount, 0);
    const grandIncentive = summaryByTherapist.reduce((sum, item) => sum + item.incentive, 0);
    const grandIncentiveRateBreakdown = buildSettlementIncentiveRateBreakdown({
      countsByPrescription: grandPrescriptionCounts,
      prescriptions: settlementPrescriptions,
      prescriptionPrices: normalizedPriceMap,
      incentivePercentages: normalizedIncentiveMap,
      fallbackIncentivePercentage: incentivePercentage,
    });

    return {
      summaryByTherapist,
      grandPrescriptionCounts,
      grandTotalCount,
      grandAmount,
      grandIncentive,
      grandIncentiveRateBreakdown,
      incentiveRatePercentages: grandIncentiveRateBreakdown.map((summary) => summary.percentage),
    };
  }, [
    displayTherapists,
    getIncentivePercentage,
    incentivePercentage,
    normalizedIncentiveMap,
    normalizedPriceMap,
    safeLogs,
    settlementPrescriptions,
  ]);

  const horizontalPrescriptions = useMemo(() => {
    return settlementPrescriptions.filter(
      (prescription) => (settlement.grandPrescriptionCounts[prescription] || 0) > 0
    );
  }, [settlement.grandPrescriptionCounts, settlementPrescriptions]);
  const baseHorizontalSummaryPrescriptions = useMemo(() => (
    horizontalPrescriptions.length > 0
      ? horizontalPrescriptions
      : showOnlyTherapistPrescriptions
        ? [null]
        : horizontalPrescriptions
  ), [horizontalPrescriptions, showOnlyTherapistPrescriptions]);
  const displayedTherapistSummaries = settlement.summaryByTherapist;
  const showIncentiveRateSubtotals = treatmentLabel === '신장분사'
    && usesPrescriptionIncentives
    && settlement.incentiveRatePercentages.length > 0;
  const horizontalSummaryIncentiveRateGroups = useMemo(() => (
    showIncentiveRateSubtotals
      ? buildIncentiveRatePrescriptionGroups({
          prescriptions: baseHorizontalSummaryPrescriptions,
          incentivePercentages: normalizedIncentiveMap,
          fallbackIncentivePercentage: incentivePercentage,
        })
      : []
  ), [
    baseHorizontalSummaryPrescriptions,
    incentivePercentage,
    normalizedIncentiveMap,
    showIncentiveRateSubtotals,
  ]);
  const horizontalSummaryPrescriptions = horizontalSummaryIncentiveRateGroups.length > 0
    ? horizontalSummaryIncentiveRateGroups.flatMap((group) => group.prescriptions)
    : baseHorizontalSummaryPrescriptions;
  const horizontalTherapistPrescriptionGroups = useMemo(() => {
    const groups = showOnlyTherapistPrescriptions
      ? buildTherapistCompletedPrescriptionGroups({
          summaries: displayedTherapistSummaries,
          prescriptions: settlementPrescriptions,
          preserveEmptyColumn: true,
        })
      : buildTherapistPrescriptionDisplayGroups({
          rows: safeLogs,
          prescriptions: settlementPrescriptions,
          therapists: displayTherapists,
          sharedPrescriptionLimit: 0,
          emptyTherapistPrescriptionLimit: 3,
        });
    if (!showIncentiveRateSubtotals) return groups;

    return groups.map((group) => {
      const rateGroups = buildIncentiveRatePrescriptionGroups({
        prescriptions: group.prescriptions,
        incentivePercentages: normalizedIncentiveMap,
        fallbackIncentivePercentage: incentivePercentage,
      });
      return rateGroups.length > 0
        ? { ...group, prescriptions: rateGroups.flatMap((rateGroup) => rateGroup.prescriptions) }
        : group;
    });
  }, [
    displayTherapists,
    displayedTherapistSummaries,
    incentivePercentage,
    normalizedIncentiveMap,
    safeLogs,
    settlementPrescriptions,
    showIncentiveRateSubtotals,
    showOnlyTherapistPrescriptions,
  ]);
  const horizontalTherapistIncentiveRateGroups = useMemo(() => (
    showIncentiveRateSubtotals
      ? horizontalTherapistPrescriptionGroups.map((group) => {
          const rateGroups = buildIncentiveRatePrescriptionGroups({
            prescriptions: group.prescriptions,
            incentivePercentages: normalizedIncentiveMap,
            fallbackIncentivePercentage: incentivePercentage,
          });
          return rateGroups.length > 0
            ? rateGroups
            : [{ percentage: null, prescriptions: group.prescriptions.length > 0 ? group.prescriptions : [null] }];
        })
      : []
  ), [
    horizontalTherapistPrescriptionGroups,
    incentivePercentage,
    normalizedIncentiveMap,
    showIncentiveRateSubtotals,
  ]);
  const horizontalPrintColumns = useMemo(
    () => buildShockwaveSettlementPrintColumnWidths(
      horizontalTherapistPrescriptionGroups,
      81,
      treatmentLabel
    ),
    [horizontalTherapistPrescriptionGroups, treatmentLabel]
  );

  if (!displayTherapists.length) {
    return (
      <div className="sw-stats-empty">
        활성화된 {treatmentLabel} 치료사가 없어 결산표를 계산할 수 없습니다.
        <div className="empty-subtext">설정 탭에서 치료사와 결산 기준을 먼저 저장해 주세요.</div>
      </div>
    );
  }

  const renderViewModeSelector = (targetPricingMode, ariaLabel) => (
    <div className="sw-view-mode-selector" aria-label={ariaLabel}>
      <button
        type="button"
        className={`sw-view-mode-btn ${pricingMode === targetPricingMode && viewMode === 'horizontal' ? 'active' : ''}`}
        onClick={() => handleViewModeChange('horizontal', targetPricingMode)}
      >
        가로보기
      </button>
      <button
        type="button"
        className={`sw-view-mode-btn ${pricingMode === targetPricingMode && viewMode === 'horizontal2' ? 'active' : ''}`}
        onClick={() => handleViewModeChange('horizontal2', targetPricingMode)}
      >
        가로보기 2
      </button>
      <button
        type="button"
        className={`sw-view-mode-btn ${pricingMode === targetPricingMode && viewMode === 'vertical' ? 'active' : ''}`}
        onClick={() => handleViewModeChange('vertical', targetPricingMode)}
      >
        세로보기
      </button>
    </div>
  );

  return (
    <div data-treatment={treatmentLabel} data-view-mode={viewMode} className={`sw-settlement-stack sw-settlement-stack--shockwave ${viewMode === 'vertical' ? 'sw-settlement-stack--vertical' : ''} ${viewMode === 'horizontal2' ? 'sw-settlement-stack--horizontal2' : ''}`}>
      <div className="sw-settlement-view-mode-row">
        {allowRecentSummaries && <label className="settlement-recent-visibility-toggle"><input type="checkbox" checked={recentSummariesVisible} onChange={(event) => setRecentSummariesVisible(event.target.checked)} />{recentPeriodLabel} 결산/신환 현황 보기</label>}
        {headerControls}
        {renderViewModeSelector('standard', `기본 ${treatmentLabel} 결산 보기 방식`)}
        <div className="sw-cryo-view-mode-group">
          <span className="sw-cryo-view-mode-label">크라이오 반영 통계</span>
          {renderViewModeSelector('cryo', `크라이오 반영 ${treatmentLabel} 결산 보기 방식`)}
        </div>
      </div>

      {viewMode === 'horizontal' ? (
        <>
          <div className="sw-settlement-card sw-settlement-main-card">
            <div className="sw-settlement-header">
              <h2>{currentMonth}월 치료사별 {treatmentLabel}{isCryoAdjusted ? ' 크라이오 반영' : ''} 결산</h2>
              <div className="sw-settlement-meta">
                <span>{incentiveLabel}</span>
              </div>
            </div>

            <div className="sw-settlement-table-wrap sw-compact-table-wrap">
              <table className="sw-settlement-table sw-compact-settlement-table sw-horizontal-settlement-main-table">
                <colgroup>
                  <col className="sw-shockwave-settlement-label-column" />
                  {horizontalPrintColumns.map((column, columnIndex) => (
                    <col
                      key={`shockwave-print-column-${columnIndex}-${column.prescription}`}
                      className="sw-shockwave-settlement-prescription-column"
                      style={{ '--sw-shockwave-print-column-width': `${column.widthPercent}%` }}
                    />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    <th className="label-col" rowSpan={showIncentiveRateSubtotals ? 3 : 2}>구분</th>
                    {displayedTherapistSummaries.map((item, therapistIndex) => (
                      <th
                        key={item?.therapist?.id || item?.therapist?.name || therapistIndex}
                        colSpan={horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length || 1}
                        className={`therapist-col therapist-group-end therapist-tone-${therapistIndex % 5}`}
                      >
                        {item?.therapist?.name || ''}
                      </th>
                    ))}
                  </tr>
                  {showIncentiveRateSubtotals && (
                    <tr className="settlement-rate-header-row">
                      {displayedTherapistSummaries.flatMap((item, therapistIndex) => {
                        const rateGroups = horizontalTherapistIncentiveRateGroups[therapistIndex] || [];
                        return rateGroups.map((rateGroup, rateGroupIndex) => (
                          <th
                            key={`rate-header-${item?.therapist?.id || item?.therapist?.name || therapistIndex}-${rateGroup.percentage ?? 'empty'}`}
                            colSpan={rateGroup.prescriptions.length || 1}
                            className={`rate-header-col therapist-tone-${therapistIndex % 5}-cell ${getIncentiveRateToneClass(rateGroup.percentage)}${rateGroupIndex === rateGroups.length - 1 ? ' therapist-group-end' : ''}`}
                            data-incentive-rate={rateGroup.percentage ?? undefined}
                          >
                            {rateGroup.percentage !== null ? `인센티브 ${formatPercentage(rateGroup.percentage)}` : '—'}
                          </th>
                        ));
                      })}
                    </tr>
                  )}
                  <tr>
                    {displayedTherapistSummaries.flatMap((item, therapistIndex) =>
                      (horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions || []).map((prescription, prescriptionIndex, therapistPrescriptions) => (
                        <th data-incentive-rate={treatmentLabel === '신장분사' && prescription ? getIncentivePercentage(prescription) : undefined} key={`${item?.therapist?.id || item?.therapist?.name || therapistIndex}-${prescription || 'empty'}`} className={`prescription-col therapist-tone-${therapistIndex % 5}-sub${!prescription ? ' prescription-col--empty' : ''}${prescriptionIndex === therapistPrescriptions.length - 1 ? ' therapist-group-end' : ''}`} title={!prescription ? '완료 처방 없음' : prescription}>
                          {renderPrescriptionLabel(prescription, !showIncentiveRateSubtotals)}
                        </th>
                      ))
                    )}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th className="row-label">처방 건수</th>
                    {displayedTherapistSummaries.flatMap((item, therapistIndex) =>
                      (horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions || []).map((prescription, prescriptionIndex, therapistPrescriptions) => (
                        <td data-incentive-rate={treatmentLabel === '신장분사' && prescription ? getIncentivePercentage(prescription) : undefined} key={`count-${item?.therapist?.id || item?.therapist?.name || therapistIndex}-${prescription || 'empty'}`} className={`therapist-tone-${therapistIndex % 5}-cell${!prescription ? ' prescription-value--empty' : ''}${prescriptionIndex === therapistPrescriptions.length - 1 ? ' therapist-group-end' : ''}`}>
                          {prescription && settlement.grandPrescriptionCounts[prescription] >= 0
                            ? item.countsByPrescription[prescription] || 0
                            : 0}
                        </td>
                      ))
                    )}
                  </tr>
                  {showIncentiveRateSubtotals && (
                    <tr className="settlement-rate-subtotal-row">
                      <th className="row-label">{treatmentLabel} 합계(건)</th>
                      {displayedTherapistSummaries.flatMap((item, therapistIndex) => {
                        const rateGroups = horizontalTherapistIncentiveRateGroups[therapistIndex] || [];
                        return rateGroups.map((rateGroup, rateGroupIndex) => (
                          <td
                            key={`rate-count-${item?.therapist?.id || item?.therapist?.name || therapistIndex}-${rateGroup.percentage ?? 'empty'}`}
                            colSpan={rateGroup.prescriptions.length || 1}
                            className={`merged-value therapist-tone-${therapistIndex % 5}-cell ${getIncentiveRateToneClass(rateGroup.percentage)}${rateGroupIndex === rateGroups.length - 1 ? ' therapist-group-end' : ''}${horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length === 1 ? ' merged-value--single-prescription' : ''}`}
                          >
                            {formatCount(
                              rateGroup.percentage === null
                                ? 0
                                : getIncentiveRateSummary(item.incentiveRateBreakdown, rateGroup.percentage).count
                            )}
                          </td>
                        ));
                      })}
                    </tr>
                  )}
                  {showIncentiveRateSubtotals && (
                    <tr className="settlement-amount-row settlement-rate-subtotal-row">
                      <th className="row-label">결산 금액 합계</th>
                      {displayedTherapistSummaries.flatMap((item, therapistIndex) => {
                        const rateGroups = horizontalTherapistIncentiveRateGroups[therapistIndex] || [];
                        return rateGroups.map((rateGroup, rateGroupIndex) => (
                          <td
                            key={`rate-amount-${item?.therapist?.id || item?.therapist?.name || therapistIndex}-${rateGroup.percentage ?? 'empty'}`}
                            colSpan={rateGroup.prescriptions.length || 1}
                            className={`merged-value amount therapist-tone-${therapistIndex % 5}-cell ${getIncentiveRateToneClass(rateGroup.percentage)}${rateGroupIndex === rateGroups.length - 1 ? ' therapist-group-end' : ''}${horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length === 1 ? ' merged-value--single-prescription' : ''}`}
                          >
                            {rateGroup.percentage === null
                              ? formatCurrency(0)
                              : formatCurrency(
                                  getIncentiveRateSummary(
                                    item.incentiveRateBreakdown,
                                    rateGroup.percentage
                                  ).amount
                                )}
                          </td>
                        ));
                      })}
                    </tr>
                  )}
                  {showIncentiveRateSubtotals && (
                    <tr className="settlement-incentive-row settlement-rate-subtotal-row">
                      <th className="row-label">인센티브 합계</th>
                      {displayedTherapistSummaries.flatMap((item, therapistIndex) => {
                        const rateGroups = horizontalTherapistIncentiveRateGroups[therapistIndex] || [];
                        return rateGroups.map((rateGroup, rateGroupIndex) => (
                          <td
                            key={`rate-incentive-${item?.therapist?.id || item?.therapist?.name || therapistIndex}-${rateGroup.percentage ?? 'empty'}`}
                            colSpan={rateGroup.prescriptions.length || 1}
                            className={`merged-value incentive therapist-tone-${therapistIndex % 5}-cell ${getIncentiveRateToneClass(rateGroup.percentage)}${rateGroupIndex === rateGroups.length - 1 ? ' therapist-group-end' : ''}${horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length === 1 ? ' merged-value--single-prescription' : ''}`}
                          >
                            {rateGroup.percentage === null
                              ? formatCurrency(0)
                              : formatCurrency(
                                  getIncentiveRateSummary(
                                    item.incentiveRateBreakdown,
                                    rateGroup.percentage
                                  ).incentive
                                )}
                          </td>
                        ));
                      })}
                    </tr>
                  )}
                  <tr className={showIncentiveRateSubtotals ? 'settlement-rate-total-row' : undefined}>
                    <th className="row-label">{showIncentiveRateSubtotals ? `${treatmentLabel} 전체 합계(건)` : `${treatmentLabel} 합계(건)`}</th>
                    {displayedTherapistSummaries.map((item, therapistIndex) => (
                      <td key={`total-count-${item?.therapist?.id || item?.therapist?.name || therapistIndex}`} colSpan={horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length || 1} className={`merged-value therapist-group-end therapist-tone-${therapistIndex % 5}-cell${horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length === 1 ? ' merged-value--single-prescription' : ''}`}>
                        {formatCount(item.totalCount)}
                      </td>
                    ))}
                  </tr>
                  <tr className={`settlement-amount-row${showIncentiveRateSubtotals ? ' settlement-rate-total-row' : ''}`}>
                    <th className="row-label">{showIncentiveRateSubtotals ? '전체 결산 금액(원)' : '결산 금액(원)'}</th>
                    {displayedTherapistSummaries.map((item, therapistIndex) => (
                      <td key={`amount-${item?.therapist?.id || item?.therapist?.name || therapistIndex}`} colSpan={horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length || 1} className={`merged-value amount therapist-group-end therapist-tone-${therapistIndex % 5}-cell${horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length === 1 ? ' merged-value--single-prescription' : ''}`}>
                        {formatCurrency(item.amount)}
                      </td>
                    ))}
                  </tr>
                  <tr className={`settlement-incentive-row${showIncentiveRateSubtotals ? ' settlement-rate-total-row' : ''}`}>
                    <th className="row-label">{showIncentiveRateSubtotals ? '전체 인센티브 합계' : incentiveRowLabel}</th>
                    {displayedTherapistSummaries.map((item, therapistIndex) => (
                      <td key={`incentive-${item?.therapist?.id || item?.therapist?.name || therapistIndex}`} colSpan={horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length || 1} className={`merged-value incentive therapist-group-end therapist-tone-${therapistIndex % 5}-cell${horizontalTherapistPrescriptionGroups[therapistIndex]?.prescriptions.length === 1 ? ' merged-value--single-prescription' : ''}`}>
                        {formatCurrency(item.incentive)}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className={`sw-settlement-support-row${showRecentSummaries ? '' : ' sw-settlement-support-row--single'}`}>
            <div className="sw-settlement-card sw-grand-total-card">
              <div className="sw-settlement-header">
                <h2>총합계</h2>
                <div className="sw-settlement-meta">
                  <span>{currentMonth}월 전체</span>
                </div>
              </div>

              <div className="sw-settlement-table-wrap sw-compact-table-wrap">
                <table className="sw-settlement-table sw-grand-total-table">
                  <colgroup>
                    <col className="sw-shockwave-settlement-label-column" style={{ width: '28%' }} />
                    {horizontalSummaryPrescriptions.map((prescription) => (
                      <col
                        key={`grand-col-${prescription || 'empty'}`}
                        className="sw-shockwave-settlement-prescription-column"
                        style={{
                          width: `${72 / Math.max(1, horizontalSummaryPrescriptions.length)}%`,
                        }}
                      />
                    ))}
                  </colgroup>
                  <thead>
                    {showIncentiveRateSubtotals ? (
                      <>
                        <tr>
                          <th className="label-col" rowSpan={2}>구분</th>
                          {horizontalSummaryIncentiveRateGroups.map((rateGroup) => (
                            <th
                              key={`grand-rate-head-${rateGroup.percentage}`}
                              className={`rate-header-col ${getIncentiveRateToneClass(rateGroup.percentage)}`}
                              colSpan={rateGroup.prescriptions.length}
                              data-incentive-rate={rateGroup.percentage}
                            >
                              인센티브 {formatPercentage(rateGroup.percentage)}
                            </th>
                          ))}
                        </tr>
                        <tr>
                          {horizontalSummaryPrescriptions.map((prescription) => (
                            <th
                              data-incentive-rate={treatmentLabel === '신장분사' && prescription ? getIncentivePercentage(prescription) : undefined}
                              key={`grand-summary-head-${prescription || 'empty'}`}
                              className="prescription-col"
                            >
                              {renderPrescriptionLabel(prescription, false)}
                            </th>
                          ))}
                        </tr>
                      </>
                    ) : (
                      <tr>
                        <th className="label-col">구분</th>
                        {horizontalSummaryPrescriptions.map((prescription) => (
                          <th
                            data-incentive-rate={treatmentLabel === '신장분사' && prescription ? getIncentivePercentage(prescription) : undefined}
                            key={`grand-summary-head-${prescription || 'empty'}`}
                            className="prescription-col"
                          >
                            {renderPrescriptionLabel(prescription)}
                          </th>
                        ))}
                      </tr>
                    )}
                  </thead>
                  <tbody>
                    <tr>
                      <th className="row-label">처방 건수</th>
                      {horizontalSummaryPrescriptions.map((prescription) => (
                        <td data-incentive-rate={treatmentLabel === '신장분사' && prescription ? getIncentivePercentage(prescription) : undefined} key={`grand-summary-count-${prescription || 'empty'}`} className="grand-value">
                          {formatCount(settlement.grandPrescriptionCounts[prescription] || 0)}
                        </td>
                      ))}
                    </tr>
                    {showIncentiveRateSubtotals && (
                      <tr className="settlement-rate-subtotal-row">
                        <th className="row-label">{treatmentLabel} 합계(건)</th>
                        {horizontalSummaryIncentiveRateGroups.map((rateGroup) => (
                          <td
                            key={`grand-rate-count-${rateGroup.percentage}`}
                            className={`grand-value merged-value ${getIncentiveRateToneClass(rateGroup.percentage)}`}
                            colSpan={rateGroup.prescriptions.length}
                          >
                            {formatCount(
                              getIncentiveRateSummary(
                                settlement.grandIncentiveRateBreakdown,
                                rateGroup.percentage
                              ).count
                            )}
                          </td>
                        ))}
                      </tr>
                    )}
                    {showIncentiveRateSubtotals && (
                      <tr className="settlement-amount-row settlement-rate-subtotal-row">
                        <th className="row-label">결산 금액 합계</th>
                        {horizontalSummaryIncentiveRateGroups.map((rateGroup) => (
                          <td
                            key={`grand-rate-amount-${rateGroup.percentage}`}
                            className={`grand-value merged-value amount grand-rate-cell--white ${getIncentiveRateToneClass(rateGroup.percentage)}`}
                            style={{ backgroundColor: '#ffffff', background: '#ffffff' }}
                            colSpan={rateGroup.prescriptions.length}
                          >
                            {formatCurrency(
                              getIncentiveRateSummary(
                                settlement.grandIncentiveRateBreakdown,
                                rateGroup.percentage
                              ).amount
                            )}
                          </td>
                        ))}
                      </tr>
                    )}
                    {showIncentiveRateSubtotals && (
                      <tr className="settlement-incentive-row settlement-rate-subtotal-row">
                        <th className="row-label">인센티브 합계</th>
                        {horizontalSummaryIncentiveRateGroups.map((rateGroup) => (
                          <td
                            key={`grand-rate-incentive-${rateGroup.percentage}`}
                            className={`grand-value merged-value incentive grand-rate-cell--white ${getIncentiveRateToneClass(rateGroup.percentage)}`}
                            style={{ backgroundColor: '#ffffff', background: '#ffffff' }}
                            colSpan={rateGroup.prescriptions.length}
                          >
                            {formatCurrency(
                              getIncentiveRateSummary(
                                settlement.grandIncentiveRateBreakdown,
                                rateGroup.percentage
                              ).incentive
                            )}
                          </td>
                        ))}
                      </tr>
                    )}
                    <tr className={showIncentiveRateSubtotals ? 'settlement-rate-total-row' : undefined}>
                      <th className="row-label">{showIncentiveRateSubtotals ? `${treatmentLabel} 전체 합계(건)` : `${treatmentLabel} 합계(건)`}</th>
                      <td className="grand-value merged-value" colSpan={horizontalSummaryPrescriptions.length}>
                        {formatCount(settlement.grandTotalCount)}
                      </td>
                    </tr>
                    <tr className={`settlement-amount-row${showIncentiveRateSubtotals ? ' settlement-rate-total-row' : ''}`}>
                      <th className="row-label">{showIncentiveRateSubtotals ? '전체 결산 금액(원)' : '결산 금액(원)'}</th>
                      <td className="grand-value merged-value amount" colSpan={horizontalSummaryPrescriptions.length}>
                        {formatCurrency(settlement.grandAmount)}
                      </td>
                    </tr>
                    <tr className={`settlement-incentive-row${showIncentiveRateSubtotals ? ' settlement-rate-total-row' : ''}`}>
                      <th className="row-label">{showIncentiveRateSubtotals ? '전체 인센티브 합계' : incentiveRowLabel}</th>
                      <td className="grand-value merged-value incentive" colSpan={horizontalSummaryPrescriptions.length}>
                        {formatCurrency(settlement.grandIncentive)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {showRecentSummaries && (
            <div className="sw-settlement-card sw-recent-summary-card">
              <div className="sw-settlement-header">
                <h2>{recentPeriodLabel} {treatmentLabel}{isCryoAdjusted ? ' 크라이오 반영' : ''} 결산/신환 현황</h2>
                <div className="sw-settlement-meta sw-recent-period-control">
                  <input
                    type="text"
                    value={recentPeriodInput}
                    onChange={(event) => onRecentPeriodInputChange?.(event.target.value)}
                    placeholder="최근 6개월"
                    aria-label={`${treatmentLabel} 최근 현황 기간`}
                  />
                </div>
              </div>

              <div className="sw-settlement-table-wrap sw-compact-table-wrap">
                <table className="sw-summary-table sw-compact-summary-table">
                  <thead>
                    <tr>
                      <th>월</th>
                      <th>건수(건)</th>
                      <th>결산 금액(원)</th>
                      <th>신환(명)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentSummariesLoading ? (
                      <tr>
                        <td colSpan={4}>최근 현황 불러오는 중...</td>
                      </tr>
                    ) : (
                      displayedRecentMonthlySummaries.map((item) => (
                        <tr key={item.monthKey}>
                          <th className="month-label">{item.label}</th>
                          <td>{formatCount(item.totalCount)}</td>
                          <td className="amount">{formatCurrency(item.amount)}</td>
                          <td className="new-patient">{item.newPatientCount}명</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            )}
          </div>
        </>
      ) : viewMode === 'horizontal2' ? (
        <ShockwaveSettlementHorizontalCompactView
          currentMonth={currentMonth}
          incentivePercentage={incentivePercentage}
          incentivePercentages={incentivePercentages}
          incentiveLabel={incentiveLabel}
          isCryoAdjusted={isCryoAdjusted}
          normalizedPriceMap={normalizedPriceMap}
          onRecentPeriodInputChange={onRecentPeriodInputChange}
          prescriptions={settlementPrescriptions}
          recentMonthlySummaries={displayedRecentMonthlySummaries}
          recentPeriodInput={recentPeriodInput}
          recentPeriodLabel={recentPeriodLabel}
          settlement={settlement}
          recentSummariesLoading={recentSummariesLoading}
          treatmentLabel={treatmentLabel}
          showRecentSummaries={showRecentSummaries}
          showOnlyTherapistPrescriptions={showOnlyTherapistPrescriptions}
        />
      ) : (
        <>
        <div className="sw-settlement-vertical-layout">
          <div className="sw-settlement-vertical-heading-row">
            <div className="sw-settlement-vertical-header-wrap">
              <div className="sw-settlement-header">
                <h2>{currentMonth}월 치료사별 {treatmentLabel}{isCryoAdjusted ? ' 크라이오 반영' : ''} 결산</h2>
                <div className="sw-settlement-meta">
                  <span>{incentiveLabel}</span>
                </div>
              </div>
            </div>
            <div className="sw-settlement-header sw-settlement-vertical-summary-heading">
              <h2>{currentMonth}월 총 결산</h2>
            </div>
          </div>

          <div className="sw-settlement-vertical-body">
            <div className="sw-settlement-vertical-left">
              {displayedTherapistSummaries.map((item, therapistIndex) => {
                const completedPrescriptions = getTherapistCompletedPrescriptions(
                  item,
                  settlementPrescriptions
                );
                const therapistPrescriptions = completedPrescriptions.length > 0
                  ? completedPrescriptions
                  : showOnlyTherapistPrescriptions
                    ? [null]
                    : completedPrescriptions;

                return (
                <div key={item.therapist.id || item.therapist.name} className="sw-vertical-therapist-card">
                  <div className={`sw-vertical-therapist-header therapist-tone-${therapistIndex % 3}`}>
                    <h3>{item.therapist.name} 치료사</h3>
                  </div>
                  <div className="sw-settlement-table-wrap">
                    <table className="sw-vertical-therapist-table" data-incentive-column={showIncentiveColumn}>
                      <thead>
                        <tr>
                          <th>처방명</th>
                          <th>건수</th>
                          <th>건별 결산금액</th>
                          <th>건별 인센티브</th>
                          {showIncentiveColumn && <th className="sw-settlement-rate-cell">인센 %</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {therapistPrescriptions.map((prescription, index, rows) => {
                            const rateSpan = getConsecutiveRowSpan(rows, index, (p) => p ? getIncentivePercentage(p) : null);
                            const count = item.countsByPrescription[prescription] || 0;
                            const unitPrice = normalizedPriceMap[normalizePrescriptionKey(prescription)] || 0;
                            const prescriptionAmount = count * unitPrice;
                            const prescriptionIncentivePercentage = getIncentivePercentage(prescription);
                            const prescriptionIncentive = Math.round(
                              prescriptionAmount * (prescriptionIncentivePercentage / 100)
                            );
                            const nextPrescription = rows[index + 1];
                            const nextRate = nextPrescription ? getIncentivePercentage(nextPrescription) : null;
                            const isRateGroupEnd = Boolean(prescription) && (index === rows.length - 1 || nextRate !== prescriptionIncentivePercentage);
                            const rateSummary = isRateGroupEnd && showIncentiveRateSubtotals
                              ? (item.incentiveRateBreakdown?.find((r) => r.percentage === prescriptionIncentivePercentage) || {
                                  percentage: prescriptionIncentivePercentage,
                                  count: 0,
                                  amount: 0,
                                  incentive: 0,
                                })
                              : null;
                            const effectiveRateSpan = (showIncentiveRateSubtotals && Boolean(prescription) && rateSpan > 0)
                              ? rateSpan + 1
                              : rateSpan;

                            return (
                              <React.Fragment key={prescription || 'empty'}>
                                <tr data-incentive-rate={showIncentiveColumn && prescription ? prescriptionIncentivePercentage : undefined}>
                                  <td className="prescription-name" title={!prescription ? '완료 처방 없음' : undefined}>{renderPrescriptionLabel(prescription, !showIncentiveColumn)}</td>
                                  <td className="count-val">{count > 0 ? `${count}건` : '-'}</td>
                                  <td className="amount-val">{prescriptionAmount > 0 ? formatCurrency(prescriptionAmount) : '-'}</td>
                                  <td className="incentive-val">
                                    {prescriptionIncentive > 0 ? formatCurrency(prescriptionIncentive) : '-'}
                                  </td>
                                  {showIncentiveColumn && effectiveRateSpan > 0 && <td className="sw-settlement-rate-cell" rowSpan={effectiveRateSpan}>{renderIncentiveBadge(prescription)}</td>}
                                </tr>
                                {rateSummary && (
                                  <tr key={`vertical-therapist-rate-${rateSummary.percentage}`} className={`settlement-rate-subtotal-row ${getIncentiveRateToneClass(rateSummary.percentage)}`}>
                                    <th>{formatPercentage(rateSummary.percentage)} 합계</th>
                                    <td>{rateSummary.count > 0 ? `${rateSummary.count}건` : '-'}</td>
                                    <td className="amount-val">{rateSummary.amount > 0 ? formatCurrency(rateSummary.amount) : '-'}</td>
                                    <td className="incentive-val">{rateSummary.incentive > 0 ? formatCurrency(rateSummary.incentive) : '-'}</td>
                                    {!showIncentiveRateSubtotals && showIncentiveColumn && <td className="sw-settlement-rate-cell" />}
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        {showIncentiveRateSubtotals && (!therapistPrescriptions[0]) && item.incentiveRateBreakdown?.map((rateSummary) => (
                          <tr key={`vertical-therapist-rate-${rateSummary.percentage}`} className={`settlement-rate-subtotal-row ${getIncentiveRateToneClass(rateSummary.percentage)}`}>
                            <th>{formatPercentage(rateSummary.percentage)} 합계</th>
                            <td>{rateSummary.count > 0 ? `${rateSummary.count}건` : '-'}</td>
                            <td className="amount-val">{rateSummary.amount > 0 ? formatCurrency(rateSummary.amount) : '-'}</td>
                            <td className="incentive-val">{rateSummary.incentive > 0 ? formatCurrency(rateSummary.incentive) : '-'}</td>
                            {showIncentiveColumn && <td className="sw-settlement-rate-cell" />}
                          </tr>
                        ))}
                        <tr className={`vertical-total-row therapist-tone-${therapistIndex % 3}${showIncentiveRateSubtotals ? ' settlement-rate-total-row' : ''}`}>
                          <th>{showIncentiveRateSubtotals ? '전체 합계' : '합계'}</th>
                          <td>{item.totalCount > 0 ? `${item.totalCount}건` : '-'}</td>
                          <td className="amount-val">{item.amount > 0 ? formatCurrency(item.amount) : '-'}</td>
                          <td className="incentive-val">
                            {item.incentive > 0
                              ? formatCurrency(item.incentive)
                              : '-'}
                          </td>
                          {showIncentiveColumn && <td className="sw-settlement-rate-cell" />}
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
                );
              })}
            </div>

            <div className="sw-settlement-vertical-right">
              {/* [월] 총 결산 */}
              <div className="sw-settlement-card sw-vertical-summary-card">
                <div className="sw-settlement-table-wrap">
                  <table className="sw-vertical-summary-table">
                    <thead>
                      <tr>
                        <th>구분</th>
                        <th>총 건수</th>
                        <th>결산 총액</th>
                        <th>인센티브 총액</th>
                      </tr>
                    </thead>
                    <tbody>
                      {showIncentiveRateSubtotals && settlement.grandIncentiveRateBreakdown.map((rateSummary) => (
                        <tr key={`vertical-grand-rate-${rateSummary.percentage}`} className={`settlement-rate-subtotal-row ${getIncentiveRateToneClass(rateSummary.percentage)}`}>
                          <th>{formatPercentage(rateSummary.percentage)} 합계</th>
                          <td>{rateSummary.count}건</td>
                          <td className="amount-val">{formatCurrency(rateSummary.amount)}</td>
                          <td className="incentive-val">{formatCurrency(rateSummary.incentive)}</td>
                        </tr>
                      ))}
                      <tr className={`grand-total-row${showIncentiveRateSubtotals ? ' settlement-rate-total-row' : ''}`}>
                        <th>{showIncentiveRateSubtotals ? '전체 합계' : '총 합계'}</th>
                        <td>{settlement.grandTotalCount}건</td>
                        <td className="amount-val">{formatCurrency(settlement.grandAmount)}</td>
                        <td className="incentive-val">{formatCurrency(settlement.grandIncentive)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* [월] 처방별 총 결산 */}
              <div className="sw-settlement-card sw-vertical-summary-card">
                <div className="sw-settlement-header">
                  <h2>{currentMonth}월 처방별 총 결산</h2>
                </div>
                <div className="sw-settlement-table-wrap">
                  <table className="sw-vertical-prescription-summary-table" data-incentive-column={showIncentiveColumn}>
                    <thead>
                      <tr>
                        <th>처방명</th>
                        <th>건수</th>
                        <th>건별 결산금액</th>
                        <th>건별 인센티브</th>
                        {showIncentiveColumn && <th className="sw-settlement-rate-cell">인센 %</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {settlementPrescriptions
                        .filter((prescription) => (settlement.grandPrescriptionCounts[prescription] || 0) > 0)
                        .map((prescription, index, rows) => {
                          const rateSpan = getConsecutiveRowSpan(rows, index, getIncentivePercentage);
                          const count = settlement.grandPrescriptionCounts[prescription] || 0;
                          const unitPrice = normalizedPriceMap[normalizePrescriptionKey(prescription)] || 0;
                          const prescriptionAmount = count * unitPrice;
                          const prescriptionIncentivePercentage = getIncentivePercentage(prescription);
                          const prescriptionIncentive = Math.round(
                            prescriptionAmount * (prescriptionIncentivePercentage / 100)
                          );

                          return (
                            <tr key={prescription} data-incentive-rate={showIncentiveColumn ? prescriptionIncentivePercentage : undefined}>
                              <td className="prescription-name">{renderPrescriptionLabel(prescription, !showIncentiveColumn)}</td>
                              <td className="count-val">{count > 0 ? `${count}건` : '-'}</td>
                              <td className="amount-val">{prescriptionAmount > 0 ? formatCurrency(prescriptionAmount) : '-'}</td>
                              <td className="incentive-val">
                                {prescriptionIncentive > 0 ? formatCurrency(prescriptionIncentive) : '-'}
                              </td>
                              {showIncentiveColumn && rateSpan > 0 && <td className="sw-settlement-rate-cell" rowSpan={rateSpan}>{renderIncentiveBadge(prescription)}</td>}
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 최근 6개월 충격파 결산/신환 현황 */}
              {showRecentSummaries && (
              <div className="sw-settlement-card sw-recent-summary-card sw-vertical-recent-card">
                <div className="sw-settlement-header">
                  <h2>{recentPeriodLabel} {treatmentLabel}{isCryoAdjusted ? ' 크라이오 반영' : ''} 결산/신환 현황</h2>
                  <div className="sw-settlement-meta sw-recent-period-control">
                    <input
                      type="text"
                      value={recentPeriodInput}
                      onChange={(event) => onRecentPeriodInputChange?.(event.target.value)}
                      placeholder="최근 6개월"
                      aria-label={`${treatmentLabel} 최근 현황 기간`}
                    />
                  </div>
                </div>

                <div className="sw-settlement-table-wrap sw-compact-table-wrap">
                  <table className="sw-summary-table sw-compact-summary-table">
                    <thead>
                      <tr>
                        <th>월</th>
                        <th>건수(건)</th>
                        <th>결산 금액(원)</th>
                        <th>신환(명)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentSummariesLoading ? (
                        <tr>
                          <td colSpan={4}>최근 현황 불러오는 중...</td>
                        </tr>
                      ) : (
                        displayedRecentMonthlySummaries.map((item) => (
                          <tr key={item.monthKey}>
                            <th className="month-label">{item.label}</th>
                            <td>{formatCount(item.totalCount)}</td>
                            <td className="amount">{formatCurrency(item.amount)}</td>
                            <td className="new-patient">{item.newPatientCount}명</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              )}
            </div>
          </div>
        </div>
        </>
      )}
    </div>
  );
}
