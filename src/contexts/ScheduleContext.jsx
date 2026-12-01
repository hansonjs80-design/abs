import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabaseClient';
import {
  generateShockwaveCalendar,
} from '../lib/calendarUtils';
import {
  canonicalizeShockwaveScheduleItemDate,
  createShockwaveScheduleDateMapper,
  getVisibleShockwaveScheduleMonths,
  isShockwaveCalendarCellVisible,
  mapShockwaveScheduleItemToVisibleMonth,
} from '../lib/shockwaveScheduleDateMapping';
import {
  rememberDeletedShockwaveScheduleItem,
  removeDeletedShockwaveScheduleItem,
  wasShockwaveScheduleItemDeletedAfter,
} from '../lib/scheduleDraftIdentityUtils';
import {
  getPrescriptionScheduleSettings,
  isInactiveLegacyManualDoseScheduleItem,
  normalizePrescriptionGroupKey,
} from '../lib/prescriptionScheduleSettings';
import {
  applyScheduleDeviceSettings,
  saveScheduleDeviceSettings,
  SCHEDULE_DEVICE_SETTINGS_EVENT,
} from '../lib/scheduleDeviceSettings';
import { syncTodayShockwaveScheduleToStats } from '../lib/shockwaveSyncUtils';
import { syncTodayManualTherapyScheduleToStats } from '../lib/manualTherapyUtils';
import { normalizeStaffDeptNameSpacing } from '../lib/staffMemoFormatUtils';
import { buildShockwaveIntervalRealignmentUpdates } from '../lib/scheduleIntervalRealignmentUtils';
import {
  applyRealtimeShockwaveMemoUpdate,
  applyShockwaveMemoStateUpdate,
  applyShockwaveMemoStateUpdates,
  buildOptimisticShockwaveMemos,
  rollbackShockwaveMemoState,
} from '../lib/scheduleSaveStateUtils';
import {
  isIntentionalClearScheduleItem,
  sanitizeShockwaveScheduleItemForDisplay,
} from '../lib/shockwaveScheduleSanitize';
import {
  getShockwaveScheduleBaseRowCount,
  relocateHiddenMergedScheduleRows,
} from '../lib/scheduleHiddenCellRelocationUtils';
import {
  getPendingDraftId,
  nextScheduleMutationTimestamp,
  readDeletedScheduleDrafts,
  readPendingScheduleDrafts,
  shockwaveScheduleScrollMemory,
} from '../lib/schedulerUtils';
import { saveMonthlyTherapistConfigs } from '../lib/monthlyTherapistPersistence';
import { buildShinjangSprayDefaultTherapists } from '../lib/shinjangSprayStatsUtils';
import { saveTherapistRosterSafely } from '../lib/therapistRosterPersistence';
import {
  canStorePreloadedScheduleView,
  collectUniqueScheduleMonthTargets,
  collectVisibleScheduleMonthRows,
  doesAdjacentScheduleViewCoverMonth,
  doesStaffScheduleViewCoverMonth,
  getScheduleRealtimePayloadKind,
  getStaffScheduleViewKey,
  shiftScheduleMonth,
  updateCachedScheduleRowsFromRealtime,
} from '../lib/scheduleMonthLoadUtils';
import { mergeMonthlySettingsPreservingDeviceProfiles } from '../lib/shockwaveSettingsJsonSync';
import { getSavedStaffDisplayRules, withSavedStaffDisplayRules } from '../lib/staffDisplayRules';

const ScheduleContext = createContext();
const CLIENT_SESSION_ID = typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID()
  : Math.random().toString(36).slice(2) + Date.now().toString(36);
const LOCAL_WRITE_STALE_GUARD_MS = 1500;
const SHOCKWAVE_MEMO_VIEW_CACHE_LIMIT = 8;
const SHOCKWAVE_RAW_MONTH_CACHE_LIMIT = 12;
const SHOCKWAVE_MONTH_LOAD_RETRY_COUNT = 2;
const SHOCKWAVE_MONTH_LOAD_RETRY_DELAY_MS = 500;
const SHOCKWAVE_REALTIME_RELOAD_DEBOUNCE_MS = 120;
const SHOCKWAVE_BACKGROUND_REFRESH_DEBOUNCE_MS = 100;
const SHOCKWAVE_BACKGROUND_REFRESH_MIN_INTERVAL_MS = 30000;
const SHOCKWAVE_SMART_POLL_INTERVAL_MS = 30000; // 30초 간격 폴링 (과도한 네트워크 egress 소모 방지)
const SHOCKWAVE_NAVIGATION_PRELOAD_DEBOUNCE_MS = 80;
const SCHEDULE_QUERY_TIMEOUT_MS = 15000;
const HIDDEN_MERGED_RELOCATION_SOURCE_META_KEY = 'relocated_from_hidden_merge_cell';

function getShockwaveMemoViewCacheKey(year, month) {
  return `${year}-${month}`;
}

function getShockwaveRawMonthCacheKey(year, month) {
  return `${year}-${month}`;
}

function rememberShockwaveMemoViewCache(cacheRef, versionRef, cacheKey, memoMap, cacheVersion) {
  const cache = cacheRef.current;
  if (cache.has(cacheKey)) cache.delete(cacheKey);
  cache.set(cacheKey, memoMap);
  versionRef.current.set(cacheKey, cacheVersion);
  while (cache.size > SHOCKWAVE_MEMO_VIEW_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
    versionRef.current.delete(oldestKey);
  }
}

function readShockwaveMemoViewCache(cacheRef, versionRef, cacheKey, cacheVersion) {
  if (versionRef.current.get(cacheKey) !== cacheVersion) return null;
  return cacheRef.current.get(cacheKey) || null;
}

function rememberShockwaveRawMonthCache(cacheRef, cacheKey, rows) {
  const cache = cacheRef.current;
  if (cache.has(cacheKey)) cache.delete(cacheKey);
  cache.set(cacheKey, rows);
  while (cache.size > SHOCKWAVE_RAW_MONTH_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }
}

function mapShockwaveRowsToVisibleRows(rows, year, month, shouldKeepShockwaveMemo, scheduleSettings = {}) {
  const visibleRows = [];
  const dateMapper = createShockwaveScheduleDateMapper(year, month);
  rows.forEach(item => {
    if (!shouldKeepShockwaveMemo(item)) return;
    const itemDate = dateMapper.getItemDate(item);
    const visibleItem = dateMapper.mapToVisibleMonth(item);
    const prescriptionScheduleSettings = getPrescriptionScheduleSettings(
      scheduleSettings,
      itemDate?.year || year,
      itemDate?.month || month
    );
    if (isInactiveLegacyManualDoseScheduleItem(visibleItem, prescriptionScheduleSettings)) return;
    if (visibleItem) visibleRows.push(visibleItem);
  });
  return visibleRows;
}

function buildShockwaveMemoMapFromVisibleRows(rows, shouldKeepShockwaveMemo) {
  const memoMap = {};
  rows.forEach(item => {
    if (!shouldKeepShockwaveMemo(item)) return;
    const visibleItem = sanitizeShockwaveScheduleItemForDisplay(item);
    if (!visibleItem) return;
    const key = `${visibleItem.week_index}-${visibleItem.day_index}-${visibleItem.row_index}-${visibleItem.col_index}`;
    const existing = memoMap[key];
    const existingTime = existing?.updated_at ? Date.parse(existing.updated_at) : 0;
    const nextTime = visibleItem?.updated_at ? Date.parse(visibleItem.updated_at) : 0;
    if (!existing || nextTime >= existingTime) memoMap[key] = visibleItem;
  });
  return memoMap;
}

function getShockwaveScheduleCellKey(item) {
  return `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
}

function getShockwaveScheduleFullCellKey(item) {
  return `${item.year}-${item.month}-${getShockwaveScheduleCellKey(item)}`;
}

function getHiddenMergedRelocationSourceKey(item) {
  return item?.merge_span?.meta?.[HIDDEN_MERGED_RELOCATION_SOURCE_META_KEY] || '';
}

function hasShockwaveScheduleVisiblePayload(item) {
  if (!item) return false;
  if (String(item.content || '').trim()) return true;
  if (String(item.prescription || '').trim()) return true;
  if (String(item.body_part || '').trim()) return true;
  if (String(item.bg_color || '').trim()) return true;
  const meta = item.merge_span?.meta;
  if (Array.isArray(meta?.memo_list) && meta.memo_list.some((entry) => String(entry || '').trim())) return true;
  if (Array.isArray(meta?.body_part_options) && meta.body_part_options.some((entry) => String(entry || '').trim())) return true;
  return false;
}

function waitForShockwaveMonthRetry() {
  return new Promise((resolve) => setTimeout(resolve, SHOCKWAVE_MONTH_LOAD_RETRY_DELAY_MS));
}

function withScheduleQueryTimeout(queryPromise, label, timeoutMs = SCHEDULE_QUERY_TIMEOUT_MS) {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`${label} query timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  return Promise.race([
    Promise.resolve(queryPromise),
    timeoutPromise,
  ]).finally(() => {
    clearTimeout(timeoutId);
  });
}

async function fetchShockwaveScheduleRowsForMonth(target) {
  const rows = [];
  let page = 0;
  let hasMore = true;
  while (hasMore) {
    const { data, error } = await withScheduleQueryTimeout(
      supabase
        .from('shockwave_schedules')
        .select('*')
        .eq('year', target.year)
        .eq('month', target.month)
        .range(page * 1000, (page + 1) * 1000 - 1),
      `shockwave_schedules ${target.year}-${target.month} page ${page + 1}`
    );

    if (error) throw error;
    if (data) rows.push(...data);
    if (!data || data.length < 1000) hasMore = false;
    page++;
  }
  return rows;
}

export function ScheduleProvider({ children }) {
  const [currentYear, setCurrentYear] = useState(() => new Date().getFullYear());
  const [currentMonth, setCurrentMonth] = useState(() => new Date().getMonth() + 1);
  const [staffMemos, setStaffMemos] = useState({});
  const [staffMemosLoadedKey, setStaffMemosLoadedKey] = useState('');
  const [holidays, setHolidays] = useState(new Set());
  const [holidayNames, setHolidayNames] = useState(new Map());
  const [holidaysLoadedKey, setHolidaysLoadedKey] = useState('');
  const [therapists, setTherapists] = useState([]);
  const [therapistsLoaded, setTherapistsLoaded] = useState(false);
  const [manualTherapists, setManualTherapists] = useState([]);
  const [shockwaveSettingsLoaded, setShockwaveSettingsLoaded] = useState(false);
  const [shockwaveSettings, setShockwaveSettings] = useState({
    id: '00000000-0000-0000-0000-000000000000',
    start_time: '09:00:00',
    end_time: '18:00:00',
    interval_minutes: 20,
    time_label_interval_minutes: 20,
    day_overrides: {},
    date_overrides: {},
    prescriptions: ['F1.5', 'F/Rdc', 'F/R'],
    manual_therapy_prescriptions: ['40분', '60분'],
    prescription_prices: {
      'F1.5': 50000,
      'F/Rdc': 70000,
      'F/R': 80000,
    },
    prescription_colors: {},
    incentive_percentage: 7,
    manual_therapy_incentive_percentage: 0,
    frozen_columns: 6,
    staff_schedule_block_rules: {},
    monthly_settlement_settings: {}
  });
  const [shockwaveMemos, setShockwaveMemos] = useState({});
  const [shockwaveMemosLoadedKey, setShockwaveMemosLoadedKey] = useState('');
  const [monthlyTherapists, setMonthlyTherapists] = useState([]);
  const [monthlyManualTherapists, setMonthlyManualTherapists] = useState([]);
  const [monthlyShinjangSprayTherapists, setMonthlyShinjangSprayTherapists] = useState([]);
  const [monthlyTherapistsByMonth, setMonthlyTherapistsByMonth] = useState({ shockwave: {}, manual_therapy: {}, shinjang_spray: {} });
  const [monthlyTherapistVisibleLoadKeys, setMonthlyTherapistVisibleLoadKeys] = useState({ shockwave: '', manual_therapy: '', shinjang_spray: '' });
  const [monthlyTherapistLoadKeys, setMonthlyTherapistLoadKeys] = useState({ shockwave: '', manual_therapy: '', shinjang_spray: '' });
  const [notices, setNotices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [initialLoadDone, setInitialLoadDone] = useState(false);
  const [calendarSlotSettings, setCalendarSlotSettings] = useState(null);
  const loadingCountRef = useRef(0);
  const shockwaveWriteChainRef = useRef(new Map());
  const shockwaveWriteQueueRef = useRef(new Map());
  const lastWriteTimeRef = useRef(new Map());
  const localShockwaveWriteTimeRef = useRef(new Map());
  const loadCacheRef = useRef({ staffMemos: null, shockwaveMemos: null, holidays: null });
  const shockwaveMemoViewCacheRef = useRef(new Map());
  const shockwaveMemoViewVersionRef = useRef(new Map());
  const shockwaveMemoViewLoadPromisesRef = useRef(new Map());
  const shockwaveRawMonthRowsCacheRef = useRef(new Map());
  const shockwaveRawMonthRowsLoadPromisesRef = useRef(new Map());
  const shockwaveScheduleCacheVersionRef = useRef(0);
  const preloadShockwaveNavigationMonthsRef = useRef(null);
  const shockwaveNavigationPreloadTimerRef = useRef(null);
  const hiddenMergedScheduleRelocationWriteRef = useRef(new Set());
  const realtimeRefreshTimerRef = useRef(null);
  const shockwaveRealtimeReloadTimerRef = useRef(null);
  const lastBackgroundRefreshAtRef = useRef(0);
  const scheduleChannelRef = useRef(null);
  const lastKnownScheduleServerUpdatedAtRef = useRef(null);
  const staffMemosRef = useRef(staffMemos);
  const staffMemosLoadedKeyRef = useRef(staffMemosLoadedKey);
  const loadedStaffMonthsRef = useRef(new Set());
  const staffMonthLoadPromisesRef = useRef(new Map());
  const staffMemoSaveRequestRef = useRef(new Map());
  const staffMemosLoadRequestRef = useRef(0);
  const shockwaveMemosRef = useRef(shockwaveMemos);
  const shockwaveMemosLoadedKeyRef = useRef(shockwaveMemosLoadedKey);
  const currentDateRef = useRef({ year: currentYear, month: currentMonth });
  const shockwaveMemosLoadRequestRef = useRef(0);
  const monthlyTherapistLoadRequestRef = useRef({ shockwave: 0, manual_therapy: 0, shinjang_spray: 0 });
  const monthlyTherapistVisibleLoadRequestRef = useRef({ shockwave: 0, manual_therapy: 0, shinjang_spray: 0 });
  const monthlyTherapistRowsLoadPromisesRef = useRef(new Map());
  const monthlyTherapistSaveRequestRef = useRef({ shockwave: 0, manual_therapy: 0, shinjang_spray: 0 });
  const therapistRosterLoadRequestRef = useRef({ shockwave: 0, manual_therapy: 0 });
  const therapistRosterLoadPromisesRef = useRef({ shockwave: null, manual_therapy: null });
  const therapistRosterSaveRequestRef = useRef({ shockwave: 0, manual_therapy: 0 });
  const therapistRosterSaveQueueRef = useRef({
    shockwave: Promise.resolve(),
    manual_therapy: Promise.resolve(),
  });
  const noticesLoadRequestRef = useRef(0);
  const noticeSaveRequestRef = useRef(new Map());
  const holidaysRef = useRef(holidays);
  const holidayNamesRef = useRef(holidayNames);
  const loadedHolidayMonthsRef = useRef(new Set());
  const holidaysLoadRequestRef = useRef(0);
  const holidaysLoadedKeyRef = useRef(holidaysLoadedKey);
  const calendarSlotSettingsCacheRef = useRef(new Map());
  const calendarSlotSettingsLoadRequestRef = useRef(0);
  const calendarSlotSettingsSaveRequestRef = useRef(0);
  const shockwaveSettingsLoadRequestRef = useRef(0);
  const shockwaveSettingsLoadPromiseRef = useRef(null);
  const shockwaveSettingsSaveRequestRef = useRef(0);
  const loadShockwaveMemosRef = useRef(null);
  const buildShockwaveMemoViewSnapshotRef = useRef(null);
  const persistHiddenMergedScheduleRelocationRef = useRef(null);
  const loadMonthlyTherapistRowsSharedRef = useRef(null);
  const therapistsRef = useRef(therapists);
  const therapistsLoadedRef = useRef(false);
  const manualTherapistsRef = useRef(manualTherapists);
  const shockwaveSettingsRefCache = useRef(shockwaveSettings);
  const shockwaveSettingsLoadedRef = useRef(false);
  const monthlyTherapistLoadKeysRef = useRef(monthlyTherapistLoadKeys);
  const monthlyTherapistVisibleLoadKeysRef = useRef(monthlyTherapistVisibleLoadKeys);
  const monthlyTherapistsByMonthRef = useRef(monthlyTherapistsByMonth);
  const statsSyncPendingRef = useRef(new Map());
  const statsSyncChainRef = useRef(Promise.resolve());
  const statsSyncActiveCountRef = useRef(0);
  const statsSyncDirtyUpdatesRef = useRef(0);

  useEffect(() => {
    staffMemosRef.current = staffMemos;
  }, [staffMemos]);

  const setStaffMemosViewLoadedKey = useCallback((key) => {
    staffMemosLoadedKeyRef.current = key;
    setStaffMemosLoadedKey(key);
  }, []);

  const setHolidaysViewLoadedKey = useCallback((key) => {
    holidaysLoadedKeyRef.current = key;
    setHolidaysLoadedKey(key);
  }, []);

  useEffect(() => {
    shockwaveMemosRef.current = shockwaveMemos;
  }, [shockwaveMemos]);

  useEffect(() => {
    shockwaveMemosLoadedKeyRef.current = shockwaveMemosLoadedKey;
  }, [shockwaveMemosLoadedKey]);

  useEffect(() => {
    currentDateRef.current = { year: currentYear, month: currentMonth };
  }, [currentYear, currentMonth]);

  useEffect(() => {
    holidaysRef.current = holidays;
  }, [holidays]);

  useEffect(() => {
    holidayNamesRef.current = holidayNames;
  }, [holidayNames]);

  useEffect(() => {
    monthlyTherapistLoadKeysRef.current = monthlyTherapistLoadKeys;
  }, [monthlyTherapistLoadKeys]);

  useEffect(() => {
    monthlyTherapistVisibleLoadKeysRef.current = monthlyTherapistVisibleLoadKeys;
  }, [monthlyTherapistVisibleLoadKeys]);

  useEffect(() => {
    monthlyTherapistsByMonthRef.current = monthlyTherapistsByMonth;
  }, [monthlyTherapistsByMonth]);

  const monthlyTherapistsRef = useRef(monthlyTherapists);
  const monthlyManualTherapistsRef = useRef(monthlyManualTherapists);
  const monthlyShinjangSprayTherapistsRef = useRef(monthlyShinjangSprayTherapists);

  useEffect(() => {
    monthlyTherapistsRef.current = monthlyTherapists;
  }, [monthlyTherapists]);

  useEffect(() => {
    monthlyManualTherapistsRef.current = monthlyManualTherapists;
  }, [monthlyManualTherapists]);

  useEffect(() => {
    monthlyShinjangSprayTherapistsRef.current = monthlyShinjangSprayTherapists;
  }, [monthlyShinjangSprayTherapists]);

  // ─── CLIPBOARD GLOBAL STATE ────────────────────────────────
  const clipboardRef = useRef({ content: '', mode: null });
  const [clipboardSource, setClipboardSource] = useState(null); // { keys: Set, mode: 'copy'|'cut' }

  const getNoticeStorageSlot = useCallback((year, month, slotIndex) => (
    Number(year) * 10000 + Number(month) * 100 + Number(slotIndex)
  ), []);

  const normalizeNoticeSlot = useCallback((notice, year, month) => {
    const storageSlot = Number(notice?.slot_index);
    const monthPrefix = Number(year) * 10000 + Number(month) * 100;
    return {
      ...notice,
      storage_slot_index: storageSlot,
      slot_index: storageSlot >= monthPrefix && storageSlot < monthPrefix + 100
        ? storageSlot - monthPrefix
        : storageSlot,
    };
  }, []);

  useEffect(() => {
    therapistsRef.current = therapists;
  }, [therapists]);

  useEffect(() => {
    manualTherapistsRef.current = manualTherapists;
  }, [manualTherapists]);

  useEffect(() => {
    shockwaveSettingsRefCache.current = shockwaveSettings;
  }, [shockwaveSettings]);

  const setMonthlyTherapistLoadedKey = useCallback((type, key) => {
    monthlyTherapistLoadKeysRef.current = {
      ...monthlyTherapistLoadKeysRef.current,
      [type]: key,
    };
    setMonthlyTherapistLoadKeys(monthlyTherapistLoadKeysRef.current);
  }, []);

  const setMonthlyTherapistsMonthCache = useCallback((year, month, type, rows) => {
    const monthKey = `${Number(year)}-${Number(month)}`;
    const nextRows = Array.isArray(rows) ? rows : [];
    monthlyTherapistsByMonthRef.current = {
      ...monthlyTherapistsByMonthRef.current,
      [type]: {
        ...(monthlyTherapistsByMonthRef.current[type] || {}),
        [monthKey]: nextRows,
      },
    };
    setMonthlyTherapistsByMonth(monthlyTherapistsByMonthRef.current);
  }, []);

  const isCurrentScheduleMonth = useCallback((year, month) => (
    currentDateRef.current.year === year && currentDateRef.current.month === month
  ), []);

  const runPendingStatsSyncEntry = useCallback((monthKey) => {
    const entry = statsSyncPendingRef.current.get(monthKey);
    if (!entry) return;
    if (entry.timerId) {
      clearTimeout(entry.timerId);
    }
    statsSyncPendingRef.current.delete(monthKey);

    const datesToSync = Array.from(entry.dates).filter(Boolean);
    if (datesToSync.length === 0) return;

    statsSyncActiveCountRef.current += 1;
    statsSyncChainRef.current = statsSyncChainRef.current
      .catch(() => {})
      .then(async () => {
        try {
          const isActiveMonth = isCurrentScheduleMonth(entry.year, entry.month);
          const liveMemos = isActiveMonth
            ? shockwaveMemosRef.current
            : (entry.fallbackMemos || {});
          const activeShockwaveTherapists = therapistsRef.current || [];
          const activeManualTherapists = manualTherapistsRef.current || [];
          const cachedMonthShockwave = monthlyTherapistsByMonthRef.current.shockwave?.[monthKey];
          const cachedMonthManual = monthlyTherapistsByMonthRef.current.manual_therapy?.[monthKey];
          const monthShockwaveTherapists = Array.isArray(cachedMonthShockwave) && cachedMonthShockwave.length > 0
            ? cachedMonthShockwave
            : (isActiveMonth ? monthlyTherapistsRef.current : []);
          const monthManualTherapists = Array.isArray(cachedMonthManual) && cachedMonthManual.length > 0
            ? cachedMonthManual
            : (isActiveMonth ? monthlyManualTherapistsRef.current : []);
          const liveSettings = shockwaveSettingsRefCache.current;
          let entryUpdates = 0;

          for (const targetDateStr of datesToSync) {
            if (activeShockwaveTherapists.length > 0) {
              try {
                const shockwaveRes = await syncTodayShockwaveScheduleToStats({
                  year: entry.year,
                  month: entry.month,
                  memos: liveMemos,
                  therapists: activeShockwaveTherapists,
                  monthlyTherapists: monthShockwaveTherapists,
                  settings: liveSettings,
                  targetDateStr,
                  emitEvent: false,
                });
                entryUpdates += Number(shockwaveRes?.totalUpdates) || 0;
              } catch (syncErr) {
                console.error('Failed to sync shockwave schedule to stats:', syncErr);
              }
            }
            if (activeManualTherapists.length > 0) {
              try {
                const manualRes = await syncTodayManualTherapyScheduleToStats({
                  year: entry.year,
                  month: entry.month,
                  memos: liveMemos,
                  therapists: activeManualTherapists,
                  monthlyTherapists: monthManualTherapists,
                  settings: liveSettings,
                  targetDateStr,
                  emitEvent: false,
                });
                entryUpdates += Number(manualRes?.totalUpdates) || 0;
              } catch (syncErr) {
                console.error('Failed to sync manual therapy schedule to stats:', syncErr);
              }
            }
          }
          statsSyncDirtyUpdatesRef.current += entryUpdates;
        } finally {
          statsSyncActiveCountRef.current = Math.max(0, statsSyncActiveCountRef.current - 1);
          if (
            statsSyncActiveCountRef.current === 0 &&
            statsSyncPendingRef.current.size === 0 &&
            statsSyncDirtyUpdatesRef.current > 0
          ) {
            statsSyncDirtyUpdatesRef.current = 0;
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new Event('clinic-stats-updated'));
            }
          }
        }
      });
  }, [isCurrentScheduleMonth]);

  const scheduleStatsSyncForDates = useCallback(({
    year,
    month,
    dates,
    fallbackMemos = null,
    defer = false,
  }) => {
    const safeYear = Number(year);
    const safeMonth = Number(month);
    if (!Number.isFinite(safeYear) || !Number.isFinite(safeMonth)) return;
    const validDates = Array.from(dates || []).filter(Boolean);
    if (validDates.length === 0) return;

    const monthKey = `${safeYear}-${safeMonth}`;
    let entry = statsSyncPendingRef.current.get(monthKey);
    if (!entry) {
      entry = {
        year: safeYear,
        month: safeMonth,
        dates: new Set(),
        timerId: null,
        fallbackMemos: null,
      };
      statsSyncPendingRef.current.set(monthKey, entry);
    }

    validDates.forEach((dateStr) => entry.dates.add(dateStr));
    if (fallbackMemos) {
      entry.fallbackMemos = fallbackMemos;
    }

    if (entry.timerId) {
      clearTimeout(entry.timerId);
    }
    const delayMs = defer ? 650 : 120;
    entry.timerId = setTimeout(() => {
      runPendingStatsSyncEntry(monthKey);
    }, delayMs);
  }, [runPendingStatsSyncEntry]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const flushAllPendingStatsSyncs = () => {
      const pendingKeys = Array.from(statsSyncPendingRef.current.keys());
      pendingKeys.forEach((monthKey) => {
        runPendingStatsSyncEntry(monthKey);
      });
    };
    window.addEventListener('clinic-before-route-change', flushAllPendingStatsSyncs);
    return () => {
      window.removeEventListener('clinic-before-route-change', flushAllPendingStatsSyncs);
      flushAllPendingStatsSyncs();
    };
  }, [runPendingStatsSyncEntry]);

  const beginLoading = useCallback(() => {
    loadingCountRef.current += 1;
    setLoading(true);
  }, []);

  const endLoading = useCallback(() => {
    loadingCountRef.current = Math.max(0, loadingCountRef.current - 1);
    if (loadingCountRef.current === 0) {
      setLoading(false);
    }
  }, []);

  const scheduleShockwaveNavigationPreload = useCallback((delayMs = SHOCKWAVE_NAVIGATION_PRELOAD_DEBOUNCE_MS) => {
    if (shockwaveNavigationPreloadTimerRef.current) {
      clearTimeout(shockwaveNavigationPreloadTimerRef.current);
    }
    shockwaveNavigationPreloadTimerRef.current = setTimeout(() => {
      shockwaveNavigationPreloadTimerRef.current = null;
      const { year, month } = currentDateRef.current;
      Promise.resolve(preloadShockwaveNavigationMonthsRef.current?.(year, month))
        .catch((error) => {
          console.warn('Failed to restore shockwave navigation preload cache:', error);
        });
    }, Math.max(0, Number(delayMs) || 0));
  }, []);

  useEffect(() => () => {
    if (shockwaveNavigationPreloadTimerRef.current) {
      clearTimeout(shockwaveNavigationPreloadTimerRef.current);
      shockwaveNavigationPreloadTimerRef.current = null;
    }
  }, []);

  const enqueueShockwaveWrite = useCallback((keys, task) => {
    const targetKeys = Array.from(new Set((keys || []).filter(Boolean)));
    const previousWrites = targetKeys
      .map((key) => shockwaveWriteChainRef.current.get(key))
      .filter(Boolean);
    const queuedWrite = Promise
      .allSettled(previousWrites)
      .then(task);

    targetKeys.forEach((key) => shockwaveWriteChainRef.current.set(key, queuedWrite));
    queuedWrite.then(
      () => {
        targetKeys.forEach((key) => {
          if (shockwaveWriteChainRef.current.get(key) === queuedWrite) {
            shockwaveWriteChainRef.current.delete(key);
          }
        });
      },
      () => {
        targetKeys.forEach((key) => {
          if (shockwaveWriteChainRef.current.get(key) === queuedWrite) {
            shockwaveWriteChainRef.current.delete(key);
          }
        });
      }
    );

    // API 호출이 끝난 후 1.2초간 실시간 이벤트를 무시하도록 락을 유지하는 쿨다운 체인 생성
    const cooldownDelayPromise = queuedWrite.then(() => {
      return new Promise((resolve) => setTimeout(resolve, 1200));
    });

    const trackedWrite = cooldownDelayPromise.finally(() => {
      targetKeys.forEach((key) => {
        if (shockwaveWriteQueueRef.current.get(key) === trackedWrite) {
          shockwaveWriteQueueRef.current.delete(key);
        }
      });
    });

    targetKeys.forEach((key) => shockwaveWriteQueueRef.current.set(key, trackedWrite));
    return queuedWrite;
  }, []);

  const waitForShockwaveWrites = useCallback(async () => {
    // 실시간 이벤트 억제용 1.2초 쿨다운이 아니라 실제 저장 작업만 기다린다.
    const pendingWrites = Array.from(new Set(shockwaveWriteChainRef.current.values()));
    if (pendingWrites.length === 0) return;
    try {
      await withScheduleQueryTimeout(
        Promise.allSettled(pendingWrites),
        'pending shockwave writes',
        3000
      );
    } catch (err) {
      console.warn('Pending shockwave writes did not settle before schedule load; continuing with local recovery.', err);
    }
  }, []);

  const shouldKeepShockwaveMemo = useCallback((memo) => {
    if (!memo) return false;
    const hasContent = Boolean((memo.content || '').trim());
    const hasBodyPart = Boolean((memo.body_part || '').trim());
    const hasBgColor = memo.bg_color !== undefined && memo.bg_color !== null && memo.bg_color !== '';
    const merge = memo.merge_span;
    const hasMetaMemoList = Array.isArray(merge?.meta?.memo_list) && merge.meta.memo_list.some((item) => String(item || '').trim());
    const hasBodyPartOptions = Array.isArray(merge?.meta?.body_part_options) && merge.meta.body_part_options.some((item) => String(item || '').trim());
    const hasMerge =
      Boolean(merge) &&
      (
        (merge.rowSpan && merge.rowSpan !== 1) ||
        (merge.colSpan && merge.colSpan !== 1) ||
        merge.mergedInto
      );
    return hasContent || hasBodyPart || hasBgColor || hasMerge || hasMetaMemoList || hasBodyPartOptions;
  }, []);

  const getShockwaveMemoTime = useCallback((memo) => {
    const time = memo?.updated_at ? new Date(memo.updated_at).getTime() : 0;
    return Number.isFinite(time) ? time : 0;
  }, []);

  const shouldIgnoreStaleShockwaveServerItem = useCallback((key, serverItem) => {
    const localLastWrite = localShockwaveWriteTimeRef.current.get(key);
    if (!localLastWrite) return false;

    const localTime = new Date(localLastWrite).getTime();
    if (!Number.isFinite(localTime)) return false;
    const isRecentLocalWrite = Date.now() - localTime < LOCAL_WRITE_STALE_GUARD_MS;
    if (!isRecentLocalWrite) {
      localShockwaveWriteTimeRef.current.delete(key);
      return false;
    }

    const serverTime = getShockwaveMemoTime(serverItem);
    if (serverTime > 0) {
      if (serverTime > localTime) {
        localShockwaveWriteTimeRef.current.delete(key);
        return false;
      }
      return serverTime <= localTime;
    }

    return true;
  }, [getShockwaveMemoTime]);

  const reconcileLoadedShockwaveMemosWithLocalWrites = useCallback((memoMap, year, month) => {
    const next = { ...(memoMap || {}) };
    const targetMonthKey = getShockwaveMemoViewCacheKey(year, month);
    if (shockwaveMemosLoadedKeyRef.current !== targetMonthKey) {
      return next;
    }
    const localMemos = shockwaveMemosRef.current || {};

    localShockwaveWriteTimeRef.current.forEach((localLastWrite, key) => {
      if (!localLastWrite) return;

      const localTime = new Date(localLastWrite).getTime();
      if (!Number.isFinite(localTime)) return;
      const isRecentLocalWrite = Date.now() - localTime < LOCAL_WRITE_STALE_GUARD_MS;
      if (!isRecentLocalWrite) {
        localShockwaveWriteTimeRef.current.delete(key);
        return;
      }

      const serverMemo = next[key];
      const serverTime = getShockwaveMemoTime(serverMemo);
      const localMemo = localMemos[key];
      const localMemoTime = getShockwaveMemoTime(localMemo);
      const isRecentUntimestampedConflict = serverMemo && serverTime === 0;
      const serverIsOlderThanLocalWrite = serverMemo && serverTime > 0 && serverTime <= localTime;

      if (serverIsOlderThanLocalWrite || isRecentUntimestampedConflict) {
        if (shouldKeepShockwaveMemo(localMemo)) next[key] = localMemo;
        else delete next[key];
        return;
      }

      if (!serverMemo && localMemo && localMemoTime >= localTime && shouldKeepShockwaveMemo(localMemo)) {
        next[key] = localMemo;
      }
    });

    return next;
  }, [getShockwaveMemoTime, shouldKeepShockwaveMemo]);

  const mergeLoadedShockwaveMemosWithLocalRecovery = useCallback((year, month, memoMap) => {
    if (typeof window === 'undefined') return memoMap || {};

    const next = { ...(memoMap || {}) };
    const deletedDrafts = readDeletedScheduleDrafts();
    const getCanonicalRecoveryDraftId = (key) => {
      const [weekIndex, dayIndex, rowIndex, colIndex] = String(key).split('-').map(Number);
      if (![weekIndex, dayIndex, rowIndex, colIndex].every(Number.isFinite)) return null;
      const canonicalItem = canonicalizeShockwaveScheduleItemDate({
        year,
        month,
        week_index: weekIndex,
        day_index: dayIndex,
        row_index: rowIndex,
        col_index: colIndex,
      });
      const canonicalKey = `${canonicalItem.week_index}-${canonicalItem.day_index}-${canonicalItem.row_index}-${canonicalItem.col_index}`;
      return getPendingDraftId(canonicalItem.year, canonicalItem.month, canonicalKey);
    };
    const isDeletedAfter = (key, updatedAt) => {
      const visibleDeleted = deletedDrafts[getPendingDraftId(year, month, key)];
      const canonicalDraftId = getCanonicalRecoveryDraftId(key);
      const canonicalDeleted = canonicalDraftId ? deletedDrafts[canonicalDraftId] : null;
      const deletedUpdatedAt = Math.max(
        Number(visibleDeleted?.updatedAt || 0),
        Number(canonicalDeleted?.updatedAt || 0)
      );
      return deletedUpdatedAt > 0 && deletedUpdatedAt >= Number(updatedAt || 0);
    };
    const applyRecoveredMemo = (key, memo, recoveredAt) => {
      if (!key || !memo || isDeletedAfter(key, recoveredAt)) return;
      if (next[key]) return;
      const [weekIndex, dayIndex, rowIndex, colIndex] = key.split('-').map(Number);
      if (![weekIndex, dayIndex, rowIndex, colIndex].every(Number.isFinite)) return;
      const recoveredMemo = {
        ...memo,
        year,
        month,
        week_index: weekIndex,
        day_index: dayIndex,
        row_index: rowIndex,
        col_index: colIndex,
      };
      if (shouldKeepShockwaveMemo(recoveredMemo)) next[key] = recoveredMemo;
    };

    Object.values(readPendingScheduleDrafts()).forEach((draft) => {
      if (Number(draft?.year) !== Number(year) || Number(draft?.month) !== Number(month) || !draft?.key) return;
      const key = String(draft.key);
      const [weekIndex, dayIndex] = key.split('-').map(Number);
      if (!isShockwaveCalendarCellVisible(year, month, weekIndex, dayIndex)) return;
      applyRecoveredMemo(
        key,
        {
          content: String(draft.value ?? ''),
          updated_at: new Date(Number(draft.updatedAt) || Date.now()).toISOString(),
        },
        draft.updatedAt
      );
    });

    return next;
  }, [shouldKeepShockwaveMemo]);

  const protectExistingScheduleContent = useCallback(async (items, localSnapshot = {}) => {
    const list = Array.isArray(items) ? items : [];
    const isStructuralBlankWrite = (item) => {
      const mergeSpan = item?.merge_span;
      return Boolean(
        mergeSpan?.mergedInto ||
        (mergeSpan?.rowSpan || 1) > 1 ||
        (mergeSpan?.colSpan || 1) > 1
      );
    };
    const blankContentItems = list.filter((item) => (
      item &&
      Object.prototype.hasOwnProperty.call(item, 'content') &&
      !String(item.content || '').trim() &&
      !isIntentionalClearScheduleItem(item) &&
      !isStructuralBlankWrite(item)
    ));

    const needsProtection = blankContentItems.filter((item) => {
      const key = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
      return !String(localSnapshot[key]?.content || '').trim();
    });

    if (needsProtection.length === 0) return list;

    const monthKeys = Array.from(new Set(
      needsProtection.map((item) => `${item.year}-${item.month}`)
    ));
    const existingByCell = new Map();

    for (const monthKey of monthKeys) {
      const [year, month] = monthKey.split('-').map(Number);
      if (!Number.isFinite(year) || !Number.isFinite(month)) continue;

      const pageSize = 1000;
      let from = 0;

      while (true) {
        const { data, error } = await supabase
          .from('shockwave_schedules')
          .select('year,month,week_index,day_index,row_index,col_index,content,bg_color,merge_span,prescription,body_part')
          .eq('year', year)
          .eq('month', month)
          .order('week_index', { ascending: true })
          .order('day_index', { ascending: true })
          .order('row_index', { ascending: true })
          .order('col_index', { ascending: true })
          .range(from, from + pageSize - 1);

        if (error) throw error;

        (data || []).forEach((row) => {
          const key = `${row.year}-${row.month}-${row.week_index}-${row.day_index}-${row.row_index}-${row.col_index}`;
          existingByCell.set(key, row);
        });

        if (!data || data.length < pageSize) break;
        from += pageSize;
      }
    }

    return list.map((item) => {
      if (!item || !Object.prototype.hasOwnProperty.call(item, 'content')) return item;
      if (String(item.content || '').trim()) return item;
      if (isStructuralBlankWrite(item)) return item;

      const localKey = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
      if (String(localSnapshot[localKey]?.content || '').trim()) return item;

      const dbKey = `${item.year}-${item.month}-${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
      const existing = existingByCell.get(dbKey);
      if (!String(existing?.content || '').trim()) return item;

      return {
        ...item,
        content: existing.content,
        bg_color: existing.bg_color ?? item.bg_color ?? null,
        merge_span: existing.merge_span ?? item.merge_span,
        prescription: existing.prescription ?? item.prescription ?? null,
        body_part: existing.body_part ?? item.body_part ?? null,
      };
    });
  }, []);

  const setMonthlyTherapistVisibleLoadedKey = useCallback((type, key) => {
    if (monthlyTherapistVisibleLoadKeysRef.current[type] === key) return;
    monthlyTherapistVisibleLoadKeysRef.current = {
      ...monthlyTherapistVisibleLoadKeysRef.current,
      [type]: key,
    };
    setMonthlyTherapistVisibleLoadKeys(monthlyTherapistVisibleLoadKeysRef.current);
  }, []);

  const loadStaffMonthShared = useCallback(async (year, month, options = {}) => {
    const targetYear = Number(year);
    const targetMonth = Number(month);
    const monthKey = `${targetYear}-${targetMonth}`;
    if (options.force) {
      loadedStaffMonthsRef.current.delete(monthKey);
      staffMonthLoadPromisesRef.current.delete(monthKey);
    } else {
      if (loadedStaffMonthsRef.current.has(monthKey)) {
        return { monthKey, year: targetYear, month: targetMonth, map: null, fromCache: true };
      }
      const inFlight = staffMonthLoadPromisesRef.current.get(monthKey);
      if (inFlight) return inFlight;
    }

    let loadPromise;
    loadPromise = (async () => {
      const targetMemoMap = {};
      let page = 0;
      let hasMore = true;
      while (hasMore) {
        const { data, error } = await withScheduleQueryTimeout(
          supabase
            .from('staff_schedules')
            .select('*')
            .eq('year', targetYear)
            .eq('month', targetMonth)
            .range(page * 1000, (page + 1) * 1000 - 1),
          `staff_schedules ${targetYear}-${targetMonth} page ${page + 1}`
        );

        if (error) throw error;

        (data || []).forEach((item) => {
          const key = `${item.year}-${item.month}-${item.day}-${item.slot_index}`;
          targetMemoMap[key] = {
            ...item,
            content: normalizeStaffDeptNameSpacing(item.content || ''),
          };
        });

        if (!data || data.length < 1000) hasMore = false;
        page += 1;
      }
      return { monthKey, year: targetYear, month: targetMonth, map: targetMemoMap, fromCache: false };
    })().finally(() => {
      if (staffMonthLoadPromisesRef.current.get(monthKey) === loadPromise) {
        staffMonthLoadPromisesRef.current.delete(monthKey);
      }
    });

    staffMonthLoadPromisesRef.current.set(monthKey, loadPromise);
    return loadPromise;
  }, []);

  const mergeLoadedStaffMonthResults = useCallback((monthEntries, options = {}) => {
    const { commitState = true } = options;
    let nextMemos = staffMemosRef.current;
    let didMutate = false;

    (Array.isArray(monthEntries) ? monthEntries : []).forEach((entry) => {
      if (!entry || entry.fromCache || !entry.map) return;
      const prefix = `${entry.year}-${entry.month}-`;
      const existingKeys = Object.keys(nextMemos).filter((key) => key.startsWith(prefix));
      const incomingKeys = Object.keys(entry.map);
      const isIdentical = existingKeys.length === incomingKeys.length && incomingKeys.every((key) => {
        const prevItem = nextMemos[key];
        const nextItem = entry.map[key];
        return Boolean(
          prevItem &&
          prevItem.content === nextItem.content &&
          prevItem.bg_color === nextItem.bg_color &&
          prevItem.font_color === nextItem.font_color &&
          prevItem.font_size === nextItem.font_size &&
          prevItem.font_weight === nextItem.font_weight &&
          prevItem.updated_at === nextItem.updated_at
        );
      });

      loadedStaffMonthsRef.current.add(entry.monthKey);
      if (isIdentical) return;

      if (!didMutate) {
        nextMemos = { ...nextMemos };
        didMutate = true;
      }
      existingKeys.forEach((key) => {
        delete nextMemos[key];
      });
      Object.assign(nextMemos, entry.map);
    });

    if (didMutate) {
      staffMemosRef.current = nextMemos;
    }
    if (commitState) {
      setStaffMemos(staffMemosRef.current);
    }
    return staffMemosRef.current;
  }, []);

  const loadHolidaysRangeShared = useCallback(async (year, month, options = {}) => {
    const baseYear = Number(year);
    const windowMonths = [];
    for (let y = baseYear - 1; y <= baseYear + 1; y += 1) {
      for (let m = 1; m <= 12; m += 1) {
        windowMonths.push({ year: y, month: m });
      }
    }
    if (options.force) {
      windowMonths.forEach((target) => {
        loadedHolidayMonthsRef.current.delete(`${target.year}-${target.month}`);
      });
    } else if (windowMonths.every((target) => loadedHolidayMonthsRef.current.has(`${target.year}-${target.month}`))) {
      if (options.commitState !== false) {
        setHolidays(holidaysRef.current);
        setHolidayNames(holidayNamesRef.current);
      }
      return holidaysRef.current;
    }

    const startDate = `${baseYear - 1}-01-01`;
    const endStr = `${baseYear + 2}-01-01`;

    const { data, error } = await withScheduleQueryTimeout(
      supabase
        .from('holidays')
        .select('*')
        .gte('date', startDate)
        .lt('date', endStr),
      `holidays ${startDate}-${endStr}`
    );

    if (error) throw error;

    const windowMonthSet = new Set(windowMonths.map((target) => `${target.year}-${target.month}`));
    const nextSet = new Set();
    const nextNames = new Map();

    holidaysRef.current.forEach((key) => {
      const [ky, km] = String(key).split('-').map(Number);
      if (!windowMonthSet.has(`${ky}-${km}`)) {
        nextSet.add(key);
        if (holidayNamesRef.current.has(key)) {
          nextNames.set(key, holidayNamesRef.current.get(key));
        }
      }
    });

    (data || []).forEach((h) => {
      let key;
      if (h.date && h.date.includes('-')) {
        const [y, m, d] = h.date.split('-');
        key = `${Number(y)}-${Number(m)}-${Number(d.substring(0, 2))}`;
      } else {
        const d = new Date(h.date);
        key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      }
      nextSet.add(key);
      if (h.name) nextNames.set(key, h.name);
    });

    const isSameSet = nextSet.size === holidaysRef.current.size
      && Array.from(nextSet).every((key) => holidaysRef.current.has(key));
    const isSameNames = nextNames.size === holidayNamesRef.current.size
      && Array.from(nextNames.entries()).every(([key, val]) => holidayNamesRef.current.get(key) === val);

    if (!isSameSet) holidaysRef.current = nextSet;
    if (!isSameNames) holidayNamesRef.current = nextNames;
    windowMonths.forEach((target) => {
      loadedHolidayMonthsRef.current.add(`${target.year}-${target.month}`);
    });

    if (options.commitState !== false) {
      setHolidays(holidaysRef.current);
      setHolidayNames(holidayNamesRef.current);
    }
    return holidaysRef.current;
  }, []);

  const applyCachedScheduleMonthState = useCallback((year, month) => {
    const targetYear = Number(year);
    const targetMonth = Number(month);
    const monthKey = getShockwaveMemoViewCacheKey(targetYear, targetMonth);

    setMonthlyTherapistsByMonth(monthlyTherapistsByMonthRef.current);
    setStaffMemos(staffMemosRef.current);
    setHolidays(holidaysRef.current);
    setHolidayNames(holidayNamesRef.current);

    let cachedMemos = readShockwaveMemoViewCache(
      shockwaveMemoViewCacheRef,
      shockwaveMemoViewVersionRef,
      monthKey,
      shockwaveScheduleCacheVersionRef.current
    );
    if (!cachedMemos && shockwaveSettingsLoadedRef.current && buildShockwaveMemoViewSnapshotRef.current) {
      const visibleTargets = getVisibleShockwaveScheduleMonths(targetYear, targetMonth);
      const completedRows = collectVisibleScheduleMonthRows(
        visibleTargets,
        targetYear,
        targetMonth,
        (target) => shockwaveRawMonthRowsCacheRef.current.get(
          getShockwaveRawMonthCacheKey(target.year, target.month)
        )
      );
      if (completedRows.isComplete) {
        const snapshot = buildShockwaveMemoViewSnapshotRef.current(
          targetYear,
          targetMonth,
          completedRows.rows,
          { reconcileCurrentWrites: true }
        );
        rememberShockwaveMemoViewCache(
          shockwaveMemoViewCacheRef,
          shockwaveMemoViewVersionRef,
          monthKey,
          snapshot.memoMap,
          shockwaveScheduleCacheVersionRef.current
        );
        if (snapshot.relocationPayload?.length > 0) {
          persistHiddenMergedScheduleRelocationRef.current?.(snapshot.relocationPayload);
        }
        cachedMemos = snapshot.memoMap;
      }
    }
    if (cachedMemos) {
      loadCacheRef.current.shockwaveMemos = monthKey;
      shockwaveMemosRef.current = cachedMemos;
      shockwaveMemosLoadedKeyRef.current = monthKey;
      setShockwaveMemosLoadedKey(monthKey);
      setShockwaveMemos(cachedMemos);
    } else {
      loadCacheRef.current.shockwaveMemos = null;
      shockwaveMemosRef.current = {};
      shockwaveMemosLoadedKeyRef.current = '';
      setShockwaveMemosLoadedKey('');
      setShockwaveMemos({});
    }

    const cachedTherapists = monthlyTherapistsByMonthRef.current.shockwave?.[monthKey];
    if (Array.isArray(cachedTherapists)) {
      monthlyTherapistLoadRequestRef.current.shockwave += 1;
      monthlyTherapistsRef.current = cachedTherapists;
      setMonthlyTherapists(cachedTherapists);
      setMonthlyTherapistLoadedKey('shockwave', monthKey);
    } else {
      monthlyTherapistsRef.current = [];
      setMonthlyTherapists([]);
      setMonthlyTherapistLoadedKey('shockwave', '');
    }

    const visibleTherapistTargets = getVisibleShockwaveScheduleMonths(targetYear, targetMonth);
    const hasAllVisibleTherapists = visibleTherapistTargets.every((target) => (
      Array.isArray(monthlyTherapistsByMonthRef.current.shockwave?.[`${target.year}-${target.month}`])
    ));
    if (hasAllVisibleTherapists) {
      setMonthlyTherapistVisibleLoadedKey('shockwave', monthKey);
    } else {
      setMonthlyTherapistVisibleLoadedKey('shockwave', '');
    }

    const adjMonths = [
      shiftScheduleMonth(targetYear, targetMonth, -1),
      { year: targetYear, month: targetMonth },
      shiftScheduleMonth(targetYear, targetMonth, 1),
    ];
    if (adjMonths.every((target) => loadedStaffMonthsRef.current.has(`${target.year}-${target.month}`))) {
      const staffViewKey = getStaffScheduleViewKey(targetYear, targetMonth, true);
      loadCacheRef.current.staffMemos = staffViewKey;
      setStaffMemosViewLoadedKey(staffViewKey);
    } else {
      loadCacheRef.current.staffMemos = null;
      setStaffMemosViewLoadedKey('');
    }
    if (adjMonths.every((target) => loadedHolidayMonthsRef.current.has(`${target.year}-${target.month}`))) {
      loadCacheRef.current.holidays = monthKey;
      setHolidaysViewLoadedKey(monthKey);
    } else {
      loadCacheRef.current.holidays = null;
      setHolidaysViewLoadedKey('');
    }
  }, [setHolidaysViewLoadedKey, setMonthlyTherapistLoadedKey, setMonthlyTherapistVisibleLoadedKey, setStaffMemosViewLoadedKey]);

  const navigateMonth = useCallback((delta) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('clinic-before-route-change'));
    }
    shockwaveScheduleScrollMemory.clear();
    loadCacheRef.current = { staffMemos: null, shockwaveMemos: null, holidays: null };
    lastKnownScheduleServerUpdatedAtRef.current = null;
    lastWriteTimeRef.current.clear();
    localShockwaveWriteTimeRef.current.clear();
    const nextDate = shiftScheduleMonth(
      currentDateRef.current.year,
      currentDateRef.current.month,
      delta
    );
    currentDateRef.current = nextDate;
    applyCachedScheduleMonthState(nextDate.year, nextDate.month);
    setCurrentYear(nextDate.year);
    setCurrentMonth(nextDate.month);
  }, [applyCachedScheduleMonthState]);

  const goToMonth = useCallback((year, month) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('clinic-before-route-change'));
    }
    shockwaveScheduleScrollMemory.clear();
    loadCacheRef.current = { staffMemos: null, shockwaveMemos: null, holidays: null };
    lastKnownScheduleServerUpdatedAtRef.current = null;
    lastWriteTimeRef.current.clear();
    localShockwaveWriteTimeRef.current.clear();
    const nextDate = { year: Number(year), month: Number(month) };
    currentDateRef.current = nextDate;
    applyCachedScheduleMonthState(nextDate.year, nextDate.month);
    setCurrentYear(nextDate.year);
    setCurrentMonth(nextDate.month);
  }, [applyCachedScheduleMonthState]);

  // 직원 메모 로드 (월별 공유 캐시 + 변경 시에만 상태 반영)
  const loadStaffMemos = useCallback(async (year, month, options = {}) => {
    const targetYear = Number(year);
    const targetMonth = Number(month);
    const cacheKey = getStaffScheduleViewKey(
      targetYear,
      targetMonth,
      options.includeAdjacentMonths === true
    );
    const targetMonths = [{ year: targetYear, month: targetMonth }];
    if (options.includeAdjacentMonths) {
      const prev = shiftScheduleMonth(targetYear, targetMonth, -1);
      const next = shiftScheduleMonth(targetYear, targetMonth, 1);
      targetMonths.unshift(prev);
      targetMonths.push(next);
    }

    if (!options.force && targetMonths.every((target) => loadedStaffMonthsRef.current.has(`${target.year}-${target.month}`))) {
      loadCacheRef.current.staffMemos = cacheKey;
      setStaffMemos(staffMemosRef.current);
      setStaffMemosViewLoadedKey(cacheKey);
      return staffMemosRef.current;
    }

    loadCacheRef.current.staffMemos = cacheKey;
    const requestId = ++staffMemosLoadRequestRef.current;
    if (!doesStaffScheduleViewCoverMonth(
      staffMemosLoadedKeyRef.current,
      targetYear,
      targetMonth
    )) {
      setStaffMemosViewLoadedKey('');
    }

    beginLoading();
    try {
      const staffMonthResults = await Promise.allSettled(targetMonths.map((target) => (
        loadStaffMonthShared(target.year, target.month, { force: options.force === true })
      )));

      const failedMonthIndex = staffMonthResults.findIndex((result) => (
        result.status === 'rejected'
      ));
      if (failedMonthIndex >= 0) {
        const target = targetMonths[failedMonthIndex];
        console.warn(
          `Failed to load the complete staff schedule view at ${target.year}-${target.month}.`,
          staffMonthResults[failedMonthIndex].reason
        );
        if (staffMemosLoadRequestRef.current === requestId) {
          loadCacheRef.current.staffMemos = null;
        }
        return null;
      }

      const entries = staffMonthResults.map((result) => result.value);
      const isStillActiveRequest = (
        loadCacheRef.current.staffMemos === cacheKey &&
        staffMemosLoadRequestRef.current === requestId
      );
      const merged = mergeLoadedStaffMonthResults(entries, { commitState: isStillActiveRequest });
      if (isStillActiveRequest) {
        setStaffMemosViewLoadedKey(cacheKey);
      }
      return merged;
    } catch (err) {
      console.error('Failed to load staff memos:', err);
      if (staffMemosLoadRequestRef.current === requestId) {
        loadCacheRef.current.staffMemos = null;
      }
      return null;
    } finally {
      endLoading();
    }
  }, [beginLoading, endLoading, loadStaffMonthShared, mergeLoadedStaffMonthResults, setStaffMemosViewLoadedKey]);

  // 직원 메모 저장/업데이트
  const saveStaffMemo = useCallback(async (year, month, day, slotIndex, content, fontColor = undefined, bgColor = undefined, textStyle = undefined) => {
    const key = `${year}-${month}-${day}-${slotIndex}`;
    const normalizedContent = normalizeStaffDeptNameSpacing(content || '');
    const requestId = (staffMemoSaveRequestRef.current.get(key) || 0) + 1;
    staffMemoSaveRequestRef.current.set(key, requestId);
    const previousMemo = staffMemosRef.current[key];
    try {
      const upsertData = {
        year, month, day,
        slot_index: slotIndex,
        content: normalizedContent,
        updated_at: new Date().toISOString()
      };
      if (fontColor !== undefined) upsertData.font_color = fontColor;
      if (bgColor !== undefined) upsertData.bg_color = bgColor;
      if (textStyle?.fontSize !== undefined) upsertData.font_size = textStyle.fontSize;
      if (textStyle?.fontWeight !== undefined) upsertData.font_weight = textStyle.fontWeight;
      
      // 낙관적 업데이트 (네트워크 응답 대기 중 화면 깜빡임 방지)
      const optimisticItem = { ...staffMemosRef.current[key], ...upsertData, slot_index: slotIndex };
      staffMemosRef.current = { ...staffMemosRef.current, [key]: optimisticItem };
      setStaffMemos(staffMemosRef.current);

      const { data, error } = await supabase
        .from('staff_schedules')
        .upsert(upsertData, {
          onConflict: 'year,month,day,slot_index'
        })
        .select();

      if (error) {
        // 실패 시 원래 상태로 롤백 로직이 필요할 수 있으나, 현재는 에러만 던짐
        throw error;
      }

      // 서버 데이터로 최종 업데이트
      if (staffMemoSaveRequestRef.current.get(key) !== requestId) return true;
      const savedStaffData = data?.[0] || { ...upsertData, slot_index: slotIndex };
      staffMemosRef.current = { ...staffMemosRef.current, [key]: savedStaffData };
      setStaffMemos(staffMemosRef.current);

      if (scheduleChannelRef.current) {
        scheduleChannelRef.current.send({
          type: 'broadcast',
          event: 'staff_memo_broadcast',
          payload: {
            action: 'upsert',
            item: savedStaffData,
            senderId: CLIENT_SESSION_ID,
            timestamp: Date.now(),
          },
        }).catch(() => {});
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('clinic-staff-schedule-updated'));
      }
      return true;
    } catch (err) {
      if (staffMemoSaveRequestRef.current.get(key) === requestId) {
        const next = { ...staffMemosRef.current };
        if (previousMemo === undefined) delete next[key];
        else next[key] = previousMemo;
        staffMemosRef.current = next;
        setStaffMemos(next);
      }
      console.error('Failed to save staff memo:', err);
      return false;
    } finally {
      if (staffMemoSaveRequestRef.current.get(key) === requestId) {
        staffMemoSaveRequestRef.current.delete(key);
      }
    }
  }, []);

  // 공휴일 로드 (인접 2개월 범위 공유 캐시 + 변경 시에만 상태 반영)
  const loadHolidays = useCallback(async (year, month, options = {}) => {
    const targetYear = Number(year);
    const targetMonth = Number(month);
    const cacheKey = `${targetYear}-${targetMonth}`;
    const adjMonths = [
      shiftScheduleMonth(targetYear, targetMonth, -1),
      { year: targetYear, month: targetMonth },
      shiftScheduleMonth(targetYear, targetMonth, 1),
    ];
    if (!options.force && adjMonths.every((target) => loadedHolidayMonthsRef.current.has(`${target.year}-${target.month}`))) {
      loadCacheRef.current.holidays = cacheKey;
      setHolidays(holidaysRef.current);
      setHolidayNames(holidayNamesRef.current);
      setHolidaysViewLoadedKey(cacheKey);
      return holidaysRef.current;
    }

    loadCacheRef.current.holidays = cacheKey;
    const requestId = ++holidaysLoadRequestRef.current;
    if (!doesAdjacentScheduleViewCoverMonth(
      holidaysLoadedKeyRef.current,
      targetYear,
      targetMonth
    )) {
      setHolidaysViewLoadedKey('');
    }

    try {
      const holSet = await loadHolidaysRangeShared(targetYear, targetMonth, {
        force: options.force === true,
        commitState: loadCacheRef.current.holidays === cacheKey && holidaysLoadRequestRef.current === requestId,
      });
      if (loadCacheRef.current.holidays !== cacheKey || holidaysLoadRequestRef.current !== requestId) return holSet;
      setHolidaysViewLoadedKey(cacheKey);
      return holSet;
    } catch (err) {
      console.error('Failed to load holidays:', err);
      if (holidaysLoadRequestRef.current === requestId) {
        loadCacheRef.current.holidays = null;
      }
      return null;
    }
  }, [loadHolidaysRangeShared, setHolidaysViewLoadedKey]);

  // 치료사 로드
  const loadTherapists = useCallback(async (options = {}) => {
    // 캐시된 데이터가 있고 강제 갱신이 아니면 DB 쿼리 없이 즉시 반환
    if (!options.force && therapistsRef.current && therapistsRef.current.length > 0) {
      return therapistsRef.current;
    }
    if (!options.force && therapistRosterLoadPromisesRef.current.shockwave) {
      return therapistRosterLoadPromisesRef.current.shockwave;
    }
    const requestId = (therapistRosterLoadRequestRef.current.shockwave || 0) + 1;
    therapistRosterLoadRequestRef.current.shockwave = requestId;
    const loadPromise = (async () => {
      try {
        const { data, error } = await withScheduleQueryTimeout(
          supabase
            .from('shockwave_therapists')
            .select('*')
            .eq('is_active', true)
            .order('slot_index'),
          'shockwave_therapists'
        );

        if (error) throw error;

        const result = data || [];
        if (therapistRosterLoadRequestRef.current.shockwave === requestId) {
          therapistsRef.current = result;
          therapistsLoadedRef.current = true;
          setTherapists(result);
          setTherapistsLoaded(true);
        }
        return result;
      } catch (err) {
        console.error('[ScheduleContext] loadTherapists 실패:', err);
        if (!therapistsLoadedRef.current) {
          therapistsLoadedRef.current = true;
          setTherapistsLoaded(true);
        }
        return therapistsRef.current || [];
      } finally {
        if (therapistRosterLoadPromisesRef.current.shockwave === loadPromise) {
          therapistRosterLoadPromisesRef.current.shockwave = null;
        }
      }
    })();
    therapistRosterLoadPromisesRef.current.shockwave = loadPromise;
    return loadPromise;
  }, []);

  const loadManualTherapists = useCallback(async (options = {}) => {
    // 캐시된 데이터가 있고 강제 갱신이 아니면 DB 쿼리 없이 즉시 반환
    if (!options.force && manualTherapistsRef.current && manualTherapistsRef.current.length > 0) {
      return manualTherapistsRef.current;
    }
    if (!options.force && therapistRosterLoadPromisesRef.current.manual_therapy) {
      return therapistRosterLoadPromisesRef.current.manual_therapy;
    }
    const requestId = (therapistRosterLoadRequestRef.current.manual_therapy || 0) + 1;
    therapistRosterLoadRequestRef.current.manual_therapy = requestId;
    const loadPromise = (async () => {
      try {
        const { data, error } = await withScheduleQueryTimeout(
          supabase
            .from('manual_therapy_therapists')
            .select('*')
            .eq('is_active', true)
            .order('slot_index'),
          'manual_therapy_therapists'
        );

        if (error) throw error;

        const result = data || [];
        if (therapistRosterLoadRequestRef.current.manual_therapy === requestId) {
          manualTherapistsRef.current = result;
          setManualTherapists(result);
        }
        return result;
      } catch (err) {
        console.error('[ScheduleContext] loadManualTherapists 실패:', err);
        return manualTherapistsRef.current || [];
      } finally {
        if (therapistRosterLoadPromisesRef.current.manual_therapy === loadPromise) {
          therapistRosterLoadPromisesRef.current.manual_therapy = null;
        }
      }
    })();
    therapistRosterLoadPromisesRef.current.manual_therapy = loadPromise;
    return loadPromise;
  }, []);

  const saveTherapistRoster = useCallback(async (type = 'shockwave', roster = []) => {
    const tableName = type === 'manual_therapy' ? 'manual_therapy_therapists' : 'shockwave_therapists';
    const setter = type === 'manual_therapy' ? setManualTherapists : setTherapists;
    const requestKey = type === 'manual_therapy' ? 'manual_therapy' : 'shockwave';
    therapistRosterLoadPromisesRef.current[requestKey] = null;
    const requestId = (therapistRosterSaveRequestRef.current[requestKey] || 0) + 1;
    therapistRosterSaveRequestRef.current[requestKey] = requestId;
    const saveTask = async () => {
      try {
        const savedData = await saveTherapistRosterSafely({
          supabaseClient: supabase,
          tableName,
          roster,
        });
        if (therapistRosterSaveRequestRef.current[requestKey] === requestId) {
          therapistRosterLoadRequestRef.current[requestKey] += 1;
          therapistRosterLoadPromisesRef.current[requestKey] = null;
          if (type === 'manual_therapy') manualTherapistsRef.current = savedData;
          else {
            therapistsRef.current = savedData;
            therapistsLoadedRef.current = true;
            setTherapistsLoaded(true);
          }
          setter(savedData);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('clinic-stats-cache-invalidate'));
          }
        }
        return true;
      } catch (err) {
        console.error(`[ScheduleContext] saveTherapistRoster(${type}) 실패:`, err);
        return false;
      }
    };
    const queuedSave = therapistRosterSaveQueueRef.current[requestKey]
      .catch(() => {})
      .then(saveTask);
    therapistRosterSaveQueueRef.current[requestKey] = queuedSave;
    return queuedSave;
  }, []);

  // 충격파 스케줄러 환경설정 로드 (캐시 지원)
  const loadShockwaveSettings = useCallback(async (options = {}) => {
    // 캐시된 설정이 있고 강제 갱신이 아니면 DB 쿼리 없이 즉시 반환
    if (!options.force && shockwaveSettingsRefCache.current && shockwaveSettingsRefCache.current.id && shockwaveSettingsRefCache.current.id !== '00000000-0000-0000-0000-000000000000') {
      return shockwaveSettingsRefCache.current;
    }
    if (!options.force && shockwaveSettingsLoadPromiseRef.current) {
      return shockwaveSettingsLoadPromiseRef.current;
    }
    const requestId = ++shockwaveSettingsLoadRequestRef.current;
    const loadPromise = (async () => {
      try {
        const { data, error } = await withScheduleQueryTimeout(
          supabase
            .from('shockwave_settings')
            .select('*')
            .order('updated_at', { ascending: false })
            .limit(1)
            .single(),
          'shockwave_settings'
        );

        if (error && error.code !== 'PGRST116') throw error; // PGRST116 is empty row

        if (data) {
          if (shockwaveSettingsLoadRequestRef.current !== requestId) {
            return shockwaveSettingsRefCache.current || data;
          }
          const parsed = applyScheduleDeviceSettings({
            id: data.id || '00000000-0000-0000-0000-000000000000',
            start_time: data.start_time?.substring(0, 5) || '09:00',
            end_time: data.end_time?.substring(0, 5) || '18:00',
            interval_minutes: data.interval_minutes,
            time_label_interval_minutes: data.time_label_interval_minutes
              || data.monthly_settlement_settings?.__schedule_display?.time_label_interval_minutes
              || data.interval_minutes
              || 20,
            day_overrides: data.day_overrides || {},
            date_overrides: data.date_overrides || {},
            prescriptions: data.prescriptions || ['F1.5', 'F/Rdc', 'F/R'],
            manual_therapy_prescriptions: data.manual_therapy_prescriptions || ['40분', '60분'],
            prescription_prices: data.prescription_prices || {
              'F1.5': 50000,
              'F/Rdc': 70000,
              'F/R': 80000,
            },
            prescription_colors: data.prescription_colors || {},
            incentive_percentage: data.incentive_percentage ?? 7,
            manual_therapy_incentive_percentage: data.manual_therapy_incentive_percentage ?? 0,
            frozen_columns: data.frozen_columns || 6,
            staff_schedule_block_rules: data.staff_schedule_block_rules || {},
            staff_display_rules: getSavedStaffDisplayRules(data),
            shortcuts: data.shortcuts || {},
            manual_therapy_shortcuts: data.manual_therapy_shortcuts || {},
            dose_tags: data.dose_tags || {},
            manual_therapy_dose_tags: data.manual_therapy_dose_tags || {},
            duration_minutes: data.duration_minutes || {},
            manual_therapy_duration_minutes: data.manual_therapy_duration_minutes || {},
            visit_line_break_prescriptions: data.visit_line_break_prescriptions || [],
            manual_therapy_visit_line_break_prescriptions: data.manual_therapy_visit_line_break_prescriptions || [],
            monthly_settlement_settings: data.monthly_settlement_settings || {}
          });
          shockwaveSettingsRefCache.current = parsed;
          shockwaveSettingsLoadedRef.current = true;
          setShockwaveSettings(parsed);
          setShockwaveSettingsLoaded(true);
          return data;
        }
        shockwaveSettingsLoadedRef.current = true;
        setShockwaveSettingsLoaded(true);
        return null;
      } catch (err) {
        console.error('[ScheduleContext] loadShockwaveSettings 실패:', err);
        if (!shockwaveSettingsLoadedRef.current) {
          shockwaveSettingsLoadedRef.current = true;
          setShockwaveSettingsLoaded(true);
        }
        return null;
      } finally {
        if (shockwaveSettingsLoadPromiseRef.current === loadPromise) {
          shockwaveSettingsLoadPromiseRef.current = null;
        }
      }
    })();
    shockwaveSettingsLoadPromiseRef.current = loadPromise;
    return loadPromise;
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleDeviceSettingsChange = () => {
      setShockwaveSettings((prev) => {
        const next = applyScheduleDeviceSettings(prev);
        shockwaveSettingsRefCache.current = next;
        return next;
      });
    };

    window.addEventListener(SCHEDULE_DEVICE_SETTINGS_EVENT, handleDeviceSettingsChange);
    return () => window.removeEventListener(SCHEDULE_DEVICE_SETTINGS_EVENT, handleDeviceSettingsChange);
  }, []);

  const saveShockwaveDeviceScheduleSettings = useCallback((settings) => {
    const nextDeviceSettings = saveScheduleDeviceSettings(settings, shockwaveSettingsRefCache.current);
    setShockwaveSettings((prev) => {
      const next = {
        ...prev,
        time_label_interval_minutes: nextDeviceSettings.time_label_interval_minutes,
      };
      shockwaveSettingsRefCache.current = next;
      return next;
    });
    return nextDeviceSettings;
  }, []);

  // 앱 시작 시 치료사 목록과 설정을 미리 로드 (탭 전환 시 즉시 표시하기 위해)
  useEffect(() => {
    if (!initialLoadDone) {
      Promise.allSettled([
        loadTherapists(),
        loadManualTherapists(),
        loadShockwaveSettings(),
      ]).then(() => setInitialLoadDone(true));
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 근무표 달력 주차별 슬롯 수 설정 로드
  const loadCalendarSlotSettings = useCallback(async (year, month, options = {}) => {
    const cacheKey = `${year}-${month}`;
    if (!options.force) {
      const cached = calendarSlotSettingsCacheRef.current.get(cacheKey);
      if (cached) {
        calendarSlotSettingsLoadRequestRef.current += 1;
        setCalendarSlotSettings(cached);
        return cached;
      }
    }
    const requestId = ++calendarSlotSettingsLoadRequestRef.current;
    const applyIfLatest = (value) => {
      if (calendarSlotSettingsLoadRequestRef.current === requestId) {
        setCalendarSlotSettings(value);
      }
    };
    try {
      const { data, error } = await withScheduleQueryTimeout(
        supabase
          .from('staff_calendar_settings')
          .select('*')
          .eq('year', year)
          .eq('month', month)
          .maybeSingle(),
        `staff_calendar_settings ${year}-${month}`
      );

      if (error) throw error;

      if (data) {
        const value = { year, month, week_slot_counts: data.week_slot_counts };
        calendarSlotSettingsCacheRef.current.set(cacheKey, value);
        applyIfLatest(value);
        return value;
      } else {
        // 이전 달 설정이 있으면 복사, 없으면 기본값
        const prevMonth = month === 1 ? 12 : month - 1;
        const prevYear = month === 1 ? year - 1 : year;
        const { data: prevData } = await withScheduleQueryTimeout(
          supabase
            .from('staff_calendar_settings')
            .select('week_slot_counts')
            .eq('year', prevYear)
            .eq('month', prevMonth)
            .maybeSingle(),
          `staff_calendar_settings previous ${prevYear}-${prevMonth}`
        );

        const defaults = prevData?.week_slot_counts || { '0': 6, '1': 6, '2': 6, '3': 6, '4': 6 };
        const value = { year, month, week_slot_counts: defaults };
        calendarSlotSettingsCacheRef.current.set(cacheKey, value);
        applyIfLatest(value);
        return value;
      }
    } catch (err) {
      console.error('Failed to load calendar slot settings:', err);
      const fallback = { year, month, week_slot_counts: { '0': 6, '1': 6, '2': 6, '3': 6, '4': 6 } };
      applyIfLatest(fallback);
      return fallback;
    }
  }, []);

  // 근무표 달력 주차별 슬롯 수 설정 저장
  const saveCalendarSlotSettings = useCallback(async (year, month, weekSlotCounts) => {
    const requestId = ++calendarSlotSettingsSaveRequestRef.current;
    try {
      const { error } = await supabase
        .from('staff_calendar_settings')
        .upsert({
          year,
          month,
          week_slot_counts: weekSlotCounts,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'year,month' });

      if (error) throw error;
      calendarSlotSettingsCacheRef.current.clear();
      const savedValue = { year, month, week_slot_counts: weekSlotCounts };
      calendarSlotSettingsCacheRef.current.set(`${year}-${month}`, savedValue);
      if (calendarSlotSettingsSaveRequestRef.current === requestId) {
        calendarSlotSettingsLoadRequestRef.current += 1;
        setCalendarSlotSettings(savedValue);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('clinic-staff-schedule-updated'));
      }
      return true;
    } catch (err) {
      console.error('Failed to save calendar slot settings:', err);
      return false;
    }
  }, []);

  // 충격파 스케줄러 환경설정 저장
  const saveShockwaveSettings = useCallback(async (newSettings) => {
    shockwaveSettingsLoadPromiseRef.current = null;
    const requestId = ++shockwaveSettingsSaveRequestRef.current;
    const { year: activeYear, month: activeMonth } = currentDateRef.current;
    const currentSettings = shockwaveSettingsRefCache.current;
    try {
      const nextUpdatedAt = new Date().toISOString();
      const { data: latestRow, error: latestSettingsError } = await supabase
        .from('shockwave_settings')
        .select('id, monthly_settlement_settings')
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (latestSettingsError) throw latestSettingsError;

      const targetId = latestRow?.id || newSettings.id || currentSettings?.id || '00000000-0000-0000-0000-000000000000';

      const oldInterval = currentSettings?.interval_minutes || 20;
      const newInterval = newSettings.interval_minutes;
      if (oldInterval !== newInterval && Number.isFinite(oldInterval) && Number.isFinite(newInterval)) {
        console.info(
          '[ScheduleContext] shockwave interval setting changed. Migrating existing schedules to new interval...',
          { oldInterval, newInterval }
        );

        let allSchedules = [];
        let page = 0;
        let hasMore = true;
        while (hasMore) {
          const { data, error: fetchErr } = await supabase
            .from('shockwave_schedules')
            .select('*')
            .range(page * 1000, (page + 1) * 1000 - 1);
          if (fetchErr) throw fetchErr;
          if (data) allSchedules.push(...data);
          if (!data || data.length < 1000) hasMore = false;
          page++;
        }

        if (allSchedules.length > 0) {
          const updates = buildShockwaveIntervalRealignmentUpdates(allSchedules, newSettings);
          if (updates.length > 0) {
            const insertChunkSize = 200;
            
            // 1단계: UNIQUE 제약조건 충돌 방지를 위해 임시 격리 영역(row_index + 10000)으로 일시적 이동
            const tempUpdates = updates.map((item) => ({
              ...item,
              row_index: item.row_index + 10000,
            }));
            for (let i = 0; i < tempUpdates.length; i += insertChunkSize) {
              const chunk = tempUpdates.slice(i, i + insertChunkSize);
              const { error: tempUpsertErr } = await supabase
                .from('shockwave_schedules')
                .upsert(chunk, { onConflict: 'id' });
              if (tempUpsertErr) throw tempUpsertErr;
            }

            // 2단계: 최종 목적지인 원래의 새 row_index로 안전하게 이동
            for (let i = 0; i < updates.length; i += insertChunkSize) {
              const chunk = updates.slice(i, i + insertChunkSize);
              const { error: upsertErr } = await supabase
                .from('shockwave_schedules')
                .upsert(chunk, { onConflict: 'id' });
              if (upsertErr) throw upsertErr;
            }

            console.info(
              `[ScheduleContext] Successfully migrated ${updates.length} schedules to the new interval slots.`
            );
          }
        }
      }

      const basePayload = {
        id: targetId,
        start_time: newSettings.start_time,
        end_time: newSettings.end_time,
        interval_minutes: newSettings.interval_minutes,
        time_label_interval_minutes: newSettings.time_label_interval_minutes || newSettings.interval_minutes || 20,
        day_overrides: newSettings.day_overrides || {},
        date_overrides: newSettings.date_overrides || {},
        prescriptions: newSettings.prescriptions || ['F1.5', 'F/Rdc', 'F/R'],
        manual_therapy_prescriptions: newSettings.manual_therapy_prescriptions || ['40분', '60분'],
        prescription_prices: newSettings.prescription_prices || {
          'F1.5': 50000,
          'F/Rdc': 70000,
          'F/R': 80000,
        },
        incentive_percentage: newSettings.incentive_percentage ?? 7,
        manual_therapy_incentive_percentage: newSettings.manual_therapy_incentive_percentage ?? 0,
        frozen_columns: newSettings.frozen_columns || 6,
        prescription_colors: newSettings.prescription_colors || {},
        shortcuts: newSettings.shortcuts || {},
        manual_therapy_shortcuts: newSettings.manual_therapy_shortcuts || {},
        dose_tags: newSettings.dose_tags || {},
        manual_therapy_dose_tags: newSettings.manual_therapy_dose_tags || {},
        duration_minutes: newSettings.duration_minutes || {},
        manual_therapy_duration_minutes: newSettings.manual_therapy_duration_minutes || {},
        visit_line_break_prescriptions: newSettings.visit_line_break_prescriptions || [],
        manual_therapy_visit_line_break_prescriptions: newSettings.manual_therapy_visit_line_break_prescriptions || [],
        staff_schedule_block_rules: newSettings.staff_schedule_block_rules || {},
        updated_at: nextUpdatedAt
      };
      const mergedMonthlySettings = mergeMonthlySettingsPreservingDeviceProfiles(
        latestRow?.monthly_settlement_settings,
        newSettings.monthly_settlement_settings
      );
      const payload = {
        ...basePayload,
        monthly_settlement_settings: withSavedStaffDisplayRules({
          ...mergedMonthlySettings,
          __schedule_display: {
            ...(mergedMonthlySettings.__schedule_display || {}),
            time_label_interval_minutes: newSettings.time_label_interval_minutes || newSettings.interval_minutes || 20,
          },
        }, newSettings.staff_display_rules)
      };

      const { error } = await supabase
        .from('shockwave_settings')
        .upsert(payload, { onConflict: 'id' });

      if (error) {
        const message = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`;
        const missingOptionalColumn = /monthly_settlement_settings|staff_schedule_block_rules|dose_tags|manual_therapy_dose_tags|shortcuts|manual_therapy_shortcuts|duration_minutes|manual_therapy_duration_minutes|visit_line_break_prescriptions|manual_therapy_visit_line_break_prescriptions|time_label_interval_minutes|schema cache|column/i.test(message);
        if (!missingOptionalColumn) throw error;

        console.warn('Optional settings column is missing. Saving compatible global settings only.');
        const {
          staff_schedule_block_rules: _staff_schedule_block_rules,
          time_label_interval_minutes: _time_label_interval_minutes,
          shortcuts: _shortcuts,
          manual_therapy_shortcuts: _manual_therapy_shortcuts,
          dose_tags: _dose_tags,
          manual_therapy_dose_tags: _manual_therapy_dose_tags,
          duration_minutes: _duration_minutes,
          manual_therapy_duration_minutes: _manual_therapy_duration_minutes,
          visit_line_break_prescriptions: _visit_line_break_prescriptions,
          manual_therapy_visit_line_break_prescriptions: _manual_therapy_visit_line_break_prescriptions,
          ...compatiblePayload
        } = payload;
        const { error: retryError } = await supabase
          .from('shockwave_settings')
          .upsert(compatiblePayload, { onConflict: 'id' });
        if (retryError) throw retryError;
      }
      if (shockwaveSettingsSaveRequestRef.current === requestId) {
        shockwaveSettingsLoadRequestRef.current += 1;
        const updatedSettings = applyScheduleDeviceSettings({
          ...newSettings,
          id: targetId,
          monthly_settlement_settings: payload.monthly_settlement_settings,
          updated_at: nextUpdatedAt,
        });
        
        // 태그 명칭 또는 처방별 시간(duration) 변경에 따른 일괄 동기화 마이그레이션 실행
        try {
          const oldSettings = currentSettings;
          if (oldSettings) {
            const oldScheduleConfig = getPrescriptionScheduleSettings(oldSettings, activeYear, activeMonth);
            const newScheduleConfig = getPrescriptionScheduleSettings(newSettings, activeYear, activeMonth);
            const tagMappings = [];
            const nextPrescriptionsAll = newScheduleConfig.schedulerPrescriptions?.all || [];
            const activeRemainingTagSet = new Set(
              Object.values(newScheduleConfig.doseTags || {})
                .map((tag) => String(tag || '').trim().toUpperCase())
                .filter(Boolean)
            );

            nextPrescriptionsAll.forEach((prescription) => {
              const oldT = oldScheduleConfig.doseTags?.[prescription];
              const newT = newScheduleConfig.doseTags?.[prescription];
              if (oldT && newT && oldT !== newT) {
                tagMappings.push({ prescription, oldTag: oldT, newTag: newT });
              }
            });

            if (tagMappings.length > 0) {
              const { data: schedules, error: fetchErr } = await supabase
                .from('shockwave_schedules')
                .select('*')
                .eq('year', activeYear)
                .eq('month', activeMonth);

              if (!fetchErr && schedules && schedules.length > 0) {
                const updatedSchedules = [];

                for (const s of schedules) {
                  let contentChanged = false;
                  let nextContent = s.content || '';
                  const rowPrescriptionKey = normalizePrescriptionGroupKey(s.prescription);

                  for (const mapping of tagMappings) {
                    const mappingPrescriptionKey = normalizePrescriptionGroupKey(mapping.prescription);
                    if (rowPrescriptionKey) {
                      if (rowPrescriptionKey !== mappingPrescriptionKey) continue;
                    } else if (activeRemainingTagSet.has(String(mapping.oldTag || '').trim().toUpperCase())) {
                      continue;
                    }
                    const escapedOld = mapping.oldTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const regex = new RegExp(`([^/\\d\\s]+)${escapedOld}(\\s*\\(-?\\d*\\)|\\s*\\*)?$`, 'u');
                    if (regex.test(nextContent)) {
                      nextContent = nextContent.replace(regex, `$1${mapping.newTag}$2`);
                      contentChanged = true;
                    }
                  }

                  if (contentChanged) {
                    let targetRowSpan = 1;
                    const slotMinutes = newSettings.interval_minutes || 10;
                    const duration = Number(newScheduleConfig.durationMinutesMap?.[s.prescription]) || 0;

                    if (duration > 0) {
                      targetRowSpan = Math.ceil(duration / slotMinutes);
                    }
                    
                    if (slotMinutes === 10 && nextContent.trim() && nextContent.trim() !== '\u200B') {
                      targetRowSpan = Math.max(2, targetRowSpan);
                    }

                    const nextMergeSpan = {
                      ...(s.merge_span || { rowSpan: 1, colSpan: 1, mergedInto: null }),
                      rowSpan: targetRowSpan
                    };

                    updatedSchedules.push({
                      ...s,
                      content: nextContent,
                      merge_span: nextMergeSpan
                    });
                  }
                }

                if (updatedSchedules.length > 0) {
                  const upsertPayload = updatedSchedules.map(item => {
                    const copy = { ...item };
                    delete copy.created_at;
                    copy.updated_at = new Date().toISOString();
                    return copy;
                  });

                  await supabase
                    .from('shockwave_schedules')
                    .upsert(upsertPayload, { onConflict: 'year,month,week_index,day_index,row_index,col_index' });
                }
              }
            }
          }
        } catch (migrationErr) {
          console.error('Failed to run scheduler cell tag migration:', migrationErr);
        }

        // Ref 캐시도 즉시 갱신
        shockwaveSettingsRefCache.current = updatedSettings;
        shockwaveSettingsLoadedRef.current = true;
        setShockwaveSettings(updatedSettings);
        setShockwaveSettingsLoaded(true);
      }
      
      // 설정 저장 완료 후 즉시 서버에서 메모를 강제 리로드하여 로컬 캐시를 동기화
      loadCacheRef.current.shockwaveMemos = null;
      shockwaveScheduleCacheVersionRef.current += 1;
      shockwaveMemoViewCacheRef.current.clear();
      shockwaveMemoViewVersionRef.current.clear();
      shockwaveMemoViewLoadPromisesRef.current.clear();
      shockwaveRawMonthRowsCacheRef.current.clear();
      shockwaveRawMonthRowsLoadPromisesRef.current.clear();
      loadShockwaveMemosRef.current?.(activeYear, activeMonth, { force: true });
      scheduleShockwaveNavigationPreload(250);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('clinic-stats-cache-invalidate'));
      }

      return true;
    } catch (err) {
      console.error('Failed to save shockwave settings:', err);
      return false;
    }
  }, [scheduleShockwaveNavigationPreload]);

  const advanceKnownScheduleServerUpdatedAt = useCallback((updatedAt) => {
    if (!updatedAt) return;
    const candidateMs = new Date(updatedAt).getTime();
    if (!Number.isFinite(candidateMs)) return;
    const currentMs = lastKnownScheduleServerUpdatedAtRef.current
      ? new Date(lastKnownScheduleServerUpdatedAtRef.current).getTime()
      : 0;
    if (!Number.isFinite(currentMs) || candidateMs > currentMs) {
      lastKnownScheduleServerUpdatedAtRef.current = updatedAt;
    }
  }, []);

  const applyLocalShockwaveRawCacheUpdates = useCallback((upsertedItems = [], removedItems = []) => {
    const mutateMonthCache = (item, remove) => {
      const itemYear = Number(item?.year);
      const itemMonth = Number(item?.month);
      if (!Number.isFinite(itemYear) || !Number.isFinite(itemMonth)) return;
      if (item?.updated_at && isCurrentScheduleMonth(itemYear, itemMonth)) {
        advanceKnownScheduleServerUpdatedAt(item.updated_at);
      }
      const rawCacheKey = getShockwaveRawMonthCacheKey(itemYear, itemMonth);
      const cachedRows = shockwaveRawMonthRowsCacheRef.current.get(rawCacheKey);
      if (!Array.isArray(cachedRows)) return;
      const nextRows = updateCachedScheduleRowsFromRealtime(cachedRows, item, { remove });
      if (nextRows !== cachedRows && Array.isArray(nextRows)) {
        rememberShockwaveRawMonthCache(shockwaveRawMonthRowsCacheRef, rawCacheKey, nextRows);
      }
    };

    (Array.isArray(upsertedItems) ? upsertedItems : []).forEach((item) => mutateMonthCache(item, false));
    (Array.isArray(removedItems) ? removedItems : []).forEach((item) => mutateMonthCache(item, true));

    loadCacheRef.current.shockwaveMemos = null;
    shockwaveScheduleCacheVersionRef.current += 1;
    shockwaveMemoViewCacheRef.current.clear();
    shockwaveMemoViewVersionRef.current.clear();
    shockwaveMemoViewLoadPromisesRef.current.clear();
    shockwaveRawMonthRowsLoadPromisesRef.current.clear();
    scheduleShockwaveNavigationPreload(250);
  }, [advanceKnownScheduleServerUpdatedAt, isCurrentScheduleMonth, scheduleShockwaveNavigationPreload]);

  const persistHiddenMergedScheduleRelocation = useCallback((payload) => {
    const visiblePayload = (Array.isArray(payload) ? payload : []).filter(Boolean);
    if (visiblePayload.length === 0) return;

    const canonicalPayload = visiblePayload
      .map((item) => canonicalizeShockwaveScheduleItemDate(item))
      .filter(Boolean)
      .map((item) => ({
        year: item.year,
        month: item.month,
        week_index: item.week_index,
        day_index: item.day_index,
        row_index: item.row_index,
        col_index: item.col_index,
        content: item.content || '',
        bg_color: item.bg_color || null,
        merge_span: item.merge_span || { rowSpan: 1, colSpan: 1, mergedInto: null },
        prescription: item.prescription || null,
        body_part: item.body_part || null,
      }));
    if (canonicalPayload.length === 0) return;

    const signature = canonicalPayload
      .map((item) => (
        `${getShockwaveScheduleFullCellKey(item)}:${String(item.content || '')}:${JSON.stringify(item.merge_span || {})}`
      ))
      .sort()
      .join('|');
    if (!signature || hiddenMergedScheduleRelocationWriteRef.current.has(signature)) return;

    hiddenMergedScheduleRelocationWriteRef.current.add(signature);
    const writeKeys = visiblePayload.map((item) => getShockwaveScheduleCellKey(item));

    enqueueShockwaveWrite(writeKeys, async () => {
      const relocationTargets = canonicalPayload.filter((item) => (
        getHiddenMergedRelocationSourceKey(item) && String(item.content || '').trim()
      ));
      let safePayload = canonicalPayload;

      if (relocationTargets.length > 0) {
        const currentByFullKey = new Map();
        const monthKeys = Array.from(new Set(
          relocationTargets.map((item) => `${item.year}-${item.month}`)
        ));

        for (const monthKey of monthKeys) {
          const [targetYear, targetMonth] = monthKey.split('-').map(Number);
          if (!Number.isFinite(targetYear) || !Number.isFinite(targetMonth)) continue;
          const rows = await fetchShockwaveScheduleRowsForMonth({ year: targetYear, month: targetMonth });
          rows.forEach((row) => {
            currentByFullKey.set(getShockwaveScheduleFullCellKey(row), row);
          });
        }

        const blockedSourceFullKeys = new Set();
        relocationTargets.forEach((target) => {
          const current = currentByFullKey.get(getShockwaveScheduleFullCellKey(target));
          const sourceKey = getHiddenMergedRelocationSourceKey(target);
          const isSameRelocation = getHiddenMergedRelocationSourceKey(current) === sourceKey;
          if (current && hasShockwaveScheduleVisiblePayload(current) && !isSameRelocation) {
            blockedSourceFullKeys.add(`${target.year}-${target.month}-${sourceKey}`);
          }
        });

        if (blockedSourceFullKeys.size > 0) {
          safePayload = canonicalPayload.filter((item) => {
            const sourceKey = getHiddenMergedRelocationSourceKey(item);
            if (sourceKey) return !blockedSourceFullKeys.has(`${item.year}-${item.month}-${sourceKey}`);
            return !blockedSourceFullKeys.has(getShockwaveScheduleFullCellKey(item));
          });
        }
      }

      if (safePayload.length === 0) return true;

      const updatedAt = new Date().toISOString();
      const upsertPayload = safePayload.map((item) => ({
        ...item,
        updated_at: updatedAt,
      }));
      const { error } = await supabase
        .from('shockwave_schedules')
        .upsert(upsertPayload, { onConflict: 'year,month,week_index,day_index,row_index,col_index' });

      if (error) throw error;

      applyLocalShockwaveRawCacheUpdates(upsertPayload, []);
      return true;
    })
      .catch((err) => {
        console.error('Failed to persist hidden merged schedule relocation:', err);
      })
      .finally(() => {
        hiddenMergedScheduleRelocationWriteRef.current.delete(signature);
      });
  }, [applyLocalShockwaveRawCacheUpdates, enqueueShockwaveWrite]);

  const loadShockwaveRawMonthRows = useCallback(async (target, options = {}) => {
    const cacheKey = getShockwaveRawMonthCacheKey(target.year, target.month);
    if (!options.force) {
      const cachedRows = shockwaveRawMonthRowsCacheRef.current.get(cacheKey);
      if (cachedRows) return cachedRows;
    }

    const pendingRows = shockwaveRawMonthRowsLoadPromisesRef.current.get(cacheKey);
    if (pendingRows) {
      return pendingRows;
    }

    let rowsPromise;
    const cacheVersion = shockwaveScheduleCacheVersionRef.current;
    rowsPromise = (async () => {
      let lastError = null;
      for (let attempt = 0; attempt <= SHOCKWAVE_MONTH_LOAD_RETRY_COUNT; attempt += 1) {
        try {
          const rows = await fetchShockwaveScheduleRowsForMonth(target);
          if (shockwaveScheduleCacheVersionRef.current === cacheVersion) {
            rememberShockwaveRawMonthCache(shockwaveRawMonthRowsCacheRef, cacheKey, rows);
          }
          if (isCurrentScheduleMonth(Number(target.year), Number(target.month)) && Array.isArray(rows)) {
            rows.forEach((row) => {
              if (row?.updated_at) advanceKnownScheduleServerUpdatedAt(row.updated_at);
            });
          }
          return rows;
        } catch (err) {
          lastError = err;
          if (attempt < SHOCKWAVE_MONTH_LOAD_RETRY_COUNT) {
            await waitForShockwaveMonthRetry();
          }
        }
      }
      throw lastError;
    })().finally(() => {
      if (shockwaveRawMonthRowsLoadPromisesRef.current.get(cacheKey) === rowsPromise) {
        shockwaveRawMonthRowsLoadPromisesRef.current.delete(cacheKey);
      }
    });

    shockwaveRawMonthRowsLoadPromisesRef.current.set(cacheKey, rowsPromise);
    return rowsPromise;
  }, [advanceKnownScheduleServerUpdatedAt, isCurrentScheduleMonth]);

  const syncShockwaveRealtimeCaches = useCallback((item, options = {}) => {
    const itemYear = Number(item?.year);
    const itemMonth = Number(item?.month);
    const hasTargetMonth =
      item?.year !== undefined &&
      item?.year !== null &&
      item?.month !== undefined &&
      item?.month !== null &&
      Number.isFinite(itemYear) &&
      Number.isFinite(itemMonth);
    const rawCacheKey = hasTargetMonth
      ? getShockwaveRawMonthCacheKey(itemYear, itemMonth)
      : null;
    const rawCacheEntries = rawCacheKey
      ? [[rawCacheKey, shockwaveRawMonthRowsCacheRef.current.get(rawCacheKey)]]
      : Array.from(shockwaveRawMonthRowsCacheRef.current.entries());
    const updatedRawCaches = [];

    rawCacheEntries.forEach(([cacheKey, cachedRows]) => {
      const nextRows = updateCachedScheduleRowsFromRealtime(cachedRows, item, {
        remove: options.remove === true,
      });
      if (nextRows === cachedRows || !Array.isArray(nextRows)) return;
      updatedRawCaches.push([cacheKey, nextRows]);
    });

    if (options.affectsCurrentView !== true && updatedRawCaches.length === 0) {
      return false;
    }

    const hadPendingViewLoad = shockwaveMemoViewLoadPromisesRef.current.size > 0;
    loadCacheRef.current.shockwaveMemos = null;
    shockwaveScheduleCacheVersionRef.current += 1;
    shockwaveMemoViewCacheRef.current.clear();
    shockwaveMemoViewVersionRef.current.clear();
    shockwaveMemoViewLoadPromisesRef.current.clear();
    shockwaveRawMonthRowsLoadPromisesRef.current.clear();

    updatedRawCaches.forEach(([cacheKey, nextRows]) => {
      rememberShockwaveRawMonthCache(
        shockwaveRawMonthRowsCacheRef,
        cacheKey,
        nextRows
      );
    });
    scheduleShockwaveNavigationPreload();

    if (hadPendingViewLoad || shockwaveRealtimeReloadTimerRef.current) {
      if (shockwaveRealtimeReloadTimerRef.current) {
        clearTimeout(shockwaveRealtimeReloadTimerRef.current);
      }
      shockwaveRealtimeReloadTimerRef.current = setTimeout(() => {
        shockwaveRealtimeReloadTimerRef.current = null;
        const { year, month } = currentDateRef.current;
        Promise.resolve(loadShockwaveMemosRef.current?.(year, month, {
          force: true,
          silent: true,
          skipLocalRecovery: options.remove === true,
        })).catch((error) => {
          console.error('Failed to restart shockwave month loading after realtime sync:', error);
        });
      }, SHOCKWAVE_REALTIME_RELOAD_DEBOUNCE_MS);
    }

    return true;
  }, [scheduleShockwaveNavigationPreload]);

  const buildShockwaveMemoViewSnapshot = useCallback((year, month, rows, options = {}) => {
    const visibleRows = mapShockwaveRowsToVisibleRows(
      rows,
      year,
      month,
      shouldKeepShockwaveMemo,
      shockwaveSettingsRefCache.current
    );
    const relocation = relocateHiddenMergedScheduleRows(visibleRows, {
      rowCount: getShockwaveScheduleBaseRowCount(shockwaveSettingsRefCache.current, year, month),
    });
    const memoMap = buildShockwaveMemoMapFromVisibleRows(
      relocation.rows,
      shouldKeepShockwaveMemo
    );
    const reconciledMemoMap = options.reconcileCurrentWrites === true
      ? reconcileLoadedShockwaveMemosWithLocalWrites(memoMap, year, month)
      : memoMap;
    const recoveredMemoMap = options.skipLocalRecovery === true
      ? reconciledMemoMap
      : mergeLoadedShockwaveMemosWithLocalRecovery(year, month, reconciledMemoMap);

    return {
      memoMap: recoveredMemoMap,
      relocationPayload: relocation.payload,
    };
  }, [
    mergeLoadedShockwaveMemosWithLocalRecovery,
    reconcileLoadedShockwaveMemosWithLocalWrites,
    shouldKeepShockwaveMemo,
  ]);

  useEffect(() => {
    buildShockwaveMemoViewSnapshotRef.current = buildShockwaveMemoViewSnapshot;
    persistHiddenMergedScheduleRelocationRef.current = persistHiddenMergedScheduleRelocation;
  }, [buildShockwaveMemoViewSnapshot, persistHiddenMergedScheduleRelocation]);

  // 충격파 스케줄 로드 (실제 완료 기준 캐시 + 중복 요청 공유)
  const loadShockwaveMemos = useCallback(async (year, month, options = {}) => {
    const cacheKey = getShockwaveMemoViewCacheKey(year, month);
    const applyRowsToView = (rows) => {
      const snapshot = buildShockwaveMemoViewSnapshot(
        year,
        month,
        rows,
        {
          reconcileCurrentWrites: true,
          skipLocalRecovery: options.skipLocalRecovery === true,
        }
      );
      rememberShockwaveMemoViewCache(
        shockwaveMemoViewCacheRef,
        shockwaveMemoViewVersionRef,
        cacheKey,
        snapshot.memoMap,
        shockwaveScheduleCacheVersionRef.current
      );
      if (snapshot.relocationPayload.length > 0) {
        persistHiddenMergedScheduleRelocation(snapshot.relocationPayload);
      }
      return snapshot.memoMap;
    };

    const applyMemoMapIfLatest = (memoMap) => {
      const isCurrent =
        currentDateRef.current.year === year &&
        currentDateRef.current.month === month;

      if (!isCurrent) {
        return false;
      }

      loadCacheRef.current.shockwaveMemos = cacheKey;
      shockwaveMemosRef.current = memoMap;
      shockwaveMemosLoadedKeyRef.current = cacheKey;
      setShockwaveMemosLoadedKey(cacheKey);
      setShockwaveMemos(memoMap);
      return true;
    };

    const cachedMemoMap = options.force ? null : readShockwaveMemoViewCache(
      shockwaveMemoViewCacheRef,
      shockwaveMemoViewVersionRef,
      cacheKey,
      shockwaveScheduleCacheVersionRef.current
    );
    if (cachedMemoMap) {
      const targets = getVisibleShockwaveScheduleMonths(year, month);
      const collectCachedRows = () => {
        return collectVisibleScheduleMonthRows(targets, year, month, (target) => {
          const rawCacheKey = getShockwaveRawMonthCacheKey(target.year, target.month);
          return shockwaveRawMonthRowsCacheRef.current.get(rawCacheKey);
        });
      };

      // 완성된 화면 캐시는 즉시 그대로 사용한다. 원시 행을 다시 조립하면
      // 데이터가 많은 현재 달로 복귀할 때 같은 화면을 연속 두 번 렌더링하게 된다.
      applyMemoMapIfLatest(cachedMemoMap);

      const { missingTargets } = collectCachedRows();
      if (missingTargets.length > 0) {
        const viewLoadCacheVersion = shockwaveScheduleCacheVersionRef.current;
        Promise.allSettled(missingTargets.map((target) => loadShockwaveRawMonthRows(target)))
          .then((results) => {
            if (
              currentDateRef.current.year !== year ||
              currentDateRef.current.month !== month ||
              shockwaveScheduleCacheVersionRef.current !== viewLoadCacheVersion
            ) {
              return;
            }

            results.forEach((result, index) => {
              if (result.status === 'rejected') {
                const target = missingTargets[index];
                console.warn(
                  `Failed to refresh cached shockwave view ${target.year}-${target.month}.`,
                  result.reason
                );
              }
            });

            const completedRows = collectCachedRows();
            if (!completedRows.isComplete) {
              console.warn(
                `Cached shockwave view ${cacheKey} remains unchanged because visible month rows are incomplete.`
              );
              return;
            }
            applyMemoMapIfLatest(applyRowsToView(completedRows.rows));
          })
          .catch((error) => {
            console.warn('Failed to refresh cached shockwave view:', error);
          });
      }

      return cachedMemoMap;
    }
    if (!options.force && loadCacheRef.current.shockwaveMemos === cacheKey) {
      setShockwaveMemosLoadedKey(cacheKey);
      return shockwaveMemosRef.current;
    }

    const pendingLoad = shockwaveMemoViewLoadPromisesRef.current.get(cacheKey);
    if (pendingLoad) return pendingLoad;

    const requestId = ++shockwaveMemosLoadRequestRef.current;
    const shouldTrackLoading = options.silent !== true;

    if (shouldTrackLoading) beginLoading();
    let loadPromise;
    loadPromise = (async () => {
      try {
        await waitForShockwaveWrites();

        const targets = getVisibleShockwaveScheduleMonths(year, month);
        const viewLoadCacheVersion = shockwaveScheduleCacheVersionRef.current;
        const [results] = await Promise.all([
          Promise.allSettled(targets.map((target) => (
            loadShockwaveRawMonthRows(target, { force: options.force === true })
          ))),
          shockwaveSettingsLoadedRef.current ? Promise.resolve(shockwaveSettingsRefCache.current) : loadShockwaveSettings(),
        ]);

        const isCurrent =
          currentDateRef.current.year === year &&
          currentDateRef.current.month === month;

        if (!isCurrent) {
          return null;
        }
        if (shockwaveScheduleCacheVersionRef.current !== viewLoadCacheVersion) {
          return shockwaveMemosRef.current;
        }

        results.forEach((result, index) => {
          if (result.status === 'rejected') {
            const target = targets[index];
            console.warn(
              `Failed to load visible shockwave month ${target.year}-${target.month}; checking the previous raw cache.`,
              result.reason
            );
          }
        });

        const completedRows = collectVisibleScheduleMonthRows(
          targets,
          year,
          month,
          (target) => {
            const rawCacheKey = getShockwaveRawMonthCacheKey(target.year, target.month);
            return shockwaveRawMonthRowsCacheRef.current.get(rawCacheKey);
          }
        );
        if (!completedRows.isComplete) {
          const missingMonthKeys = completedRows.missingTargets
            .map((target) => `${target.year}-${target.month}`)
            .join(', ');
          throw new Error(
            `Visible shockwave schedule months are incomplete: ${missingMonthKeys || cacheKey}`
          );
        }

        const finalMemoMap = applyRowsToView(completedRows.rows);
        applyMemoMapIfLatest(finalMemoMap);
        return finalMemoMap;
      } catch (err) {
        console.error('Failed to load shockwave memos:', err);
        const fallbackMemoMap = readShockwaveMemoViewCache(
          shockwaveMemoViewCacheRef,
          shockwaveMemoViewVersionRef,
          cacheKey,
          shockwaveScheduleCacheVersionRef.current
        );
        if (fallbackMemoMap && shockwaveMemosLoadRequestRef.current === requestId) {
          loadCacheRef.current.shockwaveMemos = cacheKey;
          shockwaveMemosRef.current = fallbackMemoMap;
          setShockwaveMemosLoadedKey(cacheKey);
          setShockwaveMemos(fallbackMemoMap);
          return fallbackMemoMap;
        }
        if (shockwaveMemosLoadRequestRef.current === requestId) {
          loadCacheRef.current.shockwaveMemos = null;
          if (options.force) {
            shockwaveMemoViewCacheRef.current.delete(cacheKey);
            shockwaveMemoViewVersionRef.current.delete(cacheKey);
          }
        }
        return null;
      } finally {
        if (shouldTrackLoading) endLoading();
        if (shockwaveMemoViewLoadPromisesRef.current.get(cacheKey) === loadPromise) {
          shockwaveMemoViewLoadPromisesRef.current.delete(cacheKey);
        }
      }
    })();

    shockwaveMemoViewLoadPromisesRef.current.set(cacheKey, loadPromise);
    return loadPromise;
  }, [waitForShockwaveWrites, loadShockwaveRawMonthRows, loadShockwaveSettings, beginLoading, endLoading, buildShockwaveMemoViewSnapshot, persistHiddenMergedScheduleRelocation]);

  const preloadShockwaveNavigationMonths = useCallback(async (year, month) => {
    const viewMonths = [0, -1, 1, -2, 2].map((delta) => shiftScheduleMonth(year, month, delta));
    const targets = collectUniqueScheduleMonthTargets(
      ...viewMonths.map((target) => (
        getVisibleShockwaveScheduleMonths(target.year, target.month)
      ))
    );
    const preloadCacheVersion = shockwaveScheduleCacheVersionRef.current;
    const missingTargets = targets.filter((target) => (
      !shockwaveRawMonthRowsCacheRef.current.has(
        getShockwaveRawMonthCacheKey(target.year, target.month)
      )
    ));

    const auxiliaryWindowMonths = [-3, -2, -1, 0, 1, 2, 3].map((delta) => shiftScheduleMonth(year, month, delta));
    const allPreloadMonths = collectUniqueScheduleMonthTargets(targets, auxiliaryWindowMonths);
    const missingTherapistTargets = allPreloadMonths.filter((target) => (
      !Array.isArray(monthlyTherapistsByMonthRef.current.shockwave?.[`${target.year}-${target.month}`])
    ));
    const missingStaffTargets = allPreloadMonths.filter((target) => (
      !loadedStaffMonthsRef.current.has(`${target.year}-${target.month}`)
    ));

    const [results, therapistResults, staffResults] = await Promise.all([
      Promise.allSettled(
        missingTargets.map((target) => loadShockwaveRawMonthRows(target))
      ),
      loadMonthlyTherapistRowsSharedRef.current && missingTherapistTargets.length > 0
        ? Promise.allSettled(
            missingTherapistTargets.map((target) => (
              loadMonthlyTherapistRowsSharedRef.current(target.year, target.month, 'shockwave')
            ))
          )
        : Promise.resolve([]),
      missingStaffTargets.length > 0
        ? Promise.allSettled(
            missingStaffTargets.map((target) => loadStaffMonthShared(target.year, target.month))
          )
        : Promise.resolve([]),
      loadHolidaysRangeShared(year, month, { commitState: false }).catch((err) => {
        console.warn('Failed to preload adjacent holidays:', err);
      }),
    ]);

    const fetchedTherapistEntries = [];
    therapistResults.forEach((result, index) => {
      if (result.status === 'fulfilled' && Array.isArray(result.value)) {
        const target = missingTherapistTargets[index];
        fetchedTherapistEntries.push([`${target.year}-${target.month}`, result.value]);
      }
    });
    if (fetchedTherapistEntries.length > 0) {
      monthlyTherapistsByMonthRef.current = {
        ...monthlyTherapistsByMonthRef.current,
        shockwave: {
          ...(monthlyTherapistsByMonthRef.current.shockwave || {}),
          ...Object.fromEntries(fetchedTherapistEntries),
        },
      };
    }

    const fulfilledStaffEntries = staffResults
      .filter((result) => result.status === 'fulfilled' && result.value)
      .map((result) => result.value);
    if (fulfilledStaffEntries.length > 0) {
      mergeLoadedStaffMonthResults(fulfilledStaffEntries, { commitState: false });
    }
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        const target = missingTargets[index];
        console.warn(
          `Failed to preload shockwave navigation month ${target.year}-${target.month}.`,
          result.reason
        );
      }
    });

    if (shockwaveScheduleCacheVersionRef.current !== preloadCacheVersion) {
      return results;
    }

    viewMonths.forEach((viewMonth) => {
      const viewCacheKey = getShockwaveMemoViewCacheKey(viewMonth.year, viewMonth.month);
      const existingView = readShockwaveMemoViewCache(
        shockwaveMemoViewCacheRef,
        shockwaveMemoViewVersionRef,
        viewCacheKey,
        preloadCacheVersion
      );
      if (existingView) return;

      const visibleTargets = getVisibleShockwaveScheduleMonths(viewMonth.year, viewMonth.month);
      const completedRows = collectVisibleScheduleMonthRows(
        visibleTargets,
        viewMonth.year,
        viewMonth.month,
        (target) => shockwaveRawMonthRowsCacheRef.current.get(
          getShockwaveRawMonthCacheKey(target.year, target.month)
        )
      );
      const snapshot = completedRows.isComplete
        ? buildShockwaveMemoViewSnapshot(
            viewMonth.year,
            viewMonth.month,
            completedRows.rows,
            {
              reconcileCurrentWrites: (
                currentDateRef.current.year === viewMonth.year &&
                currentDateRef.current.month === viewMonth.month
              ),
            }
          )
        : null;
      if (!canStorePreloadedScheduleView({
        expectedVersion: preloadCacheVersion,
        currentVersion: shockwaveScheduleCacheVersionRef.current,
        isComplete: completedRows.isComplete,
        hasRelocations: Boolean(snapshot?.relocationPayload?.length),
      })) {
        return;
      }

      rememberShockwaveMemoViewCache(
        shockwaveMemoViewCacheRef,
        shockwaveMemoViewVersionRef,
        viewCacheKey,
        snapshot.memoMap,
        preloadCacheVersion
      );
    });

    return results;
  }, [buildShockwaveMemoViewSnapshot, loadHolidaysRangeShared, loadShockwaveRawMonthRows, loadStaffMonthShared, mergeLoadedStaffMonthResults]);

  useEffect(() => {
    preloadShockwaveNavigationMonthsRef.current = preloadShockwaveNavigationMonths;
    return () => {
      if (preloadShockwaveNavigationMonthsRef.current === preloadShockwaveNavigationMonths) {
        preloadShockwaveNavigationMonthsRef.current = null;
      }
    };
  }, [preloadShockwaveNavigationMonths]);

  useEffect(() => {
    loadShockwaveMemosRef.current = loadShockwaveMemos;
  }, [loadShockwaveMemos]);

  const refreshCurrentScheduleFromServer = useCallback((reason = 'manual', options = {}) => {
    const now = Date.now();
    const minInterval = Number(options.minIntervalMs ?? 0);
    if (minInterval > 0 && now - lastBackgroundRefreshAtRef.current < minInterval) {
      return;
    }

    // A throttled focus event must not cancel an already queued reconnect.
    if (realtimeRefreshTimerRef.current) {
      clearTimeout(realtimeRefreshTimerRef.current);
    }

    realtimeRefreshTimerRef.current = setTimeout(() => {
      realtimeRefreshTimerRef.current = null;
      lastBackgroundRefreshAtRef.current = Date.now();
      const { year, month } = currentDateRef.current;
      if (options.includeStaff !== false) loadCacheRef.current.staffMemos = null;
      if (options.invalidateCache === true) {
        loadCacheRef.current.shockwaveMemos = null;
        shockwaveScheduleCacheVersionRef.current += 1;
        shockwaveMemoViewCacheRef.current.clear();
        shockwaveMemoViewVersionRef.current.clear();
        shockwaveMemoViewLoadPromisesRef.current.clear();
        if (options.invalidateCurrentMonthOnly === true) {
          const currentRawKey = getShockwaveRawMonthCacheKey(year, month);
          shockwaveRawMonthRowsCacheRef.current.delete(currentRawKey);
          shockwaveRawMonthRowsLoadPromisesRef.current.delete(currentRawKey);
        } else {
          shockwaveRawMonthRowsCacheRef.current.clear();
          shockwaveRawMonthRowsLoadPromisesRef.current.clear();
        }
        scheduleShockwaveNavigationPreload(250);
      }

      const tasks = [];
      const labels = [];
      if (options.includeShockwave !== false) {
        tasks.push(loadShockwaveMemos(year, month, {
          force: options.force === true,
          silent: options.silent !== false,
          skipLocalRecovery: options.skipLocalRecovery === true,
        }));
        labels.push('shockwave_schedules');
      }
      if (options.includeStaff !== false) {
        tasks.push(loadStaffMemos(year, month, {
          force: options.forceStaff === true || options.force === true,
          includeAdjacentMonths: true,
        }));
        labels.push('staff_schedules');
      }

      Promise.allSettled(tasks).then((results) => {
        results.forEach((result, index) => {
          if (result.status === 'rejected') {
            const target = labels[index] || 'schedule';
            console.error(`Failed to refresh ${target} after realtime ${reason}:`, result.reason);
          }
        });
      });
    }, Number(options.debounceMs ?? SHOCKWAVE_BACKGROUND_REFRESH_DEBOUNCE_MS));
  }, [loadShockwaveMemos, loadStaffMemos, scheduleShockwaveNavigationPreload]);

  useEffect(() => () => {
    if (realtimeRefreshTimerRef.current) {
      clearTimeout(realtimeRefreshTimerRef.current);
      realtimeRefreshTimerRef.current = null;
    }
    if (shockwaveRealtimeReloadTimerRef.current) {
      clearTimeout(shockwaveRealtimeReloadTimerRef.current);
      shockwaveRealtimeReloadTimerRef.current = null;
    }
  }, []);

  const isPollingScheduleUpdatesRef = useRef(false);
  const checkScheduleServerUpdates = useCallback(async () => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return;
    }
    if (isPollingScheduleUpdatesRef.current) return;
    isPollingScheduleUpdatesRef.current = true;

    try {
      const { year, month } = currentDateRef.current;
      const { data, error } = await supabase
        .from('shockwave_schedules')
        .select('updated_at')
        .eq('year', year)
        .eq('month', month)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!error && data?.updated_at) {
        const serverLatest = data.updated_at;
        const knownLatest = lastKnownScheduleServerUpdatedAtRef.current;

        if (!knownLatest) {
          lastKnownScheduleServerUpdatedAtRef.current = serverLatest;
        } else if (new Date(serverLatest).getTime() > new Date(knownLatest).getTime()) {
          lastKnownScheduleServerUpdatedAtRef.current = serverLatest;
          refreshCurrentScheduleFromServer('smart_poll', {
            force: true,
            invalidateCache: true,
            invalidateCurrentMonthOnly: true,
            includeStaff: false,
            debounceMs: 50,
          });
        }
      }

      if (scheduleChannelRef.current) {
        const state = scheduleChannelRef.current.state;
        if (state === 'errored' || state === 'timed_out' || state === 'closed') {
          scheduleChannelRef.current.subscribe();
        }
      }
    } catch {
      // 백그라운드 폴링 실패는 무시
    } finally {
      isPollingScheduleUpdatesRef.current = false;
    }
  }, [refreshCurrentScheduleFromServer]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;

    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        const state = scheduleChannelRef.current?.state;
        const isChannelDisconnected = state === 'errored' || state === 'timed_out' || state === 'closed';
        if (isChannelDisconnected) {
          scheduleChannelRef.current.subscribe();
          refreshCurrentScheduleFromServer('visibility', {
            force: true,
            invalidateCache: true,
            invalidateCurrentMonthOnly: true,
            minIntervalMs: SHOCKWAVE_BACKGROUND_REFRESH_MIN_INTERVAL_MS,
            debounceMs: 50,
          });
          return;
        }
        const now = Date.now();
        if (now - lastBackgroundRefreshAtRef.current >= SHOCKWAVE_BACKGROUND_REFRESH_MIN_INTERVAL_MS) {
          lastBackgroundRefreshAtRef.current = now;
          void checkScheduleServerUpdates();
        }
      }
    };
    const refreshWhenOnline = () => {
      if (scheduleChannelRef.current) {
        scheduleChannelRef.current.subscribe();
      }
      refreshCurrentScheduleFromServer('online', {
        force: true,
        invalidateCache: true,
        invalidateCurrentMonthOnly: true,
        debounceMs: 50,
      });
    };
    const refreshWhenFocused = () => {
      const now = Date.now();
      if (now - lastBackgroundRefreshAtRef.current >= SHOCKWAVE_BACKGROUND_REFRESH_MIN_INTERVAL_MS) {
        lastBackgroundRefreshAtRef.current = now;
        void checkScheduleServerUpdates();
      }
    };

    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('online', refreshWhenOnline);
    window.addEventListener('focus', refreshWhenFocused);

    return () => {
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      window.removeEventListener('online', refreshWhenOnline);
      window.removeEventListener('focus', refreshWhenFocused);
    };
  }, [checkScheduleServerUpdates, refreshCurrentScheduleFromServer]);

  // 충격파 스케줄 저장
  const saveShockwaveMemo = useCallback(async (year, month, weekIndex, dayIndex, rowIndex, colIndex, content, bg_color, merge_span, prescription, body_part, options = {}) => {
    const key = `${weekIndex}-${dayIndex}-${rowIndex}-${colIndex}`;
    const effectiveActionTimestamp = Number(options?.actionTimestamp) || nextScheduleMutationTimestamp();
    return enqueueShockwaveWrite([key], async () => {
      const previousMemo = shockwaveMemosRef.current[key];
      let writeStartedAtMs = 0;
      const visibleWriteItem = {
        year,
        month,
        week_index: weekIndex,
        day_index: dayIndex,
        row_index: rowIndex,
        col_index: colIndex,
      };
      const wasDeletedAfterWriteStarted = () => wasShockwaveScheduleItemDeletedAfter(
        visibleWriteItem,
        year,
        month,
        effectiveActionTimestamp
      );
      const isWriteStillCurrent = () => {
        if (wasDeletedAfterWriteStarted()) return false;
        const currentLocalWrite = localShockwaveWriteTimeRef.current.get(key);
        if (!currentLocalWrite || !writeStartedAtMs) return true;
        const currentLocalWriteMs = new Date(currentLocalWrite).getTime();
        return !Number.isFinite(currentLocalWriteMs) || currentLocalWriteMs <= writeStartedAtMs;
      };
      try {
      const optimisticMemo = shockwaveMemosRef.current[key] || {};
      const writeStampMs = nextScheduleMutationTimestamp();
      const nowStr = new Date(writeStampMs).toISOString();
      writeStartedAtMs = writeStampMs;
      let upsertData = {
        year, month, week_index: weekIndex, day_index: dayIndex, row_index: rowIndex, col_index: colIndex,
        content: content !== undefined ? content : optimisticMemo.content,
        updated_at: nowStr
      };
      lastWriteTimeRef.current.set(key, nowStr);
      localShockwaveWriteTimeRef.current.set(key, nowStr);
      if (bg_color !== undefined) upsertData.bg_color = bg_color;
      if (merge_span !== undefined) upsertData.merge_span = merge_span;
      if (prescription !== undefined) upsertData.prescription = prescription;
      if (body_part !== undefined) upsertData.body_part = body_part;

      let canonicalUpsertData = canonicalizeShockwaveScheduleItemDate(upsertData);
      const canonicalKey = `${canonicalUpsertData.week_index}-${canonicalUpsertData.day_index}-${canonicalUpsertData.row_index}-${canonicalUpsertData.col_index}`;
      if (
        wasDeletedAfterWriteStarted() &&
        shouldKeepShockwaveMemo(canonicalUpsertData)
      ) {
        return true;
      }

      if (shouldKeepShockwaveMemo(canonicalUpsertData)) {
        removeDeletedShockwaveScheduleItem(upsertData, year, month);
      } else if (!wasDeletedAfterWriteStarted()) {
        rememberDeletedShockwaveScheduleItem(upsertData, year, month, effectiveActionTimestamp);
      }

      setShockwaveMemos(prev => {
        const updated = { ...optimisticMemo, ...upsertData };
        return applyShockwaveMemoStateUpdate(prev, key, updated, shouldKeepShockwaveMemo);
      });

      let savedCanonicalMemo = null;

      if (!shouldKeepShockwaveMemo(canonicalUpsertData)) {
        const { error } = await supabase
          .from('shockwave_schedules')
          .delete()
          .eq('year', canonicalUpsertData.year)
          .eq('month', canonicalUpsertData.month)
          .eq('week_index', canonicalUpsertData.week_index)
          .eq('day_index', canonicalUpsertData.day_index)
          .eq('row_index', canonicalUpsertData.row_index)
          .eq('col_index', canonicalUpsertData.col_index);

        if (error) throw error;
        savedCanonicalMemo = canonicalUpsertData;
      } else {
        [canonicalUpsertData] = await protectExistingScheduleContent([canonicalUpsertData], { [canonicalKey]: optimisticMemo });

        const { data, error } = await supabase
          .from('shockwave_schedules')
          .upsert([canonicalUpsertData], {
            onConflict: 'year,month,week_index,day_index,row_index,col_index'
          })
          .select();

        if (error) throw error;
        savedCanonicalMemo = data?.find(d => (
          d.year === canonicalUpsertData.year &&
          d.month === canonicalUpsertData.month &&
          d.week_index === canonicalUpsertData.week_index &&
          d.day_index === canonicalUpsertData.day_index &&
          d.row_index === canonicalUpsertData.row_index &&
          d.col_index === canonicalUpsertData.col_index
        )) || { ...optimisticMemo, ...canonicalUpsertData };
      }

      const shouldKeepCanonical = shouldKeepShockwaveMemo(canonicalUpsertData);
      applyLocalShockwaveRawCacheUpdates(
        shouldKeepCanonical ? [savedCanonicalMemo] : [],
        shouldKeepCanonical ? [] : [savedCanonicalMemo]
      );
      if (wasDeletedAfterWriteStarted()) {
        return true;
      }
      const savedMemo = sanitizeShockwaveScheduleItemForDisplay(
        mapShockwaveScheduleItemToVisibleMonth(savedCanonicalMemo, year, month) ||
        { ...optimisticMemo, ...upsertData }
      );
      if (isWriteStillCurrent() && savedCanonicalMemo?.updated_at) {
        lastWriteTimeRef.current.set(key, savedCanonicalMemo.updated_at);
        localShockwaveWriteTimeRef.current.set(key, savedCanonicalMemo.updated_at);
      }
      const nextShockwaveMemos = { ...shockwaveMemosRef.current };
      if (shouldKeepShockwaveMemo(savedMemo)) nextShockwaveMemos[key] = savedMemo;
      else delete nextShockwaveMemos[key];
      
      if (isWriteStillCurrent() && isCurrentScheduleMonth(year, month)) {
        setShockwaveMemos(prev => {
          const next = { ...prev };
          if (shouldKeepShockwaveMemo(savedMemo)) next[key] = savedMemo;
          else delete next[key];
          return next;
        });
      }

      if (scheduleChannelRef.current && savedCanonicalMemo) {
        const action = shouldKeepShockwaveMemo(savedCanonicalMemo) ? 'upsert' : 'delete';
        scheduleChannelRef.current.send({
          type: 'broadcast',
          event: 'shockwave_memo_broadcast',
          payload: {
            action,
            items: action === 'upsert' ? [savedCanonicalMemo] : [],
            keys: [key],
            senderId: CLIENT_SESSION_ID,
            timestamp: Date.now(),
          },
        }).catch(() => {});
      }

      const weeks = generateShockwaveCalendar(canonicalUpsertData.year, canonicalUpsertData.month);
      const dayInfo = weeks[canonicalUpsertData.week_index]?.[canonicalUpsertData.day_index];
      const targetDateStr = dayInfo && dayInfo.isCurrentMonth && canonicalUpsertData.year === year && canonicalUpsertData.month === month
        ? `${dayInfo.year}-${String(dayInfo.month).padStart(2, '0')}-${String(dayInfo.day).padStart(2, '0')}`
        : null;

      if (targetDateStr) {
        scheduleStatsSyncForDates({
          year,
          month,
          dates: [targetDateStr],
          fallbackMemos: nextShockwaveMemos,
          defer: false,
        });
      }
      return true;
      } catch (err) {
        window.lastDbError = err;
        if (isWriteStillCurrent()) {
          setShockwaveMemos(prev => rollbackShockwaveMemoState(prev, { [key]: previousMemo }));
        }
        console.error('Failed to save shockwave memo:', err);
        return false;
      }
    });
  }, [shouldKeepShockwaveMemo, protectExistingScheduleContent, enqueueShockwaveWrite, isCurrentScheduleMonth, applyLocalShockwaveRawCacheUpdates, scheduleStatsSyncForDates]);

  // 다중 셀 동시 업데이트 (병합/병합해제 등)
  const saveShockwaveMemosBulk = useCallback(async (memosArray, options = {}) => {
    if (!memosArray || memosArray.length === 0) return true;
    const { deferStatsSync = false, skipStatsSync = false, shouldApplyClientState, actionTimestamp } = options || {};
    const effectiveActionTimestamp = Number(actionTimestamp) || nextScheduleMutationTimestamp();
    const targetKeys = memosArray.map((item) => `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`);

    return enqueueShockwaveWrite(targetKeys, async () => {
      let previousMemos = {};
      let writeStartedAtMs = 0;
      const canonicalMemosArrayRef = { current: new Map() };
      const canApplyClientState = () => (
        typeof shouldApplyClientState === 'function'
          ? shouldApplyClientState() !== false
          : true
      );
      const isKeyWriteStillCurrent = (key) => {
        if (!canApplyClientState()) return false;
        const sourceItem = canonicalMemosArrayRef.current?.get(key);
        if (
          sourceItem &&
          wasShockwaveScheduleItemDeletedAfter(
            sourceItem.visibleItem,
            sourceItem.visibleItem.year ?? currentYear,
            sourceItem.visibleItem.month ?? currentMonth,
            effectiveActionTimestamp
          )
        ) {
          return false;
        }
        const currentLocalWrite = localShockwaveWriteTimeRef.current.get(key);
        if (!currentLocalWrite || !writeStartedAtMs) return true;
        const currentLocalWriteMs = new Date(currentLocalWrite).getTime();
        return !Number.isFinite(currentLocalWriteMs) || currentLocalWriteMs <= writeStartedAtMs;
      };

      try {
      const writeStampMs = nextScheduleMutationTimestamp();
      const nowStr = new Date(writeStampMs).toISOString();
      writeStartedAtMs = writeStampMs;
      const currentMemosSnapshot = shockwaveMemosRef.current;
      const writeMemosArray = memosArray.filter((item) => {
        const canonicalItem = canonicalizeShockwaveScheduleItemDate(item);
        const hasActiveDelete = wasShockwaveScheduleItemDeletedAfter(
          item,
          item.year ?? currentYear,
          item.month ?? currentMonth,
          effectiveActionTimestamp
        );
        return !hasActiveDelete ||
          isIntentionalClearScheduleItem(canonicalItem) ||
          !shouldKeepShockwaveMemo(canonicalItem);
      });
      if (writeMemosArray.length === 0) return true;
      writeMemosArray.forEach((item) => {
        const canonicalItem = canonicalizeShockwaveScheduleItemDate(item);
        const itemYear = item.year ?? currentYear;
        const itemMonth = item.month ?? currentMonth;
        if (isIntentionalClearScheduleItem(canonicalItem)) {
          if (!wasShockwaveScheduleItemDeletedAfter(item, itemYear, itemMonth, effectiveActionTimestamp)) {
            rememberDeletedShockwaveScheduleItem(item, itemYear, itemMonth, effectiveActionTimestamp);
          }
        } else if (shouldKeepShockwaveMemo(canonicalItem)) {
          removeDeletedShockwaveScheduleItem(item, itemYear, itemMonth);
        }
      });
      const writeTargetKeys = writeMemosArray.map((item) => `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`);
      const optimisticSnapshot = buildOptimisticShockwaveMemos(
        currentMemosSnapshot,
        writeMemosArray,
        nowStr
      );
      previousMemos = optimisticSnapshot.previousMemos;
      if (canApplyClientState()) {
        writeTargetKeys.forEach((key) => lastWriteTimeRef.current.set(key, nowStr));
        writeTargetKeys.forEach((key) => localShockwaveWriteTimeRef.current.set(key, nowStr));
      }

      if (canApplyClientState()) {
        setShockwaveMemos(prev => applyShockwaveMemoStateUpdates(
          prev, optimisticSnapshot.optimisticMemos, shouldKeepShockwaveMemo
        ));
      }

      const canonicalMemosArray = writeMemosArray.map((item) => canonicalizeShockwaveScheduleItemDate(item));
      writeMemosArray.forEach((item, index) => {
        canonicalMemosArrayRef.current.set(writeTargetKeys[index], {
          visibleItem: item,
        });
      });
      const canonicalLocalSnapshot = { ...previousMemos };
      canonicalMemosArray.forEach((item, index) => {
        const originalKey = writeTargetKeys[index];
        const canonicalKey = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
        const localMemo = previousMemos[originalKey] || currentMemosSnapshot[originalKey];
        if (localMemo) canonicalLocalSnapshot[canonicalKey] = localMemo;
      });
      const intentionalClearKeys = new Set(canonicalMemosArray
        .filter((item) => item?.merge_span?.meta?.intentional_clear === true)
        .map((item) => `${item.year}-${item.month}-${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`));
      const guardedMemosArray = await protectExistingScheduleContent(canonicalMemosArray, canonicalLocalSnapshot);
      const sanitizedMemosArray = guardedMemosArray.map(({ merge_span, ...memo }) => {
        if (!merge_span?.meta?.intentional_clear) {
          return merge_span === undefined ? memo : { ...memo, merge_span };
        }
        const { intentional_clear: _intentionalClear, ...meta } = merge_span.meta;
        const nextMergeSpan = { ...merge_span };
        if (Object.keys(meta).length > 0) nextMergeSpan.meta = meta;
        else delete nextMergeSpan.meta;
        return { ...memo, merge_span: nextMergeSpan };
      });
      const clearPayloads = sanitizedMemosArray.filter((item) => {
        const key = `${item.year}-${item.month}-${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
        return intentionalClearKeys.has(key);
      });
      const upsertPayloads = sanitizedMemosArray.map(m => ({
        ...m,
        updated_at: new Date().toISOString()
      }));
      const deletePayloads = clearPayloads;

      let data = [];
      if (upsertPayloads.length > 0) {
        const { data: upsertData, error } = await supabase
          .from('shockwave_schedules')
          .upsert(
            upsertPayloads,
            { onConflict: 'year,month,week_index,day_index,row_index,col_index' }
          )
          .select();

        if (error) throw error;
        data = upsertData || [];
      }

      const viewRelevantData = [
        ...data,
        ...clearPayloads,
      ]
        .map((item) => sanitizeShockwaveScheduleItemForDisplay(
          mapShockwaveScheduleItemToVisibleMonth(item, currentYear, currentMonth)
        ))
        .filter(Boolean);
      const viewIntentionalClearKeys = new Set(
        clearPayloads
          .map((item) => mapShockwaveScheduleItemToVisibleMonth(item, currentYear, currentMonth))
          .filter(Boolean)
          .map((item) => `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`)
      );
      const currentViewRelevantData = canApplyClientState()
        ? viewRelevantData.filter((item) => {
            const key = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
            return isKeyWriteStillCurrent(key);
          })
        : [];
      applyLocalShockwaveRawCacheUpdates(
        data.length > 0 ? data : upsertPayloads,
        []
      );
      const nextShockwaveMemos = { ...shockwaveMemosRef.current };
      currentViewRelevantData.forEach(item => {
        const key = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
        if (item.updated_at) {
          lastWriteTimeRef.current.set(key, item.updated_at);
          localShockwaveWriteTimeRef.current.set(key, item.updated_at);
        }
        const merged = viewIntentionalClearKeys.has(key) ? item : { ...nextShockwaveMemos[key], ...item };
        if (shouldKeepShockwaveMemo(merged)) nextShockwaveMemos[key] = merged;
        else delete nextShockwaveMemos[key];
      });

      if (isCurrentScheduleMonth(currentYear, currentMonth)) {
        setShockwaveMemos(prev => {
          const next = { ...prev };
          currentViewRelevantData.forEach(item => {
            const key = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
            const merged = viewIntentionalClearKeys.has(key) ? item : { ...next[key], ...item };
            if (shouldKeepShockwaveMemo(merged)) next[key] = merged;
            else delete next[key];
          });
          return next;
        });
      }

      if (scheduleChannelRef.current) {
        if (currentViewRelevantData.length > 0) {
          scheduleChannelRef.current.send({
            type: 'broadcast',
            event: 'shockwave_memo_broadcast',
            payload: {
              action: 'upsert',
              items: currentViewRelevantData,
              senderId: CLIENT_SESSION_ID,
              timestamp: Date.now(),
            },
          }).catch(() => {});
        }
        if (deletePayloads.length > 0) {
          const delKeys = deletePayloads.map(d => `${d.week_index}-${d.day_index}-${d.row_index}-${d.col_index}`);
          scheduleChannelRef.current.send({
            type: 'broadcast',
            event: 'shockwave_memo_broadcast',
            payload: {
              action: 'delete',
              keys: delKeys,
              senderId: CLIENT_SESSION_ID,
              timestamp: Date.now(),
            },
          }).catch(() => {});
        }
      }

      const weeks = generateShockwaveCalendar(currentYear, currentMonth);
      const affectedDates = new Set();
      
      sanitizedMemosArray.forEach((item) => {
        if (item.year !== currentYear || item.month !== currentMonth) return;
        const dayInfo = weeks[item.week_index]?.[item.day_index];
        if (dayInfo && dayInfo.isCurrentMonth) {
          const dateStr = `${dayInfo.year}-${String(dayInfo.month).padStart(2, '0')}-${String(dayInfo.day).padStart(2, '0')}`;
          affectedDates.add(dateStr);
        }
      });

      if (!canApplyClientState()) {
        return true;
      }

      if (!skipStatsSync && affectedDates.size > 0) {
        scheduleStatsSyncForDates({
          year: currentYear,
          month: currentMonth,
          dates: affectedDates,
          fallbackMemos: nextShockwaveMemos,
          defer: Boolean(deferStatsSync),
        });
      }
      return true;
    } catch (err) {
      window.lastDbError = err;
      const currentRollbackMemos = Object.fromEntries(
        Object.entries(previousMemos).filter(([key]) => isKeyWriteStillCurrent(key))
      );
      if (Object.keys(currentRollbackMemos).length > 0) {
        setShockwaveMemos(prev => rollbackShockwaveMemoState(prev, currentRollbackMemos));
      }
      console.error('Failed to save bulk shockwave memos:', err);
      return false;
      }
    });
  }, [currentYear, currentMonth, shouldKeepShockwaveMemo, protectExistingScheduleContent, enqueueShockwaveWrite, isCurrentScheduleMonth, applyLocalShockwaveRawCacheUpdates, scheduleStatsSyncForDates]);

  const resolveMonthlyTherapistRows = useCallback(async (year, month, type = 'shockwave', options = {}) => {
    const { data, error } = await withScheduleQueryTimeout(
      supabase
        .from('shockwave_monthly_therapists')
        .select('*')
        .eq('year', year)
        .eq('month', month)
        .eq('type', type)
        .order('slot_index')
        .order('start_day'),
      `shockwave_monthly_therapists ${type} ${year}-${month}`
    );

    if (error) throw error;
    if (data && data.length > 0) return data;

    // 해당 월 데이터 없음 → 가장 최근 이전 월 설정을 상속 (최근 12개월만 스캔)
    const currentValue = year * 12 + month;
    const lookbackYear = year - 1;
    const { data: previousRows, error: prevError } = await withScheduleQueryTimeout(
      supabase
        .from('shockwave_monthly_therapists')
        .select('*')
        .eq('type', type)
        .gte('year', lookbackYear)
        .order('year', { ascending: false })
        .order('month', { ascending: false })
        .order('slot_index')
        .order('start_day')
        .limit(50),
      `shockwave_monthly_therapists previous ${type} ${year}-${month}`
    );

    const previousMonths = (previousRows || []).filter((item) => {
      const itemYear = Number(item.year);
      const itemMonth = Number(item.month);
      return itemYear * 12 + itemMonth < currentValue;
    });
    const inheritedValue = previousMonths.reduce((max, item) => {
      const value = Number(item.year) * 12 + Number(item.month);
      return Math.max(max, value);
    }, -Infinity);
    const prevData = previousMonths.filter((item) => {
      const value = Number(item.year) * 12 + Number(item.month);
      return value === inheritedValue;
    });

    if (!prevError && prevData.length > 0) {
      const slotMap = new Map();
      prevData.forEach((item) => {
        const existing = slotMap.get(item.slot_index);
        if (!existing || item.start_day > existing.start_day) {
          slotMap.set(item.slot_index, item);
        }
      });
      const lastDay = new Date(year, month, 0).getDate();
      return Array.from(slotMap.values()).map((item) => ({
        slot_index: item.slot_index,
        therapist_name: item.therapist_name,
        start_day: 1,
        end_day: lastDay,
        year,
        month,
        type,
      }));
    }

    // 이전 달도 없음 → 유형별 기본 치료사 목록에서 생성
    const lastDay = new Date(year, month, 0).getDate();
    let baseTherapists = type === 'manual_therapy'
      ? manualTherapistsRef.current
      : type === 'shinjang_spray'
        ? buildShinjangSprayDefaultTherapists({
          shockwaveTherapists: therapistsRef.current,
          manualTherapists: manualTherapistsRef.current,
        })
        : therapistsRef.current;
    if (!baseTherapists || baseTherapists.length === 0) {
      if (type === 'shinjang_spray') {
        const [shockwaveResult, manualResult] = await Promise.all([
          withScheduleQueryTimeout(
            supabase
              .from('shockwave_therapists')
              .select('*')
              .eq('is_active', true)
              .order('slot_index'),
            'shockwave_therapists shinjang monthly fallback'
          ),
          withScheduleQueryTimeout(
            supabase
              .from('manual_therapy_therapists')
              .select('*')
              .eq('is_active', true)
              .order('slot_index'),
            'manual_therapy_therapists shinjang monthly fallback'
          ),
        ]);
        const shockwaveRows = !shockwaveResult.error && Array.isArray(shockwaveResult.data)
          ? shockwaveResult.data
          : [];
        const manualRows = !manualResult.error && Array.isArray(manualResult.data)
          ? manualResult.data
          : [];
        baseTherapists = buildShinjangSprayDefaultTherapists({
          shockwaveTherapists: shockwaveRows,
          manualTherapists: manualRows,
        });
        if (options.updateRoster === true) {
          if (shockwaveRows.length > 0) setTherapists(shockwaveRows);
          if (manualRows.length > 0) setManualTherapists(manualRows);
        }
      } else {
        const tableName = type === 'manual_therapy' ? 'manual_therapy_therapists' : 'shockwave_therapists';
        const { data: defaultRows, error: defaultError } = await withScheduleQueryTimeout(
          supabase
            .from(tableName)
            .select('*')
            .eq('is_active', true)
            .order('slot_index'),
          `${tableName} monthly fallback`
        );

        if (!defaultError && Array.isArray(defaultRows)) {
          baseTherapists = defaultRows;
          if (options.updateRoster === true) {
            if (type === 'manual_therapy') setManualTherapists(defaultRows);
            else setTherapists(defaultRows);
          }
        }
      }
    }

    return (baseTherapists || []).map((t) => ({
      slot_index: t.slot_index,
      therapist_name: t.name || '',
      start_day: 1,
      end_day: lastDay,
      year,
      month,
      type,
    }));
  }, []);

  const loadMonthlyTherapistRowsShared = useCallback((year, month, type = 'shockwave') => {
    const loadKey = `${type}:${Number(year)}-${Number(month)}`;
    const pendingLoad = monthlyTherapistRowsLoadPromisesRef.current.get(loadKey);
    if (pendingLoad) return pendingLoad;

    let loadPromise;
    loadPromise = resolveMonthlyTherapistRows(year, month, type, { updateRoster: true })
      .finally(() => {
        if (monthlyTherapistRowsLoadPromisesRef.current.get(loadKey) === loadPromise) {
          monthlyTherapistRowsLoadPromisesRef.current.delete(loadKey);
        }
      });
    monthlyTherapistRowsLoadPromisesRef.current.set(loadKey, loadPromise);
    return loadPromise;
  }, [resolveMonthlyTherapistRows]);

  useEffect(() => {
    loadMonthlyTherapistRowsSharedRef.current = loadMonthlyTherapistRowsShared;
  }, [loadMonthlyTherapistRowsShared]);

  // 월별 치료사 설정 로드 (type: 'shockwave' | 'manual_therapy' | 'shinjang_spray')
  const loadMonthlyTherapists = useCallback(async (year, month, type = 'shockwave') => {
    const setter = type === 'manual_therapy'
      ? setMonthlyManualTherapists
      : type === 'shinjang_spray'
        ? setMonthlyShinjangSprayTherapists
        : setMonthlyTherapists;
    const loadKey = `${year}-${month}`;
    if (monthlyTherapistLoadKeysRef.current[type] === loadKey) {
      const currentList = type === 'manual_therapy'
        ? monthlyManualTherapistsRef.current
        : type === 'shinjang_spray'
          ? monthlyShinjangSprayTherapistsRef.current
          : monthlyTherapistsRef.current;
      if (Array.isArray(currentList)) {
        setMonthlyTherapistsMonthCache(year, month, type, currentList);
        return currentList;
      }
    }
    const cachedRows = monthlyTherapistsByMonthRef.current[type]?.[loadKey];
    const requestId = (monthlyTherapistLoadRequestRef.current[type] || 0) + 1;
    monthlyTherapistLoadRequestRef.current[type] = requestId;
    if (Array.isArray(cachedRows)) {
      setter(cachedRows);
      setMonthlyTherapistLoadedKey(type, loadKey);
      return cachedRows;
    }
    if (monthlyTherapistLoadKeysRef.current[type] !== loadKey) {
      setMonthlyTherapistLoadedKey(type, '');
      setter([]);
    }
    const applyIfLatest = (rows) => {
      if (monthlyTherapistLoadRequestRef.current[type] === requestId) {
        setter(rows);
        setMonthlyTherapistLoadedKey(type, loadKey);
      }
    };
    try {
      const rows = await loadMonthlyTherapistRowsShared(year, month, type);
      setMonthlyTherapistsMonthCache(year, month, type, rows);
      applyIfLatest(rows);
      return rows;
    } catch (err) {
      console.error(`Failed to load monthly therapists (${type}):`, err);
      applyIfLatest([]);
      return [];
    }
  }, [loadMonthlyTherapistRowsShared, setMonthlyTherapistLoadedKey, setMonthlyTherapistsMonthCache]);

  const loadVisibleMonthlyTherapists = useCallback(async (year, month, type = 'shockwave') => {
    const visibleKey = `${year}-${month}`;
    const requestId = (monthlyTherapistVisibleLoadRequestRef.current[type] || 0) + 1;
    monthlyTherapistVisibleLoadRequestRef.current[type] = requestId;
    const visibleMonths = getVisibleShockwaveScheduleMonths(year, month);
    const monthResults = await Promise.allSettled(visibleMonths.map(async (target) => {
      const monthKey = `${target.year}-${target.month}`;
      const cached = monthlyTherapistsByMonthRef.current[type]?.[monthKey];
      if (Array.isArray(cached)) return [monthKey, cached, false];
      const rows = await loadMonthlyTherapistRowsShared(target.year, target.month, type);
      return [monthKey, rows, true];
    }));
    const loadedEntries = monthResults.flatMap((result, index) => {
      if (result.status === 'fulfilled') return [result.value];
      const target = visibleMonths[index];
      const monthKey = `${target.year}-${target.month}`;
      const cached = monthlyTherapistsByMonthRef.current[type]?.[monthKey];
      console.warn(`Failed to load visible monthly therapists ${type} ${monthKey}; using cached or empty rows.`, result.reason);
      return Array.isArray(cached) ? [[monthKey, cached]] : [];
    });

    if (monthlyTherapistVisibleLoadRequestRef.current[type] !== requestId) {
      return monthlyTherapistsByMonthRef.current[type] || {};
    }

    const fetchedEntries = loadedEntries.filter((entry) => entry[2] === true);
    if (fetchedEntries.length > 0) {
      monthlyTherapistsByMonthRef.current = {
        ...monthlyTherapistsByMonthRef.current,
        [type]: {
          ...(monthlyTherapistsByMonthRef.current[type] || {}),
          ...Object.fromEntries(fetchedEntries.map(([monthKey, rows]) => [monthKey, rows])),
        },
      };
      // 인접 월 여러 건을 한 번에 반영해 큰 스케줄 표의 반복 렌더링을 피한다.
      setMonthlyTherapistsByMonth(monthlyTherapistsByMonthRef.current);
    }
    setMonthlyTherapistVisibleLoadedKey(type, visibleKey);
    return monthlyTherapistsByMonthRef.current[type];
  }, [loadMonthlyTherapistRowsShared, setMonthlyTherapistVisibleLoadedKey]);

  // 월별 치료사 설정 저장 (type: 'shockwave' | 'manual_therapy' | 'shinjang_spray')
  const saveMonthlyTherapists = useCallback(async (year, month, configs, type = 'shockwave') => {
    const setter = type === 'manual_therapy'
      ? setMonthlyManualTherapists
      : type === 'shinjang_spray'
        ? setMonthlyShinjangSprayTherapists
        : setMonthlyTherapists;
    const requestId = (monthlyTherapistSaveRequestRef.current[type] || 0) + 1;
    monthlyTherapistSaveRequestRef.current[type] = requestId;
    try {
      const savedConfigs = await saveMonthlyTherapistConfigs({
        supabaseClient: supabase,
        year,
        month,
        configs,
        type,
      });

      if (monthlyTherapistSaveRequestRef.current[type] === requestId) {
        const nextConfigs = savedConfigs.map((config) => ({ ...config }));
        monthlyTherapistLoadRequestRef.current[type] += 1;
        setter(nextConfigs);
        setMonthlyTherapistsMonthCache(year, month, type, nextConfigs);
        setMonthlyTherapistLoadedKey(type, `${year}-${month}`);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('clinic-stats-cache-invalidate'));
        }
      }
      return true;
    } catch (err) {
      console.error(`Failed to save monthly therapists (${type}):`, err);
      return false;
    }
  }, [setMonthlyTherapistLoadedKey, setMonthlyTherapistsMonthCache]);

  // 공지사항 로드/저장
  const loadNotices = useCallback(async (year = currentYear, month = currentMonth) => {
    const requestId = ++noticesLoadRequestRef.current;
    const monthPrefix = Number(year) * 10000 + Number(month) * 100;
    try {
      const { data, error } = await withScheduleQueryTimeout(
        supabase
          .from('notices')
          .select('*')
          .gte('slot_index', monthPrefix)
          .lt('slot_index', monthPrefix + 100)
          .order('slot_index'),
        `notices ${year}-${month}`
      );

      if (error) throw error;
      const normalized = (data || []).map((notice) => normalizeNoticeSlot(notice, year, month));
      if (noticesLoadRequestRef.current === requestId) {
        setNotices(normalized);
      }
      return normalized;
    } catch (err) {
      console.error('Failed to load notices:', err);
      return null;
    }
  }, [currentMonth, currentYear, normalizeNoticeSlot]);

  const saveNotice = useCallback(async (slotIndex, content, year = currentYear, month = currentMonth) => {
    const storageSlotIndex = getNoticeStorageSlot(year, month, slotIndex);
    const requestId = (noticeSaveRequestRef.current.get(storageSlotIndex) || 0) + 1;
    noticeSaveRequestRef.current.set(storageSlotIndex, requestId);
    const nextNotice = {
      slot_index: storageSlotIndex,
      content,
      updated_at: new Date().toISOString()
    };
    const displayNotice = normalizeNoticeSlot(nextNotice, year, month);
    try {
      setNotices((prev) => {
        const current = Array.isArray(prev) ? prev : [];
        const withoutSlot = current.filter((item) => item.slot_index !== slotIndex);
        return [...withoutSlot, displayNotice].sort((a, b) => Number(a.slot_index) - Number(b.slot_index));
      });

      const { error } = await supabase
        .from('notices')
        .upsert(nextNotice, { onConflict: 'slot_index' });

      if (error) throw error;
      if (noticeSaveRequestRef.current.get(storageSlotIndex) === requestId) {
        noticesLoadRequestRef.current += 1;
      }
      return true;
    } catch (err) {
      console.error('Failed to save notice:', err);
      return false;
    } finally {
      if (noticeSaveRequestRef.current.get(storageSlotIndex) === requestId) {
        noticeSaveRequestRef.current.delete(storageSlotIndex);
      }
    }
  }, [currentMonth, currentYear, getNoticeStorageSlot, normalizeNoticeSlot]);

  // Real-time synchronization
  useEffect(() => {
    const channel = supabase.channel(`schedule-realtime-${currentYear}-${currentMonth}`, {
      config: {
        broadcast: { self: false },
      },
    })
      .on(
        'broadcast',
        { event: 'shockwave_memo_broadcast' },
        (message) => {
          const payload = message?.payload;
          if (!payload || payload.senderId === CLIENT_SESSION_ID) return;

          if (payload.action === 'upsert' && Array.isArray(payload.items)) {
            payload.items.forEach((rawItem) => {
              const item = sanitizeShockwaveScheduleItemForDisplay(
                mapShockwaveScheduleItemToVisibleMonth(rawItem, currentYear, currentMonth)
              );
              if (!item) {
                syncShockwaveRealtimeCaches(rawItem);
                return;
              }
              const key = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
              if (shockwaveWriteQueueRef.current.has(key)) return;

              syncShockwaveRealtimeCaches(rawItem, { affectsCurrentView: true });
              if (item.updated_at) {
                lastWriteTimeRef.current.set(key, item.updated_at);
                lastKnownScheduleServerUpdatedAtRef.current = item.updated_at;
              }
              setShockwaveMemos(prev => applyRealtimeShockwaveMemoUpdate(prev, key, item, shouldKeepShockwaveMemo));
            });
          } else if (payload.action === 'delete' && Array.isArray(payload.keys)) {
            payload.keys.forEach((targetKey) => {
              if (shockwaveWriteQueueRef.current.has(targetKey)) return;
              setShockwaveMemos(prev => {
                if (!prev[targetKey]) return prev;
                const next = { ...prev };
                delete next[targetKey];
                return next;
              });
            });
          }
        }
      )
      .on(
        'broadcast',
        { event: 'staff_memo_broadcast' },
        (message) => {
          const payload = message?.payload;
          if (!payload || payload.senderId === CLIENT_SESSION_ID) return;
          if (payload.action === 'upsert' && payload.item) {
            const item = payload.item;
            const key = `${item.year}-${item.month}-${item.day}-${item.slot_index}`;
            if (!staffMemoSaveRequestRef.current.has(key)) {
              const normalizedItem = {
                ...item,
                content: normalizeStaffDeptNameSpacing(item.content || ''),
              };
              staffMemosRef.current = { ...staffMemosRef.current, [key]: normalizedItem };
              setStaffMemos(staffMemosRef.current);
            }
          } else if (payload.action === 'delete' && payload.targetKey) {
            const next = { ...staffMemosRef.current };
            delete next[payload.targetKey];
            staffMemosRef.current = next;
            setStaffMemos(next);
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('clinic-staff-schedule-updated'));
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'shockwave_schedules' },
        (payload) => {
          const eventKind = getScheduleRealtimePayloadKind(payload);
          if (eventKind === 'upsert') {
            const item = sanitizeShockwaveScheduleItemForDisplay(
              mapShockwaveScheduleItemToVisibleMonth(payload.new, currentYear, currentMonth)
            );
            if (!item) {
              syncShockwaveRealtimeCaches(payload.new);
              return;
            }
            const key = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
            if (shockwaveWriteQueueRef.current.has(key)) {
              return;
            }
            if (shouldIgnoreStaleShockwaveServerItem(key, item)) {
              return;
            }

            syncShockwaveRealtimeCaches(payload.new, { affectsCurrentView: true });
            if (item.updated_at) {
              lastWriteTimeRef.current.set(key, item.updated_at);
              lastKnownScheduleServerUpdatedAtRef.current = item.updated_at;
            }

            setShockwaveMemos(prev => applyRealtimeShockwaveMemoUpdate(prev, key, item, shouldKeepShockwaveMemo));
          } else if (eventKind === 'delete' && payload.old) {
            const deleteId = payload.old?.id;
            let targetKey = null;
            if (deleteId) {
              const currentMemos = shockwaveMemosRef.current || {};
              for (const [k, memo] of Object.entries(currentMemos)) {
                if (memo && memo.id === deleteId) {
                  targetKey = k;
                  break;
                }
              }
            }

            if (!targetKey) {
              const item = mapShockwaveScheduleItemToVisibleMonth(payload.old, currentYear, currentMonth);
              if (item) {
                targetKey = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
              }
            }

            if (targetKey) {
              if (shockwaveWriteQueueRef.current.has(targetKey)) return;

              syncShockwaveRealtimeCaches(payload.old, {
                remove: true,
                affectsCurrentView: true,
              });
              setShockwaveMemos(prev => {
                const next = { ...prev };
                delete next[targetKey];
                return next;
              });
            } else {
              syncShockwaveRealtimeCaches(payload.old, { remove: true });
            }
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'staff_schedules' },
        (payload) => {
          const eventKind = getScheduleRealtimePayloadKind(payload);
          if (eventKind === 'upsert' && payload.new) {
            const item = payload.new;
            const key = `${item.year}-${item.month}-${item.day}-${item.slot_index}`;
            if (staffMemoSaveRequestRef.current.has(key)) return;
            const normalizedItem = {
              ...item,
              content: normalizeStaffDeptNameSpacing(item.content || ''),
            };
            staffMemosRef.current = { ...staffMemosRef.current, [key]: normalizedItem };
            setStaffMemos(staffMemosRef.current);
          } else if (eventKind === 'delete' && payload.old) {
            const item = payload.old;
            let targetKey = null;
            if (item.year !== undefined && item.month !== undefined && item.day !== undefined && item.slot_index !== undefined) {
              targetKey = `${item.year}-${item.month}-${item.day}-${item.slot_index}`;
            } else if (item.id !== undefined && item.id !== null) {
              const deleteId = String(item.id);
              targetKey = Object.entries(staffMemosRef.current || {}).find(([, memo]) => (
                memo?.id !== undefined &&
                memo?.id !== null &&
                String(memo.id) === deleteId
              ))?.[0] || null;
            }

            if (targetKey) {
              if (staffMemoSaveRequestRef.current.has(targetKey)) return;
              const next = { ...staffMemosRef.current };
              delete next[targetKey];
              staffMemosRef.current = next;
              setStaffMemos(next);
            }
          }
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          return;
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.warn(`Schedule realtime ${status}; refreshing current month from database.`);
          refreshCurrentScheduleFromServer(status.toLowerCase(), {
            force: true,
            invalidateCache: true,
            debounceMs: 50,
          });
        }
      });

    scheduleChannelRef.current = channel;

    return () => {
      scheduleChannelRef.current = null;
      supabase.removeChannel(channel);
    };
  }, [currentYear, currentMonth, shouldKeepShockwaveMemo, shouldIgnoreStaleShockwaveServerItem, refreshCurrentScheduleFromServer, syncShockwaveRealtimeCaches]);

  // 실시간 알림이 우선이며, 누락된 충격파 변경은 30초 간격 경량 조회로 확인한다.
  useEffect(() => {
    const pollTimer = setInterval(() => {
      void checkScheduleServerUpdates();
    }, SHOCKWAVE_SMART_POLL_INTERVAL_MS);

    return () => {
      clearInterval(pollTimer);
    };
  }, [currentYear, currentMonth, checkScheduleServerUpdates]);

  return (
    <ScheduleContext.Provider value={{
      currentYear, currentMonth,
      setCurrentYear, setCurrentMonth,
      navigateMonth, goToMonth,
      staffMemos, staffMemosLoadedKey, loadStaffMemos, saveStaffMemo,
      holidays, holidayNames, holidaysLoadedKey, loadHolidays,
      therapists, therapistsLoaded, loadTherapists,
      manualTherapists, loadManualTherapists,
      saveTherapistRoster,
      shockwaveSettings, shockwaveSettingsLoaded, loadShockwaveSettings, saveShockwaveSettings, saveShockwaveDeviceScheduleSettings,
      shockwaveMemos, shockwaveMemosLoadedKey, loadShockwaveMemos, preloadShockwaveNavigationMonths, saveShockwaveMemo, saveShockwaveMemosBulk,
      monthlyTherapists, monthlyManualTherapists, monthlyShinjangSprayTherapists, monthlyTherapistsByMonth, monthlyTherapistLoadKeys, monthlyTherapistVisibleLoadKeys, loadMonthlyTherapists, loadVisibleMonthlyTherapists, saveMonthlyTherapists,
      notices, loadNotices, saveNotice,
      calendarSlotSettings, loadCalendarSlotSettings, saveCalendarSlotSettings,
      loading,
      clipboardRef, clipboardSource, setClipboardSource
    }}>
      {children}
    </ScheduleContext.Provider>
  );
}

export const useSchedule = () => useContext(ScheduleContext);
