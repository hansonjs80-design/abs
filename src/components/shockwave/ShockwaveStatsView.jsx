import useShockwaveVisitDisplay from '../../hooks/useShockwaveVisitDisplay';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import {
  stripPatientPrescriptionTag,
  syncTodayShockwaveScheduleToStats,
  syncMonthShockwaveScheduleToStats,
} from '../../lib/shockwaveSyncUtils';
import { useToast } from '../common/Toast';
import { useSchedule } from '../../contexts/ScheduleContext';
import { useAuth } from '../../contexts/AuthContext';
import { buildDisplayTherapists } from '../../lib/therapistDisplayUtils';
import { GridSkeleton, SettlementSkeleton } from '../common/LoadingSkeleton';
import '../../styles/shockwave_stats.css';
import '../../styles/shockwave_settlement_vertical.css';
import '../../styles/shockwave_settlement_horizontal2.css';
import ShockwaveDataGrid from './ShockwaveDataGrid';
import ShockwaveSettlementView from './ShockwaveSettlementView';
import ShockwaveNewPatientsView from './ShockwaveNewPatientsView';
import SettlementSettingsPanel from './SettlementSettingsPanel';
import {
  buildPrescriptionClassificationSignature,
  getEffectiveSettlementSettings,
  getEffectiveShinjangSpraySettings,
} from '../../lib/settlementSettings';
import { formatRecentPeriodLabel, parseRecentPeriodMonths } from '../../lib/recentPeriodUtils';
import { isAdminUser } from '../../lib/authPermissions';
import { TREATMENT_COMPLETE_BG } from '../../lib/schedulerUtils';
import { fetchAllPaginatedRows } from '../../lib/scheduleStatsSyncUtils';
import {
  buildScheduleMemoSignature,
  getRecentScheduleMonthTargets,
  loadScheduleMemosForStatsMonth,
  loadStatsMonthlyTherapists,
  prefetchStatsMonthlyTherapists,
} from '../../lib/statsScheduleSourceUtils';
import {
  createStatsMemoryCache,
  DEFAULT_STATS_CACHE_TTL_MS,
} from '../../lib/statsMemoryCache';
import {
  buildCryoAdjustedPrescriptionPrices,
  buildStatsDisplayPrescriptions,
  normalizePrescriptionKey,
  toStatsPrescriptionCount,
} from '../../lib/shockwaveStatsCountUtils';
import {
  isDisplayedStatsMonth,
  loadStatsMonthsWithConcurrency,
  shouldKeepStatsSectionMounted,
  shouldPrepareStatsSecondarySections,
} from '../../lib/statsSectionLoadingUtils';
import {
  filterShinjangSprayRowsByIncentiveRate,
  getShinjangSprayPrescriptionsByIncentiveRate,
  isShinjangSprayPrescription,
} from '../../lib/shinjangSprayStatsUtils';
import { getScheduleItemTreatmentGroup } from '../../lib/prescriptionScheduleSettings';

class ShockwaveStatsErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    console.error('Shockwave stats render failed:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="sw-stats-empty">
          치료 내역 통계를 표시하는 중 오류가 발생했습니다.
          <div className="empty-subtext">페이지를 새로고침한 뒤 다시 확인해 주세요.</div>
        </div>
      );
    }
    return this.props.children;
  }
}

function buildSourceLogId(row, index, prefix) {
  const cellKey = String(row?.scheduler_cell_key || '').trim();
  if (cellKey) return `${prefix}:${cellKey}`;
  return [
    prefix,
    row?.date || 'no-date',
    row?.therapist_name || 'no-therapist',
    row?.chart_number || 'no-chart',
    row?.patient_name || 'no-name',
    row?.visit_count || 'no-visit',
    index,
  ].join(':');
}

function normalizeScheduleSourceLogs(rows, prefix) {
  return (Array.isArray(rows) ? rows : []).map((row, index) => ({
    ...row,
    id: row?.id || buildSourceLogId(row, index, prefix),
    source: row?.source || 'scheduler',
    created_at: row?.created_at || `${row?.date || '1970-01-01'}T00:00:00.000Z`,
  }));
}

function getStatsMonthPrefix(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function replaceLogsForStatsMonth(existingLogs, year, month, nextMonthLogs) {
  const monthPrefix = getStatsMonthPrefix(year, month);
  return [
    ...(Array.isArray(existingLogs) ? existingLogs : []).filter(
      (log) => !String(log?.date || '').startsWith(monthPrefix)
    ),
    ...(Array.isArray(nextMonthLogs) ? nextMonthLogs : []),
  ];
}

const DEFAULT_SETTINGS_ID = '00000000-0000-0000-0000-000000000000';

const shockwaveCurrentCache = createStatsMemoryCache({
  ttlMs: DEFAULT_STATS_CACHE_TTL_MS,
  invalidateEvents: ['clinic-stats-updated'],
});
const shockwaveRecentCache = createStatsMemoryCache({
  ttlMs: DEFAULT_STATS_CACHE_TTL_MS,
  invalidateEvents: ['clinic-stats-updated'],
});

export default function ShockwaveStatsView({
  currentYear,
  currentMonth,
  memos,
  therapists,
  onReloadMemos,
  monthlyTherapistsProp,
  monthlyTherapistsReady = false,
  memosLoadedKey = '',
  isScheduleLoading = false,
}) {
  const { addToast } = useToast();
  const { user } = useAuth();
  const canManageStatsSettings = isAdminUser(user);
  const { shockwaveSettings, loadShockwaveSettings, saveShockwaveSettings } = useSchedule();
  const monthlyTherapists = useMemo(
    () => (monthlyTherapistsReady && Array.isArray(monthlyTherapistsProp) ? monthlyTherapistsProp : []),
    [monthlyTherapistsReady, monthlyTherapistsProp]
  );
  const initialMonthKey = `${currentYear}-${currentMonth}`;
  const initialCachedCurrent = shockwaveCurrentCache.get(initialMonthKey);
  const initialCachedRecent = shockwaveRecentCache.get(`${initialMonthKey}:6`);
  const [logs, setLogs] = useState(() => (
    Array.isArray(initialCachedCurrent?.logs) ? initialCachedCurrent.logs : []
  ));
  const [recentLogs, setRecentLogs] = useState(() => (
    Array.isArray(initialCachedRecent?.logs) ? initialCachedRecent.logs : []
  ));
  const [isLogsLoading, setIsLogsLoading] = useState(false);
  const [currentLogsReadyKey, setCurrentLogsReadyKey] = useState(() => (
    Array.isArray(initialCachedCurrent?.logs) ? initialMonthKey : ''
  ));
  const [isCurrentSyncing, setIsCurrentSyncing] = useState(false);
  const [isRecentLogsLoading, setIsRecentLogsLoading] = useState(false);
  const [settingsReady, setSettingsReady] = useState(() => (
    Boolean(shockwaveSettings?.id) && shockwaveSettings.id !== DEFAULT_SETTINGS_ID
  ));
  const [activeSection, setActiveSection] = useState('grid');
  const [includeShinjang7, setIncludeShinjang7] = useState(false);
  const [settlementPricingMode, setSettlementPricingMode] = useState('standard'); // 'standard' | 'cryo'
  const isCryoAdjusted = settlementPricingMode === 'cryo';
  const isPrimaryLoading = isLogsLoading || isScheduleLoading || isCurrentSyncing;
  const isLoading = isPrimaryLoading || (activeSection === 'settlement' && isRecentLogsLoading);
  const [recentPeriodInput, setRecentPeriodInput] = useState('최근 6개월');
  const lastAutoSyncKeyRef = useRef(initialCachedCurrent?.syncKey || null);
  const recentAutoSyncKeyRef = useRef(initialCachedRecent?.syncKey || null);
  const currentAutoSyncRunRef = useRef({ key: '', promise: null });
  const recentAutoSyncRunRef = useRef({ key: '', promise: null });
  const settingsLoadPromiseRef = useRef(null);
  const logsLoadedKeyRef = useRef(Array.isArray(initialCachedCurrent?.logs) ? initialMonthKey : '');
  const fetchIdRef = useRef(0);
  const recentFetchIdRef = useRef(0);
  const safeLogs = useMemo(() => (Array.isArray(logs) ? logs.filter(Boolean) : []), [logs]);
  const isManualTherapyShockwaveLog = useCallback((log) => {
    const prescription = String(log?.prescription || '').trim();
    if (!prescription) return false;
    const dateParts = String(log?.date || '').split('-');
    const rowYear = Number(dateParts[0]) || currentYear;
    const rowMonth = Number(dateParts[1]) || currentMonth;
    return getScheduleItemTreatmentGroup(
      { prescription },
      shockwaveSettings,
      rowYear,
      rowMonth
    ) === 'manual_therapy';
  }, [currentMonth, currentYear, shockwaveSettings]);
  const visibleShockwaveLogs = useMemo(
    () => safeLogs.filter(
      (log) => !isShinjangSprayPrescription(log?.prescription) && !isManualTherapyShockwaveLog(log)
    ),
    [isManualTherapyShockwaveLog, safeLogs]
  );
  const effectiveShinjangSettings = useMemo(
    () => getEffectiveShinjangSpraySettings(shockwaveSettings, currentYear, currentMonth),
    [currentMonth, currentYear, shockwaveSettings]
  );
  const shinjang7Bundle = useMemo(() => {
    if (!includeShinjang7) return { prescriptions: [], rows: [] };
    const configured7 = getShinjangSprayPrescriptionsByIncentiveRate(effectiveShinjangSettings, 7);
    const filtered = filterShinjangSprayRowsByIncentiveRate({
      shockwaveRows: safeLogs,
      manualTherapyRows: [],
      spraySettings: effectiveShinjangSettings,
      targetRate: 7,
    });
    const combinedPrescriptions = [];
    const seen = new Set();
    [...configured7, ...filtered.prescriptions].forEach((prescription) => {
      const key = normalizePrescriptionKey(prescription);
      if (!key || seen.has(key)) return;
      seen.add(key);
      combinedPrescriptions.push(prescription);
    });
    return {
      prescriptions: combinedPrescriptions,
      rows: filtered.rows,
    };
  }, [effectiveShinjangSettings, includeShinjang7, safeLogs]);
  const effectiveShockwaveLogs = useMemo(() => {
    if (!includeShinjang7 || shinjang7Bundle.rows.length === 0) return visibleShockwaveLogs;
    return [...visibleShockwaveLogs, ...shinjang7Bundle.rows].sort((a, b) => (
      String(a?.date || '').localeCompare(String(b?.date || ''))
      || String(a?.created_at || '').localeCompare(String(b?.created_at || ''))
    ));
  }, [includeShinjang7, shinjang7Bundle.rows, visibleShockwaveLogs]);
  const newPatientVisitLogs = useMemo(() => {
    const patientKey = (row) => String(row.chart_number || '').trim() || stripPatientPrescriptionTag(String(row.patient_name || '')).replace(/\*/g, '').trim();
    const newPatients = new Set(effectiveShockwaveLogs.filter((row) => String(row.patient_name || '').includes('*')).map(patientKey));
    return effectiveShockwaveLogs.filter((row) => newPatients.has(patientKey(row)));
  }, [effectiveShockwaveLogs]);
  const visitCountDisplay = useShockwaveVisitDisplay(newPatientVisitLogs, shockwaveSettings, currentYear, currentMonth, activeSection === 'new-patients');
  const visibleRecentLogs = useMemo(
    () => (Array.isArray(recentLogs) ? recentLogs : []).filter(
      (log) => !isShinjangSprayPrescription(log?.prescription) && !isManualTherapyShockwaveLog(log)
    ),
    [isManualTherapyShockwaveLog, recentLogs]
  );
  const markCurrentLogsReady = useCallback(() => {
    const monthKey = `${currentYear}-${currentMonth}`;
    logsLoadedKeyRef.current = monthKey;
    setCurrentLogsReadyKey(monthKey);
  }, [currentMonth, currentYear]);

  useEffect(() => {
    if (!canManageStatsSettings && activeSection === 'settings') {
      setActiveSection('grid');
    }
  }, [activeSection, canManageStatsSettings]);
  const safeTherapists = useMemo(() => (Array.isArray(therapists) ? therapists.filter(Boolean) : []), [therapists]);
  const displayBaseTherapists = useMemo(
    () => (monthlyTherapistsReady ? safeTherapists : []),
    [monthlyTherapistsReady, safeTherapists]
  );
  const currentScheduleMonthKey = useMemo(
    () => `${currentYear}-${currentMonth}`,
    [currentYear, currentMonth]
  );
  const currentLogsReady = currentLogsReadyKey === currentScheduleMonthKey;
  const effectiveSettlementSettings = useMemo(
    () => getEffectiveSettlementSettings(shockwaveSettings, currentYear, currentMonth, 'shockwave'),
    [shockwaveSettings, currentYear, currentMonth]
  );
  const settlementPrescriptions = useMemo(
    () => buildStatsDisplayPrescriptions({
      configuredPrescriptions: effectiveSettlementSettings.prescriptions,
      rows: currentLogsReady ? visibleShockwaveLogs : [],
      hiddenPrescriptions: effectiveSettlementSettings.hidden_prescriptions,
    }),
    [currentLogsReady, effectiveSettlementSettings, visibleShockwaveLogs]
  );
  const settlementPrices = useMemo(
    () => effectiveSettlementSettings.prescription_prices,
    [effectiveSettlementSettings]
  );
  const effectiveSettlementPrescriptions = useMemo(() => {
    if (!includeShinjang7 || shinjang7Bundle.prescriptions.length === 0) return settlementPrescriptions;
    const seen = new Set(settlementPrescriptions.map(normalizePrescriptionKey));
    const merged = [...settlementPrescriptions];
    shinjang7Bundle.prescriptions.forEach((prescription) => {
      const key = normalizePrescriptionKey(prescription);
      if (!key || seen.has(key)) return;
      seen.add(key);
      merged.push(prescription);
    });
    return merged;
  }, [includeShinjang7, settlementPrescriptions, shinjang7Bundle.prescriptions]);
  const effectiveSettlementPrices = useMemo(() => {
    if (!includeShinjang7) return settlementPrices;
    return {
      ...(settlementPrices || {}),
      ...(effectiveShinjangSettings.prescription_prices || {}),
    };
  }, [effectiveShinjangSettings.prescription_prices, includeShinjang7, settlementPrices]);
  const incentivePercentage = useMemo(
    () => effectiveSettlementSettings.incentive_percentage,
    [effectiveSettlementSettings]
  );
  const recentPeriodMonths = useMemo(
    () => parseRecentPeriodMonths(recentPeriodInput, 6),
    [recentPeriodInput]
  );
  const recentPeriodLabel = useMemo(
    () => formatRecentPeriodLabel(recentPeriodMonths),
    [recentPeriodMonths]
  );
  const isCurrentScheduleReady = settingsReady && memosLoadedKey === currentScheduleMonthKey && !isScheduleLoading;
  const currentMemosSyncSignature = useMemo(
    () => buildScheduleMemoSignature(memos),
    [memos]
  );
  const gridPrescriptionKeys = useMemo(() => {
    const keys = new Set();

    if (currentLogsReady) {
      visibleShockwaveLogs.forEach((log) => {
        const key = normalizePrescriptionKey(log?.prescription);
        if (key) keys.add(key);
      });
    }

    if (keys.size === 0) {
      Object.values(memos || {}).forEach((cell) => {
        if (String(cell?.bg_color || '').toLowerCase() !== TREATMENT_COMPLETE_BG.toLowerCase()) return;
        const key = normalizePrescriptionKey(cell?.prescription);
        if (key) keys.add(key);
      });
    }

    return keys;
  }, [currentLogsReady, memos, visibleShockwaveLogs]);
  const gridPrescriptions = useMemo(() => {
    const baseGrid = gridPrescriptionKeys.size === 0
      ? settlementPrescriptions
      : (() => {
          const filtered = settlementPrescriptions.filter((prescription) => (
            gridPrescriptionKeys.has(normalizePrescriptionKey(prescription))
          ));
          return filtered.length > 0 ? filtered : settlementPrescriptions;
        })();
    if (!includeShinjang7 || shinjang7Bundle.prescriptions.length === 0) return baseGrid;
    const seen = new Set(baseGrid.map(normalizePrescriptionKey));
    const merged = [...baseGrid];
    shinjang7Bundle.prescriptions.forEach((prescription) => {
      const key = normalizePrescriptionKey(prescription);
      if (!key || seen.has(key)) return;
      seen.add(key);
      merged.push(prescription);
    });
    return merged;
  }, [gridPrescriptionKeys, includeShinjang7, settlementPrescriptions, shinjang7Bundle.prescriptions]);
  const scheduleLayoutSettingsKey = useMemo(
    () => JSON.stringify({
      start_time: shockwaveSettings?.start_time,
      end_time: shockwaveSettings?.end_time,
      interval_minutes: shockwaveSettings?.interval_minutes,
      time_label_interval_minutes: shockwaveSettings?.time_label_interval_minutes,
      day_overrides: shockwaveSettings?.day_overrides,
      date_overrides: shockwaveSettings?.date_overrides,
      prescription_classification: buildPrescriptionClassificationSignature(
        shockwaveSettings,
        [{ year: currentYear, month: currentMonth }]
      ),
    }),
    [currentMonth, currentYear, shockwaveSettings]
  );
  const currentRosterSyncSignature = useMemo(() => {
    const baseSig = safeTherapists
      .map((therapist, index) => `${therapist?.slot_index ?? index}:${therapist?.name || ''}`)
      .join('|');
    const monthlySig = monthlyTherapists
      .map((therapist) => (
        `${therapist?.slot_index ?? ''}:${therapist?.therapist_name || ''}:${therapist?.start_day ?? ''}:${therapist?.end_day ?? ''}`
      ))
      .join('|');
    return `${baseSig}::${monthlySig}`;
  }, [monthlyTherapists, safeTherapists]);
  const currentSyncKey = useMemo(
    () => `${currentYear}-${currentMonth}:${currentMemosSyncSignature}:${scheduleLayoutSettingsKey}:${currentRosterSyncSignature}`,
    [currentMemosSyncSignature, currentMonth, currentRosterSyncSignature, currentYear, scheduleLayoutSettingsKey]
  );

  // Therapist filter state (lifted from ShockwaveDataGrid)
  const displayTherapists = useMemo(
    () => buildDisplayTherapists(displayBaseTherapists, monthlyTherapists),
    [displayBaseTherapists, monthlyTherapists]
  );
  const therapistNameList = useMemo(
    () => displayTherapists.map((t) => t.name).filter(Boolean),
    [displayTherapists]
  );
  const therapistNameKey = useMemo(
    () => therapistNameList.join('\u0001'),
    [therapistNameList]
  );
  const [selectedTherapistNames, setSelectedTherapistNames] = useState([]);
  useEffect(() => {
    if (!monthlyTherapistsReady) return;
    setSelectedTherapistNames(therapistNameList);
  }, [monthlyTherapistsReady, therapistNameKey, therapistNameList]);
  const selectedTherapistSet = useMemo(
    () => new Set(selectedTherapistNames),
    [selectedTherapistNames]
  );
  const toggleTherapistFilter = useCallback((name) => {
    setSelectedTherapistNames((prev) => {
      if (prev.includes(name)) {
        if (prev.length <= 1) return prev;
        return prev.filter((item) => item !== name);
      }
      return [...prev, name];
    });
  }, []);
  const fetchLogs = useCallback(async () => {
    const currentFetchId = ++fetchIdRef.current;
    const monthKey = `${currentYear}-${currentMonth}`;
    const hasCurrentMonthLogs = logsLoadedKeyRef.current === monthKey;
    if (!hasCurrentMonthLogs) setIsLogsLoading(true);
    try {
      const startStr = `${currentYear}-${String(currentMonth).padStart(2, '0')}-01`;
      const nextYear = currentMonth === 12 ? currentYear + 1 : currentYear;
      const nextMonth = currentMonth === 12 ? 1 : currentMonth + 1;
      const endStr = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;

      const data = await fetchAllPaginatedRows(() => supabase
        .from('shockwave_patient_logs')
        .select('id,date,patient_name,chart_number,visit_count,body_part,therapist_name,prescription,prescription_count,source,scheduler_cell_key,created_at')
        .gte('date', startStr)
        .lt('date', endStr)
        .order('date', { ascending: true })
        .order('created_at', { ascending: true })
        .order('id', { ascending: true }));

      if (currentFetchId !== fetchIdRef.current) return [];
      setCurrentLogsReadyKey(monthKey);
      logsLoadedKeyRef.current = monthKey;
      setLogs(data || []);
      return data || [];
    } catch (err) {
      if (currentFetchId === fetchIdRef.current) {
        console.error(err);
        addToast('통계 기록을 불러오는데 실패했습니다.', 'error');
      }
      return null;
    } finally {
      if (currentFetchId === fetchIdRef.current) {
        setIsLogsLoading(false);
      }
    }
  }, [currentYear, currentMonth, addToast]);

  const fetchRecentLogs = useCallback(async ({ showLoading = true, force = false } = {}) => {
    const currentFetchId = ++recentFetchIdRef.current;
    const recentCacheKey = `${currentYear}-${currentMonth}:${recentPeriodMonths}`;
    if (recentPeriodMonths <= 1) {
      setRecentLogs([]);
      setIsRecentLogsLoading(false);
      return [];
    }
    const cached = !force ? shockwaveRecentCache.get(recentCacheKey) : null;
    if (cached && Array.isArray(cached.logs)) {
      setRecentLogs(cached.logs);
      setIsRecentLogsLoading(false);
      return cached.logs;
    }
    if (showLoading) setIsRecentLogsLoading(true);
    try {
      const startDate = new Date(currentYear, currentMonth - recentPeriodMonths, 1);
      const startStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-01`;
      // 현재 월은 currentMonthLogs(safeLogs)로 대체되므로 과거 월만 조회해 중복 다운로드 절감
      const endStr = `${currentYear}-${String(currentMonth).padStart(2, '0')}-01`;
      const data = await fetchAllPaginatedRows(() => supabase
        .from('shockwave_patient_logs')
        .select('id,date,patient_name,therapist_name,prescription,prescription_count,source,scheduler_cell_key,created_at')
        .gte('date', startStr)
        .lt('date', endStr)
        .order('date', { ascending: true })
        .order('id', { ascending: true }));

      if (currentFetchId !== recentFetchIdRef.current) return null;
      const nextLogs = Array.isArray(data) ? data : [];
      const existingCache = shockwaveRecentCache.get(recentCacheKey);
      shockwaveRecentCache.set(recentCacheKey, {
        logs: nextLogs,
        syncKey: existingCache?.syncKey || null,
      });
      setRecentLogs(nextLogs);
      return nextLogs;
    } catch (error) {
      if (currentFetchId === recentFetchIdRef.current) {
        console.error('최근 충격파 통계 조회 실패:', error);
      }
      return null;
    } finally {
      if (currentFetchId === recentFetchIdRef.current) {
        setIsRecentLogsLoading(false);
      }
    }
  }, [currentMonth, currentYear, recentPeriodMonths]);

  const syncCurrentMonthFromScheduleSource = useCallback(async ({
    upToToday = true,
    overwriteManual = false,
    emitEvent = false,
    sourceMemosOverride = null,
    sourceMonthlyTherapistsOverride = null,
  } = {}) => {
    if (safeTherapists.length === 0) return null;
    const hasOverride = sourceMemosOverride &&
      typeof sourceMemosOverride === 'object' &&
      !Array.isArray(sourceMemosOverride);
    if (!hasOverride && !isCurrentScheduleReady) return null;

    const sourceMemos = hasOverride ? sourceMemosOverride : (memos || {});
    const sourceMonthlyTherapists = Array.isArray(sourceMonthlyTherapistsOverride)
      ? sourceMonthlyTherapistsOverride
      : monthlyTherapistsReady
        ? monthlyTherapists
        : await loadStatsMonthlyTherapists({
            year: currentYear,
            month: currentMonth,
            type: 'shockwave',
            baseTherapists: safeTherapists,
          });
    const sourcePrefix = `shockwave-source:${currentYear}-${String(currentMonth).padStart(2, '0')}`;

    const syncResult = await syncMonthShockwaveScheduleToStats({
      year: currentYear,
      month: currentMonth,
      memos: sourceMemos,
      therapists: safeTherapists,
      monthlyTherapists: sourceMonthlyTherapists,
      settings: shockwaveSettings,
      upToToday,
      overwriteManual,
      scheduleAuthoritative: true,
      emitEvent,
      replaceExistingMonthLogs: true,
    });

    return {
      memos: sourceMemos,
      monthlyTherapists: sourceMonthlyTherapists,
      therapists: safeTherapists,
      logs: normalizeScheduleSourceLogs(
        syncResult?.rebuiltRows,
        sourcePrefix
      ),
    };
  }, [
    currentMonth,
    currentYear,
    isCurrentScheduleReady,
    memos,
    monthlyTherapists,
    monthlyTherapistsReady,
    safeTherapists,
    shockwaveSettings,
  ]);

  // 수동 새로고침: 스케줄 메모 + 통계 로그 + 자동동기화 재실행
  const [isReloading, setIsReloading] = useState(false);
  const handleReload = useCallback(async () => {
    setIsReloading(true);
    try {
      shockwaveCurrentCache.delete(currentScheduleMonthKey);
      shockwaveRecentCache.clear();
      recentAutoSyncKeyRef.current = null;
      // 1. 스케줄 메모를 다시 가져옴
      const reloadResult = onReloadMemos ? await onReloadMemos() : null;
      const synced = await syncCurrentMonthFromScheduleSource({
        upToToday: true,
        emitEvent: false,
        sourceMemosOverride: reloadResult?.memos,
        sourceMonthlyTherapistsOverride: reloadResult?.monthlyTherapists,
      });
      if (!synced?.memos) {
        addToast('스케줄 데이터를 불러오지 못해 통계 동기화를 건너뛰었습니다.', 'error');
        return;
      }
      if (!safeTherapists.length) {
        addToast('치료사 목록을 불러오지 못해 통계 동기화를 건너뛰었습니다.', 'error');
        return;
      }
      // 2. 자동동기화 키를 리셋하여 다시 실행되도록
      lastAutoSyncKeyRef.current = null;
      // 3. 스케줄 원본에서 재생성한 통계 행을 즉시 화면에 반영
      if (Array.isArray(synced.logs)) {
        markCurrentLogsReady();
        setLogs(synced.logs);
        shockwaveCurrentCache.set(currentScheduleMonthKey, {
          syncKey: `${currentYear}-${currentMonth}:${buildScheduleMemoSignature(synced.memos)}:${scheduleLayoutSettingsKey}:${currentRosterSyncSignature}`,
          logs: synced.logs,
        });
      } else {
        const fetched = await fetchLogs();
        if (Array.isArray(fetched)) {
          shockwaveCurrentCache.set(currentScheduleMonthKey, {
            syncKey: currentSyncKey,
            logs: fetched,
          });
        }
      }
      if (activeSection === 'settlement') {
        await fetchRecentLogs({ showLoading: false, force: true });
      }
      addToast('통계 데이터를 새로 불러왔습니다.', 'success');
    } catch (err) {
      console.error(err);
      addToast('데이터 새로고침 중 오류가 발생했습니다.', 'error');
    } finally {
      setIsReloading(false);
    }
  }, [
    activeSection,
    currentMonth,
    currentRosterSyncSignature,
    currentScheduleMonthKey,
    currentSyncKey,
    currentYear,
    fetchRecentLogs,
    onReloadMemos,
    safeTherapists,
    scheduleLayoutSettingsKey,
    syncCurrentMonthFromScheduleSource,
    fetchLogs,
    addToast,
    markCurrentLogsReady,
  ]);

  useEffect(() => {
    const cached = shockwaveCurrentCache.get(currentScheduleMonthKey);
    if (cached && Array.isArray(cached.logs)) {
      logsLoadedKeyRef.current = currentScheduleMonthKey;
      setCurrentLogsReadyKey(currentScheduleMonthKey);
      setLogs(cached.logs);
      lastAutoSyncKeyRef.current = cached.syncKey || null;
    } else {
      logsLoadedKeyRef.current = '';
      setCurrentLogsReadyKey('');
      setLogs([]);
      lastAutoSyncKeyRef.current = null;
    }
    currentAutoSyncRunRef.current = { key: '', promise: null };
  }, [currentScheduleMonthKey]);

  useEffect(() => {
    if (safeTherapists.length === 0) return;
    if (!isCurrentScheduleReady) return;

    const monthKey = currentScheduleMonthKey;
    const syncKey = currentSyncKey;
    const cached = shockwaveCurrentCache.get(monthKey);
    if (cached && cached.syncKey === syncKey && Array.isArray(cached.logs)) {
      if (logsLoadedKeyRef.current !== monthKey || lastAutoSyncKeyRef.current !== syncKey) {
        logsLoadedKeyRef.current = monthKey;
        setCurrentLogsReadyKey(monthKey);
        setLogs(cached.logs);
        lastAutoSyncKeyRef.current = syncKey;
      }
      return;
    }
    if (lastAutoSyncKeyRef.current === syncKey && logsLoadedKeyRef.current === monthKey) return;

    let cancelled = false;

    let syncPromise = currentAutoSyncRunRef.current.key === syncKey
      ? currentAutoSyncRunRef.current.promise
      : null;

    if (!syncPromise) {
      syncPromise = syncCurrentMonthFromScheduleSource({
        upToToday: true,
        emitEvent: false,
      });
      currentAutoSyncRunRef.current = { key: syncKey, promise: syncPromise };
    }

    setIsCurrentSyncing(true);
    syncPromise
      .then(async (synced) => {
        if (cancelled) return;
        if (Array.isArray(synced?.logs)) {
          setCurrentLogsReadyKey(monthKey);
          logsLoadedKeyRef.current = monthKey;
          setLogs(synced.logs);
          lastAutoSyncKeyRef.current = syncKey;
          shockwaveCurrentCache.set(monthKey, { syncKey, logs: synced.logs });
        } else {
          const fetched = await fetchLogs();
          if (!cancelled && Array.isArray(fetched)) {
            shockwaveCurrentCache.set(monthKey, { syncKey, logs: fetched });
          }
        }
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('충격파 통계 자동 동기화 실패:', error);
        lastAutoSyncKeyRef.current = null;
      })
      .finally(() => {
        if (currentAutoSyncRunRef.current.promise === syncPromise) {
          currentAutoSyncRunRef.current = { key: '', promise: null };
        }
        if (!cancelled) {
          setIsCurrentSyncing(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    currentScheduleMonthKey,
    currentSyncKey,
    fetchLogs,
    isCurrentScheduleReady,
    safeTherapists,
    syncCurrentMonthFromScheduleSource,
  ]);

  useEffect(() => {
    let active = true;

    const handleStatsUpdated = () => {
      if (!active || !isCurrentScheduleReady) return;
      shockwaveCurrentCache.clear();
      shockwaveRecentCache.clear();
      lastAutoSyncKeyRef.current = null;
      recentAutoSyncKeyRef.current = null;
      setIsCurrentSyncing(true);
      (async () => {
        try {
          const synced = await syncCurrentMonthFromScheduleSource({
            upToToday: true,
            emitEvent: false,
          });
          if (!active) return;
          if (Array.isArray(synced?.logs)) {
            markCurrentLogsReady();
            setLogs(synced.logs);
            shockwaveCurrentCache.set(currentScheduleMonthKey, {
              syncKey: currentSyncKey,
              logs: synced.logs,
            });
          } else {
            await fetchLogs();
          }
        } catch (error) {
          if (!active) return;
          console.error('충격파 통계 이벤트 동기화 실패:', error);
          await fetchLogs();
        } finally {
          if (active) setIsCurrentSyncing(false);
        }
      })();
    };
    window.addEventListener('clinic-stats-updated', handleStatsUpdated);
    return () => {
      active = false;
      window.removeEventListener('clinic-stats-updated', handleStatsUpdated);
    };
  }, [
    currentScheduleMonthKey,
    currentSyncKey,
    fetchLogs,
    isCurrentScheduleReady,
    markCurrentLogsReady,
    syncCurrentMonthFromScheduleSource,
  ]);

  useEffect(() => {
    if (shockwaveSettings?.id && shockwaveSettings.id !== DEFAULT_SETTINGS_ID) {
      setSettingsReady(true);
      return undefined;
    }

    let active = true;
    setSettingsReady(false);
    if (!settingsLoadPromiseRef.current) {
      settingsLoadPromiseRef.current = Promise.resolve(loadShockwaveSettings())
        .finally(() => {
          settingsLoadPromiseRef.current = null;
        });
    }
    settingsLoadPromiseRef.current
      .catch((error) => {
        console.error('충격파 설정 로드 실패:', error);
      })
      .finally(() => {
        if (active) setSettingsReady(true);
      });

    return () => {
      active = false;
    };
  }, [loadShockwaveSettings, shockwaveSettings?.id]);

  useEffect(() => {
    if (!currentLogsReady) return;
    setRecentLogs((prev) => replaceLogsForStatsMonth(prev, currentYear, currentMonth, safeLogs));
  }, [currentLogsReady, currentMonth, currentYear, safeLogs]);

  useEffect(() => {
    if (activeSection !== 'settlement') return;
    void fetchRecentLogs();
  }, [activeSection, fetchRecentLogs]);

  useEffect(() => {
    if (activeSection !== 'settlement') return undefined;
    if (safeTherapists.length === 0) return undefined;
    if (!isCurrentScheduleReady) return undefined;
    if (!currentLogsReady || isCurrentSyncing) return undefined;

    const recentMonthTargets = getRecentScheduleMonthTargets({
      currentYear,
      currentMonth,
      recentPeriodMonths,
    });
    const prescriptionSettingsKey = buildPrescriptionClassificationSignature(
      shockwaveSettings,
      recentMonthTargets
    );
    const therapistKey = safeTherapists
      .map((therapist, index) => `${therapist?.slot_index ?? index}:${therapist?.name || ''}`)
      .join('|');
    const syncKey = `${currentYear}-${currentMonth}:${recentPeriodMonths}:${therapistKey}:${scheduleLayoutSettingsKey}:${prescriptionSettingsKey}`;
    const recentCacheKey = `${currentYear}-${currentMonth}:${recentPeriodMonths}`;
    const cachedRecent = shockwaveRecentCache.get(recentCacheKey);
    if (cachedRecent?.syncKey === syncKey) {
      recentAutoSyncKeyRef.current = syncKey;
      return undefined;
    }
    if (recentAutoSyncKeyRef.current === syncKey) return undefined;

    let cancelled = false;

    const runRecentSync = async () => {
      const targets = recentMonthTargets
        .filter((target) => !isDisplayedStatsMonth(target, currentYear, currentMonth));
      if (targets.length === 0) return;

      const rosterQueryCache = new Map();
      const minYear = Math.min(...targets.map((target) => Number(target.year)));
      await prefetchStatsMonthlyTherapists({ minYear, rosterQueryCache });

      await loadStatsMonthsWithConcurrency(targets, async (target) => {
        const [targetMemos, targetMonthlyTherapists] = await Promise.all([
          loadScheduleMemosForStatsMonth({
            year: target.year,
            month: target.month,
            settings: shockwaveSettings,
          }),
          loadStatsMonthlyTherapists({
            year: target.year,
            month: target.month,
            type: 'shockwave',
            baseTherapists: safeTherapists,
            rosterQueryCache,
          }),
        ]);

        const syncResult = await syncMonthShockwaveScheduleToStats({
          year: target.year,
          month: target.month,
          memos: targetMemos,
          therapists: safeTherapists,
          monthlyTherapists: targetMonthlyTherapists,
          settings: shockwaveSettings,
          upToToday: true,
          scheduleAuthoritative: true,
          emitEvent: false,
          replaceExistingMonthLogs: true,
        });

        return normalizeScheduleSourceLogs(
          syncResult?.rebuiltRows,
          `shockwave-source:${target.year}-${String(target.month).padStart(2, '0')}`
        );
      }, 2);
    };

    let syncPromise = recentAutoSyncRunRef.current.key === syncKey
      ? recentAutoSyncRunRef.current.promise
      : null;

    if (!syncPromise) {
      syncPromise = runRecentSync();
      recentAutoSyncRunRef.current = { key: syncKey, promise: syncPromise };
    }

    syncPromise
      .then(async () => {
        if (cancelled) return;
        const refreshedLogs = await fetchRecentLogs({ showLoading: false, force: true });
        if (cancelled) return;
        shockwaveRecentCache.set(recentCacheKey, {
          logs: Array.isArray(refreshedLogs) ? refreshedLogs : [],
          syncKey,
        });
        recentAutoSyncKeyRef.current = syncKey;
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('최근 충격파 통계 자동 동기화 실패:', error);
        recentAutoSyncKeyRef.current = null;
      })
      .finally(() => {
        if (recentAutoSyncRunRef.current.promise === syncPromise) {
          recentAutoSyncRunRef.current = { key: '', promise: null };
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeSection,
    currentMonth,
    currentYear,
    currentLogsReady,
    fetchRecentLogs,
    recentPeriodMonths,
    isCurrentSyncing,
    isCurrentScheduleReady,
    safeTherapists,
    scheduleLayoutSettingsKey,
    shockwaveSettings,
  ]);

  const recentLogsForSummaries = useMemo(() => {
    if (!currentLogsReady) return visibleRecentLogs;
    return replaceLogsForStatsMonth(
      visibleRecentLogs,
      currentYear,
      currentMonth,
      visibleShockwaveLogs
    );
  }, [currentLogsReady, currentMonth, currentYear, visibleRecentLogs, visibleShockwaveLogs]);

  const recentRawLogsForSummaries = useMemo(() => {
    const safeRecent = Array.isArray(recentLogs) ? recentLogs : [];
    if (!currentLogsReady) return safeRecent;
    return replaceLogsForStatsMonth(
      safeRecent,
      currentYear,
      currentMonth,
      safeLogs
    );
  }, [currentLogsReady, currentMonth, currentYear, recentLogs, safeLogs]);

  const recentMonthlySummaries = useMemo(() => {
    return Array.from({ length: recentPeriodMonths }, (_, index) => {
      const targetDate = new Date(currentYear, currentMonth - 1 - index, 1);
      const year = targetDate.getFullYear();
      const month = targetDate.getMonth() + 1;
      const monthKey = `${year}-${String(month).padStart(2, '0')}`;

      const monthlyLogs = recentLogsForSummaries.filter((log) => String(log?.date || '').startsWith(monthKey));
      const monthSettings = getEffectiveSettlementSettings(shockwaveSettings, year, month, 'shockwave');
      const monthSpraySettings = includeShinjang7
        ? getEffectiveShinjangSpraySettings(shockwaveSettings, year, month)
        : null;
      const monthHiddenPrescriptions = new Set(monthSettings.hidden_prescriptions || []);
      const monthPrescriptionKeys = new Set(
        (monthSettings.prescriptions || [])
          .filter((prescription) => prescription && !monthHiddenPrescriptions.has(prescription))
          .map(normalizePrescriptionKey)
      );
      const baseSettlementLogs = monthlyLogs.filter((log) => monthPrescriptionKeys.has(normalizePrescriptionKey(log?.prescription)));
      const extraShinjang7Logs = monthSpraySettings
        ? filterShinjangSprayRowsByIncentiveRate({
            shockwaveRows: recentRawLogsForSummaries.filter((log) => String(log?.date || '').startsWith(monthKey)),
            manualTherapyRows: [],
            spraySettings: monthSpraySettings,
            targetRate: 7,
          }).rows
        : [];
      const settlementLogs = extraShinjang7Logs.length > 0
        ? [...baseSettlementLogs, ...extraShinjang7Logs]
        : baseSettlementLogs;
      const totalCount = settlementLogs.reduce((sum, log) => sum + toStatsPrescriptionCount(log?.prescription_count), 0);
      const mergedMonthPrices = {
        ...(monthSettings.prescription_prices || {}),
        ...(monthSpraySettings?.prescription_prices || {}),
      };
      const mergedMonthCryoPrescriptions = Array.from(new Set([
        ...(Array.isArray(monthSettings.cryo_prescriptions) ? monthSettings.cryo_prescriptions : []),
        ...(Array.isArray(monthSpraySettings?.cryo_prescriptions) ? monthSpraySettings.cryo_prescriptions : []),
      ]));
      const mergedMonthCryoPrices = {
        ...(monthSettings.cryo_prices || {}),
        ...(monthSpraySettings?.cryo_prices || {}),
      };
      const monthPriceMap = Object.fromEntries(
        Object.entries(mergedMonthPrices).map(([key, value]) => [
          normalizePrescriptionKey(key),
          Number(value) || 0,
        ])
      );
      const monthCryoAdjustedPriceMap = Object.fromEntries(
        Object.entries(buildCryoAdjustedPrescriptionPrices({
          prescriptionPrices: mergedMonthPrices,
          cryoPrescriptions: mergedMonthCryoPrescriptions,
          cryoPrices: mergedMonthCryoPrices,
        })).map(([key, value]) => [
          normalizePrescriptionKey(key),
          Number(value) || 0,
        ])
      );
      const amount = settlementLogs.reduce((sum, log) => {
        const price = monthPriceMap[normalizePrescriptionKey(log?.prescription)] || 0;
        return sum + toStatsPrescriptionCount(log?.prescription_count) * price;
      }, 0);
      const cryoAdjustedAmount = settlementLogs.reduce((sum, log) => {
        const price = monthCryoAdjustedPriceMap[normalizePrescriptionKey(log?.prescription)] || 0;
        return sum + toStatsPrescriptionCount(log?.prescription_count) * price;
      }, 0);
      const newPatientCount = settlementLogs.filter((log) => String(log?.patient_name || '').includes('*')).length;

      return {
        monthKey,
        label: `${year}년 ${String(month).padStart(2, '0')}월`,
        totalCount,
        amount,
        cryoAdjustedAmount,
        newPatientCount,
      };
    });
  }, [currentYear, currentMonth, includeShinjang7, recentLogsForSummaries, recentRawLogsForSummaries, shockwaveSettings, recentPeriodMonths]);

  const handleSaveSettlementSettings = useCallback(async (nextSettings) => {
    const ok = await saveShockwaveSettings(nextSettings);
    if (ok) {
      shockwaveCurrentCache.clear();
      shockwaveRecentCache.clear();
      await loadShockwaveSettings();
    }
    addToast(ok ? '이번 달 충격파 결산 설정을 저장했습니다.' : '결산 설정 저장에 실패했습니다.', ok ? 'success' : 'error');
  }, [addToast, loadShockwaveSettings, saveShockwaveSettings]);

  useEffect(() => {
    setActiveSection('grid');
  }, [currentYear, currentMonth]);

  // eslint-disable-next-line no-unused-vars
  const handleCellEdit = async (id, field, value) => {
    try {
      const { error } = await supabase.from('shockwave_patient_logs').update({ [field]: value }).eq('id', id);
      if (error) throw error;
      shockwaveCurrentCache.delete(currentScheduleMonthKey);
      shockwaveRecentCache.clear();
      setLogs(prev => prev.map(log => log.id === id ? { ...log, [field]: value } : log));
    } catch {
      addToast('저장 실패', 'error');
    }
  };

  // 스케줄러 데이터 파싱 및 동기화 (One-way Sync)
  // eslint-disable-next-line no-unused-vars
  const handleSyncFromScheduler = async () => {
    setIsLogsLoading(true);
    try {
      shockwaveCurrentCache.delete(currentScheduleMonthKey);
      shockwaveRecentCache.clear();
      const result = await syncTodayShockwaveScheduleToStats({
        year: currentYear,
        month: currentMonth,
        memos,
        therapists: safeTherapists,
        monthlyTherapists,
        settings: shockwaveSettings,
      });

      if (result.skipped && result.reason === 'today_outside_current_month') {
        addToast('오늘 날짜가 포함된 이번 달 스케줄러에서만 동기화할 수 있습니다.', 'info');
        return;
      }

      if (result.extractedCount === 0) {
        addToast('오늘 스케줄러에 해당하는 예약 내역이 없습니다.', 'info');
      }

      if (result.totalUpdates > 0) {
        addToast(`오늘 스케줄과 동기화 성공! (추가:${result.insertedCount}, 갱신:${result.updatedCount}, 제거:${result.deletedCount})`, 'success');
        await fetchLogs();
      } else {
        addToast('오늘 스케줄과 치료 내역 통계가 이미 일치합니다.', 'info');
      }
    } catch (err) {
      console.error(err);
      addToast('데이터 동기화 중 오류가 발생했습니다.', 'error');
    } finally {
      setIsLogsLoading(false);
    }
  };

  // eslint-disable-next-line no-unused-vars
  const handleSyncMonthFromScheduler = async () => {
      if (!window.confirm(`${currentMonth}월 전체 스케줄을 스케줄러 기준으로 덮어씁니다.\n(수동으로 추가한 내역은 모두 삭제됩니다.) 진행하시겠습니까?`)) return;
    setIsLogsLoading(true);
    try {
      shockwaveCurrentCache.delete(currentScheduleMonthKey);
      shockwaveRecentCache.clear();
      const result = await syncCurrentMonthFromScheduleSource({
        upToToday: false,
        overwriteManual: true,
        emitEvent: false,
      });

      if (result) {
        addToast('전체 월 스케줄을 스케줄러 기준으로 다시 동기화했습니다.', 'success');
        await fetchLogs();
      } else {
        addToast('치료사 목록을 불러오지 못해 전체 월 동기화를 건너뛰었습니다.', 'error');
      }
    } catch (err) {
      console.error(err);
      addToast('전체 월 데이터 동기화 중 오류가 발생했습니다.', 'error');
    } finally {
      setIsLogsLoading(false);
    }
  };

  const isInitialDataLoading = isScheduleLoading || isLogsLoading;
  const showGridSkeleton = (!currentLogsReady || (isInitialDataLoading && visibleShockwaveLogs.length === 0)) && activeSection === 'grid';
  const showSettlementSkeleton = isInitialDataLoading && displayTherapists.length === 0 && activeSection === 'settlement';
  const secondarySectionsReady = shouldPrepareStatsSecondarySections({
    dataReady: currentLogsReady,
    isPrimaryLoading,
  });
  const keepSettlementMounted = shouldKeepStatsSectionMounted({
    activeSection,
    targetSection: 'settlement',
    secondarySectionsReady,
  });
  const keepNewPatientsMounted = shouldKeepStatsSectionMounted({
    activeSection,
    targetSection: 'new-patients',
    secondarySectionsReady,
  });

  return (
    <div className="sw-stats-container sw-stats-container--shockwave animate-fade-in">
      {isLoading && <div className="top-loading-bar" />}
      <div className="sw-stats-layout sw-stats-layout--compact">
        <aside className="sw-stats-sidebar sw-stats-sidebar--compact" aria-label="통계 메뉴 및 치료사 필터">
          <button
            className={`sw-stats-side-tab sw-stats-side-tab--grid${activeSection === 'grid' ? ' active' : ''}`}
            aria-pressed={activeSection === 'grid'}
            onClick={() => setActiveSection('grid')}
          >
            충격파 현황
          </button>
          <button
            className={`sw-stats-side-tab sw-stats-side-tab--settlement${activeSection === 'settlement' ? ' active' : ''}`}
            aria-pressed={activeSection === 'settlement'}
            onClick={() => setActiveSection('settlement')}
          >
            충격파 결산
          </button>
          <button
            className={`sw-stats-side-tab sw-stats-side-tab--new-patients${activeSection === 'new-patients' ? ' active' : ''}`}
            aria-pressed={activeSection === 'new-patients'}
            onClick={() => setActiveSection('new-patients')}
          >
            신규 환자
          </button>
          {canManageStatsSettings && (
            <button
              className={`sw-stats-side-tab sw-stats-side-tab--settings${activeSection === 'settings' ? ' active' : ''}`}
              aria-pressed={activeSection === 'settings'}
              onClick={() => setActiveSection('settings')}
            >
              설정
            </button>
          )}

          <div className="sw-stats-sidebar-refresh">
            <button
              type="button"
              className="sw-stats-side-tab"
              style={{ display: 'flex', alignItems: 'center', gap: 6, opacity: isReloading ? 0.6 : 1 }}
              onClick={handleReload}
              disabled={isReloading || isLoading}
              title="스케줄 데이터를 다시 불러와 통계에 반영합니다"
            >
              <RefreshCw size={14} className={isReloading ? 'spin-animation' : ''} />
              {isReloading ? '새로 고침 중...' : '새로 고침'}
            </button>
          </div>

          {therapistNameList.length > 1 && (
            <div className="sw-sidebar-filter" aria-label="치료사 필터">
              <div className="sw-sidebar-filter-title">치료사 필터</div>
              <div className="sw-sidebar-filter-list">
                {displayTherapists.map((therapist, idx) => {
                  const isSelected = selectedTherapistSet.has(therapist.name);
                  const isLastSelected = isSelected && selectedTherapistNames.length <= 1;
                  return (
                    <label
                      key={therapist.key || therapist.name}
                      className={`sw-sidebar-filter-chip tone-${idx % 5} ${isSelected ? 'is-active' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={isLastSelected}
                        onChange={() => toggleTherapistFilter(therapist.name)}
                      />
                      <span>{therapist.displayName || therapist.name}</span>
                    </label>
                  );
                })}
              </div>
              <button
                type="button"
                className="sw-sidebar-filter-reset"
                onClick={() => setSelectedTherapistNames(therapistNameList)}
              >
                전체 선택
              </button>
            </div>
          )}
        </aside>

        <div className="sw-stats-panel">
          {activeSection === 'grid' && (
            <div className="sw-stats-body sw-stats-body--grid fade-transition-wrapper">
              {showGridSkeleton ? (
                <GridSkeleton rows={15} cols={8} />
              ) : (
                <div className="sw-grid-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 10, padding: '8px 14px 4px', flexWrap: 'wrap' }}>
                    <label
                      className="settlement-recent-visibility-toggle"
                      style={{ margin: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                      <input
                        type="checkbox"
                        checked={includeShinjang7}
                        onChange={(event) => setIncludeShinjang7(event.target.checked)}
                      />
                      <span>신장분사 적용 (인센 7%)</span>
                    </label>
                    {includeShinjang7 && (
                      <div className="sw-manual-cryo-mode-group" role="group" aria-label="충격파 크라이오 차감 방식" style={{ display: 'inline-flex', gap: 4 }}>
                        <button
                          type="button"
                          className={`sw-manual-cryo-mode-button${isCryoAdjusted ? ' active' : ''}`}
                          aria-pressed={isCryoAdjusted}
                          onClick={() => setSettlementPricingMode('cryo')}
                        >
                          크라이오 차감
                        </button>
                        <button
                          type="button"
                          className={`sw-manual-cryo-mode-button${!isCryoAdjusted ? ' active' : ''}`}
                          aria-pressed={!isCryoAdjusted}
                          onClick={() => setSettlementPricingMode('standard')}
                        >
                          크라이오 비차감
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="sw-grid-card-table">
                    <ShockwaveStatsErrorBoundary>
                      <ShockwaveDataGrid
                        logs={effectiveShockwaveLogs}
                        therapists={displayBaseTherapists}
                        monthlyTherapists={monthlyTherapists}
                        currentYear={currentYear}
                        currentMonth={currentMonth}
                        fetchLogs={fetchLogs}
                        prescriptions={gridPrescriptions}
                        totalRecordCount={effectiveShockwaveLogs.length}
                        therapistCount={safeTherapists.length}
                        title={includeShinjang7 ? `${currentYear}년 ${String(currentMonth).padStart(2, '0')}월 충격파 현황 (신장분사 7% 포함)` : undefined}
                        selectedTherapistNames={selectedTherapistNames}
                        onSelectedTherapistNamesChange={setSelectedTherapistNames}
                        readOnly
                        showOnlyTherapistPrescriptions
                      />
                    </ShockwaveStatsErrorBoundary>
                  </div>
                </div>
              )}
            </div>
          )}

          {keepSettlementMounted && (
            <div
              className="sw-stats-body sw-stats-body--settlement fade-transition-wrapper"
              hidden={activeSection !== 'settlement'}
            >
              {showSettlementSkeleton ? (
                <SettlementSkeleton />
              ) : (
                <ShockwaveSettlementView
                  logs={effectiveShockwaveLogs}
                  therapists={displayBaseTherapists}
                  monthlyTherapists={monthlyTherapists}
                  currentMonth={currentMonth}
                  prescriptions={effectiveSettlementPrescriptions}
                  prescriptionPrices={effectiveSettlementPrices}
                  cryoPrescriptions={effectiveSettlementSettings.cryo_prescriptions}
                  cryoPrices={effectiveSettlementSettings.cryo_prices}
                  extraCryoPrescriptions={includeShinjang7 ? effectiveShinjangSettings.cryo_prescriptions : []}
                  extraCryoPrices={includeShinjang7 ? effectiveShinjangSettings.cryo_prices : {}}
                  pricingMode={settlementPricingMode}
                  onPricingModeChange={setSettlementPricingMode}
                  headerControls={(
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <label
                        className="settlement-recent-visibility-toggle"
                        style={{ margin: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                      >
                        <input
                          type="checkbox"
                          checked={includeShinjang7}
                          onChange={(event) => setIncludeShinjang7(event.target.checked)}
                        />
                        <span>신장분사 적용 (인센 7%)</span>
                      </label>
                      {includeShinjang7 && (
                        <div className="sw-manual-cryo-mode-group" role="group" aria-label="충격파 크라이오 차감 방식" style={{ display: 'inline-flex', gap: 4 }}>
                          <button
                            type="button"
                            className={`sw-manual-cryo-mode-button${isCryoAdjusted ? ' active' : ''}`}
                            aria-pressed={isCryoAdjusted}
                            onClick={() => setSettlementPricingMode('cryo')}
                          >
                            크라이오 차감
                          </button>
                          <button
                            type="button"
                            className={`sw-manual-cryo-mode-button${!isCryoAdjusted ? ' active' : ''}`}
                            aria-pressed={!isCryoAdjusted}
                            onClick={() => setSettlementPricingMode('standard')}
                          >
                            크라이오 비차감
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  incentivePercentage={incentivePercentage}
                  recentMonthlySummaries={recentMonthlySummaries}
                  recentPeriodInput={recentPeriodInput}
                  recentPeriodLabel={recentPeriodLabel}
                  onRecentPeriodInputChange={setRecentPeriodInput}
                  selectedTherapistNames={selectedTherapistNames}
                  recentSummariesLoading={isRecentLogsLoading}
                  showOnlyTherapistPrescriptions
                />
              )}
            </div>
          )}

          {keepNewPatientsMounted && (
            <div
              className="sw-stats-body sw-stats-body--settlement fade-transition-wrapper"
              hidden={activeSection !== 'new-patients'}
            >
              <ShockwaveNewPatientsView
                visitCountDisplay={visitCountDisplay.latestByRow}
                visitCountStatus={visitCountDisplay}
                logs={effectiveShockwaveLogs}
                therapists={displayBaseTherapists}
                monthlyTherapists={monthlyTherapists}
                currentMonth={currentMonth}
                selectedTherapistNames={selectedTherapistNames}
                headerControls={(
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <label
                      className="settlement-recent-visibility-toggle"
                      style={{ margin: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                      <input
                        type="checkbox"
                        checked={includeShinjang7}
                        onChange={(event) => setIncludeShinjang7(event.target.checked)}
                      />
                      <span>신장분사 적용 (인센 7%)</span>
                    </label>
                    {includeShinjang7 && (
                      <div className="sw-manual-cryo-mode-group" role="group" aria-label="충격파 크라이오 차감 방식" style={{ display: 'inline-flex', gap: 4 }}>
                        <button
                          type="button"
                          className={`sw-manual-cryo-mode-button${isCryoAdjusted ? ' active' : ''}`}
                          aria-pressed={isCryoAdjusted}
                          onClick={() => setSettlementPricingMode('cryo')}
                        >
                          크라이오 차감
                        </button>
                        <button
                          type="button"
                          className={`sw-manual-cryo-mode-button${!isCryoAdjusted ? ' active' : ''}`}
                          aria-pressed={!isCryoAdjusted}
                          onClick={() => setSettlementPricingMode('standard')}
                        >
                          크라이오 비차감
                        </button>
                      </div>
                    )}
                  </div>
                )}
              />
            </div>
          )}

          {canManageStatsSettings && activeSection === 'settings' && (
            <SettlementSettingsPanel
              type="shockwave"
              year={currentYear}
              month={currentMonth}
              settings={shockwaveSettings}
              effectiveSettings={effectiveSettlementSettings}
              onSave={handleSaveSettlementSettings}
            />
          )}
        </div>
      </div>
    </div>
  );
}
