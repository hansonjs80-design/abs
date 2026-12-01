import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useSchedule } from '../contexts/ScheduleContext';
import { useToast } from '../components/common/Toast';
import { GridSkeleton, SettlementSkeleton } from '../components/common/LoadingSkeleton';
import ShockwaveDataGrid from '../components/shockwave/ShockwaveDataGrid';
import ShockwaveNewPatientsView from '../components/shockwave/ShockwaveNewPatientsView';
import ShinjangSprayStatsView from '../components/shockwave/ShinjangSprayStatsView';
import ShinjangSpraySettingsPanel from '../components/shockwave/ShinjangSpraySettingsPanel';
import { supabase } from '../lib/supabaseClient';
import { isAdminUser } from '../lib/authPermissions';
import { getTodayKST } from '../lib/calendarUtils';
import { normalizeManualTherapyLogRows } from '../lib/manualTherapyLogUtils';
import { syncMonthManualTherapyScheduleToStats } from '../lib/manualTherapyUtils';
import { syncMonthShockwaveScheduleToStats } from '../lib/shockwaveSyncUtils';
import {
  getEffectiveSettlementSettings,
  getEffectiveShinjangSpraySettings,
  setMonthlyShinjangSpraySettings,
} from '../lib/settlementSettings';
import {
  applyMonthlyShinjangSprayTherapists,
  buildShinjangSprayDefaultTherapists,
  buildShinjangSprayDisplayTherapists,
  buildShinjangSprayPrescriptions,
  buildShinjangSprayRecentMonthlySummaries,
  mergeShinjangSprayLogs,
} from '../lib/shinjangSprayStatsUtils';
import { formatRecentPeriodLabel, parseRecentPeriodMonths } from '../lib/recentPeriodUtils';
import { fetchAllPaginatedRows } from '../lib/scheduleStatsSyncUtils';
import {
  buildScheduleMemoSignature,
  getRecentScheduleMonthTargets,
  loadScheduleMemosForStatsMonth,
  loadStatsMonthlyTherapists,
  prefetchStatsMonthlyTherapists,
} from '../lib/statsScheduleSourceUtils';
import {
  createStatsMemoryCache,
  DEFAULT_STATS_CACHE_TTL_MS,
} from '../lib/statsMemoryCache';
import { loadStatsMonthsWithConcurrency } from '../lib/statsSectionLoadingUtils';
import {
  renameSchedulePrescriptionsForMonth,
  restoreSchedulePrescriptionRenames,
} from '../lib/schedulePrescriptionRenameUtils';
import '../styles/shockwave_stats.css';
import '../styles/shinjang_spray_stats.css';

const LOG_FIELDS = 'id,date,patient_name,chart_number,visit_count,body_part,therapist_name,prescription,prescription_count,source,scheduler_cell_key,created_at';
const shinjangCurrentCache = createStatsMemoryCache({
  ttlMs: DEFAULT_STATS_CACHE_TTL_MS,
  invalidateEvents: ['clinic-stats-updated'],
});
const shinjangRecentCache = createStatsMemoryCache({
  ttlMs: DEFAULT_STATS_CACHE_TTL_MS,
  invalidateEvents: ['clinic-stats-updated'],
});

async function buildMonthQuery(tableName, currentYear, currentMonth) {
  const startDate = `${currentYear}-${String(currentMonth).padStart(2, '0')}-01`;
  const nextYear = currentMonth === 12 ? currentYear + 1 : currentYear;
  const nextMonth = currentMonth === 12 ? 1 : currentMonth + 1;
  const endDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
  const today = getTodayKST();
  const isCurrentMonth = today.getFullYear() === currentYear
    && today.getMonth() + 1 === currentMonth;
  const todayDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  try {
    const data = await fetchAllPaginatedRows(() => {
      let query = supabase
        .from(tableName)
        .select(LOG_FIELDS)
        .gte('date', startDate);
      query = isCurrentMonth ? query.lte('date', todayDate) : query.lt('date', endDate);
      return query
        .order('date', { ascending: true })
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
    });
    return { data, error: null };
  } catch (error) {
    return { data: null, error };
  }
}

async function buildDateRangeQuery(tableName, startDate, endDate) {
  try {
    const data = await fetchAllPaginatedRows(() => supabase
      .from(tableName)
      .select(LOG_FIELDS)
      .gte('date', startDate)
      .lt('date', endDate)
      .order('date', { ascending: true })
      .order('created_at', { ascending: true })
      .order('id', { ascending: true }));
    return { data, error: null };
  } catch (error) {
    return { data: null, error };
  }
}

export default function ShinjangSprayStatsPage() {
  const {
    currentYear,
    currentMonth,
    therapists,
    manualTherapists,
    shockwaveMemos,
    shockwaveSettings,
    loadTherapists,
    loadManualTherapists,
    loadMonthlyTherapists,
    loadShockwaveMemos,
    loadShockwaveSettings,
    saveShockwaveSettings,
  } = useSchedule();
  const { user } = useAuth();
  const { addToast } = useToast();
  const canManageSettings = isAdminUser(user);
  const currentMonthKey = `${currentYear}-${String(currentMonth).padStart(2, '0')}`;
  const initialCachedCurrent = shinjangCurrentCache.get(currentMonthKey);
  const [activeSection, setActiveSection] = useState('grid');
  const [shockwaveLogs, setShockwaveLogs] = useState(() => (
    Array.isArray(initialCachedCurrent?.shockwaveLogs) ? initialCachedCurrent.shockwaveLogs : []
  ));
  const [manualLogs, setManualLogs] = useState(() => (
    Array.isArray(initialCachedCurrent?.manualLogs) ? initialCachedCurrent.manualLogs : []
  ));
  const [localShockwaveTherapists, setLocalShockwaveTherapists] = useState(() => (
    Array.isArray(initialCachedCurrent?.localShockwaveTherapists) ? initialCachedCurrent.localShockwaveTherapists : []
  ));
  const [localManualTherapists, setLocalManualTherapists] = useState(() => (
    Array.isArray(initialCachedCurrent?.localManualTherapists) ? initialCachedCurrent.localManualTherapists : []
  ));
  const [monthlyShinjangSprayTherapists, setMonthlyShinjangSprayTherapists] = useState(() => (
    Array.isArray(initialCachedCurrent?.monthlyShinjangSprayTherapists) ? initialCachedCurrent.monthlyShinjangSprayTherapists : []
  ));
  const [loadedTherapistsMonthKey, setLoadedTherapistsMonthKey] = useState(() => (
    initialCachedCurrent ? currentMonthKey : null
  ));
  const [loadedLogsMonthKey, setLoadedLogsMonthKey] = useState(() => (
    initialCachedCurrent ? currentMonthKey : null
  ));
  const [isLoading, setIsLoading] = useState(false);
  const [recentShockwaveLogs, setRecentShockwaveLogs] = useState([]);
  const [recentManualLogs, setRecentManualLogs] = useState([]);
  const [recentMonthlyTherapistsByMonth, setRecentMonthlyTherapistsByMonth] = useState({});
  const [recentPeriodInput, setRecentPeriodInput] = useState('최근 6개월');
  const [isRecentLogsLoading, setIsRecentLogsLoading] = useState(false);
  const [recentRefreshVersion, setRecentRefreshVersion] = useState(0);
  const requestIdRef = useRef(0);
  const recentRequestIdRef = useRef(0);
  const recentAutoSyncKeyRef = useRef(null);
  const recentAutoSyncRunRef = useRef({ key: '', promise: null });
  const settingsRef = useRef(shockwaveSettings);
  const memosRef = useRef(shockwaveMemos);
  const recentPeriodMonths = useMemo(
    () => parseRecentPeriodMonths(recentPeriodInput, 6),
    [recentPeriodInput]
  );
  const recentPeriodLabel = useMemo(
    () => formatRecentPeriodLabel(recentPeriodMonths),
    [recentPeriodMonths]
  );
  const recentMonthTargets = useMemo(() => getRecentScheduleMonthTargets({
    currentYear,
    currentMonth,
    recentPeriodMonths,
  }), [currentMonth, currentYear, recentPeriodMonths]);

  useEffect(() => {
    settingsRef.current = shockwaveSettings;
  }, [shockwaveSettings]);

  useEffect(() => {
    memosRef.current = shockwaveMemos;
  }, [shockwaveMemos]);

  useEffect(() => {
    if (!canManageSettings && activeSection === 'settings') {
      setActiveSection('grid');
    }
  }, [activeSection, canManageSettings]);

  const refreshData = useCallback(async ({ force = false } = {}) => {
    const requestId = ++requestIdRef.current;
    if (force) {
      shinjangCurrentCache.delete(currentMonthKey);
      shinjangRecentCache.clear();
      recentAutoSyncKeyRef.current = null;
    }
    const existingCacheSnapshot = !force ? shinjangCurrentCache.get(currentMonthKey) : null;
    if (!existingCacheSnapshot) {
      setIsLoading(true);
    }
    try {
      const [
        loadedShockwaveTherapists,
        loadedManualTherapists,
        loadedMonthlyShockwave,
        loadedMonthlyManual,
        loadedMonthlyShinjangSpray,
        loadedMemos,
        loadedSettings,
      ] = await Promise.all([
        loadTherapists({ force }),
        loadManualTherapists({ force }),
        loadMonthlyTherapists(currentYear, currentMonth, 'shockwave'),
        loadMonthlyTherapists(currentYear, currentMonth, 'manual_therapy'),
        loadMonthlyTherapists(currentYear, currentMonth, 'shinjang_spray'),
        loadShockwaveMemos(currentYear, currentMonth, { force, silent: true }),
        loadShockwaveSettings({ force }),
      ]);
      if (requestId !== requestIdRef.current) return;

      const safeLoadedShockwaveTherapists = Array.isArray(loadedShockwaveTherapists) ? loadedShockwaveTherapists : [];
      const safeLoadedManualTherapists = Array.isArray(loadedManualTherapists) ? loadedManualTherapists : [];
      const safeLoadedMonthlyShinjangSpray = Array.isArray(loadedMonthlyShinjangSpray) ? loadedMonthlyShinjangSpray : [];

      // Publish the monthly roster before the slower schedule/statistics sync.
      setLocalShockwaveTherapists(safeLoadedShockwaveTherapists);
      setLocalManualTherapists(safeLoadedManualTherapists);
      setMonthlyShinjangSprayTherapists(safeLoadedMonthlyShinjangSpray);
      setLoadedTherapistsMonthKey(currentMonthKey);

      const settingsForMonth = loadedSettings || settingsRef.current || {};
      settingsRef.current = settingsForMonth;
      const manualSettings = getEffectiveSettlementSettings(
        settingsForMonth,
        currentYear,
        currentMonth,
        'manual_therapy'
      );
      const currentSpraySettings = getEffectiveShinjangSpraySettings(
        settingsForMonth,
        currentYear,
        currentMonth
      );
      const memosForMonth = loadedMemos && typeof loadedMemos === 'object'
        ? loadedMemos
        : memosRef.current;
      const hasAuthoritativeSchedule = Boolean(loadedMemos && typeof loadedMemos === 'object');

      const syncSignature = JSON.stringify({
        month: currentMonthKey,
        memos: hasAuthoritativeSchedule ? buildScheduleMemoSignature(memosForMonth) : 'no-memos',
        shockwaveTherapists: safeLoadedShockwaveTherapists.map((t, i) => `${t?.slot_index ?? i}:${t?.name || ''}`),
        manualTherapists: safeLoadedManualTherapists.map((t, i) => `${t?.slot_index ?? i}:${t?.name || ''}`),
        monthlyShockwave: Array.isArray(loadedMonthlyShockwave)
          ? loadedMonthlyShockwave.map((t) => `${t?.slot_index ?? ''}:${t?.therapist_name || ''}:${t?.start_day ?? ''}:${t?.end_day ?? ''}`)
          : [],
        monthlyManual: Array.isArray(loadedMonthlyManual)
          ? loadedMonthlyManual.map((t) => `${t?.slot_index ?? ''}:${t?.therapist_name || ''}:${t?.start_day ?? ''}:${t?.end_day ?? ''}`)
          : [],
        scheduleLayout: {
          start_time: settingsForMonth?.start_time,
          end_time: settingsForMonth?.end_time,
          interval_minutes: settingsForMonth?.interval_minutes,
          day_overrides: settingsForMonth?.day_overrides,
          date_overrides: settingsForMonth?.date_overrides,
        },
        manualPrescriptions: manualSettings?.prescriptions,
        manualDoseTags: manualSettings?.dose_tags,
        manualDurations: manualSettings?.duration_minutes,
        shinjangPrescriptions: currentSpraySettings?.prescriptions,
        shinjangDoseTags: currentSpraySettings?.dose_tags,
        scheduleGroups: settingsForMonth?.prescription_schedule_groups,
      });

      const cachedCurrent = !force ? shinjangCurrentCache.get(currentMonthKey) : null;
      let nextShockwaveLogs = [];
      let normalizedManualLogs = [];

      if (cachedCurrent && cachedCurrent.syncSignature === syncSignature) {
        nextShockwaveLogs = cachedCurrent.shockwaveLogs;
        normalizedManualLogs = cachedCurrent.manualLogs;
      } else {
        if (!existingCacheSnapshot) {
          setIsLoading(true);
        }
        if (hasAuthoritativeSchedule) {
          const syncTasks = [];
          if (safeLoadedShockwaveTherapists.length > 0) {
            syncTasks.push(syncMonthShockwaveScheduleToStats({
              year: currentYear,
              month: currentMonth,
              memos: memosForMonth,
              therapists: safeLoadedShockwaveTherapists,
              monthlyTherapists: loadedMonthlyShockwave,
              settings: settingsForMonth,
              upToToday: true,
              scheduleAuthoritative: true,
              emitEvent: false,
              replaceExistingMonthLogs: true,
            }));
          }
          if (safeLoadedManualTherapists.length > 0) {
            syncTasks.push(syncMonthManualTherapyScheduleToStats({
              year: currentYear,
              month: currentMonth,
              memos: memosForMonth,
              therapists: safeLoadedManualTherapists,
              monthlyTherapists: loadedMonthlyManual,
              settings: settingsForMonth,
              upToToday: true,
              scheduleAuthoritative: true,
              emitEvent: false,
              replaceExistingMonthLogs: true,
            }));
          }
          const syncResults = await Promise.allSettled(syncTasks);
          syncResults.forEach((result) => {
            if (result.status === 'rejected') {
              console.error('Shinjang spray source statistics sync failed:', result.reason);
            }
          });
        }

        const [shockwaveResult, manualResult] = await Promise.all([
          buildMonthQuery('shockwave_patient_logs', currentYear, currentMonth),
          buildMonthQuery('manual_therapy_patient_logs', currentYear, currentMonth),
        ]);
        if (requestId !== requestIdRef.current) return;
        if (shockwaveResult.error) throw shockwaveResult.error;
        if (manualResult.error) throw manualResult.error;

        nextShockwaveLogs = shockwaveResult.data || [];
        normalizedManualLogs = normalizeManualTherapyLogRows(
          manualResult.data || [],
          manualSettings.prescriptions,
          {
            memos: memosForMonth,
            year: currentYear,
            month: currentMonth,
            settings: settingsForMonth,
            scheduleAuthoritative: hasAuthoritativeSchedule,
            allowShinjangSpray: true,
          }
        );

        shinjangCurrentCache.set(currentMonthKey, {
          syncSignature,
          shockwaveLogs: nextShockwaveLogs,
          manualLogs: normalizedManualLogs,
          localShockwaveTherapists: safeLoadedShockwaveTherapists,
          localManualTherapists: safeLoadedManualTherapists,
          monthlyShinjangSprayTherapists: safeLoadedMonthlyShinjangSpray,
        });
      }

      setShockwaveLogs(nextShockwaveLogs);
      setManualLogs(normalizedManualLogs);
      setLoadedLogsMonthKey(currentMonthKey);
      setRecentRefreshVersion((value) => value + 1);
    } catch (error) {
      if (requestId === requestIdRef.current) {
        console.error('Shinjang spray statistics load failed:', error);
        addToast('신장분사 통계를 불러오는데 실패했습니다.', 'error');
      }
    } finally {
      if (requestId === requestIdRef.current) setIsLoading(false);
    }
  }, [
    addToast,
    currentMonth,
    currentMonthKey,
    currentYear,
    loadManualTherapists,
    loadMonthlyTherapists,
    loadShockwaveMemos,
    loadShockwaveSettings,
    loadTherapists,
  ]);

  useEffect(() => {
    refreshData();
    return () => { requestIdRef.current += 1; };
  }, [refreshData]);

  useEffect(() => {
    const handleStatsUpdated = () => {
      shinjangCurrentCache.clear();
      shinjangRecentCache.clear();
      recentAutoSyncKeyRef.current = null;
      refreshData();
    };
    window.addEventListener('clinic-stats-updated', handleStatsUpdated);
    return () => window.removeEventListener('clinic-stats-updated', handleStatsUpdated);
  }, [refreshData]);

  const lastVisibilityRefreshAtRef = useRef(0);
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastVisibilityRefreshAtRef.current < 30000) return;
        lastVisibilityRefreshAtRef.current = now;
        refreshData({ force: false });
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [refreshData]);

  const refreshRecentData = useCallback(async () => {
    const requestId = ++recentRequestIdRef.current;
    const recentCacheKey = `${currentMonthKey}:${recentPeriodMonths}`;
    const shockwaveTherapistRoster = localShockwaveTherapists.length > 0
      ? localShockwaveTherapists
      : therapists;
    const manualTherapistRoster = localManualTherapists.length > 0
      ? localManualTherapists
      : manualTherapists;
    const previousTargets = recentMonthTargets.filter((target) => (
      Number(target.year) !== Number(currentYear)
      || Number(target.month) !== Number(currentMonth)
    ));
    const therapistKey = shockwaveTherapistRoster
      .map((t, idx) => `${t?.slot_index ?? idx}:${t?.name || ''}`)
      .join('|');
    const manualTherapistKey = manualTherapistRoster
      .map((t, idx) => `${t?.slot_index ?? idx}:${t?.name || ''}`)
      .join('|');
    const currentMonthlyShinjangKey = (Array.isArray(monthlyShinjangSprayTherapists) ? monthlyShinjangSprayTherapists : [])
      .map((t) => `${t?.slot_index ?? ''}:${t?.therapist_name || ''}:${t?.start_day ?? ''}:${t?.end_day ?? ''}`)
      .join('|');
    const syncKey = `${currentYear}-${currentMonth}:${recentPeriodMonths}:${therapistKey}:${manualTherapistKey}:${currentMonthlyShinjangKey}`;

    const cachedRecent = shinjangRecentCache.get(recentCacheKey);
    if (cachedRecent) {
      setRecentShockwaveLogs(cachedRecent.shockwaveLogs || []);
      setRecentManualLogs(cachedRecent.manualLogs || []);
      setRecentMonthlyTherapistsByMonth({
        ...(cachedRecent.monthlyTherapistsByMonth || {}),
        [currentMonthKey]: monthlyShinjangSprayTherapists,
      });
      setIsRecentLogsLoading(false);
      if (cachedRecent.syncKey === syncKey) {
        recentAutoSyncKeyRef.current = syncKey;
        return;
      }
    }

    if (!cachedRecent) {
      setIsRecentLogsLoading(true);
    }
    try {
      const settingsForRange = settingsRef.current || shockwaveSettings || {};
      const rosterQueryCache = new Map();
      let nextShockwaveLogs = [];
      let nextManualLogs = [];
      let monthlyTherapistEntries = [];

      if (previousTargets.length > 0) {
        const firstTarget = previousTargets[0];
        const startDate = `${firstTarget.year}-${String(firstTarget.month).padStart(2, '0')}-01`;
        const endDate = `${currentYear}-${String(currentMonth).padStart(2, '0')}-01`;
        const minYear = Math.min(...previousTargets.map((target) => Number(target.year)));

        const [shockwaveResult, manualResult] = await Promise.all([
          buildDateRangeQuery('shockwave_patient_logs', startDate, endDate),
          buildDateRangeQuery('manual_therapy_patient_logs', startDate, endDate),
          prefetchStatsMonthlyTherapists({ minYear, rosterQueryCache }),
        ]);

        if (requestId !== recentRequestIdRef.current) return;
        if (shockwaveResult.error) throw shockwaveResult.error;
        if (manualResult.error) throw manualResult.error;
        nextShockwaveLogs = shockwaveResult.data || [];
        nextManualLogs = manualResult.data || [];
        monthlyTherapistEntries = await Promise.all(previousTargets.map(async (target) => {
          const list = await loadStatsMonthlyTherapists({
            year: target.year,
            month: target.month,
            type: 'shinjang_spray',
            baseTherapists: shockwaveTherapistRoster,
            rosterQueryCache,
          });
          return [
            `${target.year}-${String(target.month).padStart(2, '0')}`,
            list,
          ];
        }));
      }

      if (requestId !== recentRequestIdRef.current) return;
      const monthlyTherapistsMap = Object.fromEntries(monthlyTherapistEntries);
      setRecentShockwaveLogs(nextShockwaveLogs);
      setRecentManualLogs(nextManualLogs);
      setRecentMonthlyTherapistsByMonth({
        ...monthlyTherapistsMap,
        [currentMonthKey]: monthlyShinjangSprayTherapists,
      });

      // 즉시 결산/신환 현황 스켈레톤 해제 및 즉각 렌더링
      setIsRecentLogsLoading(false);

      if (previousTargets.length === 0) {
        shinjangRecentCache.set(recentCacheKey, {
          shockwaveLogs: [],
          manualLogs: [],
          monthlyTherapistsByMonth: {},
          syncKey,
        });
        return;
      }

      if (recentAutoSyncKeyRef.current === syncKey) return;

      let syncPromise = recentAutoSyncRunRef.current.key === syncKey
        ? recentAutoSyncRunRef.current.promise
        : null;

      if (!syncPromise) {
        const runSync = async () => {
          const targetSources = await loadStatsMonthsWithConcurrency(previousTargets, async (target) => {
            const [targetMemos, targetShockwaveTherapists, targetManualTherapists, targetShinjangTherapists] = await Promise.all([
              loadScheduleMemosForStatsMonth({
                year: target.year,
                month: target.month,
                settings: settingsForRange,
              }),
              loadStatsMonthlyTherapists({
                year: target.year,
                month: target.month,
                type: 'shockwave',
                baseTherapists: shockwaveTherapistRoster,
                rosterQueryCache,
              }),
              loadStatsMonthlyTherapists({
                year: target.year,
                month: target.month,
                type: 'manual_therapy',
                baseTherapists: manualTherapistRoster,
                rosterQueryCache,
              }),
              loadStatsMonthlyTherapists({
                year: target.year,
                month: target.month,
                type: 'shinjang_spray',
                baseTherapists: shockwaveTherapistRoster,
                rosterQueryCache,
              }),
            ]);
            const syncResults = await Promise.allSettled([
              ...(shockwaveTherapistRoster.length > 0 ? [syncMonthShockwaveScheduleToStats({
                year: target.year,
                month: target.month,
                memos: targetMemos,
                therapists: shockwaveTherapistRoster,
                monthlyTherapists: targetShockwaveTherapists,
                settings: settingsForRange,
                upToToday: true,
                scheduleAuthoritative: true,
                emitEvent: false,
                replaceExistingMonthLogs: true,
              })] : []),
              ...(manualTherapistRoster.length > 0 ? [syncMonthManualTherapyScheduleToStats({
                year: target.year,
                month: target.month,
                memos: targetMemos,
                therapists: manualTherapistRoster,
                monthlyTherapists: targetManualTherapists,
                settings: settingsForRange,
                upToToday: true,
                scheduleAuthoritative: true,
                emitEvent: false,
                replaceExistingMonthLogs: true,
              })] : []),
            ]);
            syncResults.forEach((result) => {
              if (result.status === 'rejected') {
                console.error('Recent shinjang spray source statistics sync failed:', result.reason);
              }
            });
            return {
              monthKey: `${target.year}-${String(target.month).padStart(2, '0')}`,
              therapists: targetShinjangTherapists,
            };
          }, 2);
          return targetSources;
        };

        syncPromise = runSync();
        recentAutoSyncRunRef.current = { key: syncKey, promise: syncPromise };
      }

      syncPromise
        .then(async (targetSources) => {
          if (requestId !== recentRequestIdRef.current) return;
          const firstTarget = previousTargets[0];
          const startDate = `${firstTarget.year}-${String(firstTarget.month).padStart(2, '0')}-01`;
          const endDate = `${currentYear}-${String(currentMonth).padStart(2, '0')}-01`;
          const [shockwaveResult, manualResult] = await Promise.all([
            buildDateRangeQuery('shockwave_patient_logs', startDate, endDate),
            buildDateRangeQuery('manual_therapy_patient_logs', startDate, endDate),
          ]);
          if (requestId !== recentRequestIdRef.current) return;
          const finalShockwaveLogs = shockwaveResult.data || nextShockwaveLogs;
          const finalManualLogs = manualResult.data || nextManualLogs;
          const nextMonthlyTherapistsMap = Array.isArray(targetSources)
            ? Object.fromEntries(targetSources.map((item) => [item.monthKey, item.therapists]))
            : monthlyTherapistsMap;

          if (shockwaveResult.data) setRecentShockwaveLogs(shockwaveResult.data);
          if (manualResult.data) setRecentManualLogs(manualResult.data);
          if (Array.isArray(targetSources)) {
            setRecentMonthlyTherapistsByMonth((prev) => ({
              ...prev,
              ...nextMonthlyTherapistsMap,
            }));
          }
          shinjangRecentCache.set(recentCacheKey, {
            shockwaveLogs: finalShockwaveLogs,
            manualLogs: finalManualLogs,
            monthlyTherapistsByMonth: nextMonthlyTherapistsMap,
            syncKey,
          });
          recentAutoSyncKeyRef.current = syncKey;
        })
        .catch((error) => {
          console.error('Recent shinjang spray sync failed:', error);
          recentAutoSyncKeyRef.current = null;
        })
        .finally(() => {
          if (recentAutoSyncRunRef.current.promise === syncPromise) {
            recentAutoSyncRunRef.current = { key: '', promise: null };
          }
        });
    } catch (error) {
      if (requestId === recentRequestIdRef.current) {
        console.error('Recent shinjang spray statistics load failed:', error);
        addToast('최근 신장분사 결산을 불러오는데 실패했습니다.', 'error');
      }
    } finally {
      if (requestId === recentRequestIdRef.current) setIsRecentLogsLoading(false);
    }
  }, [
    addToast,
    currentMonth,
    currentMonthKey,
    currentYear,
    localManualTherapists,
    localShockwaveTherapists,
    manualTherapists,
    monthlyShinjangSprayTherapists,
    recentMonthTargets,
    recentPeriodMonths,
    shockwaveSettings,
    therapists,
  ]);

  useEffect(() => {
    if (activeSection !== 'settlement') return;
    refreshRecentData();
  }, [activeSection, recentRefreshVersion, refreshRecentData]);

  const spraySettings = useMemo(() => getEffectiveShinjangSpraySettings(
    shockwaveSettings,
    currentYear,
    currentMonth
  ), [currentMonth, currentYear, shockwaveSettings]);
  const sourceCombinedRows = useMemo(() => mergeShinjangSprayLogs({
    shockwaveRows: shockwaveLogs,
    manualTherapyRows: manualLogs,
    shockwavePrescriptionPrices: spraySettings.prescription_prices,
    manualTherapyPrescriptionPrices: spraySettings.prescription_prices,
    shockwaveCryoPrescriptions: spraySettings.cryo_prescriptions,
    shockwaveCryoPrices: spraySettings.cryo_prices,
    manualTherapyCryoPrescriptions: spraySettings.cryo_prescriptions,
    manualTherapyCryoPrices: spraySettings.cryo_prices,
  }), [
    manualLogs,
    shockwaveLogs,
    spraySettings.cryo_prescriptions,
    spraySettings.cryo_prices,
    spraySettings.prescription_prices,
  ]);
  const combinedRows = useMemo(() => {
    if (loadedTherapistsMonthKey !== currentMonthKey || loadedLogsMonthKey !== currentMonthKey) return [];
    return applyMonthlyShinjangSprayTherapists(sourceCombinedRows, monthlyShinjangSprayTherapists);
  }, [currentMonthKey, loadedLogsMonthKey, loadedTherapistsMonthKey, monthlyShinjangSprayTherapists, sourceCombinedRows]);
  const prescriptions = useMemo(() => buildShinjangSprayPrescriptions({
    configuredPrescriptions: spraySettings.prescriptions,
    rows: combinedRows,
  }), [combinedRows, spraySettings.prescriptions]);
  const prescriptionPrices = spraySettings.prescription_prices;
  const recentSettingsByMonth = useMemo(() => Object.fromEntries(
    recentMonthTargets.map((target) => {
      const monthKey = `${target.year}-${String(target.month).padStart(2, '0')}`;
      return [
        monthKey,
        getEffectiveShinjangSpraySettings(shockwaveSettings, target.year, target.month),
      ];
    })
  ), [recentMonthTargets, shockwaveSettings]);
  const recentMonthlySummaries = useMemo(() => buildShinjangSprayRecentMonthlySummaries({
    monthTargets: recentMonthTargets,
    currentMonthKey,
    currentMonthRows: combinedRows,
    shockwaveRows: recentShockwaveLogs,
    manualTherapyRows: recentManualLogs,
    monthlySettingsByMonth: recentSettingsByMonth,
    monthlyTherapistsByMonth: recentMonthlyTherapistsByMonth,
    hiddenIncentivePercentages: canManageSettings ? [] : [15],
  }), [
    canManageSettings,
    combinedRows,
    currentMonthKey,
    recentManualLogs,
    recentMonthTargets,
    recentMonthlyTherapistsByMonth,
    recentSettingsByMonth,
    recentShockwaveLogs,
  ]);
  const shinjangSprayTherapists = useMemo(() => buildShinjangSprayDefaultTherapists({
    shockwaveTherapists: localShockwaveTherapists,
    manualTherapists: localManualTherapists,
  }), [
    localManualTherapists,
    localShockwaveTherapists,
  ]);
  const displayTherapists = useMemo(() => buildShinjangSprayDisplayTherapists({
    currentMonthKey,
    loadedMonthKey: loadedTherapistsMonthKey,
    rows: combinedRows,
    shinjangSprayTherapists,
    monthlyShinjangSprayTherapists,
  }), [
    combinedRows,
    currentMonthKey,
    loadedTherapistsMonthKey,
    monthlyShinjangSprayTherapists,
    shinjangSprayTherapists,
  ]);
  const therapistNameList = useMemo(
    () => displayTherapists.map((therapist) => therapist.name).filter(Boolean),
    [displayTherapists]
  );
  const therapistNameKey = useMemo(() => therapistNameList.join('\u0001'), [therapistNameList]);
  const [selectedTherapistNames, setSelectedTherapistNames] = useState([]);
  useEffect(() => {
    setSelectedTherapistNames(therapistNameList);
  }, [therapistNameKey, therapistNameList]);
  const selectedTherapistSet = useMemo(
    () => new Set(selectedTherapistNames),
    [selectedTherapistNames]
  );
  const selectedDisplayTherapists = useMemo(() => (
    displayTherapists.filter((therapist) => selectedTherapistSet.has(therapist.name))
  ), [displayTherapists, selectedTherapistSet]);
  const toggleTherapistFilter = useCallback((name) => {
    setSelectedTherapistNames((current) => {
      if (current.includes(name)) {
        if (current.length <= 1) return current;
        return current.filter((item) => item !== name);
      }
      return [...current, name];
    });
  }, []);

  const handleSaveSettings = useCallback(async ({
    prescriptions: nextPrescriptions,
    prescriptionPrices: nextPrescriptionPrices,
    cryoPrescriptions: nextCryoPrescriptions,
    cryoPrices: nextCryoPrices,
    prescriptionColors: nextPrescriptionColors,
    patientDelimiterPrescriptions: nextPatientDelimiterPrescriptions,
    patientDelimiterColors: nextPatientDelimiterColors,
    patientDelimiterThicknesses: nextPatientDelimiterThicknesses,
    prescriptionIncentivePercentages,
    shortcuts,
    doseTags,
    durationMinutes,
    visitLineBreakPrescriptions,
    hiddenPrescriptions,
    prescriptionRenames,
  }) => {
    const settingsToUpdate = settingsRef.current || shockwaveSettings || {};
    const nextSettings = {
      ...settingsToUpdate,
      monthly_settlement_settings: setMonthlyShinjangSpraySettings(
        settingsToUpdate,
        currentYear,
        currentMonth,
        {
          prescriptions: nextPrescriptions,
          prescription_prices: nextPrescriptionPrices,
          cryo_prescriptions: nextCryoPrescriptions,
          cryo_prices: nextCryoPrices,
          prescription_colors: nextPrescriptionColors,
          patient_delimiter_prescriptions: nextPatientDelimiterPrescriptions,
          patient_delimiter_colors: nextPatientDelimiterColors,
          patient_delimiter_thicknesses: nextPatientDelimiterThicknesses,
          prescription_incentive_percentages: prescriptionIncentivePercentages,
          shortcuts,
          dose_tags: doseTags,
          duration_minutes: durationMinutes,
          visit_line_break_prescriptions: visitLineBreakPrescriptions,
          hidden_prescriptions: hiddenPrescriptions,
        }
      ),
    };

    let renameResult = { updatedCount: 0, changes: [] };
    try {
      renameResult = await renameSchedulePrescriptionsForMonth({
        supabaseClient: supabase,
        year: currentYear,
        month: currentMonth,
        renames: prescriptionRenames,
      });
    } catch (error) {
      console.error('Shinjang spray schedule prescription rename failed:', error);
      addToast('기존 스케줄의 신장분사 처방명 변경에 실패했습니다.', 'error');
      return false;
    }

    const ok = await saveShockwaveSettings(nextSettings);
    if (ok) {
      settingsRef.current = nextSettings;
      await refreshData({ force: true });
    } else if (renameResult.changes.length > 0) {
      try {
        await restoreSchedulePrescriptionRenames({
          supabaseClient: supabase,
          changes: renameResult.changes,
        });
      } catch (error) {
        console.error('Shinjang spray schedule prescription rename rollback failed:', error);
        addToast('설정 저장과 기존 처방명 복구에 실패했습니다. 스케줄을 확인해주세요.', 'error');
        return false;
      }
    }
    addToast(
      ok
        ? `이번 달 신장분사 상세 설정을 저장했습니다.${renameResult.updatedCount > 0 ? ` 기존 스케줄 ${renameResult.updatedCount}건의 처방명도 변경했습니다.` : ''}`
        : '신장분사 설정 저장에 실패했습니다.',
      ok ? 'success' : 'error'
    );
    return ok;
  }, [
    addToast,
    currentMonth,
    currentYear,
    refreshData,
    saveShockwaveSettings,
    shockwaveSettings,
  ]);

  return (
    <div className="animate-fade-in" style={{ height: '100%', overflow: 'auto' }}>
      <div className="sw-stats-container sw-stats-container--shinjang animate-fade-in">
        {isLoading && <div className="top-loading-bar" />}
        <div className="sw-stats-layout sw-stats-layout--compact">
          <aside className="sw-stats-sidebar sw-stats-sidebar--compact" aria-label="통계 메뉴 및 치료사 필터">
            <button
              type="button"
              className={`sw-stats-side-tab sw-stats-side-tab--grid${activeSection === 'grid' ? ' active' : ''}`}
              aria-pressed={activeSection === 'grid'}
              onClick={() => setActiveSection('grid')}
            >
              신장분사 현황
            </button>
            <button
              type="button"
              className={`sw-stats-side-tab sw-stats-side-tab--settlement${activeSection === 'settlement' ? ' active' : ''}`}
              aria-pressed={activeSection === 'settlement'}
              onClick={() => setActiveSection('settlement')}
            >
              신장분사 결산
            </button>
            <button
              type="button"
              className={`sw-stats-side-tab sw-stats-side-tab--new-patients${activeSection === 'new-patients' ? ' active' : ''}`}
              aria-pressed={activeSection === 'new-patients'}
              onClick={() => setActiveSection('new-patients')}
            >
              신규 환자
            </button>
            {canManageSettings && (
              <button
                type="button"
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
                style={{ display: 'flex', alignItems: 'center', gap: 6, opacity: isLoading ? 0.6 : 1 }}
                onClick={() => refreshData({ force: true })}
                disabled={isLoading}
                title="충격파·도수 통계 기록을 다시 불러옵니다"
              >
                <RefreshCw size={14} className={isLoading ? 'spin-animation' : ''} />
                {isLoading ? '새로 고침 중...' : '새로 고침'}
              </button>
            </div>
            {therapistNameList.length > 0 && (
              <div className="sw-sidebar-filter" aria-label="치료사 필터">
                <div className="sw-sidebar-filter-title">치료사 필터</div>
                <div className="sw-sidebar-filter-list">
                  {displayTherapists.map((therapist, index) => {
                    const isSelected = selectedTherapistSet.has(therapist.name);
                    const isLastSelected = isSelected && selectedTherapistNames.length <= 1;
                    return (
                      <label
                        key={therapist.key || therapist.name}
                        className={`sw-sidebar-filter-chip tone-${index % 5} ${isSelected ? 'is-active' : ''}`}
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

          <main className="sw-stats-panel">
            {activeSection === 'grid' && (
              <div className="sw-stats-body sw-stats-body--grid fade-transition-wrapper">
                {isLoading && combinedRows.length === 0 ? (
                  <GridSkeleton rows={12} cols={8} />
                ) : (
                  <div className="sw-grid-card">
                    <div className="sw-grid-card-table">
                      <ShockwaveDataGrid
                        logs={combinedRows}
                        therapists={displayTherapists}
                        monthlyTherapists={[]}
                        currentYear={currentYear}
                        currentMonth={currentMonth}
                        fetchLogs={refreshData}
                        prescriptions={prescriptions}
                        totalRecordCount={combinedRows.length}
                        therapistCount={displayTherapists.length}
                        title={`${currentYear}년 ${String(currentMonth).padStart(2, '0')}월 신장분사 현황`}
                        secondarySummaryLabel="신환"
                        selectedTherapistNames={selectedTherapistNames}
                        onSelectedTherapistNamesChange={setSelectedTherapistNames}
                        readOnly
                        showOnlyTherapistPrescriptions
                        treatmentLabel="신장분사"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
            {activeSection === 'settlement' && (
              <div className="sw-stats-body sw-stats-body--settlement fade-transition-wrapper">
                {isLoading && combinedRows.length === 0 ? (
                  <SettlementSkeleton />
                ) : (
                  <ShinjangSprayStatsView
                    currentYear={currentYear}
                    currentMonth={currentMonth}
                    rows={combinedRows}
                    therapists={selectedDisplayTherapists}
                    prescriptions={prescriptions}
                    prescriptionPrices={prescriptionPrices}
                    incentivePercentages={spraySettings.prescription_incentive_percentages}
                    hiddenIncentivePercentages={canManageSettings ? [] : [15]}
                    cryoPrescriptions={spraySettings.cryo_prescriptions}
                    cryoPrices={spraySettings.cryo_prices}
                    recentMonthlySummaries={recentMonthlySummaries}
                    recentPeriodInput={recentPeriodInput}
                    recentPeriodLabel={recentPeriodLabel}
                    onRecentPeriodInputChange={setRecentPeriodInput}
                    recentSummariesLoading={isRecentLogsLoading}
                  />
                )}
              </div>
            )}
            {activeSection === 'new-patients' && (
              <div className="sw-stats-body sw-stats-body--settlement fade-transition-wrapper">
                <ShockwaveNewPatientsView
                  logs={combinedRows}
                  therapists={displayTherapists}
                  monthlyTherapists={[]}
                  currentMonth={currentMonth}
                  title={`${currentMonth}월 신장분사 신환`}
                  selectedTherapistNames={selectedTherapistNames}
                />
              </div>
            )}
            {canManageSettings && activeSection === 'settings' && (
              <div className="sw-stats-body sw-stats-body--settlement fade-transition-wrapper">
                <ShinjangSpraySettingsPanel
                  year={currentYear}
                  month={currentMonth}
                  effectiveSettings={spraySettings}
                  onSave={handleSaveSettings}
                />
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
