import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Printer, RefreshCw } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { fetchAllPaginatedRows } from '../../lib/scheduleStatsSyncUtils';
import { createStatsMemoryCache, DEFAULT_STATS_CACHE_TTL_MS } from '../../lib/statsMemoryCache';
import { getTodayKST } from '../../lib/calendarUtils';
import { printSettlementTable } from '../../lib/printSettlementTable';
import { buildPatientAverageStats } from '../../lib/patientAverageVisitsUtils';

const AVG_LOG_FIELDS = 'id,date,patient_name,chart_number,prescription,prescription_count,scheduler_cell_key,created_at';
const patientAverageCache = createStatsMemoryCache({
  ttlMs: DEFAULT_STATS_CACHE_TTL_MS,
  invalidateEvents: ['clinic-stats-updated'],
});

function formatDateYMD(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getPresetRange(presetMonths) {
  const today = getTodayKST();
  const end = formatDateYMD(today);
  const startDate = new Date(today.getFullYear(), today.getMonth() - (presetMonths - 1), 1);
  return {
    startDate: formatDateYMD(startDate),
    endDate: end,
  };
}

function formatAverage(value) {
  const num = Number(value) || 0;
  if (num <= 0) return '-';
  return `${num.toFixed(2)}회`;
}

function formatNumber(value, unit) {
  const num = Number(value) || 0;
  return `${num.toLocaleString('ko-KR')}${unit}`;
}

export default function CombinedPatientAverageStats({
  currentYear,
  currentMonth,
  settings,
  isAdmin = false,
  includedTreatments = { shockwave: true, shinjang_spray: true, manual_therapy: true },
}) {
  const [mode, setMode] = useState('monthly'); // 'monthly' | 'period' | 'yearly'
  const [selectedYear, setSelectedYear] = useState(() => Number(currentYear) || getTodayKST().getFullYear());
  const initialRange = useMemo(() => getPresetRange(6), []);
  const [startDate, setStartDate] = useState(initialRange.startDate);
  const [endDate, setEndDate] = useState(initialRange.endDate);
  const [includeShinjangInShockwave, setIncludeShinjangInShockwave] = useState(false);
  const [includeShinjangInManual, setIncludeShinjangInManual] = useState(false);
  const [excludeNewPatients, setExcludeNewPatients] = useState(false);
  const [rawLogs, setRawLogs] = useState({ shockwaveRows: [], manualTherapyRows: [] });
  const [isLoading, setIsLoading] = useState(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (Number.isFinite(Number(currentYear))) {
      setSelectedYear(Number(currentYear));
    }
  }, [currentYear]);

  const includeShockwave = includedTreatments?.shockwave !== false;
  const includeShinjang = includedTreatments?.shinjang_spray !== false;
  const includeManual = Boolean(isAdmin) && includedTreatments?.manual_therapy !== false;

  const queryBounds = useMemo(() => {
    const todayStr = formatDateYMD(getTodayKST());
    if (mode === 'monthly') {
      const yearStart = `${selectedYear}-01-01`;
      const yearEnd = selectedYear === getTodayKST().getFullYear()
        ? todayStr
        : `${selectedYear}-12-31`;
      return { start: yearStart, end: yearEnd, cacheKey: `monthly:${selectedYear}:${isAdmin ? 1 : 0}` };
    }
    if (mode === 'period') {
      const safeStart = startDate <= endDate ? startDate : endDate;
      const safeEnd = startDate <= endDate ? endDate : startDate;
      return { start: safeStart, end: safeEnd, cacheKey: `period:${safeStart}:${safeEnd}:${isAdmin ? 1 : 0}` };
    }
    return { start: '2020-01-01', end: todayStr, cacheKey: `yearly:${todayStr}:${isAdmin ? 1 : 0}` };
  }, [endDate, isAdmin, mode, selectedYear, startDate]);

  const loadLogs = useCallback(async ({ force = false } = {}) => {
    const requestId = ++requestIdRef.current;
    const cached = !force ? patientAverageCache.get(queryBounds.cacheKey) : null;
    if (cached) {
      setRawLogs(cached);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const fetchTable = (tableName) => fetchAllPaginatedRows(() => supabase
        .from(tableName)
        .select(AVG_LOG_FIELDS)
        .gte('date', queryBounds.start)
        .lte('date', queryBounds.end)
        .order('date', { ascending: true })
        .order('id', { ascending: true }));

      const [shockwaveRows, manualTherapyRows] = await Promise.all([
        fetchTable('shockwave_patient_logs'),
        isAdmin ? fetchTable('manual_therapy_patient_logs') : Promise.resolve([]),
      ]);
      if (requestId !== requestIdRef.current) return;
      const payload = {
        shockwaveRows: Array.isArray(shockwaveRows) ? shockwaveRows : [],
        manualTherapyRows: Array.isArray(manualTherapyRows) ? manualTherapyRows : [],
      };
      patientAverageCache.set(queryBounds.cacheKey, payload);
      setRawLogs(payload);
    } catch (error) {
      if (requestId === requestIdRef.current) {
        console.error('환자당 평균 횟수 통계 조회 실패:', error);
      }
    } finally {
      if (requestId === requestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [isAdmin, queryBounds]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    const handleUpdated = () => {
      patientAverageCache.clear();
      loadLogs({ force: true });
    };
    window.addEventListener('clinic-stats-updated', handleUpdated);
    return () => window.removeEventListener('clinic-stats-updated', handleUpdated);
  }, [loadLogs]);

  const stats = useMemo(() => buildPatientAverageStats({
    shockwaveRows: rawLogs.shockwaveRows,
    manualTherapyRows: rawLogs.manualTherapyRows,
    settings,
    isAdmin,
    mode,
    year: selectedYear,
    startDate: queryBounds.start,
    endDate: queryBounds.end,
    includeShinjangInShockwave,
    includeShinjangInManual,
    excludeNewPatients,
  }), [
    excludeNewPatients,
    includeShinjangInManual,
    includeShinjangInShockwave,
    isAdmin,
    mode,
    queryBounds.end,
    queryBounds.start,
    rawLogs.manualTherapyRows,
    rawLogs.shockwaveRows,
    selectedYear,
    settings,
  ]);

  const currentMonthKey = `${currentYear}-${String(currentMonth).padStart(2, '0')}`;
  const excludeNewSuffix = excludeNewPatients ? ' (신환 제외)' : '';
  const modeTitle = mode === 'monthly'
    ? `${selectedYear}년 월별 환자당 평균 치료 횟수${excludeNewSuffix}`
    : mode === 'period'
      ? `${queryBounds.start} ~ ${queryBounds.end} 기간별 환자당 평균 치료 횟수${excludeNewSuffix}`
      : `연도별 환자당 평균 치료 횟수${excludeNewSuffix}`;

  const visibleColumns = useMemo(() => [
    ...(includeShockwave ? [{
      key: 'shockwave',
      label: includeShinjangInShockwave ? '충격파 (신장분사 7% 포함)' : '충격파',
      shortLabel: '충격파',
      tone: 'shockwave',
      badge: includeShinjangInShockwave ? '신장분사 7% 적용' : '',
    }] : []),
    ...(includeManual ? [{
      key: 'manual_therapy',
      label: includeShinjangInManual ? '도수치료 (신장분사 15% 포함)' : '도수치료',
      shortLabel: '도수치료',
      tone: 'manual',
      badge: includeShinjangInManual ? '신장분사 15% 적용' : '',
    }] : []),
    ...(includeShinjang ? [{
      key: 'shinjang_spray',
      label: '신장분사',
      shortLabel: '신장분사',
      tone: 'shinjang',
      badge: '',
    }] : []),
  ], [includeManual, includeShinjang, includeShinjangInManual, includeShinjangInShockwave, includeShockwave]);

  return (
    <section className="combined-patient-avg-section" aria-label="환자 1명당 평균 치료 횟수 통계">
      <div className="combined-patient-avg-toolbar">
        <div className="combined-patient-avg-toolbar-left">
          <div className="combined-recent-filter-tabs" role="tablist" aria-label="조회 기준 선택">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'monthly'}
              className={`combined-recent-tab-btn ${mode === 'monthly' ? 'is-active' : ''}`}
              onClick={() => setMode('monthly')}
            >
              달별
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'period'}
              className={`combined-recent-tab-btn ${mode === 'period' ? 'is-active' : ''}`}
              onClick={() => setMode('period')}
            >
              기간별
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'yearly'}
              className={`combined-recent-tab-btn ${mode === 'yearly' ? 'is-active' : ''}`}
              onClick={() => setMode('yearly')}
            >
              연별
            </button>
          </div>

          {mode === 'monthly' && (
            <div className="combined-patient-avg-year-picker">
              <button
                type="button"
                className="combined-patient-avg-icon-btn"
                aria-label="이전 연도"
                onClick={() => setSelectedYear((y) => y - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              <span className="combined-patient-avg-year-label">{selectedYear}년</span>
              <button
                type="button"
                className="combined-patient-avg-icon-btn"
                aria-label="다음 연도"
                onClick={() => setSelectedYear((y) => y + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}

          {mode === 'period' && (
            <div className="combined-patient-avg-period-controls">
              <input
                type="date"
                value={startDate}
                onChange={(event) => setStartDate(event.target.value)}
                aria-label="조회 시작일"
              />
              <span>~</span>
              <input
                type="date"
                value={endDate}
                onChange={(event) => setEndDate(event.target.value)}
                aria-label="조회 종료일"
              />
              <div className="combined-patient-avg-presets">
                {[
                  { label: '1개월', months: 1 },
                  { label: '3개월', months: 3 },
                  { label: '6개월', months: 6 },
                  { label: '1년', months: 12 },
                ].map((preset) => (
                  <button
                    key={preset.months}
                    type="button"
                    className="combined-patient-avg-preset-btn"
                    onClick={() => {
                      const next = getPresetRange(preset.months);
                      setStartDate(next.startDate);
                      setEndDate(next.endDate);
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="combined-patient-avg-toolbar-right">
          <label className="combined-recent-shinjang-toggle" title="신환(*) 표시가 있는 환자를 제외하고 기존(재진) 환자 기준 평균 횟수를 계산합니다">
            <input
              type="checkbox"
              checked={excludeNewPatients}
              onChange={(event) => setExcludeNewPatients(event.target.checked)}
            />
            <span>신환 제외</span>
          </label>
          {includeShockwave && (
            <label className="combined-recent-shinjang-toggle" title="신장분사 인센티브 7% 항목을 충격파 평균 횟수에 합산합니다">
              <input
                type="checkbox"
                checked={includeShinjangInShockwave}
                onChange={(event) => setIncludeShinjangInShockwave(event.target.checked)}
              />
              <span>충격파 신장분사 적용(7%)</span>
            </label>
          )}
          {includeManual && (
            <label className="combined-recent-shinjang-toggle" title="신장분사 인센티브 15% 항목을 도수치료 평균 횟수에 합산합니다">
              <input
                type="checkbox"
                checked={includeShinjangInManual}
                onChange={(event) => setIncludeShinjangInManual(event.target.checked)}
              />
              <span>도수치료 신장분사 적용(15%)</span>
            </label>
          )}
          <button
            type="button"
            className="combined-patient-avg-icon-btn"
            title="새로고침"
            aria-label="환자당 평균 통계 새로고침"
            onClick={() => loadLogs({ force: true })}
            disabled={isLoading}
          >
            <RefreshCw size={15} className={isLoading ? 'spin-animation' : ''} />
          </button>
        </div>
      </div>

      <div className="combined-patient-avg-kpi-grid">
        {visibleColumns.map((col) => {
          const metric = stats.overall[col.key] || { totalSessions: 0, uniquePatients: 0, averageVisits: 0 };
          const bucketMetric = stats.bucketAverage?.[col.key] || { totalSessions: 0, uniquePatients: 0, averageVisits: 0 };
          const periodUnitAvgLabel = mode === 'yearly' ? '연평균' : '월평균';
          return (
            <article key={col.key} className={`combined-patient-avg-kpi-card combined-patient-avg-kpi-card--${col.tone}`}>
              <div className="combined-patient-avg-kpi-top">
                <span className="combined-patient-avg-kpi-label">{col.shortLabel} 환자당 평균</span>
                {col.badge && <span className="combined-patient-avg-kpi-badge">{col.badge}</span>}
              </div>
              <div className="combined-patient-avg-kpi-value">{formatAverage(metric.averageVisits)}</div>
              <div className="combined-patient-avg-kpi-sub">
                총 {formatNumber(metric.totalSessions, '건')} · 고유 환자 {formatNumber(metric.uniquePatients, '명')}
                {bucketMetric.uniquePatients > 0 && (
                  <> · {periodUnitAvgLabel} <strong>{formatAverage(bucketMetric.averageVisits)}</strong></>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <article className="combined-stats-recent combined-patient-avg-table-card" data-print-title={modeTitle}>
        <div className="combined-stats-recent-heading">
          <div>
            <h2>{modeTitle}</h2>
            <p className="combined-patient-avg-desc">
              환자 1명당 평균 횟수 = 해당 기간 총 치료 건수 ÷ 고유 환자 수 (차트번호 기준, 미입력 시 이름 기준)
            </p>
          </div>
          <div className="combined-recent-controls">
            <button
              type="button"
              className="combined-table-print-button"
              title="인쇄"
              aria-label={`${modeTitle} 인쇄`}
              onClick={(event) => printSettlementTable(event.currentTarget.closest('article'), modeTitle)}
            >
              <Printer size={16} />
            </button>
          </div>
        </div>

        <div className="combined-stats-recent-table-wrap">
          <table className="combined-patient-avg-table">
            <thead>
              <tr>
                <th>{mode === 'yearly' ? '연도' : '월'}</th>
                {visibleColumns.map((col) => (
                  <Fragment key={col.key}>
                    <th className="combined-patient-avg-group-start">{col.label}</th>
                    <th className="combined-patient-avg-new-col">신환</th>
                  </Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {stats.buckets.map((bucket) => (
                <tr
                  key={bucket.key}
                  className={bucket.key === currentMonthKey || bucket.key === String(currentYear) ? 'is-current' : undefined}
                >
                  <th>{bucket.label}</th>
                  {visibleColumns.map((col) => {
                    const metric = bucket[col.key] || { totalSessions: 0, uniquePatients: 0, newPatients: 0, averageVisits: 0 };
                    return (
                      <Fragment key={col.key}>
                        <td className="combined-patient-avg-cell combined-patient-avg-group-start">
                          <div className="combined-patient-avg-cell-main">
                            {formatAverage(metric.averageVisits)}
                          </div>
                          <div className="combined-patient-avg-cell-sub">
                            {metric.totalSessions > 0
                              ? `${formatNumber(metric.totalSessions, '건')} / ${formatNumber(metric.uniquePatients, '명')}`
                              : '-'}
                          </div>
                        </td>
                        <td className="combined-patient-avg-new-cell">
                          {metric.newPatients > 0 ? formatNumber(metric.newPatients, '명') : '-'}
                        </td>
                      </Fragment>
                    );
                  })}
                </tr>
              ))}
              <tr className="combined-patient-avg-unit-avg-row">
                <th>{mode === 'yearly' ? '연평균 (1년 기준)' : '월평균 (한 달 기준)'}</th>
                {visibleColumns.map((col) => {
                  const metric = stats.bucketAverage?.[col.key] || {
                    totalSessions: 0,
                    uniquePatients: 0,
                    totalNewPatients: 0,
                    averageNewPatients: 0,
                    averageVisits: 0,
                  };
                  return (
                    <Fragment key={col.key}>
                      <td className="combined-patient-avg-cell combined-patient-avg-group-start">
                        <div className="combined-patient-avg-cell-main">
                          {formatAverage(metric.averageVisits)}
                        </div>
                        <div className="combined-patient-avg-cell-sub">
                          {metric.totalSessions > 0
                            ? `${formatNumber(metric.totalSessions, '건')} / ${formatNumber(metric.uniquePatients, '명')} (${mode === 'yearly' ? '연' : '월'} 합산)`
                            : '-'}
                        </div>
                      </td>
                      <td className="combined-patient-avg-new-cell">
                        {metric.totalNewPatients > 0 ? (
                          <>
                            <div className="combined-patient-avg-new-main">
                              {metric.averageNewPatients.toFixed(1)}명
                            </div>
                            <div className="combined-patient-avg-cell-sub">
                              합계 {formatNumber(metric.totalNewPatients, '명')}
                            </div>
                          </>
                        ) : '-'}
                      </td>
                    </Fragment>
                  );
                })}
              </tr>
              <tr className="combined-patient-avg-total-row">
                <th>{mode === 'monthly' ? `${selectedYear}년 전체 (누적)` : mode === 'period' ? '선택 기간 전체 (누적)' : '전체 기간 (누적)'}</th>
                {visibleColumns.map((col) => {
                  const metric = stats.overall[col.key] || { totalSessions: 0, uniquePatients: 0, newPatients: 0, averageVisits: 0 };
                  return (
                    <Fragment key={col.key}>
                      <td className="combined-patient-avg-cell combined-patient-avg-group-start">
                        <div className="combined-patient-avg-cell-main">
                          {formatAverage(metric.averageVisits)}
                        </div>
                        <div className="combined-patient-avg-cell-sub">
                          {metric.totalSessions > 0
                            ? `${formatNumber(metric.totalSessions, '건')} / ${formatNumber(metric.uniquePatients, '명')}`
                            : '-'}
                        </div>
                      </td>
                      <td className="combined-patient-avg-new-cell">
                        {metric.newPatients > 0 ? formatNumber(metric.newPatients, '명') : '-'}
                      </td>
                    </Fragment>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
      </article>
    </section>
  );
}
