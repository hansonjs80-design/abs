import React, { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabaseClient';
import {
  buildPrescriptionClassificationSignature,
  getEffectiveSettlementSettings,
  getEffectiveShinjangSpraySettings,
} from '../../lib/settlementSettings';
import { buildCryoAdjustedPrescriptionPrices } from '../../lib/shockwaveStatsCountUtils';
import { filterShinjangSprayRowsByIncentiveRate } from '../../lib/shinjangSprayStatsUtils';
import { formatRecentPeriodLabel, parseRecentPeriodMonths } from '../../lib/recentPeriodUtils';
import { syncMonthManualTherapyScheduleToStats } from '../../lib/manualTherapyUtils';
import { fetchAllPaginatedRows } from '../../lib/scheduleStatsSyncUtils';
import {
  getRecentScheduleMonthTargets,
  loadScheduleMemosForStatsMonth,
  loadStatsMonthlyTherapists,
  prefetchStatsMonthlyTherapists,
  replaceCurrentStatsMonthLogs,
} from '../../lib/statsScheduleSourceUtils';
import { normalizePrescriptionGroupKey } from '../../lib/prescriptionScheduleSettings';
import {
  isDisplayedStatsMonth,
  loadStatsMonthsWithConcurrency,
} from '../../lib/statsSectionLoadingUtils';
import {
  createStatsMemoryCache,
  DEFAULT_STATS_CACHE_TTL_MS,
} from '../../lib/statsMemoryCache';

const manualSixMonthLogsCache = createStatsMemoryCache({
  ttlMs: DEFAULT_STATS_CACHE_TTL_MS,
  invalidateEvents: ['clinic-stats-updated'],
});
const manualSixMonthShinjangLogsCache = createStatsMemoryCache({
  ttlMs: DEFAULT_STATS_CACHE_TTL_MS,
  invalidateEvents: ['clinic-stats-updated'],
});
const manualSixMonthSyncedCache = createStatsMemoryCache({
  ttlMs: DEFAULT_STATS_CACHE_TTL_MS,
  invalidateEvents: ['clinic-stats-updated'],
});

export function clearManualTherapySixMonthCache() {
  manualSixMonthLogsCache.clear();
  manualSixMonthShinjangLogsCache.clear();
  manualSixMonthSyncedCache.clear();
}

export default function ManualTherapySixMonthStats({
  currentYear,
  currentMonth,
  settings,
  therapists,
  selectedTherapistNames,
  currentMonthLogs = [],
  includeShinjang15 = false,
  isCryoAdjusted = false,
}) {
  const [recentPeriodInput, setRecentPeriodInput] = useState('최근 6개월');
  const recentPeriodMonths = useMemo(
    () => parseRecentPeriodMonths(recentPeriodInput, 6),
    [recentPeriodInput]
  );
  const recentLogsCacheKey = `${currentYear}-${currentMonth}:${recentPeriodMonths}`;
  const [logs, setLogs] = useState(() => (
    manualSixMonthLogsCache.get(recentLogsCacheKey) || []
  ));
  const [shinjangShockwaveLogs, setShinjangShockwaveLogs] = useState(() => (
    manualSixMonthShinjangLogsCache.get(recentLogsCacheKey) || []
  ));
  const [refreshKey, setRefreshKey] = useState(0);
  const recentAutoSyncKeyRef = useRef(null);
  const recentPeriodLabel = useMemo(
    () => formatRecentPeriodLabel(recentPeriodMonths),
    [recentPeriodMonths]
  );
  const safeTherapists = useMemo(
    () => (Array.isArray(therapists) ? therapists.filter(Boolean) : []),
    [therapists]
  );

  useEffect(() => {
    if (safeTherapists.length === 0) return undefined;

    const therapistKey = safeTherapists
      .map((therapist, index) => `${therapist?.slot_index ?? index}:${therapist?.name || ''}`)
      .join('|');
    const scheduleSettingsKey = JSON.stringify({
      start_time: settings?.start_time,
      end_time: settings?.end_time,
      interval_minutes: settings?.interval_minutes,
      time_label_interval_minutes: settings?.time_label_interval_minutes,
      day_overrides: settings?.day_overrides,
      date_overrides: settings?.date_overrides,
    });
    const recentMonthTargets = getRecentScheduleMonthTargets({
      currentYear,
      currentMonth,
      recentPeriodMonths,
    });
    const prescriptionSettingsKey = buildPrescriptionClassificationSignature(
      settings,
      recentMonthTargets
    );
    const syncKey = `${currentYear}-${currentMonth}:${recentPeriodMonths}:${therapistKey}:${scheduleSettingsKey}:${prescriptionSettingsKey}`;
    if (recentAutoSyncKeyRef.current === syncKey || manualSixMonthSyncedCache.get(syncKey)) {
      recentAutoSyncKeyRef.current = syncKey;
      return undefined;
    }
    recentAutoSyncKeyRef.current = syncKey;

    let cancelled = false;

    const syncRecentMonthsFromSchedule = async () => {
      try {
        const targets = recentMonthTargets
          .filter((target) => !isDisplayedStatsMonth(target, currentYear, currentMonth));
        if (targets.length > 0) {
          const rosterQueryCache = new Map();
          const minYear = Math.min(...targets.map((target) => Number(target.year)));
          await prefetchStatsMonthlyTherapists({ minYear, rosterQueryCache });

          await loadStatsMonthsWithConcurrency(targets, async (target) => {
            if (cancelled) return null;
            const [targetMemos, targetMonthlyTherapists] = await Promise.all([
              loadScheduleMemosForStatsMonth({
                year: target.year,
                month: target.month,
                settings,
              }),
              loadStatsMonthlyTherapists({
                year: target.year,
                month: target.month,
                type: 'manual_therapy',
                baseTherapists: safeTherapists,
                rosterQueryCache,
              }),
            ]);

            if (cancelled) return null;
            return syncMonthManualTherapyScheduleToStats({
              year: target.year,
              month: target.month,
              memos: targetMemos,
              therapists: safeTherapists,
              monthlyTherapists: targetMonthlyTherapists,
              settings,
              upToToday: true,
              scheduleAuthoritative: true,
              emitEvent: false,
              replaceExistingMonthLogs: true,
            });
          }, 2);
        }

        if (!cancelled) {
          manualSixMonthSyncedCache.set(syncKey, true);
          manualSixMonthLogsCache.delete(recentLogsCacheKey);
          setRefreshKey((value) => value + 1);
        }
      } catch (error) {
        console.error('최근 도수치료 통계 자동 동기화 실패:', error);
        recentAutoSyncKeyRef.current = null;
      }
    };

    syncRecentMonthsFromSchedule();

    return () => {
      cancelled = true;
    };
  }, [currentMonth, currentYear, recentLogsCacheKey, recentPeriodMonths, safeTherapists, settings]);

  useEffect(() => {
    let cancelled = false;
    async function fetchSixMonths() {
      if (recentPeriodMonths <= 1) {
        setLogs([]);
        return;
      }
      if (refreshKey === 0) {
        const cachedLogs = manualSixMonthLogsCache.get(recentLogsCacheKey);
        if (Array.isArray(cachedLogs)) {
          setLogs(cachedLogs);
          return;
        }
      }
      try {
        const startDate = new Date(currentYear, currentMonth - recentPeriodMonths, 1);
        const startStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-01`;
        // 현재 월은 currentMonthLogs로 교체되므로 과거 월만 조회해 중복 전송량을 절감
        const endStr = `${currentYear}-${String(currentMonth).padStart(2, '0')}-01`;

        const data = await fetchAllPaginatedRows(() => supabase
          .from('manual_therapy_patient_logs')
          .select('id,date,patient_name,therapist_name,prescription,prescription_count')
          .gte('date', startStr)
          .lt('date', endStr)
          .order('date', { ascending: true })
          .order('id', { ascending: true }));

        if (cancelled) return;
        const nextLogs = Array.isArray(data) ? data : [];
        manualSixMonthLogsCache.set(recentLogsCacheKey, nextLogs);
        setLogs(nextLogs);
      } catch (error) {
        console.error(error);
        if (!cancelled) setLogs([]);
      }
    }

    fetchSixMonths();
    return () => {
      cancelled = true;
    };
  }, [currentMonth, currentYear, recentLogsCacheKey, recentPeriodMonths, refreshKey]);

  useEffect(() => {
    if (!includeShinjang15 || recentPeriodMonths <= 1) {
      return undefined;
    }
    let cancelled = false;
    async function fetchShinjangShockwaveLogs() {
      if (refreshKey === 0) {
        const cached = manualSixMonthShinjangLogsCache.get(recentLogsCacheKey);
        if (Array.isArray(cached)) {
          setShinjangShockwaveLogs(cached);
          return;
        }
      }
      try {
        const startDate = new Date(currentYear, currentMonth - recentPeriodMonths, 1);
        const startStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-01`;
        const endStr = `${currentYear}-${String(currentMonth).padStart(2, '0')}-01`;

        const data = await fetchAllPaginatedRows(() => supabase
          .from('shockwave_patient_logs')
          .select('id,date,patient_name,therapist_name,prescription,prescription_count,scheduler_cell_key,created_at')
          .gte('date', startStr)
          .lt('date', endStr)
          .order('date', { ascending: true })
          .order('id', { ascending: true }));

        if (cancelled) return;
        const nextLogs = Array.isArray(data) ? data : [];
        manualSixMonthShinjangLogsCache.set(recentLogsCacheKey, nextLogs);
        setShinjangShockwaveLogs(nextLogs);
      } catch (error) {
        console.error(error);
        if (!cancelled) setShinjangShockwaveLogs([]);
      }
    }

    fetchShinjangShockwaveLogs();
    return () => {
      cancelled = true;
    };
  }, [currentMonth, currentYear, includeShinjang15, recentLogsCacheKey, recentPeriodMonths, refreshKey]);

  useEffect(() => {
    const handleStatsUpdated = () => {
      manualSixMonthLogsCache.clear();
      manualSixMonthShinjangLogsCache.clear();
      manualSixMonthSyncedCache.clear();
      setRefreshKey((value) => value + 1);
    };
    window.addEventListener('clinic-stats-updated', handleStatsUpdated);
    return () => {
      window.removeEventListener('clinic-stats-updated', handleStatsUpdated);
    };
  }, []);

  const monthKeys = useMemo(() => {
    const keys = [];
    for (let index = 0; index < recentPeriodMonths; index += 1) {
      const monthDate = new Date(currentYear, currentMonth - 1 - index, 1);
      keys.push({
        key: `${monthDate.getFullYear()}-${String(monthDate.getMonth() + 1).padStart(2, '0')}`,
        label: `${monthDate.getFullYear()}년 ${String(monthDate.getMonth() + 1).padStart(2, '0')}월`,
        year: monthDate.getFullYear(),
        month: monthDate.getMonth() + 1,
      });
    }
    return keys;
  }, [currentMonth, currentYear, recentPeriodMonths]);
  const selectedMonthKey = `${currentYear}-${String(currentMonth).padStart(2, '0')}`;
  const scheduleVerifiedLogs = useMemo(() => replaceCurrentStatsMonthLogs({
    logs,
    currentMonthLogs,
    year: currentYear,
    month: currentMonth,
  }), [currentMonth, currentMonthLogs, currentYear, logs]);

  const monthlySummaries = useMemo(() => {
    const base = monthKeys.map((month) => {
      const monthSettings = getEffectiveSettlementSettings(
        settings,
        month.year,
        month.month,
        'manual_therapy'
      );
      const spraySettings = includeShinjang15
        ? getEffectiveShinjangSpraySettings(settings, month.year, month.month)
        : null;
      const hiddenPrescriptionSet = new Set(
        (Array.isArray(monthSettings.hidden_prescriptions)
          ? monthSettings.hidden_prescriptions
          : []
        ).map(normalizePrescriptionGroupKey)
      );
      const visiblePrescriptionSet = new Set(
        (Array.isArray(monthSettings.prescriptions) ? monthSettings.prescriptions : [])
          .map(normalizePrescriptionGroupKey)
          .filter((prescription) => prescription && !hiddenPrescriptionSet.has(prescription))
      );
      const effectiveManualPrices = isCryoAdjusted
        ? buildCryoAdjustedPrescriptionPrices({
            prescriptionPrices: monthSettings.prescription_prices,
            cryoPrescriptions: monthSettings.cryo_prescriptions,
            cryoPrices: monthSettings.cryo_prices,
          })
        : (monthSettings.prescription_prices || {});
      const effectiveSprayPrices = spraySettings
        ? (isCryoAdjusted
          ? buildCryoAdjustedPrescriptionPrices({
              prescriptionPrices: spraySettings.prescription_prices,
              cryoPrescriptions: spraySettings.cryo_prescriptions,
              cryoPrices: spraySettings.cryo_prices,
            })
          : (spraySettings.prescription_prices || {}))
        : {};
      if (spraySettings) {
        const spray15 = filterShinjangSprayRowsByIncentiveRate({
          shockwaveRows: [],
          manualTherapyRows: [],
          spraySettings,
          targetRate: 15,
        });
        (spraySettings.prescriptions || []).forEach((prescription) => {
          const key = normalizePrescriptionGroupKey(prescription);
          if (!key) return;
          const isHiddenSpray = (spraySettings.hidden_prescriptions || []).some(
            (hidden) => normalizePrescriptionGroupKey(hidden) === key
          );
          if (isHiddenSpray) return;
          const rateEntry = Object.entries(spraySettings.prescription_incentive_percentages || {}).find(
            ([configKey]) => normalizePrescriptionGroupKey(configKey) === key
          );
          if (Number(rateEntry?.[1]) === 15) {
            visiblePrescriptionSet.add(key);
          }
        });
        spray15.prescriptions.forEach((prescription) => {
          const key = normalizePrescriptionGroupKey(prescription);
          if (key) visiblePrescriptionSet.add(key);
        });
      }
      const normalizedPriceMap = Object.fromEntries(
        Object.entries({
          ...effectiveManualPrices,
          ...effectiveSprayPrices,
        }).map(([key, amount]) => [
          normalizePrescriptionGroupKey(key),
          Number(amount) || 0,
        ])
      );
      return {
        ...month,
        totalCount: 0,
        amount: 0,
        newPatientCount: 0,
        hiddenPrescriptionSet,
        visiblePrescriptionSet,
        normalizedPriceMap,
        spraySettings,
      };
    });
    const summaryMap = Object.fromEntries(base.map((month) => [month.key, month]));
    const filterSet = selectedTherapistNames && selectedTherapistNames.length > 0 ? new Set(selectedTherapistNames) : null;

    const pastShinjang15Rows = includeShinjang15
      ? base
          .filter((month) => month.key !== selectedMonthKey && month.spraySettings)
          .flatMap((month) => {
            const monthShockwave = shinjangShockwaveLogs.filter(
              (row) => String(row?.date || '').startsWith(month.key)
            );
            const monthManual = logs.filter(
              (row) => String(row?.date || '').startsWith(month.key)
            );
            return filterShinjangSprayRowsByIncentiveRate({
              shockwaveRows: monthShockwave,
              manualTherapyRows: monthManual,
              spraySettings: month.spraySettings,
              targetRate: 15,
            }).rows;
          })
      : [];

    const combinedLogs = pastShinjang15Rows.length > 0
      ? [...scheduleVerifiedLogs, ...pastShinjang15Rows]
      : scheduleVerifiedLogs;

    combinedLogs.forEach((log) => {
      if (filterSet && !filterSet.has(log?.therapist_name)) return;
      const monthKey = String(log?.date || '').slice(0, 7);
      const target = summaryMap[monthKey];
      if (!target) return;
      const count = Number.parseInt(String(log?.prescription_count ?? '1'), 10) || 1;
      const normalizedPrescription = normalizePrescriptionGroupKey(log?.prescription);
      if (!normalizedPrescription) return;
      if (target.hiddenPrescriptionSet.has(normalizedPrescription)) return;
      if (
        target.visiblePrescriptionSet.size > 0 &&
        !target.visiblePrescriptionSet.has(normalizedPrescription)
      ) return;
      const unitPrice = target.normalizedPriceMap[normalizedPrescription] || 0;
      const isNewPatient = String(log?.patient_name || '').includes('*');

      target.totalCount += count;
      target.amount += unitPrice * count;
      if (isNewPatient) target.newPatientCount += 1;
    });

    return base.map((summary) => ({
      key: summary.key,
      label: summary.label,
      year: summary.year,
      month: summary.month,
      totalCount: summary.totalCount,
      amount: summary.amount,
      newPatientCount: summary.newPatientCount,
    }));
  }, [includeShinjang15, isCryoAdjusted, logs, monthKeys, scheduleVerifiedLogs, selectedMonthKey, selectedTherapistNames, settings, shinjangShockwaveLogs]);

  return (
    <div className="sw-settlement-card sw-manual-summary-card">
      <div className="sw-settlement-header">
        <h2>
          {recentPeriodLabel} 도수치료 결산/신환 현황
          {includeShinjang15 ? ' (신장분사 15% 포함)' : ''}
        </h2>
        <div className="sw-settlement-meta sw-recent-period-control">
          <input
            type="text"
            value={recentPeriodInput}
            onChange={(event) => setRecentPeriodInput(event.target.value)}
            placeholder="최근 6개월"
            aria-label="도수치료 최근 현황 기간"
          />
        </div>
      </div>

      <div className="sw-settlement-table-wrap sw-compact-table-wrap sw-six-month-summary-wrap">
        <table className="sw-summary-table sw-compact-summary-table">
          <colgroup>
            <col className="sw-manual-summary-month-col" />
            <col className="sw-manual-summary-count-col" />
            <col className="sw-manual-summary-amount-col" />
            <col className="sw-manual-summary-patient-col" />
          </colgroup>
          <thead>
            <tr>
              <th>월</th>
              <th>건수(건)</th>
              <th>결산 금액(원)</th>
              <th>신환(명)</th>
            </tr>
          </thead>
          <tbody>
            {monthlySummaries.map((summary) => (
              <tr
                key={summary.key}
                className={summary.key === selectedMonthKey ? 'sw-current-month-summary-row' : undefined}
              >
                <th className="month-label">{summary.label}</th>
                <td>{summary.totalCount > 0 ? summary.totalCount : '-'}</td>
                <td className="amount">{summary.amount > 0 ? `${summary.amount.toLocaleString('ko-KR')}원` : '-'}</td>
                <td>{summary.newPatientCount > 0 ? summary.newPatientCount : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
