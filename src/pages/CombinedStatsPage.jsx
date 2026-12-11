import CombinedRecentTreatmentTable from '../components/shockwave/CombinedRecentTreatmentTable';
import CombinedPatientAverageStats from '../components/shockwave/CombinedPatientAverageStats';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Printer, RefreshCw } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useSchedule } from '../contexts/ScheduleContext';
import { useToast } from '../components/common/Toast';
import { supabase } from '../lib/supabaseClient';
import { isAdminUser } from '../lib/authPermissions';
import { getTodayKST } from '../lib/calendarUtils';
import {
  buildCombinedStatsMonthSummary,
  COMBINED_STATS_TREATMENTS,
} from '../lib/combinedStatsUtils';
import { normalizeManualTherapyLogRows } from '../lib/manualTherapyLogUtils';
import { collectCompletedManualScheduleRowsForMonth } from '../lib/manualTherapyUtils';
import { formatRecentPeriodLabel, parseRecentPeriodMonths } from '../lib/recentPeriodUtils';
import { getEffectiveSettlementSettings } from '../lib/settlementSettings';
import { collectCompletedShockwaveScheduleRowsForMonth } from '../lib/shockwaveSyncUtils';
import { fetchAllPaginatedRows } from '../lib/scheduleStatsSyncUtils';
import {
  buildScheduleMemoMapForStats,
  getRecentScheduleMonthTargets,
  loadScheduleMemosForStatsMonth,
  loadStatsMonthlyTherapists,
  prefetchScheduleRowsForStatsMonth,
  prefetchStatsMonthlyTherapists,
  resolveScheduleMemosForStatsMonth,
} from '../lib/statsScheduleSourceUtils';
import { loadStatsMonthsProgressively } from '../lib/statsSectionLoadingUtils';
import { buildCombinedPrescriptionDetails, buildCombinedRateTotals, getCombinedSummaryAnchorIndex } from '../lib/combinedPrescriptionDetails';
import ManualTherapySixMonthIonTreatment from '../components/shockwave/ManualTherapySixMonthIonTreatment';
import { setManualTherapyIonTreatment } from '../lib/manualTherapyIonTreatmentUtils';
import { printSettlementTable } from '../lib/printSettlementTable';
import {
  getIncludedCombinedStatsTreatments,
  resolveEffectiveHiddenCombinedStatsTreatments,
  resolveEffectiveHiddenTopTabs,
  resolveEffectiveIncludeHiddenTabsInCombinedStats,
} from '../lib/topTabVisibilityUtils';
import '../styles/combined_stats.css';

const LOG_FIELDS = 'id,date,patient_name,chart_number,visit_count,body_part,therapist_name,prescription,prescription_count,source,scheduler_cell_key,created_at';
const COMBINED_STATS_CACHE_TTL_MS = 3 * 60 * 1000;
const combinedStatsCache = new Map();

function readFreshCombinedStatsCache(scope) {
  const entry = combinedStatsCache.get(scope);
  if (!entry) return null;
  if (Date.now() - entry.updatedAt > COMBINED_STATS_CACHE_TTL_MS) {
    combinedStatsCache.delete(scope);
    return null;
  }
  return entry;
}

function writeCombinedStatsCache(scope, { summaries, hasHistoricalLoaded }) {
  combinedStatsCache.set(scope, {
    summaries,
    hasHistoricalLoaded: Boolean(hasHistoricalLoaded),
    updatedAt: Date.now(),
  });
}

if (typeof window !== 'undefined') {
  const clearCombinedStatsCache = () => {
    combinedStatsCache.clear();
  };
  window.addEventListener('clinic-stats-updated', clearCombinedStatsCache);
  window.addEventListener('clinic-stats-cache-invalidate', clearCombinedStatsCache);
}

function formatCount(value) {
  return `${Math.max(0, Number(value) || 0).toLocaleString('ko-KR')}건`;
}

function formatCurrency(value) {
  return `${Math.max(0, Number(value) || 0).toLocaleString('ko-KR')}원`;
}

function formatIncentiveRate(value) {
  const rate = Math.max(0, Number(value) || 0);
  return `${rate.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}%`;
}

function IncentiveRateList({ rates = [] }) {
  if (!Array.isArray(rates) || rates.length === 0) return <span>—</span>;
  return (
    <div className="combined-incentive-rate-list">
      {rates.map((rate) => (
        <span key={rate} className="combined-incentive-rate-badge">
          {formatIncentiveRate(rate)}
        </span>
      ))}
    </div>
  );
}

function buildTherapistTreatmentDetailSections(item, isAdmin = false, includedTreatments = item?.includedTreatments) {
  const hasAnyActivity = Math.max(0, Number(item?.total?.count) || 0) > 0;
  if (!hasAnyActivity) return [];
  const includeShockwave = includedTreatments?.shockwave !== false;
  const includeShinjang = includedTreatments?.shinjang_spray !== false;
  const includeManual = Boolean(isAdmin) && includedTreatments?.manual_therapy !== false;

  const sections = [];

  // 1. 충격파
  const shockwaveTotal = item?.treatments?.shockwave || { count: 0, amount: 0, incentive: 0 };
  if (includeShockwave && Number(shockwaveTotal.count) > 0) {
    const parentRow = {
      ...shockwaveTotal,
      label: '충격파 7%',
      rates: [7],
      isParent: true,
    };
    const childRows = (item?.prescriptionGroups?.shockwave || [])
      .filter((row) => Number(row?.count) > 0)
      .map((row) => ({
        ...row,
        label: row.prescription,
        rates: [7],
        isChild: true,
      }));
    sections.push({
      key: 'shockwave',
      label: '충격파',
      value: shockwaveTotal,
      rows: [parentRow, ...childRows],
    });
  }

  // 2. 신장분사 (7%와 15%가 각각 상위 항목으로 나옴)
  if (includeShinjang) {
    const therapistShinjangMap = new Map(
      (Array.isArray(item?.shinjangIncentiveGroups) ? item.shinjangIncentiveGroups : [])
        .map((g) => [Number(g.rate), g])
    );
    const shinjangRates = isAdmin ? [7, 15] : [7];
    shinjangRates.forEach((rate) => {
      const rateSummary = therapistShinjangMap.get(rate);
      if (!rateSummary || Number(rateSummary.count) <= 0) return;

      const parentRow = {
        ...rateSummary,
        label: `신장분사 ${formatIncentiveRate(rate)}`,
        rates: [rate],
        isParent: true,
      };
      const childRows = (item?.prescriptionGroups?.shinjang_spray || [])
        .filter((row) => Number(row?.rate) === rate && Number(row?.count) > 0)
        .map((row) => ({
          ...row,
          label: row.prescription.replace(/신장\s*분사\s*/g, '신장 '),
          rates: [rate],
          isChild: true,
        }));
      sections.push({
        key: `shinjang_spray_${rate}`,
        label: '신장분사',
        value: rateSummary,
        rows: [parentRow, ...childRows],
      });
    });
  }

  // 3. 도수치료 (isAdmin 및 포함 설정일 때만)
  if (includeManual) {
    const manualTotal = item?.treatments?.manual_therapy || { count: 0, amount: 0, incentive: 0 };
    if (Number(manualTotal.count) > 0) {
      const parentRow = {
        ...manualTotal,
        label: '도수치료 15%',
        rates: [15],
        isParent: true,
      };
      const childRows = (item?.prescriptionGroups?.manual_therapy || [])
        .filter((row) => Number(row?.count) > 0)
        .map((row) => ({
          ...row,
          label: row.prescription,
          rates: [15],
          isChild: true,
        }));
      sections.push({
        key: 'manual_therapy',
        label: '도수치료',
        value: manualTotal,
        rows: [parentRow, ...childRows],
      });
    }
  }

  return sections;
}

function buildTherapistTreatmentSections(item, isAdmin = false, includedTreatments = item?.includedTreatments) {
  const hasAnyActivity = Math.max(0, Number(item?.total?.count) || 0) > 0;
  if (!hasAnyActivity) return [];
  const includeShockwave = includedTreatments?.shockwave !== false;
  const includeShinjang = includedTreatments?.shinjang_spray !== false;
  const includeManual = Boolean(isAdmin) && includedTreatments?.manual_therapy !== false;

  return COMBINED_STATS_TREATMENTS.filter((treatment) => {
    if (treatment.key === 'shockwave') return includeShockwave;
    if (treatment.key === 'shinjang_spray') return includeShinjang;
    if (treatment.key === 'manual_therapy') return includeManual;
    return true;
  }).map((treatment) => {
    const value = item?.treatments?.[treatment.key] || { count: 0, amount: 0, incentive: 0 };
    if (treatment.key === 'shinjang_spray') {
      const therapistShinjangMap = new Map(
        (Array.isArray(item?.shinjangIncentiveGroups) ? item.shinjangIncentiveGroups : [])
          .map((g) => [Number(g.rate), g])
      );
      // 처방명 대신 인센율로 구분하고, 실적이 있는 행만 표시한다.
      const rows = (isAdmin ? [7, 15] : [7]).map((rate) => {
        const found = therapistShinjangMap.get(rate);
        if (found) {
          return { ...found, label: `신장분사 ${formatIncentiveRate(rate)}`, rates: [rate] };
        }
        return {
          rate,
          label: `신장분사 ${formatIncentiveRate(rate)}`,
          count: 0,
          amount: 0,
          incentive: 0,
          rates: [rate],
        };
      });

      return { ...treatment, value, rows };
    }

    const rows = [{
      ...value,
      label: treatment.key === 'shockwave' ? '충격파 7%' : '도수치료 15%',
      rates: item?.incentiveRates?.[treatment.key] || [],
    }];
    return { ...treatment, value, rows };
  }).map((section) => ({
    ...section,
    rows: section.rows.filter((row) => Number(row.count) > 0),
  })).filter((section) => section.rows.length > 0);
}

function getTherapistRateTotals(item, isAdmin = false, includedTreatments = item?.includedTreatments) {
  const includeShockwave = includedTreatments?.shockwave !== false;
  const includeShinjang = includedTreatments?.shinjang_spray !== false;
  const includeManual = Boolean(isAdmin) && includedTreatments?.manual_therapy !== false;
  const shockwave = (includeShockwave ? item?.treatments?.shockwave : null) || { count: 0, amount: 0, incentive: 0 };
  const shinjangGroups = includeShinjang && Array.isArray(item?.shinjangIncentiveGroups) ? item.shinjangIncentiveGroups : [];
  const shinjang7 = shinjangGroups.find((g) => Number(g?.rate) === 7);
  const shinjang15 = shinjangGroups.find((g) => Number(g?.rate) === 15);
  const manual = (includeManual ? item?.treatments?.manual_therapy : null) || { count: 0, amount: 0, incentive: 0 };

  const rate7Total = {
    count: (Number(shockwave.count) || 0) + (Number(shinjang7?.count) || 0),
    amount: (Number(shockwave.amount) || 0) + (Number(shinjang7?.amount) || 0),
    incentive: (Number(shockwave.incentive) || 0) + (Number(shinjang7?.incentive) || 0),
  };

  const rate15Total = {
    count: (isAdmin ? Number(shinjang15?.count) || 0 : 0) + (Number(manual.count) || 0),
    amount: (isAdmin ? Number(shinjang15?.amount) || 0 : 0) + (Number(manual.amount) || 0),
    incentive: (isAdmin ? Number(shinjang15?.incentive) || 0 : 0) + (Number(manual.incentive) || 0),
  };

  return { rate7Total, rate15Total };
}

function buildRecentMetricItems(
  summary,
  metric,
  { includeShockwave = true, includeShinjang = true, includeManual = true, totalOnly = false } = {}
) {
  const treatmentTotals = summary?.treatmentTotals || {};
  const shinjangTotal = treatmentTotals.shinjang_spray || {};
  const shinjangGroups = Array.isArray(summary?.shinjangIncentiveGroups)
    ? summary.shinjangIncentiveGroups
    : [];
  const total = summary?.total || {
    count: summary?.totalCount,
    amount: summary?.amount,
    incentive: summary?.incentive,
  };
  const shinjangItems = shinjangGroups.length > 0
    ? shinjangGroups.map((group) => ({
        key: `shinjang-${group.rate}`,
        label: `신장분사 ${formatIncentiveRate(group.rate)}`,
        tone: 'shinjang',
        value: group?.[metric],
      }))
    : [{ key: 'shinjang', label: '신장분사', tone: 'shinjang', value: shinjangTotal?.[metric] }];

  if (totalOnly) {
    return [{ key: 'total', label: '전체', tone: 'total', value: total?.[metric] }];
  }

  return [
    { key: 'total', label: '전체', tone: 'total', value: total?.[metric] },
    ...(includeShockwave ? [{
      key: 'shockwave',
      label: '충격파',
      tone: 'shockwave',
      value: treatmentTotals.shockwave?.[metric],
    }] : []),
    ...(includeShinjang ? [
      { key: 'shinjang-total', label: '신장분사(전체)', tone: 'shinjang-total', value: shinjangTotal?.[metric] },
      ...shinjangItems,
    ] : []),
    ...(includeManual ? [{
      key: 'manual',
      label: '도수치료',
      tone: 'manual',
      value: treatmentTotals.manual_therapy?.[metric],
    }] : []),
  ];
}

function RecentMetricBreakdown({
  summary,
  metric,
  includeManual = true,
  includedTreatments = null,
  totalOnly = false,
}) {
  const formatter = metric === 'count' ? formatCount : formatCurrency;
  const effectiveIncluded = includedTreatments || summary?.includedTreatments || null;
  const items = buildRecentMetricItems(summary, metric, {
    includeShockwave: effectiveIncluded?.shockwave !== false,
    includeShinjang: effectiveIncluded?.shinjang_spray !== false,
    includeManual: Boolean(includeManual) && effectiveIncluded?.manual_therapy !== false,
    totalOnly,
  });

  if (totalOnly && items.length === 1) {
    const single = items[0];
    return (
      <div className={`combined-recent-single-value combined-recent-single-value--${metric}`}>
        <strong>{formatter(single.value)}</strong>
      </div>
    );
  }

  return (
    <div className={`combined-recent-breakdown combined-recent-breakdown--${metric}`}>
      {items.map((item) => (
        <div
          key={item.key}
          className={`combined-recent-breakdown-item combined-recent-breakdown-item--${item.tone}`}
        >
          <span>{item.label}</span>
          <strong>{formatter(item.value)}</strong>
        </div>
      ))}
    </div>
  );
}

function buildMonthLogQuery(tableName, year, month) {
  const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const endDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
  const today = getTodayKST();
  const isCurrentCalendarMonth = today.getFullYear() === Number(year)
    && today.getMonth() + 1 === Number(month);
  const todayDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  let query = supabase
    .from(tableName)
    .select(LOG_FIELDS)
    .gte('date', startDate);
  query = isCurrentCalendarMonth ? query.lte('date', todayDate) : query.lt('date', endDate);
  return query
    .order('date', { ascending: true })
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
}

async function fetchMonthLogRows(tableName, year, month) {
  return fetchAllPaginatedRows(() => buildMonthLogQuery(tableName, year, month));
}

export default function CombinedStatsPage() {
  const {
    currentYear,
    currentMonth,
    therapists,
    manualTherapists,
    shockwaveMemos,
    shockwaveMemosLoadedKey,
    shockwaveSettings,
    loadTherapists,
    loadManualTherapists,
    loadShockwaveSettings,
    saveShockwaveSettings,
  } = useSchedule();
  const { user } = useAuth();
  const { addToast } = useToast();
  const isAdmin = isAdminUser(user);
  const hiddenTopTabs = useMemo(
    () => resolveEffectiveHiddenTopTabs(shockwaveSettings),
    [shockwaveSettings]
  );
  const includeHiddenTabsInCombinedStats = useMemo(
    () => resolveEffectiveIncludeHiddenTabsInCombinedStats(shockwaveSettings),
    [shockwaveSettings]
  );
  const hiddenCombinedStatsTreatments = useMemo(
    () => resolveEffectiveHiddenCombinedStatsTreatments(shockwaveSettings),
    [shockwaveSettings]
  );
  const includedTreatments = useMemo(
    () => getIncludedCombinedStatsTreatments({
      isAdmin,
      hiddenTabKeys: hiddenTopTabs,
      includeHiddenTabs: includeHiddenTabsInCombinedStats,
      hiddenTreatments: hiddenCombinedStatsTreatments,
    }),
    [isAdmin, hiddenTopTabs, includeHiddenTabsInCombinedStats, hiddenCombinedStatsTreatments]
  );
  const includeShockwave = includedTreatments.shockwave;
  const includeShinjang = includedTreatments.shinjang_spray;
  const includeManual = includedTreatments.manual_therapy;
  const [recentPeriodInput, setRecentPeriodInput] = useState('최근 6개월');
  const [recentTableVisibility, setRecentTableVisibility] = useState({ overall: true, shockwave: true, shinjang_spray: true, manual_therapy: true });
  const [recentViewMode, setRecentViewMode] = useState('total-only');
  const [recentTreatmentViewModes, setRecentTreatmentViewModes] = useState({});
  const [recentShinjangApplied, setRecentShinjangApplied] = useState({
    shockwave: false,
    manual_therapy: false,
  });
  const hasVisibleRecentDetails = (recentTableVisibility.overall && recentViewMode === 'detail') ||
    COMBINED_STATS_TREATMENTS.some(({ key }) => recentTableVisibility[key] && includedTreatments[key] && recentTreatmentViewModes[key] === 'detail');
  const [activeTab, setActiveTab] = useState('therapist'); // 'therapist' | 'summary' | 'settlement'
  const [applyCryoDeduction, setApplyCryoDeduction] = useState(true);
  const [summaryViewMode, setSummaryViewMode] = useState('total');
  const [showIonTreatment, setShowIonTreatment] = useState(false);
  const [recentIonLayout, setRecentIonLayout] = useState('horizontal');
  const [showTherapistSummary, setShowTherapistSummary] = useState(false);
  const [layoutMode, setLayoutMode] = useState('horizontal'); // 'horizontal' | 'vertical'
  const [breakdownViewMode, setBreakdownViewMode] = useState('total');
  const showBreakdownIncentive = breakdownViewMode !== 'detail-no-incentive';
  const breakdownRef = useRef(null);
  const [therapistViewModes, setTherapistViewModes] = useState({});
  const recentPeriodMonths = useMemo(
    () => parseRecentPeriodMonths(recentPeriodInput, 6),
    [recentPeriodInput]
  );
  const recentPeriodLabel = useMemo(
    () => formatRecentPeriodLabel(recentPeriodMonths),
    [recentPeriodMonths]
  );
  const monthTargets = useMemo(() => getRecentScheduleMonthTargets({
    currentYear,
    currentMonth,
    recentPeriodMonths,
  }), [currentMonth, currentYear, recentPeriodMonths]);
  const summaryScope = `${currentYear}-${currentMonth}-${recentPeriodMonths}-${isAdmin}-${includeShockwave ? 1 : 0}${includeShinjang ? 1 : 0}${includeManual ? 1 : 0}`;
  const needsHistoricalMonths = activeTab === 'settlement';
  const [summaryState, setSummaryState] = useState(() => {
    const cached = readFreshCombinedStatsCache(summaryScope);
    return cached?.summaries?.length
      ? { scope: summaryScope, summaries: cached.summaries }
      : { scope: summaryScope, summaries: [] };
  });
  const [isLoading, setIsLoading] = useState(() => {
    const cached = readFreshCombinedStatsCache(summaryScope);
    return !(cached && (!needsHistoricalMonths || cached.hasHistoricalLoaded));
  });
  const requestIdRef = useRef(0);
  const loadedSummariesRef = useRef([]);
  const settingsRef = useRef(shockwaveSettings);
  const therapistRef = useRef(therapists);
  const manualTherapistRef = useRef(manualTherapists);
  const shockwaveMemosRef = useRef(shockwaveMemos);
  const shockwaveMemosLoadedKeyRef = useRef(shockwaveMemosLoadedKey);

  useEffect(() => {
    settingsRef.current = shockwaveSettings;
  }, [shockwaveSettings]);

  useEffect(() => {
    therapistRef.current = therapists;
  }, [therapists]);

  useEffect(() => {
    manualTherapistRef.current = manualTherapists;
  }, [manualTherapists]);

  useEffect(() => {
    shockwaveMemosRef.current = shockwaveMemos;
    shockwaveMemosLoadedKeyRef.current = shockwaveMemosLoadedKey;
  }, [shockwaveMemos, shockwaveMemosLoadedKey]);

  const renderBreakdownRateTotal = (summary, rate) => {
    if (Number(rate) === 7 && !(includeShockwave && includeShinjang)) return null;
    if (Number(rate) === 15 && !(isAdmin && includeManual && includeShinjang)) return null;
    const total = buildCombinedRateTotals(summary, isAdmin).find((row) => row.rate === rate);
    if (!total) return null;
    return (
      <tr className={`combined-therapist-subtotal ${rate === 7 ? 'combined-therapist-subtotal--start ' : ''}combined-incentive-rate-row--${rate}`}>
        <th>{Number(rate) === 7 ? '충격파+신장(7%)' : '도수+신장(15%)'}</th>
        <td>{formatCount(total.count)}</td>
        <td className="combined-summary-amount-cell">{formatCurrency(total.amount)}</td>
        {showBreakdownIncentive && <td className="combined-summary-incentive-cell">{formatCurrency(total.incentive)}</td>}
      </tr>
    );
  };

  const renderBreakdownDetails = (summary, treatment, rate) => {
    if (breakdownViewMode === 'total') return null;
    return buildCombinedPrescriptionDetails(summary, treatment, rate, isAdmin).map((row) => (
      <tr key={row.key} className="combined-treatment-child-row combined-breakdown-detail-row">
        <th scope="row">↳ {row.label}</th>
        <td>{formatCount(row.count)}</td>
        <td className="combined-summary-amount-cell">{formatCurrency(row.amount)}</td>
        {showBreakdownIncentive && <td className="combined-summary-incentive-cell">{formatCurrency(row.incentive)}</td>}
      </tr>
    ));
  };

  const includedShortLabels = [
    ...(includeShockwave ? ['충격파'] : []),
    ...(includeShinjang ? ['신장분사'] : []),
    ...(includeManual ? ['도수'] : []),
  ];
  const includedFullLabels = [
    ...(includeShockwave ? ['충격파'] : []),
    ...(includeShinjang ? ['신장분사'] : []),
    ...(includeManual ? ['도수치료'] : []),
  ];
  const includedTreatmentSubtitle = includedFullLabels.length > 0
    ? (includedFullLabels.length === 1 && includedFullLabels[0] === '신장분사' ? '신장분사 치료' : includedFullLabels.join(' · '))
    : '선택된 치료 없음';
  const recentOverallTitle = `${recentPeriodLabel} 전체결산(${includedShortLabels.length > 0 ? includedShortLabels.join('/') : '없음'})`;
  const cryoModeLabel = `크라이오 차감 ${applyCryoDeduction ? '적용' : '비적용'}`;
  const loadedSummaries = summaryState.scope === summaryScope
    ? summaryState.summaries
    : (readFreshCombinedStatsCache(summaryScope)?.summaries || []);
  loadedSummariesRef.current = loadedSummaries;
  const monthSummaries = loadedSummaries.map((summary) => (
    applyCryoDeduction ? summary : summary.withoutCryoDeduction
  ));

  const refreshData = useCallback(async ({ force = false, silent = false } = {}) => {
    const requestId = ++requestIdRef.current;
    const currentMonthKeyTarget = `${Number(currentYear)}-${String(Number(currentMonth)).padStart(2, '0')}`;
    const forceBaseMetadata = Boolean(force && !silent);
    if (force) {
      combinedStatsCache.delete(summaryScope);
    }

    const cachedEntry = !force ? readFreshCombinedStatsCache(summaryScope) : null;
    if (cachedEntry && (!needsHistoricalMonths || cachedEntry.hasHistoricalLoaded)) {
      setSummaryState({ scope: summaryScope, summaries: cachedEntry.summaries });
      setIsLoading(false);
      return;
    }

    const seedSummaries = cachedEntry?.summaries?.length
      ? cachedEntry.summaries
      : (silent ? loadedSummariesRef.current : []);
    const existingSummariesByMonth = new Map(
      seedSummaries.map((item) => [item.monthKey, item])
    );
    if (seedSummaries.length > 0) {
      setSummaryState({ scope: summaryScope, summaries: seedSummaries });
    } else {
      setSummaryState((previous) => previous.scope === summaryScope ? previous : { scope: summaryScope, summaries: [] });
    }

    const requiredTargets = needsHistoricalMonths
      ? monthTargets
      : [{ year: currentYear, month: currentMonth }];
    const targetsToLoad = requiredTargets.filter((target) => {
      if (force) return true;
      const key = `${Number(target.year)}-${String(Number(target.month)).padStart(2, '0')}`;
      return !existingSummariesByMonth.has(key);
    });
    if (targetsToLoad.length === 0) {
      setIsLoading(false);
      return;
    }

    if (!silent) {
      setIsLoading(true);
    }
    try {
      const shouldLoadManual = isAdmin && (includeManual || includeShinjang);
      const shouldLoadShockwaveLogs = includeShockwave || includeShinjang;

      // 과거 월 로그 일괄 프리패치: 전체 결산 탭 진입 시에만 5개월치 개별 쿼리를 단 1번의 범위 쿼리로 통합
      const fetchHistoricalLogs = async () => {
        const historicalTargets = targetsToLoad.filter(
          (target) => Number(target.year) !== Number(currentYear) || Number(target.month) !== Number(currentMonth)
        );
        if (historicalTargets.length === 0) {
          return { shockwaveMap: new Map(), manualMap: new Map(), isLoaded: true };
        }

        const sortedTargets = [...historicalTargets].sort(
          (a, b) => (Number(a.year) * 12 + Number(a.month)) - (Number(b.year) * 12 + Number(b.month))
        );
        const earliest = sortedTargets[0];
        const latest = sortedTargets[sortedTargets.length - 1];
        const minStartDate = `${earliest.year}-${String(earliest.month).padStart(2, '0')}-01`;
        const latestNextYear = Number(latest.month) === 12 ? Number(latest.year) + 1 : Number(latest.year);
        const latestNextMonth = Number(latest.month) === 12 ? 1 : Number(latest.month) + 1;
        const maxEndDate = `${latestNextYear}-${String(latestNextMonth).padStart(2, '0')}-01`;

        try {
          const shockwavePromise = shouldLoadShockwaveLogs
            ? fetchAllPaginatedRows(() => supabase
                .from('shockwave_patient_logs')
                .select(LOG_FIELDS)
                .gte('date', minStartDate)
                .lt('date', maxEndDate)
                .order('date', { ascending: true })
                .order('created_at', { ascending: true })
                .order('id', { ascending: true }))
            : Promise.resolve([]);

          // 관리자가 아니거나 도수/신장분사가 모두 제외된 경우 도수치료 로그 쿼리를 생략해 전송량 절약
          const manualPromise = shouldLoadManual
            ? fetchAllPaginatedRows(() => supabase
                .from('manual_therapy_patient_logs')
                .select(LOG_FIELDS)
                .gte('date', minStartDate)
                .lt('date', maxEndDate)
                .order('date', { ascending: true })
                .order('created_at', { ascending: true })
                .order('id', { ascending: true }))
            : Promise.resolve([]);

          const [shockwaveRowsBatch, manualRowsBatch] = await Promise.all([shockwavePromise, manualPromise]);

          const shockwaveMap = new Map();
          shockwaveRowsBatch.forEach((row) => {
            const monthKey = String(row?.date || '').slice(0, 7);
            if (!shockwaveMap.has(monthKey)) shockwaveMap.set(monthKey, []);
            shockwaveMap.get(monthKey).push(row);
          });

          const manualMap = new Map();
          manualRowsBatch.forEach((row) => {
            const monthKey = String(row?.date || '').slice(0, 7);
            if (!manualMap.has(monthKey)) manualMap.set(monthKey, []);
            manualMap.get(monthKey).push(row);
          });

          return { shockwaveMap, manualMap, isLoaded: true };
        } catch (fetchErr) {
          console.warn('[CombinedStats] 과거 월 로그 일괄 프리패치 실패, 개별 쿼리로 폴백:', fetchErr);
          return { shockwaveMap: new Map(), manualMap: new Map(), isLoaded: false };
        }
      };

      const rosterQueryCache = new Map();
      const minTargetYear = targetsToLoad.reduce(
        (min, target) => Math.min(min, Number(target.year) || currentYear),
        Number(currentYear)
      );
      const needsCurrentMonthTarget = targetsToLoad.some(
        (target) => Number(target.year) === Number(currentYear) && Number(target.month) === Number(currentMonth)
      );
      const preloadedVisibleCurrentMemos = !force
        && needsCurrentMonthTarget
        && shockwaveMemosLoadedKeyRef.current === `${currentYear}-${currentMonth}`
        ? shockwaveMemosRef.current
        : null;

      const [
        loadedShockwaveTherapists,
        loadedManualTherapists,
        loadedSettings,
        historicalLogs,
        ,
        prefetchedCurrentScheduleRows,
      ] = await Promise.all([
        loadTherapists({ force: forceBaseMetadata }),
        (includeManual || includeShinjang) && isAdmin ? loadManualTherapists({ force: forceBaseMetadata }) : Promise.resolve([]),
        loadShockwaveSettings({ force: forceBaseMetadata }),
        needsHistoricalMonths
          ? fetchHistoricalLogs()
          : Promise.resolve({ shockwaveMap: new Map(), manualMap: new Map(), isLoaded: false }),
        prefetchStatsMonthlyTherapists({ minYear: minTargetYear, rosterQueryCache, force: forceBaseMetadata }),
        needsCurrentMonthTarget && !preloadedVisibleCurrentMemos
          ? prefetchScheduleRowsForStatsMonth({ year: currentYear, month: currentMonth, force })
          : Promise.resolve(null),
      ]);
      if (requestId !== requestIdRef.current) return;

      const baseShockwaveTherapists = Array.isArray(loadedShockwaveTherapists)
        ? loadedShockwaveTherapists
        : therapistRef.current || [];
      const baseManualTherapists = Array.isArray(loadedManualTherapists)
        ? loadedManualTherapists
        : manualTherapistRef.current || [];
      const settings = loadedSettings || settingsRef.current || {};
      settingsRef.current = settings;

      const loadMonthSummary = async (target) => {
        const isCurrentMonth = Number(target.year) === Number(currentYear)
          && Number(target.month) === Number(currentMonth);
        const visibleMemosForCurrentMonth = !force
          && isCurrentMonth
          && shockwaveMemosLoadedKeyRef.current === `${target.year}-${target.month}`
          ? shockwaveMemosRef.current
          : preloadedVisibleCurrentMemos;

        const [
          memos,
          monthlyShockwaveTherapists,
          monthlyManualTherapists,
        ] = await Promise.all([
          isCurrentMonth
            ? (
                visibleMemosForCurrentMonth
                  ? Promise.resolve(visibleMemosForCurrentMonth)
                  : Array.isArray(prefetchedCurrentScheduleRows)
                    ? Promise.resolve(buildScheduleMemoMapForStats(prefetchedCurrentScheduleRows, {
                        year: target.year,
                        month: target.month,
                        settings,
                      }))
                    : resolveScheduleMemosForStatsMonth({
                        year: target.year,
                        month: target.month,
                        settings,
                        visibleMemos: null,
                        fallbackLoader: (params) => loadScheduleMemosForStatsMonth({ ...params, force }),
                      })
              )
            : Promise.resolve({}),
          loadStatsMonthlyTherapists({
            year: target.year,
            month: target.month,
            type: 'shockwave',
            rosterQueryCache,
            baseTherapists: baseShockwaveTherapists,
          }),
          shouldLoadManual
            ? loadStatsMonthlyTherapists({
                year: target.year,
                month: target.month,
                type: 'manual_therapy',
                rosterQueryCache,
                baseTherapists: baseManualTherapists,
              })
            : Promise.resolve([]),
        ]);
        const shockwaveSlots = new Set(monthlyShockwaveTherapists.map((item) => Number(item.slot_index)));
        const monthlyShinjangTherapists = includeShinjang
          ? await loadStatsMonthlyTherapists({
              year: target.year,
              month: target.month,
              type: 'shinjang_spray',
              rosterQueryCache,
              baseTherapists: baseShockwaveTherapists,
              fallbackMonthlyTherapists: [
                ...monthlyShockwaveTherapists,
                ...(shouldLoadManual ? monthlyManualTherapists.filter((item) => !shockwaveSlots.has(Number(item.slot_index))) : []),
              ],
            })
          : [];

        let shockwaveRows;
        let manualRows;
        if (isCurrentMonth) {
          // 전체 통계는 과거 회차(visit_count)/부위(body_part) 이력 역조회가 전혀 필요 없으므로
          // DB 이력 조회(8회) 없이 메모에서 1회 패스로 즉시 집계 행을 생성해 초기 로딩 속도와 전송량을 대폭 절감한다.
          shockwaveRows = shouldLoadShockwaveLogs
            ? collectCompletedShockwaveScheduleRowsForMonth({
                year: target.year,
                month: target.month,
                memos,
                therapists: baseShockwaveTherapists,
                monthlyTherapists: monthlyShockwaveTherapists,
                settings,
                upToToday: true,
              })
            : [];
          manualRows = shouldLoadManual
            ? collectCompletedManualScheduleRowsForMonth({
                year: target.year,
                month: target.month,
                memos,
                therapists: baseManualTherapists,
                monthlyTherapists: monthlyManualTherapists,
                settings,
                upToToday: true,
              })
            : [];
        } else {
          const monthKey = `${Number(target.year)}-${String(Number(target.month)).padStart(2, '0')}`;
          if (historicalLogs?.isLoaded) {
            shockwaveRows = shouldLoadShockwaveLogs ? (historicalLogs.shockwaveMap.get(monthKey) || []) : [];
            manualRows = shouldLoadManual ? (historicalLogs.manualMap.get(monthKey) || []) : [];
          } else {
            const [fetchedShockwaveRows, fetchedManualRows] = await Promise.all([
              shouldLoadShockwaveLogs
                ? fetchMonthLogRows('shockwave_patient_logs', target.year, target.month)
                : Promise.resolve([]),
              shouldLoadManual
                ? fetchMonthLogRows('manual_therapy_patient_logs', target.year, target.month)
                : Promise.resolve([]),
            ]);
            shockwaveRows = fetchedShockwaveRows;
            manualRows = fetchedManualRows;
          }
        }

        const manualSettings = getEffectiveSettlementSettings(
          settings,
          target.year,
          target.month,
          'manual_therapy'
        );
        const normalizedManualRows = shouldLoadManual
          ? normalizeManualTherapyLogRows(
              manualRows,
              manualSettings.prescriptions,
              {
                memos,
                year: target.year,
                month: target.month,
                settings,
                scheduleAuthoritative: isCurrentMonth,
                allowShinjangSpray: true,
              }
            )
          : [];

        const effectiveIncludedTreatments = getIncludedCombinedStatsTreatments({
          isAdmin,
          hiddenTabKeys: resolveEffectiveHiddenTopTabs(settings),
          includeHiddenTabs: resolveEffectiveIncludeHiddenTabsInCombinedStats(settings),
          hiddenTreatments: resolveEffectiveHiddenCombinedStatsTreatments(settings),
        });
        const summaryInput = {
          year: target.year,
          month: target.month,
          shockwaveRows,
          manualTherapyRows: normalizedManualRows,
          shockwaveTherapists: baseShockwaveTherapists,
          manualTherapists: baseManualTherapists,
          monthlyShockwaveTherapists,
          monthlyManualTherapists,
          monthlyShinjangTherapists,
          settings,
          isAdmin,
          includeLogOnlyTherapists: !isCurrentMonth,
          includedTreatments: effectiveIncludedTreatments,
        };
        const adjusted = buildCombinedStatsMonthSummary(summaryInput);
        let cachedWithoutCryoDeduction;
        Object.defineProperty(adjusted, 'withoutCryoDeduction', {
          enumerable: true,
          configurable: true,
          get() {
            if (!cachedWithoutCryoDeduction) {
              cachedWithoutCryoDeduction = buildCombinedStatsMonthSummary({
                ...summaryInput,
                applyCryoDeduction: false,
              });
            }
            return cachedWithoutCryoDeduction;
          },
        });
        return adjusted;
      };
      const loadedBatchSummaries = await loadStatsMonthsProgressively({
        targets: targetsToLoad,
        currentYear,
        currentMonth,
        loadMonth: loadMonthSummary,
        concurrency: 4,
        onMonthLoaded: (summary) => {
          if (requestId !== requestIdRef.current || !summary) return;
          existingSummariesByMonth.set(summary.monthKey, summary);
          const mergedSummaries = monthTargets
            .map((target) => existingSummariesByMonth.get(
              `${Number(target.year)}-${String(Number(target.month)).padStart(2, '0')}`
            ))
            .filter(Boolean);
          setSummaryState({ scope: summaryScope, summaries: mergedSummaries });
        },
      });
      if (requestId !== requestIdRef.current) return;
      loadedBatchSummaries.forEach((summary) => {
        if (summary?.monthKey) existingSummariesByMonth.set(summary.monthKey, summary);
      });
      const finalSummaries = monthTargets
        .map((target) => existingSummariesByMonth.get(
          `${Number(target.year)}-${String(Number(target.month)).padStart(2, '0')}`
        ))
        .filter(Boolean);
      const hasHistoricalLoaded = needsHistoricalMonths
        ? monthTargets.every((target) => existingSummariesByMonth.has(
            `${Number(target.year)}-${String(Number(target.month)).padStart(2, '0')}`
          ))
        : Boolean(cachedEntry?.hasHistoricalLoaded);
      if (existingSummariesByMonth.has(currentMonthKeyTarget)) {
        writeCombinedStatsCache(summaryScope, {
          summaries: finalSummaries,
          hasHistoricalLoaded,
        });
      }
      setSummaryState({ scope: summaryScope, summaries: finalSummaries });
    } catch (error) {
      if (requestId === requestIdRef.current) {
        console.error('전체 통계 로드 실패:', error);
        addToast('전체 통계를 불러오는데 실패했습니다.', 'error');
      }
    } finally {
      if (requestId === requestIdRef.current) setIsLoading(false);
    }
  }, [
    addToast,
    includeManual,
    includeShinjang,
    includeShockwave,
    isAdmin,
    loadManualTherapists,
    loadShockwaveSettings,
    loadTherapists,
    currentMonth,
    currentYear,
    monthTargets,
    needsHistoricalMonths,
    summaryScope,
  ]);

  useEffect(() => {
    refreshData();
    return () => { requestIdRef.current += 1; };
  }, [refreshData]);

  useEffect(() => {
    let refreshTimer;
    const handleStatsUpdated = () => {
      combinedStatsCache.clear();
      clearTimeout(refreshTimer);
      const currentMonthKeyTarget = `${Number(currentYear)}-${String(Number(currentMonth)).padStart(2, '0')}`;
      const hasRenderedCurrentSummary = loadedSummariesRef.current.some(
        (item) => item?.monthKey === currentMonthKeyTarget
      );
      refreshTimer = setTimeout(() => {
        refreshData({ force: true, silent: hasRenderedCurrentSummary });
      }, 200);
    };
    window.addEventListener('clinic-stats-updated', handleStatsUpdated);
    return () => {
      clearTimeout(refreshTimer);
      window.removeEventListener('clinic-stats-updated', handleStatsUpdated);
    };
  }, [currentMonth, currentYear, refreshData]);

  const currentMonthKey = `${currentYear}-${String(currentMonth).padStart(2, '0')}`;
  const currentSummary = monthSummaries.find((summary) => summary.monthKey === currentMonthKey);
  const handleSaveIonTreatment = useCallback(async (year, month, nextIonTreatment) => {
    const settingsToUpdate = settingsRef.current || shockwaveSettings || {};
    const nextSettings = {
      ...settingsToUpdate,
      monthly_settlement_settings: setManualTherapyIonTreatment(
        settingsToUpdate,
        year,
        month,
        nextIonTreatment
      ),
    };
    settingsRef.current = nextSettings;
    const ok = await saveShockwaveSettings(nextSettings);
    if (ok) await loadShockwaveSettings();
    if (!ok) settingsRef.current = shockwaveSettings;
    addToast(ok ? '이온치료 현황을 저장했습니다.' : '이온치료 현황 저장에 실패했습니다.', ok ? 'success' : 'error');
    return ok;
  }, [addToast, loadShockwaveSettings, saveShockwaveSettings, shockwaveSettings]);

  const renderIonTreatment = () => isAdmin && showIonTreatment ? (
    <div className="combined-ion-treatment">
      <ManualTherapySixMonthIonTreatment
        currentYear={currentYear}
        currentMonth={currentMonth}
        settings={shockwaveSettings}
        onSave={handleSaveIonTreatment}
      />
    </div>
  ) : null;

  const renderTherapistSummary = () => currentSummary ? (
    <article className="combined-therapist-card combined-therapist-summary-card" data-summary-view={summaryViewMode}>
      <table>
        <thead>
          <tr><th className="combined-therapist-name combined-summary-title-header" colSpan={summaryViewMode === 'detail' ? 4 : 3}>
            <div className="combined-therapist-name-content">
              <span>치료사별 합계</span>
              <span className="combined-therapist-header-count">{formatCount(currentSummary.total.count)}</span>
              <div className="combined-breakdown-actions">
                <div className="combined-therapist-view-tabs">
                  <button type="button" className={`combined-therapist-tab-btn ${summaryViewMode === 'total' ? 'is-active' : ''}`} aria-pressed={summaryViewMode === 'total'} onClick={() => setSummaryViewMode('total')}>전체</button>
                  <button type="button" className={`combined-therapist-tab-btn ${summaryViewMode === 'detail' ? 'is-active' : ''}`} aria-pressed={summaryViewMode === 'detail'} onClick={() => setSummaryViewMode('detail')}>상세</button>
                </div>
                <button type="button" className="combined-table-print-button" title="인쇄" aria-label="치료사별 합계 인쇄" onClick={(event) => printSettlementTable(event.currentTarget.closest('article'), `${currentYear}년 ${currentMonth}월 치료사별 합계 (${cryoModeLabel})`)}><Printer size={16} /></button>
              </div>
            </div>
          </th></tr>
          <tr className="combined-summary-column-header-row">
            {summaryViewMode === 'detail' ? <th>항목</th> : <th className="combined-summary-empty-header" aria-label="치료사"></th>}
            {summaryViewMode === 'detail' && <th>건수</th>}
            <th>총 결산 금액 합계</th><th>총 인센티브 합계</th>
          </tr>
        </thead>
        <tbody>
          {currentSummary.therapists.map((item, index) => (
            <Fragment key={`summary-${item.therapist.key || item.therapist.id || item.therapist.name}`}>
              <tr className={`combined-summary-parent-row combined-summary-tone-${index % 5}`}>
                <th className={`combined-summary-therapist-cell combined-summary-tone-${index % 5}`}>{item.therapist.displayName || item.therapist.name}</th>
                {summaryViewMode === 'detail' && <td>{formatCount(item.total.count)}</td>}
                <td className="combined-summary-amount-cell">{formatCurrency(item.total.amount)}</td>
                <td className="combined-summary-incentive-cell">{formatCurrency(item.total.incentive)}</td>
              </tr>
              {summaryViewMode === 'detail' && buildTherapistTreatmentSections(item, isAdmin, includedTreatments).flatMap((section) => section.rows).map((row) => (
                <tr className="combined-breakdown-detail-row" key={row.label}>
                  <th scope="row">↳ {row.label}</th><td>{formatCount(row.count)}</td><td className="combined-summary-amount-cell">{formatCurrency(row.amount)}</td><td className="combined-summary-incentive-cell">{formatCurrency(row.incentive)}</td>
                </tr>
              ))}
            </Fragment>
          ))}
          <tr className="combined-therapist-total combined-summary-grand-total">
            <th>전체 합계</th>
            {summaryViewMode === 'detail' && <td>{formatCount(currentSummary.total.count)}</td>}
            <td className="combined-summary-amount-cell">{formatCurrency(currentSummary.total.amount)}</td>
            <td className="combined-summary-incentive-cell">{formatCurrency(currentSummary.total.incentive)}</td>
          </tr>
        </tbody>
      </table>
    </article>
  ) : null;
  const recentRows = [...monthSummaries].reverse();
  const visibleRecentTreatments = COMBINED_STATS_TREATMENTS.filter(({ key }) => recentTableVisibility[key] && includedTreatments[key]);
  const totalVisibleRecentCount = (recentTableVisibility.overall ? 1 : 0) + visibleRecentTreatments.length + (isAdmin && showIonTreatment ? 1 : 0);
  const effectiveRecentLayout = totalVisibleRecentCount === 4
    ? 'vertical'
    : (isAdmin && showIonTreatment ? recentIonLayout : (recentIonLayout === 'vertical' ? 'vertical' : 'default'));
  const treatmentsBeforeIon = totalVisibleRecentCount === 4
    ? (recentTableVisibility.overall ? 1 : 2)
    : (effectiveRecentLayout === 'vertical'
        ? (totalVisibleRecentCount === 5 ? (recentTableVisibility.overall ? 3 : 4) : visibleRecentTreatments.length)
        : (recentTableVisibility.overall ? 1 : 2));
  const renderRecentTreatmentTable = ({ key, label }) => {
    const supportsShinjangApply = key === 'shockwave' || key === 'manual_therapy';
    const shinjangRateLabel = key === 'shockwave' ? '7%' : (key === 'manual_therapy' ? '15%' : '');
    return (
      <CombinedRecentTreatmentTable
        key={key}
        treatment={key}
        label={label}
        periodLabel={recentPeriodLabel}
        cryoModeLabel={cryoModeLabel}
        summaries={recentRows}
        currentMonthKey={currentMonthKey}
        viewMode={recentTreatmentViewModes[key] || 'total-only'}
        onViewModeChange={(mode) => setRecentTreatmentViewModes((current) => ({ ...current, [key]: mode }))}
        supportsShinjangApply={supportsShinjangApply}
        applyShinjang={Boolean(recentShinjangApplied[key])}
        onApplyShinjangChange={(checked) => setRecentShinjangApplied((current) => ({ ...current, [key]: checked }))}
        shinjangRateLabel={shinjangRateLabel}
      />
    );
  };

  return (
    <div className="combined-stats-page animate-fade-in">
      {isLoading && <div className="top-loading-bar" />}
      <div className="combined-stats-workspace">
        <aside className="combined-stats-sidebar" aria-label="전체 통계 메뉴">
          <div className="combined-stats-nav-tabs" role="tablist" aria-label="전체 통계 탭 메뉴">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'therapist'}
              className={`combined-stats-nav-tab combined-stats-nav-tab--therapist ${activeTab === 'therapist' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('therapist')}
            >
              치료사 통계
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'summary'}
              className={`combined-stats-nav-tab combined-stats-nav-tab--summary ${activeTab === 'summary' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('summary')}
            >
              전체 합계
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'settlement'}
              className={`combined-stats-nav-tab combined-stats-nav-tab--settlement ${activeTab === 'settlement' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('settlement')}
            >
              전체 결산
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'patient-avg'}
              className={`combined-stats-nav-tab combined-stats-nav-tab--patient-avg ${activeTab === 'patient-avg' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('patient-avg')}
            >
              환자당 평균 횟수
            </button>
          </div>

          {activeTab !== 'patient-avg' && (
            <div className="combined-stats-sidebar-refresh">
              <button
                type="button"
                className="combined-stats-refresh"
                onClick={() => refreshData({ force: true })}
                disabled={isLoading}
                title="통계 데이터를 다시 불러옵니다"
              >
                <RefreshCw size={14} className={isLoading ? 'spin-animation' : ''} />
                {isLoading ? '새로 고침 중...' : '새로 고침'}
              </button>
            </div>
          )}
        </aside>

        <div className="combined-stats-main-panel">
      <header className="combined-stats-header">
        <div className="combined-stats-header-title">
          <h1 data-print-suffix={`(${includedTreatmentSubtitle}의 크라이오 차감 ${applyCryoDeduction ? '적용' : '비적용'} 결산 입니다.)`}>
            {activeTab === 'patient-avg'
              ? '환자당 평균 치료 횟수 통계'
              : `${currentYear}년 ${String(currentMonth).padStart(2, '0')}월 ${activeTab === 'settlement' ? '전체 결산' : '전체 통계'}`}
          </h1>
          <p>
            {activeTab === 'patient-avg'
              ? '달별·기간별·연별로 환자 1명당 충격파·도수치료·신장분사 평균 치료 횟수를 확인합니다.'
              : `${includedTreatmentSubtitle}의 크라이오 차감 ${applyCryoDeduction ? '적용' : '비적용'} 결산 입니다.`}
          </p>
        </div>
        <div className="combined-stats-header-actions">
          {(activeTab === 'therapist' || (isAdmin && activeTab === 'summary')) && (
            <div className="combined-stats-header-secondary">
              {activeTab === 'therapist' && (
                <div className="combined-stats-layout-tabs" role="tablist" aria-label="레이아웃 보기 방식">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={layoutMode === 'horizontal'}
                    className={`combined-stats-layout-tab ${layoutMode === 'horizontal' ? 'is-active' : ''}`}
                    onClick={() => setLayoutMode('horizontal')}
                  >
                    가로보기
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={layoutMode === 'vertical'}
                    className={`combined-stats-layout-tab ${layoutMode === 'vertical' ? 'is-active' : ''}`}
                    onClick={() => setLayoutMode('vertical')}
                  >
                    세로보기
                  </button>
                </div>
              )}
              {isAdmin && activeTab === 'summary' && (
                <label className="combined-therapist-summary-toggle">
                  <input type="checkbox" checked={showIonTreatment} onChange={(event) => setShowIonTreatment(event.target.checked)} />
                  이온치료현황
                </label>
              )}
              {activeTab === 'therapist' && (
                <label className="combined-therapist-summary-toggle">
                  <input type="checkbox" checked={showTherapistSummary} onChange={(event) => setShowTherapistSummary(event.target.checked)} />
                  치료사별 합계 테이블 보기
                </label>
              )}
            </div>
          )}
          {activeTab !== 'patient-avg' && (
            <div className="combined-stats-header-primary">
              <div className="combined-cryo-mode-tabs" role="group" aria-label="크라이오 차감 방식">
                <button type="button" className={applyCryoDeduction ? 'is-active' : ''} aria-pressed={applyCryoDeduction} onClick={() => setApplyCryoDeduction(true)}>크라이오 차감 적용</button>
                <button type="button" className={!applyCryoDeduction ? 'is-active' : ''} aria-pressed={!applyCryoDeduction} onClick={() => setApplyCryoDeduction(false)}>크라이오 차감 비적용</button>
              </div>
            </div>
          )}
        </div>
      </header>

      {currentSummary && activeTab !== 'settlement' && activeTab !== 'patient-avg' && (
        <section className="combined-kpi-strip" aria-label="월간 핵심 요약">
          <div className="combined-kpi-card">
            <div className="combined-kpi-label">총 치료 건수</div>
            <div className="combined-kpi-value">{formatCount(currentSummary.total.count)}</div>
            <div className="combined-kpi-sub">치료사 {currentSummary.therapists?.length || 0}명 합계</div>
          </div>
          <div className="combined-kpi-card">
            <div className="combined-kpi-label">총 결산 금액</div>
            <div className="combined-kpi-value">{formatCurrency(currentSummary.total.amount)}</div>
            <div className="combined-kpi-sub">{currentYear}년 {String(currentMonth).padStart(2, '0')}월 누적</div>
          </div>
          <div className="combined-kpi-card combined-kpi-card--incentive">
            <div className="combined-kpi-label">총 인센티브</div>
            <div className="combined-kpi-value">{formatCurrency(currentSummary.total.incentive)}</div>
            <div className="combined-kpi-sub">7% · 15% 합산</div>
          </div>
          <div className="combined-kpi-card combined-kpi-card--status">
            <div className="combined-kpi-label">크라이오 차감</div>
            <div className="combined-kpi-value">{applyCryoDeduction ? '적용중' : '비적용'}</div>
            <div className="combined-kpi-sub">{includedShortLabels.length > 0 ? includedShortLabels.join(' · ') : '없음'}</div>
          </div>
        </section>
      )}

      {activeTab === 'therapist' && (() => {
        const renderTherapistCard = (item, index) => {
          const therapistKey = item.therapist.key || item.therapist.id || item.therapist.name;
          const viewMode = therapistViewModes[therapistKey] || 'total-only';
          const visibleTreatments = viewMode === 'detail'
            ? buildTherapistTreatmentDetailSections(item, isAdmin)
            : buildTherapistTreatmentSections(item, isAdmin);
          const { rate7Total, rate15Total } = getTherapistRateTotals(item, isAdmin);
          return (
            <article
              key={therapistKey}
              className={`combined-therapist-card combined-tone-${index % 5}`}
            >
              <table>
                <colgroup>
                  <col className="combined-current-col-type" />
                  <col className="combined-current-col-count" />
                  <col className="combined-current-col-amount" />
                  <col className="combined-current-col-incentive" />
                </colgroup>
                <thead>
                  <tr>
                    <th className="combined-therapist-name" colSpan={4}>
                      <div className="combined-therapist-name-content">
                        <div className="combined-therapist-title-wrap">
                          <span>{item.therapist.displayName || item.therapist.name}</span>
                          <div className="combined-therapist-view-tabs" role="tablist" aria-label="치료사 통계 보기 방식">
                            <button
                              type="button"
                              role="tab"
                              aria-selected={viewMode === 'total-only'}
                              className={`combined-therapist-tab-btn ${viewMode === 'total-only' ? 'is-active' : ''}`}
                              onClick={() => setTherapistViewModes((prev) => ({ ...prev, [therapistKey]: 'total-only' }))}
                            >
                              전체
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={viewMode === 'detail'}
                              className={`combined-therapist-tab-btn ${viewMode === 'detail' ? 'is-active' : ''}`}
                              onClick={() => setTherapistViewModes((prev) => ({ ...prev, [therapistKey]: 'detail' }))}
                            >
                              상세
                            </button>
                          </div>
                        </div>
                        <span className="combined-therapist-header-count">
                          {formatCount(item.total.count)}
                        </span>
                      </div>
                    </th>
                  </tr>
                  {visibleTreatments.length > 0 && (
                    <tr>
                      <th>구분</th>
                      <th>총건수</th>
                      <th>총 결산 금액</th>
                      <th>총 인센티브</th>
                    </tr>
                  )}
                </thead>
                {visibleTreatments.length > 0 && (
                  <tbody>
                    {visibleTreatments.flatMap((treatment) => (
                      treatment.rows.map((row, rowIndex) => {
                        const rowKey = row.isParent
                          ? `${treatment.key}-parent-${row.label}`
                          : row.prescription
                            ? `${treatment.key}-${row.prescription}`
                            : `${treatment.key}-${row.rates?.join('-') || 'total'}`;
                        const rowLabel = row.label || row.prescription;
                        const incentiveRate = row.rates?.length === 1 ? Number(row.rates[0]) : null;
                        const incentiveRateRowClass = incentiveRate === 7
                          ? 'combined-incentive-rate-row--7'
                          : incentiveRate === 15
                            ? 'combined-incentive-rate-row--15'
                            : '';
                        const hierarchyClass = row.isParent
                          ? 'combined-treatment-parent-row'
                          : row.isChild
                            ? 'combined-treatment-child-row'
                            : '';
                        return (
                          <tr
                            key={rowKey}
                            className={[
                              rowIndex === 0 ? 'combined-treatment-group-start' : '',
                              incentiveRateRowClass,
                              hierarchyClass,
                            ].filter(Boolean).join(' ')}
                          >
                            {rowLabel ? (
                              <th>{rowLabel}</th>
                            ) : (
                              rowIndex === 0 && (
                                <th rowSpan={treatment.rows.length}>{treatment.label}</th>
                              )
                            )}
                            <td className="combined-therapist-count-cell">{formatCount(row.count)}</td>
                            <td className="combined-therapist-amount-cell">{formatCurrency(row.amount)}</td>
                            <td className="combined-therapist-incentive-cell">{formatCurrency(row.incentive)}</td>
                          </tr>
                        );
                      })
                    ))}
                    {includeShockwave && includeShinjang && Number(rate7Total.count) > 0 && (
                      <tr className="combined-therapist-subtotal combined-therapist-subtotal--start combined-incentive-rate-row--7">
                        <th>충격파+신장(7%)</th>
                        <td className="combined-therapist-count-cell">{formatCount(rate7Total.count)}</td>
                        <td className="combined-therapist-amount-cell">{formatCurrency(rate7Total.amount)}</td>
                        <td className="combined-therapist-incentive-cell">{formatCurrency(rate7Total.incentive)}</td>
                      </tr>
                    )}
                    {includeManual && includeShinjang && isAdmin && Number(rate15Total.count) > 0 && (
                      <tr className={`combined-therapist-subtotal ${!(includeShockwave && includeShinjang && Number(rate7Total.count) > 0) ? 'combined-therapist-subtotal--start ' : ''}combined-incentive-rate-row--15`}>
                        <th>도수+신장(15%)</th>
                        <td className="combined-therapist-count-cell">{formatCount(rate15Total.count)}</td>
                        <td className="combined-therapist-amount-cell">{formatCurrency(rate15Total.amount)}</td>
                        <td className="combined-therapist-incentive-cell">{formatCurrency(rate15Total.incentive)}</td>
                      </tr>
                    )}
                    <tr className="combined-therapist-total">
                      <th>합계</th>
                      <td className="combined-therapist-count-cell">{formatCount(item.total.count)}</td>
                      <td className="combined-therapist-amount-cell">{formatCurrency(item.total.amount)}</td>
                      <td className="combined-therapist-incentive-cell">{formatCurrency(item.total.incentive)}</td>
                    </tr>
                  </tbody>
                )}
              </table>
            </article>
          );
        };

        const therapists = currentSummary?.therapists || [];
        const summaryAnchorIndex = getCombinedSummaryAnchorIndex(therapists, layoutMode);
        const renderTherapistColumn = (item, index, includeSummary = true) => (
          <div className="combined-therapist-column" key={item.therapist.key || item.therapist.id || item.therapist.name}>
            {renderTherapistCard(item, index)}
            {includeSummary && showTherapistSummary && index === summaryAnchorIndex && renderTherapistSummary()}
          </div>
        );

        return (
          <div className={`combined-stats-dashboard combined-stats-dashboard--stats combined-stats-dashboard--${layoutMode}`}>
            {therapists.length > 0 ? (
              layoutMode === 'vertical' ? (
                <div className="combined-vertical-two-col">
                  <div className="combined-vertical-left">
                    {renderTherapistColumn(therapists[0], 0)}
                  </div>
                  {therapists.length > 1 && (
                    <div className="combined-vertical-right">
                      {therapists.slice(1).map((item, idx) => renderTherapistColumn(item, idx + 1))}
                    </div>
                  )}
                </div>
              ) : (
                <section className="combined-stats-current" data-therapist-count={therapists.length} aria-label={`${currentMonth}월 치료사별 전체 통계`}>
                  {therapists.map((item, index) => renderTherapistColumn(item, index, false))}
                  {showTherapistSummary && (
                    <div className="combined-therapist-column combined-therapist-summary-column">
                      {renderTherapistSummary()}
                    </div>
                  )}
                </section>
              )
            ) : (
              <div className="combined-stats-empty">
                {isLoading ? '전체 통계를 계산하고 있습니다.' : '표시할 치료사 통계가 없습니다.'}
              </div>
            )}
          </div>
        );
      })()}

      {activeTab === 'summary' && (
        <div className="combined-stats-dashboard combined-stats-dashboard--summary">
          {currentSummary?.therapists?.length > 0 ? (
            <div className="combined-stats-summary-container" data-print-title={`${currentYear}년 ${currentMonth}월 전체 통계 합계 (${cryoModeLabel})`}>
              <div className="combined-summary-stack">
                {renderTherapistSummary()}
              </div>

              <article
                ref={breakdownRef}
                className="combined-therapist-card combined-treatment-breakdown-card"
                data-breakdown-view={breakdownViewMode}
                aria-label={`${currentMonth}월 항목별 결산 내역`}
              >
                <table data-breakdown-view={breakdownViewMode}>
                  <colgroup>
                    <col className="combined-breakdown-col-label" />
                    <col className="combined-breakdown-col-count" />
                    <col className="combined-breakdown-col-amount" />
                    {showBreakdownIncentive && <col className="combined-breakdown-col-incentive" />}
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="combined-therapist-name combined-summary-title-header" colSpan={showBreakdownIncentive ? 4 : 3}>
                        <div className="combined-therapist-name-content">
                          <span>항목별 결산 내역</span>
                          <div className="combined-breakdown-actions">
                            <div className="combined-therapist-view-tabs" role="group" aria-label="항목별 결산 보기">
                              <button type="button" className={`combined-therapist-tab-btn ${breakdownViewMode === 'total' ? 'is-active' : ''}`} aria-pressed={breakdownViewMode === 'total'} onClick={() => setBreakdownViewMode('total')}>전체</button>
                              <button type="button" className={`combined-therapist-tab-btn ${breakdownViewMode === 'detail' ? 'is-active' : ''}`} aria-pressed={breakdownViewMode === 'detail'} onClick={() => setBreakdownViewMode('detail')}>상세</button>
                              <button type="button" className={`combined-therapist-tab-btn ${breakdownViewMode === 'detail-no-incentive' ? 'is-active' : ''}`} aria-pressed={breakdownViewMode === 'detail-no-incentive'} onClick={() => setBreakdownViewMode('detail-no-incentive')}>상세2</button>
                            </div>
                            <button type="button" className="combined-breakdown-print" title="인쇄" aria-label="항목별 결산 내역만 인쇄" onClick={() => printSettlementTable(breakdownRef.current, `${currentYear}년 ${currentMonth}월 항목별 결산 내역 (${cryoModeLabel})`)}><Printer size={16} /></button>
                          </div>
                        </div>
                      </th>
                    </tr>
                    <tr className="combined-summary-column-header-row">
                      <th className="combined-summary-empty-header" aria-label="항목">항목</th>
                      <th>건수</th>
                      <th>결산 금액</th>
                      {showBreakdownIncentive && <th>인센티브</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {includeShockwave && (
                      <tr className="combined-breakdown-row combined-breakdown-shockwave combined-incentive-rate-row--7">
                        <th>충격파 7%</th>
                        <td>{formatCount(currentSummary.treatmentTotals?.shockwave?.count)}</td>
                        <td className="combined-summary-amount-cell">{formatCurrency(currentSummary.treatmentTotals?.shockwave?.amount)}</td>
                        {showBreakdownIncentive && <td className="combined-summary-incentive-cell">{formatCurrency(currentSummary.treatmentTotals?.shockwave?.incentive)}</td>}
                      </tr>
                    )}
                    {includeShockwave && renderBreakdownDetails(currentSummary, 'shockwave')}
                    {includeShinjang && (
                      <>
                        <tr className="combined-breakdown-row combined-therapist-subtotal combined-shinjang-total">
                          <th>신장분사(전체)</th>
                          <td>{formatCount(currentSummary.treatmentTotals?.shinjang_spray?.count)}</td>
                          <td className="combined-summary-amount-cell">{formatCurrency(currentSummary.treatmentTotals?.shinjang_spray?.amount)}</td>
                          {showBreakdownIncentive && <td className="combined-summary-incentive-cell">{formatCurrency(currentSummary.treatmentTotals?.shinjang_spray?.incentive)}</td>}
                        </tr>
                        {(Array.isArray(currentSummary.shinjangIncentiveGroups) && currentSummary.shinjangIncentiveGroups.length > 0)
                          ? currentSummary.shinjangIncentiveGroups.map((group) => (
                              <Fragment key={`breakdown-shinjang-${group.rate}`}>
                              <tr
                                className={`combined-breakdown-row combined-breakdown-shinjang${Number(group.rate) === 7 ? ' combined-incentive-rate-row--7' : Number(group.rate) === 15 ? ' combined-incentive-rate-row--15' : ''}`}
                              >
                                <th>신장분사 {formatIncentiveRate(group.rate)}</th>
                                <td>{formatCount(group.count)}</td>
                                <td className="combined-summary-amount-cell">{formatCurrency(group.amount)}</td>
                                {showBreakdownIncentive && <td className="combined-summary-incentive-cell">{formatCurrency(group.incentive)}</td>}
                              </tr>
                              {renderBreakdownDetails(currentSummary, 'shinjang_spray', group.rate)}
                              </Fragment>
                            ))
                          : (
                              <tr className="combined-breakdown-row combined-breakdown-shinjang">
                                <th>신장분사</th>
                                <td>{formatCount(currentSummary.treatmentTotals?.shinjang_spray?.count)}</td>
                                <td className="combined-summary-amount-cell">{formatCurrency(currentSummary.treatmentTotals?.shinjang_spray?.amount)}</td>
                                {showBreakdownIncentive && <td className="combined-summary-incentive-cell">{formatCurrency(currentSummary.treatmentTotals?.shinjang_spray?.incentive)}</td>}
                              </tr>
                            )}
                      </>
                    )}
                    {includeManual && (
                      <tr className="combined-breakdown-row combined-breakdown-manual combined-incentive-rate-row--15">
                        <th>도수치료 15%</th>
                        <td>{formatCount(currentSummary.treatmentTotals?.manual_therapy?.count)}</td>
                        <td className="combined-summary-amount-cell">{formatCurrency(currentSummary.treatmentTotals?.manual_therapy?.amount)}</td>
                        {showBreakdownIncentive && <td className="combined-summary-incentive-cell">{formatCurrency(currentSummary.treatmentTotals?.manual_therapy?.incentive)}</td>}
                      </tr>
                    )}
                    {includeManual && renderBreakdownDetails(currentSummary, 'manual_therapy')}
                    {renderBreakdownRateTotal(currentSummary, 7)}
                    {renderBreakdownRateTotal(currentSummary, 15)}
                    <tr className="combined-therapist-total combined-summary-grand-total">
                      <th>전체 합계</th>
                      <td>{formatCount(currentSummary.total.count)}</td>
                      <td className="combined-summary-amount-cell">{formatCurrency(currentSummary.total.amount)}</td>
                      {showBreakdownIncentive && <td className="combined-summary-incentive-cell">{formatCurrency(currentSummary.total.incentive)}</td>}
                    </tr>
                  </tbody>
                </table>
              </article>
              {renderIonTreatment()}
            </div>
          ) : (
            <div className="combined-stats-empty">
              {isLoading ? '전체 합계를 계산하고 있습니다.' : '표시할 합계 통계가 없습니다.'}
            </div>
          )}
        </div>
      )}

      {activeTab === 'settlement' && (
        <>
        <div className="combined-recent-visibility-controls">
          {[{ key: 'overall', label: '전체결산' }, ...COMBINED_STATS_TREATMENTS].filter(({ key }) => key === 'overall' || includedTreatments[key]).map(({ key, label }) => (
            <label className="settlement-recent-visibility-toggle" key={key}><input type="checkbox" checked={recentTableVisibility[key]} onChange={(event) => setRecentTableVisibility((current) => ({ ...current, [key]: event.target.checked }))} />{label} 현황 보기</label>
          ))}
          {isAdmin && <div className="combined-recent-ion-controls">
            <label className="settlement-recent-visibility-toggle"><input type="checkbox" checked={showIonTreatment} onChange={(event) => setShowIonTreatment(event.target.checked)} />이온치료 현황 보기</label>
            {showIonTreatment && <div className="combined-recent-ion-layout-tabs" role="group" aria-label="이온치료 현황 배치">
              <button type="button" className={recentIonLayout === 'horizontal' ? 'is-active' : ''} aria-pressed={recentIonLayout === 'horizontal'} onClick={() => setRecentIonLayout('horizontal')}>가로보기</button>
              <button type="button" className={recentIonLayout === 'vertical' ? 'is-active' : ''} aria-pressed={recentIonLayout === 'vertical'} onClick={() => setRecentIonLayout('vertical')}>세로보기</button>
            </div>}
          </div>}
        </div>
        <div className="combined-recent-scroll" role="region" aria-label="최근 결산 표 가로 스크롤" tabIndex={0}>
        <div
          className="combined-stats-dashboard combined-stats-dashboard--settlement"
          data-recent-view={hasVisibleRecentDetails ? 'detail' : 'total-only'}
          data-recent-layout={effectiveRecentLayout}
          data-table-count={String(totalVisibleRecentCount)}
          data-print-title={`${recentPeriodLabel} 전체결산(${cryoModeLabel})`}
        >
          {recentTableVisibility.overall && <section className="combined-stats-recent combined-settlement-recent-main" aria-label={`${recentPeriodLabel} 전체 결산 현황`}>
            <div className="combined-stats-recent-heading">
              <div>
                <h2>{recentOverallTitle}</h2>
              </div>
              <div className="combined-recent-controls">
                <input
                  type="text"
                  value={recentPeriodInput}
                  onChange={(event) => setRecentPeriodInput(event.target.value)}
                  placeholder="최근 6개월"
                  aria-label="전체 통계 최근 결산 기간"
                />
                <div className="combined-recent-filter-tabs" role="tablist" aria-label="결산 현황 보기 방식">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={recentViewMode === 'total-only'}
                    className={`combined-recent-tab-btn ${recentViewMode === 'total-only' ? 'is-active' : ''}`}
                    onClick={() => setRecentViewMode('total-only')}
                  >
                    전체
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={recentViewMode === 'detail'}
                    className={`combined-recent-tab-btn ${recentViewMode === 'detail' ? 'is-active' : ''}`}
                    onClick={() => setRecentViewMode('detail')}
                  >
                    상세
                  </button>
                </div>
                <button type="button" className="combined-table-print-button" title="인쇄" aria-label={`${recentPeriodLabel} 전체 결산 인쇄`} onClick={(event) => printSettlementTable(event.currentTarget.closest('section'), `${recentPeriodLabel} 전체결산(${cryoModeLabel})`)}><Printer size={16} /></button>
              </div>
            </div>
            <div className="combined-stats-recent-table-wrap">
              <table className={recentViewMode === 'total-only' ? 'combined-stats-recent-table--total-only' : undefined}>
                <colgroup>
                  <col className="combined-recent-col-month" />
                  <col className="combined-recent-col-count" />
                  <col className="combined-recent-col-amount" />
                  <col className="combined-recent-col-incentive" />
                </colgroup>
                <thead>
                  <tr>
                    <th>월</th>
                    <th>총건수</th>
                    <th>결산 금액</th>
                    <th>인센티브</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRows.map((summary) => (
                    <tr
                      key={summary.monthKey}
                      className={summary.monthKey === currentMonthKey ? 'is-current' : undefined}
                    >
                      <th>{summary.label}</th>
                      <td className="combined-recent-breakdown-cell">
                        <RecentMetricBreakdown
                          summary={summary}
                          metric="count"
                          includeManual={isAdmin}
                          includedTreatments={includedTreatments}
                          totalOnly={recentViewMode === 'total-only'}
                        />
                      </td>
                      <td className="combined-recent-breakdown-cell">
                        <RecentMetricBreakdown
                          summary={summary}
                          metric="amount"
                          includeManual={isAdmin}
                          includedTreatments={includedTreatments}
                          totalOnly={recentViewMode === 'total-only'}
                        />
                      </td>
                      <td className="combined-recent-breakdown-cell">
                        <RecentMetricBreakdown
                          summary={summary}
                          metric="incentive"
                          includeManual={isAdmin}
                          includedTreatments={includedTreatments}
                          totalOnly={recentViewMode === 'total-only'}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>}
          {visibleRecentTreatments.slice(0, treatmentsBeforeIon).map(renderRecentTreatmentTable)}
          {renderIonTreatment()}
          {visibleRecentTreatments.slice(treatmentsBeforeIon).map(renderRecentTreatmentTable)}
        </div>
        </div>
        </>
      )}

      {activeTab === 'patient-avg' && (
        <CombinedPatientAverageStats
          currentYear={currentYear}
          currentMonth={currentMonth}
          settings={shockwaveSettings}
          isAdmin={isAdmin}
          includedTreatments={includedTreatments}
        />
      )}
        </div>
      </div>
    </div>
  );
}
