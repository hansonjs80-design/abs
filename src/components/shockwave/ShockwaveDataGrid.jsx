import React, { useState, useEffect, useMemo, useRef, useCallback, useLayoutEffect } from 'react';
/* eslint-disable react-hooks/exhaustive-deps */
import { supabase } from '../../lib/supabaseClient';
import { buildDisplayTherapists } from '../../lib/therapistDisplayUtils';
import { getTodayKST } from '../../lib/calendarUtils';
import { getEffectiveSettlementSettings } from '../../lib/settlementSettings';
import { formatBodyPartPresetDisplayText } from '../../lib/bodyPartPresetUtils';
import { getPrescriptionColor } from '../../lib/schedulerUtils';
import { stripPatientPrescriptionTag } from '../../lib/shockwaveSyncUtils';
import {
  openStatsPatientHistory,
  resolveGridRowPatientHistoryTarget,
  setActiveStatsPatientHistoryTarget,
} from '../../lib/statsPatientHistoryEvent';
import {
  buildVisitHistoryCacheKey,
  buildVisitPrescriptionBreakdown,
  matchesVisitHistoryPatient,
} from '../../lib/visitPrescriptionBreakdownUtils';
import { isShinjangSprayPrescription } from '../../lib/shinjangSprayStatsUtils';
import { createStatsMemoryCache, DEFAULT_STATS_CACHE_TTL_MS } from '../../lib/statsMemoryCache';

const VISIT_TOOLTIP_HOVER_DEBOUNCE_MS = 180;
const visitPrescriptionHistoryCache = createStatsMemoryCache({
  ttlMs: DEFAULT_STATS_CACHE_TTL_MS,
  invalidateEvents: ['clinic-stats-updated'],
});
const visitPrescriptionInFlightRequests = new Map();
import {
  buildTherapistPrescriptionDisplayGroups,
  buildShockwaveCountSummaries,
  toStatsPrescriptionCount,
} from '../../lib/shockwaveStatsCountUtils';
import {
  buildShockwavePatientHistoryIndex,
  findLatestPatientHistoryLog,
} from '../../lib/shockwavePatientHistoryIndex';
import { useSchedule } from '../../contexts/ScheduleContext';
import { useToast } from '../common/Toast';
import ShockwaveDataGridCountTooltip from './ShockwaveDataGridCountTooltip';
import {
  FIXED_FIELDS,
  SUMMARY_COL_WIDTH,
  THERAPIST_COLORS,
  THERAPIST_TOTAL_COLORS,
  buildPatientViewRows,
  findNearestDateRowIndex,
  isEditableShortcutTarget,
  isSameNewPatientFilter,
  isSameTherapistPrescriptionFilter,
  prescriptionsMatch,
  toDateKey,
  toTitleCaseBodyPart,
} from './shockwaveDataGridUtils';
import '../../styles/shockwave_stats.css';

function parseFlexibleDate(val, currentYear, currentMonth) {
  const clean = String(val || '').trim();
  if (!clean) return '';

  // 1. 이미 YYYY-MM-DD 형식인 경우 그대로 리턴
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;

  // 2. YYYY.MM.DD 또는 YYYY/MM/DD 또는 YYYY-MM-DD 대응
  const fullDateMatch = clean.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (fullDateMatch) {
    return `${fullDateMatch[1]}-${fullDateMatch[2].padStart(2, '0')}-${fullDateMatch[3].padStart(2, '0')}`;
  }

  // 3. MM.DD 또는 MM/DD 또는 MM-DD 대응
  const partialDateMatch = clean.match(/^(\d{1,2})[-./](\d{1,2})$/);
  if (partialDateMatch) {
    return `${currentYear}-${partialDateMatch[1].padStart(2, '0')}-${partialDateMatch[2].padStart(2, '0')}`;
  }

  // 4. MMDD 또는 YYYYMMDD 대응 (구분자 없는 경우)
  if (/^\d{8}$/.test(clean)) {
    return `${clean.substring(0, 4)}-${clean.substring(4, 6)}-${clean.substring(6, 8)}`;
  }
  if (/^\d{4}$/.test(clean)) {
    return `${currentYear}-${clean.substring(0, 2)}-${clean.substring(2, 4)}`;
  }

  // 5. 1~2자리 숫자만 있는 경우 (일(Day) 정보로 간주)
  if (/^\d{1,2}$/.test(clean)) {
    return `${currentYear}-${String(currentMonth).padStart(2, '0')}-${clean.padStart(2, '0')}`;
  }

  // 기본값으로 원본 반환
  return clean;
}

const TOOLTIP_ACCENT_COLORS = {
  '#dbeafe': '#2563eb',
  '#ffedd5': '#c2410c',
  '#e9ddff': '#7c3aed',
  '#d8f3ea': '#047857',
  '#ffe7c7': '#b45309',
  '#ffdced': '#be185d',
};

const PATIENT_INDICATOR_COLORS = {
  '#dbeafe': '#3b82f6',
  '#ffedd5': '#f97316',
  '#e9ddff': '#8b5cf6',
  '#d8f3ea': '#10b981',
  '#ffe7c7': '#f59e0b',
  '#ffdced': '#ec4899',
};

function getTooltipAccentColor(backgroundColor) {
  return TOOLTIP_ACCENT_COLORS[String(backgroundColor || '').toLowerCase()] || '#1e293b';
}

function getPatientIndicatorColor(backgroundColor) {
  return PATIENT_INDICATOR_COLORS[String(backgroundColor || '').toLowerCase()] || '#3b82f6';
}

export default function ShockwaveDataGrid({
  logs,
  therapists,
  monthlyTherapists,
  currentYear,
  currentMonth,
  fetchLogs,
  extraDraftRows = 0,
  tableName = 'shockwave_patient_logs',
  prescriptions: prescriptionsProp,
  frozenColumnCount: _frozenColumnCountProp,
  title,
  secondarySummaryLabel = '신환',
  selectedTherapistNames: externalSelectedNames,
  onSelectedTherapistNamesChange,
  readOnly = false,
  showOnlyTherapistPrescriptions = false,
  treatmentLabel = '충격파',
}) {
  const isShinjangSpray = treatmentLabel === '신장분사' || String(title || '').includes('신장분사');
  const formatPrescriptionHeader = useCallback((prescription) => {
    if (!prescription) return '—';
    if (isShinjangSpray) {
      return prescription.replace(/신장분사/g, '신장');
    }
    return prescription;
  }, [isShinjangSpray]);
  const { addToast } = useToast();
  const { shockwaveSettings: settings } = useSchedule();
  const safeInputLogs = useMemo(
    () => (Array.isArray(logs) ? logs.filter(Boolean) : []),
    [logs]
  );
  const patientHistoryIndex = useMemo(
    () => buildShockwavePatientHistoryIndex(safeInputLogs),
    [safeInputLogs]
  );
  const safeTherapists = useMemo(
    () => (Array.isArray(therapists) ? therapists.filter(Boolean) : []),
    [therapists]
  );
  const displayTherapists = useMemo(
    () => buildDisplayTherapists(safeTherapists, monthlyTherapists),
    [safeTherapists, monthlyTherapists]
  );
  const [internalSelectedNames, setInternalSelectedNames] = useState([]);
  const [patientViewFilter, setPatientViewFilter] = useState(null);
  const isControlled = externalSelectedNames !== undefined && onSelectedTherapistNamesChange !== undefined;
  const selectedTherapistNames = isControlled ? externalSelectedNames : internalSelectedNames;
  const therapistNameList = useMemo(
    () => displayTherapists.map((therapist) => therapist.name).filter(Boolean),
    [displayTherapists]
  );
  useEffect(() => {
    if (isControlled) return;
    setInternalSelectedNames((prev) => {
      if (therapistNameList.length === 0) return [];
      const valid = prev.filter((name) => therapistNameList.includes(name));
      return valid.length > 0 ? valid : therapistNameList;
    });
  }, [therapistNameList, isControlled]);
  const selectedTherapistSet = useMemo(
    () => new Set(selectedTherapistNames),
    [selectedTherapistNames]
  );
  const isAllTherapistsSelected = selectedTherapistNames.length === therapistNameList.length;
  const isPrescriptionPatientFilterEnabled = true;
  const therapistFilteredInputLogs = useMemo(() => {
    return (
      isAllTherapistsSelected || selectedTherapistSet.size === 0
    )
      ? safeInputLogs
      : safeInputLogs.filter((log) => selectedTherapistSet.has(log?.therapist_name));
  }, [isAllTherapistsSelected, safeInputLogs, selectedTherapistSet]);
  const filteredInputLogs = useMemo(() => {
    if (!isPrescriptionPatientFilterEnabled) return therapistFilteredInputLogs;
    return buildPatientViewRows(
      therapistFilteredInputLogs,
      patientViewFilter
    );
  }, [
    isPrescriptionPatientFilterEnabled,
    patientViewFilter,
    therapistFilteredInputLogs,
  ]);
  const visibleTherapists = useMemo(() => {
    if (isAllTherapistsSelected || selectedTherapistSet.size === 0) return displayTherapists;
    return displayTherapists.filter((therapist) => selectedTherapistSet.has(therapist.name));
  }, [displayTherapists, isAllTherapistsSelected, selectedTherapistSet]);
  const allPrescriptions = useMemo(() => {
    const source = prescriptionsProp || settings?.prescriptions || ['F1.5', 'F/Rdc', 'F/R'];
    return Array.isArray(source) ? source.filter(Boolean) : ['F1.5', 'F/Rdc', 'F/R'];
  }, [prescriptionsProp, settings?.prescriptions]);

  // 0건인 처방 열 숨김: 당월 데이터에서 1건 이상 있는 처방만 표시
  const prescriptions = useMemo(() => {
    const totals = {};
    allPrescriptions.forEach(p => { totals[p] = 0; });

    safeInputLogs.forEach(log => {
      if (!log?.prescription) return;
      const count = toStatsPrescriptionCount(log.prescription_count);
      const matched = allPrescriptions.find(p => prescriptionsMatch(log.prescription, p));
      if (matched) {
        totals[matched] += count;
      }
    });

    const filtered = allPrescriptions.filter(p => (totals[p] || 0) > 0);
    // 모두 0건이면 전체 처방 표시 (빈 테이블 방지)
    return filtered.length > 0 ? filtered : allPrescriptions;
  }, [allPrescriptions, safeInputLogs]);
  const effectivePrescriptionColors = useMemo(() => (
    getEffectiveSettlementSettings(
      settings,
      currentYear,
      currentMonth,
      tableName === 'manual_therapy_patient_logs' ? 'manual_therapy' : 'shockwave'
    ).prescription_colors || {}
  ), [currentMonth, currentYear, settings, tableName]);
  const therapistPrescriptionGroups = useMemo(
    () => buildTherapistPrescriptionDisplayGroups({
      rows: safeInputLogs,
      prescriptions,
      therapists: visibleTherapists,
      sharedPrescriptionLimit: showOnlyTherapistPrescriptions ? 0 : 4,
      emptyTherapistPrescriptionLimit: showOnlyTherapistPrescriptions ? 0 : 3,
      preserveEmptyColumn: showOnlyTherapistPrescriptions,
    }),
    [prescriptions, safeInputLogs, showOnlyTherapistPrescriptions, visibleTherapists]
  );
  const therapistPrescriptionColumns = useMemo(
    () => therapistPrescriptionGroups.flatMap((group, therapistIndex) => (
      group.prescriptions.map((prescription, prescriptionIndex) => ({
        therapist: group.therapist,
        therapistIndex,
        prescription,
        isGroupStart: prescriptionIndex === 0,
        isGroupEnd: prescriptionIndex === group.prescriptions.length - 1,
      }))
    )),
    [therapistPrescriptionGroups]
  );
  const getTherapistPrescriptionColumn = useCallback(
    (colIndex) => therapistPrescriptionColumns[colIndex - FIXED_FIELDS.length] || null,
    [therapistPrescriptionColumns]
  );
  const gridTitle = title || `${currentYear}년 ${String(currentMonth).padStart(2, '0')}월 충격파 현황`;
  const runSyncForDate = useCallback(async () => {
    // 통계/현황 탭은 스케줄 표를 다시 쓰지 않는다.
    // 스케줄 표가 원본이고, 현황 로그는 스케줄 저장 시 단방향으로 갱신된다.
  }, []);

  const [insertedDraftRows, setInsertedDraftRows] = useState([]);
  const [draftCellValues, setDraftCellValues] = useState({});
  const [clipboardSource, setClipboardSource] = useState(null); // { r1, c1, r2, c2, mode: 'copy'|'cut' }
  const [undoStack, setUndoStack] = useState([]);
  const rowClipboardRef = useRef({ row: null, mode: null });
  const rowOrderRef = useRef(new Map());
  const editSaveRequestRef = useRef(0);
  const bulkMutationRequestRef = useRef(0);
  const isComposingRef = useRef(false);

  // ─── 1. DATA PREPARATION ─────────────────────────────────
  const gridData = useMemo(() => {
    // Filter out saved logs that have no patient name (Row Compaction)
    const namedLogs = filteredInputLogs.filter(log => log && log.patient_name?.trim());
    const sorted = [...namedLogs]
      .sort((a, b) => {
        const dateCompare = String(a?.date || '').localeCompare(String(b?.date || ''));
        if (dateCompare !== 0) return dateCompare;
        // Group same chart_number/patient_name together within the same date
        const aChart = String(a?.chart_number || '').trim();
        const bChart = String(b?.chart_number || '').trim();
        const aName = String(a?.patient_name || '').replace(/\*/g, '').trim();
        const bName = String(b?.patient_name || '').replace(/\*/g, '').trim();
        const groupKeyA = aChart || aName;
        const groupKeyB = bChart || bName;
        if (groupKeyA && groupKeyB && groupKeyA !== groupKeyB) {
          // Preserve first-appearance order: use the earliest rowOrder or created_at within each group
          const aOrder = rowOrderRef.current.get(a?.id);
          const bOrder = rowOrderRef.current.get(b?.id);
          const aFirst = typeof aOrder === 'number' ? aOrder : Infinity;
          const bFirst = typeof bOrder === 'number' ? bOrder : Infinity;
          return aFirst - bFirst;
        }
        // Within same group (same patient), preserve existing order
        const aOrder = rowOrderRef.current.get(a?.id);
        const bOrder = rowOrderRef.current.get(b?.id);
        if (typeof aOrder === 'number' && typeof bOrder === 'number' && aOrder !== bOrder) {
          return aOrder - bOrder;
        }
        if (typeof aOrder === 'number' && typeof bOrder !== 'number') return -1;
        if (typeof aOrder !== 'number' && typeof bOrder === 'number') return 1;
        return String(a?.created_at || '').localeCompare(String(b?.created_at || ''));
      })
      .map((log) => ({ ...log, ...(draftCellValues[log.id] || {}) }));

    const rows = [...sorted];

    insertedDraftRows.forEach((draft) => {
      const row = {
        id: draft.id,
        date: draft.date || '',
        patient_name: draft.patient_name || '',
        chart_number: draft.chart_number || '',
        visit_count: draft.visit_count || '',
        body_part: draft.body_part || '',
        therapist_name: draft.therapist_name || '',
        prescription: draft.prescription || '',
        prescription_count: draft.prescription_count || '',
        isDraft: true,
        isInsertedDraft: true,
      };

      const anchorIndex = rows.findIndex((item) => item.id === draft.anchorId);
      if (anchorIndex < 0) {
        rows.push(row);
        return;
      }

      const insertIndex = draft.placement === 'after' ? anchorIndex + 1 : anchorIndex;
      rows.splice(insertIndex, 0, row);
    });

    const flat = [];
    for (let i = 0; i < rows.length; ) {
      const current = rows[i];
      const date = String(current?.date || '');

      if (!date) {
        flat.push({ ...current, _isFirst: true, _isLast: true, _groupSize: 1 });
        i += 1;
        continue;
      }

      let j = i;
      while (j < rows.length && String(rows[j]?.date || '') === date) j += 1;

      for (let k = i; k < j; k += 1) {
        flat.push({
          ...rows[k],
          _isFirst: k === i,
          _isLast: k === j - 1,
          _groupSize: j - i,
        });
      }

      i = j;
    }

    // Read-only stats pages should not pay to render unused editable draft rows.
    const draftsNeeded = patientViewFilter
      ? 0
      : readOnly
        ? Math.max(0, extraDraftRows)
        : Math.max(60 - flat.length, 30) + extraDraftRows;
    for (let i = 0; i < draftsNeeded; i++) {
      const draftId = `draft-${i}`;
      flat.push({
        id: draftId,
        date: '', patient_name: '', chart_number: '', visit_count: '',
        body_part: '', therapist_name: '', prescription: '', prescription_count: '',
        ...(draftCellValues[draftId] || {}),
        isDraft: true, _isFirst: true, _isLast: true, _groupSize: 1,
      });
    }
    for (let i = 0; i < flat.length; i += 1) {
      flat[i]._rowIndex = i;
    }
    return flat;
  }, [
    draftCellValues,
    extraDraftRows,
    filteredInputLogs,
    insertedDraftRows,
    patientViewFilter,
    readOnly,
  ]);

  const rememberCurrentRowOrder = useCallback(() => {
    const nextOrder = new Map();
    gridData.forEach((row, index) => {
      if (!row?.id || row.isDraft) return;
      nextOrder.set(row.id, index);
    });
    rowOrderRef.current = nextOrder;
  }, [gridData]);

  useEffect(() => {
    setInsertedDraftRows([]);
    setDraftCellValues({});
    setPatientViewFilter(null);
  }, [currentYear, currentMonth, tableName]);

  useEffect(() => {
    if (!patientViewFilter) return;
    const therapistIsVisible = (
      !patientViewFilter.therapistName
      || visibleTherapists.some(
        (therapist) => therapist.name === patientViewFilter.therapistName
      )
    );
    const matchingLogExists = filteredInputLogs.length > 0;
    if (!therapistIsVisible || !matchingLogExists) {
      setPatientViewFilter(null);
    }
  }, [filteredInputLogs, patientViewFilter, visibleTherapists]);

  const frozenColumnCount = 0;

  const totalCountColIndex = FIXED_FIELDS.length + therapistPrescriptionColumns.length;
  const newPatientColIndex = totalCountColIndex + 1;
  const totalColCount = newPatientColIndex + 1;
  const therapistColumnWidth = useMemo(() => {
    if (isShinjangSpray) return 64;
    if (showOnlyTherapistPrescriptions) return 88;
    const count = Math.max(1, visibleTherapists.length);
    if (count <= 2) return 69;
    if (count <= 4) return 64;
    if (count <= 6) return 57;
    return 52;
  }, [isShinjangSpray, showOnlyTherapistPrescriptions, visibleTherapists.length]);
  const gridMinWidth = useMemo(() => {
    const fixedWidth = FIXED_FIELDS.reduce((sum, field) => sum + field.w, 0);
    const therapistWidth = therapistPrescriptionColumns.length * therapistColumnWidth;
    return fixedWidth + therapistWidth + SUMMARY_COL_WIDTH * 2;
  }, [therapistPrescriptionColumns.length, therapistColumnWidth]);
  const getColumnWidth = useCallback((colIndex) => {
    if (colIndex < FIXED_FIELDS.length) return FIXED_FIELDS[colIndex]?.w || 48;
    if (colIndex >= FIXED_FIELDS.length && colIndex < totalCountColIndex) return therapistColumnWidth;
    return SUMMARY_COL_WIDTH;
  }, [totalCountColIndex, therapistColumnWidth]);
  const getFrozenLeft = useCallback((colIndex) => {
    let left = 0;
    for (let i = 0; i < colIndex; i += 1) {
      left += getColumnWidth(i);
    }
    return left;
  }, [getColumnWidth]);
  const ROW_DATA_FIELDS = [
    ...FIXED_FIELDS.filter(f => f.id !== 'idx').map((field) => field.field),
    'therapist_name',
    'prescription',
    'prescription_count',
  ];

  const isTherapistGroupStartCol = (colIdx) => (
    colIdx >= FIXED_FIELDS.length &&
    colIdx < totalCountColIndex &&
    getTherapistPrescriptionColumn(colIdx)?.isGroupStart
  );
  const isTherapistGroupEndCol = (colIdx) => (
    colIdx >= FIXED_FIELDS.length &&
    colIdx < totalCountColIndex &&
    getTherapistPrescriptionColumn(colIdx)?.isGroupEnd
  );
  const isBlankValue = (value) => value == null || String(value).trim() === '';
  const isRowEmpty = (row) => ROW_DATA_FIELDS.every((field) => isBlankValue(row?.[field]));
  const dateSummaries = useMemo(() => {
    return buildShockwaveCountSummaries({
      rows: gridData,
      prescriptions,
      therapists: visibleTherapists,
    }).dateSummaries;
  }, [gridData, prescriptions, visibleTherapists]);

  const formatFullDateLabel = useCallback((date) => {
    const parts = String(date || '').split('-');
    if (parts.length !== 3) return String(date || '');
    return `${Number(parts[0])}년 ${Number(parts[1])}월 ${Number(parts[2])}일`;
  }, []);

  const getTherapistCountTooltip = useCallback((row, colIdx) => {
    if (!row?.date || colIdx < FIXED_FIELDS.length || colIdx >= totalCountColIndex) return null;
    const column = getTherapistPrescriptionColumn(colIdx);
    const therapist = column?.therapist;
    const tIdx = column?.therapistIndex;
    if (!therapist) return null;
    const summary = dateSummaries.get(row.date);
    const counts = summary?.byTherapistPrescription?.[therapist.name] || {};
    const patientNames =
      summary?.patientNamesByTherapistPrescription?.[therapist.name] || {};
    const therapistColor = THERAPIST_COLORS[tIdx % THERAPIST_COLORS.length];
    const patientIndicatorColor = getPatientIndicatorColor(therapistColor);
    const items = (therapistPrescriptionGroups[tIdx]?.prescriptions || [])
      .filter(Boolean)
      .map(p => ({
        label: p,
        count: Number(counts[p]) || 0,
        patientItems: (patientNames[p] || []).map((name) => ({
          name,
          therapistName: therapist.displayName || therapist.name,
          indicatorColor: patientIndicatorColor,
        })),
        prescriptionColor: getPrescriptionColor(
          p,
          effectivePrescriptionColors
        ),
      }))
      .filter(item => item.count > 0);
    const totalCount = items.reduce((sum, item) => sum + item.count, 0);
    if (totalCount <= 0) return null;
    return {
      date: formatFullDateLabel(row.date),
      therapistName: therapist.name,
      therapistColor,
      backgroundColor: `color-mix(in srgb, ${therapistColor} 42%, #fff)`,
      tooltipAccentColor: getTooltipAccentColor(therapistColor),
      totalCount,
      layout: 'prescription-patients',
      items,
    };
  }, [
    dateSummaries,
    effectivePrescriptionColors,
    formatFullDateLabel,
    getTherapistPrescriptionColumn,
    therapistPrescriptionGroups,
    totalCountColIndex,
  ]);

  const getTotalCountTooltip = useCallback((row) => {
    if (!row?.date || !row._isFirst) return null;
    const summary = dateSummaries.get(row.date);
    const totalCount = Number(summary?.total) || 0;
    if (totalCount <= 0) return null;

    return {
      date: formatFullDateLabel(row.date),
      summaryLabel: `총 ${totalCount}건`,
      backgroundColor: '#f1f5f9',
      tooltipAccentColor: '#334155',
      unit: '건',
      layout: 'prescription-patients',
      items: prescriptions
        .map((prescription) => ({
          label: prescription,
          count: Number(summary?.byPrescription?.[prescription]) || 0,
          prescriptionColor: getPrescriptionColor(
            prescription,
            effectivePrescriptionColors
          ),
          patientItems: visibleTherapists.flatMap((therapist, therapistIndex) => (
            summary?.patientNamesByTherapistPrescription?.[therapist.name]?.[prescription] || []
          ).map((patientName) => ({
            name: patientName,
            therapistName: therapist.displayName || therapist.name,
            indicatorColor: getPatientIndicatorColor(
              THERAPIST_COLORS[therapistIndex % THERAPIST_COLORS.length]
            ),
          }))),
        }))
        .filter((item) => item.count > 0),
    };
  }, [
    dateSummaries,
    effectivePrescriptionColors,
    formatFullDateLabel,
    prescriptions,
    visibleTherapists,
  ]);

  const getNewPatientTooltip = useCallback((row) => {
    if (!row?.date || !row._isFirst) return null;
    const summary = dateSummaries.get(row.date);
    const totalCount = Number(summary?.newPatient) || 0;
    if (totalCount <= 0) return null;

    return {
      date: formatFullDateLabel(row.date),
      summaryLabel: `총 ${totalCount}명`,
      backgroundColor: '#ffffff',
      tooltipAccentColor: '#047857',
      unit: '명',
      layout: 'therapist-patients',
      items: visibleTherapists
        .map((therapist, therapistIndex) => ({
          label: therapist.displayName || therapist.name,
          count: Number(summary?.newPatientByTherapist?.[therapist.name]) || 0,
          patientNames: summary?.newPatientNamesByTherapist?.[therapist.name] || [],
          therapistColor: THERAPIST_COLORS[
            therapistIndex % THERAPIST_COLORS.length
          ],
          therapistAccentColor: getTooltipAccentColor(
            THERAPIST_COLORS[therapistIndex % THERAPIST_COLORS.length]
          ),
        }))
        .filter((item) => item.count > 0),
    };
  }, [dateSummaries, formatFullDateLabel, visibleTherapists]);

  // ─── 2. CELL VALUE HELPERS ────────────────────────────────
  const getVal = (row, colIdx) => {
    if (colIdx === 0) {
      if (Number.isInteger(row?._rowIndex) && row._rowIndex >= 0) {
        return row._rowIndex + 1;
      }
      const idx = gridData.indexOf(row);
      return idx >= 0 ? idx + 1 : '';
    }
    if (colIdx < FIXED_FIELDS.length) {
      const f = FIXED_FIELDS[colIdx];
      if (f.id === 'date') {
        if (!row.date) return '';
        const p = row.date.split('-');
        return p.length === 3 ? `${p[1]}/${p[2]}` : row.date;
      }
      return row[f.field] || '';
    }
    if (colIdx === totalCountColIndex) {
      if (!row._isFirst) return '';
      return dateSummaries.get(row.date)?.total || '';
    }
    if (colIdx === newPatientColIndex) {
      if (!row._isFirst) return '';
      return dateSummaries.get(row.date)?.newPatient || '';
    }
    const column = getTherapistPrescriptionColumn(colIdx);
    const t = column?.therapist;
    if (!t) return '';
    const pres = column.prescription;
    if (!pres) return '';
    if (row.therapist_name === t.name && prescriptionsMatch(row.prescription, pres)) {
      return (row.prescription_count !== null && row.prescription_count !== undefined) ? row.prescription_count : '1';
    }
    return '';
  };

  // ─── 3. SELECTION, FOCUS, EDIT STATE ──────────────────────
  const [focus, setFocus] = useState(null); // {r, c}
  const [sel, setSel] = useState(null); // {r1,c1,r2,c2}
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(null); // {r,c,val}
  const [ctxMenu, setCtxMenu] = useState(null);
  const [countTooltip, setCountTooltip] = useState(null);
  const [mergedCells, setMergedCells] = useState({}); // key "r-c" -> {rs, cs}

  const togglePatientFilter = useCallback((therapistName, prescription) => {
    if (!isPrescriptionPatientFilterEnabled) return;
    setPatientViewFilter((current) => (
      isSameTherapistPrescriptionFilter(current, therapistName, prescription)
        ? null
        : { therapistName, prescription }
    ));
    setCountTooltip(null);
  }, [isPrescriptionPatientFilterEnabled]);

  const toggleNewPatientFilter = useCallback((date = null) => {
    if (!isPrescriptionPatientFilterEnabled) return;
    setPatientViewFilter((current) => (
      isSameNewPatientFilter(current, date)
        ? null
        : { newPatientOnly: true, date: date || null }
    ));
    setCountTooltip(null);
  }, [isPrescriptionPatientFilterEnabled]);

  useEffect(() => {
    setFocus(null);
    setSel(null);
    setDragging(false);
    setEditing(null);
    setCtxMenu(null);
    setCountTooltip(null);
    setClipboardSource(null);
  }, [patientViewFilter]);

  const wrapRef = useRef(null);
  const inputRef = useRef(null);
  const imeOpenRef = useRef(false);
  const editingValueRef = useRef('');
  const datePickerRef = useRef(null);
  const ctxMenuRef = useRef(null);
  const todayDateKey = useMemo(() => toDateKey(getTodayKST()), []);

  const showCountTooltip = useCallback((target, tooltip) => {
    if (!target || !tooltip) return;
    const rect = target.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 768;
    const items = Array.isArray(tooltip.items) ? tooltip.items : [];
    const textWeight = items.reduce((sum, item) => {
      const labelLength = String(item?.label || '').length;
      const countLength = String(item?.count ?? '').length;
      return sum + labelLength + countLength + 4;
    }, 0);
    const isListTooltip = tooltip.layout === 'list';
    const isPrescriptionPatientsTooltip = tooltip.layout === 'prescription-patients';
    const isTherapistPatientsTooltip = tooltip.layout === 'therapist-patients';
    const isPatientNamesTooltip =
      isPrescriptionPatientsTooltip || isTherapistPatientsTooltip;
    const desiredWidth = isListTooltip
      ? 190
      : isPrescriptionPatientsTooltip
        ? Math.min(720, Math.max(220, items.length * 135))
        : isTherapistPatientsTooltip
          ? 220
          : Math.min(520, Math.max(220, 126 + textWeight * 8));
    const tooltipWidth = Math.min(desiredWidth, Math.max(160, viewportWidth - 24));
    const halfWidth = tooltipWidth / 2;
    const minX = 12 + halfWidth;
    const maxX = viewportWidth - 12 - halfWidth;
    const rawX = rect.left + rect.width / 2;
    const x = Math.min(Math.max(rawX, minX), Math.max(minX, maxX));
    const estimatedRows = Math.max(1, Math.ceil((items.length * 78) / tooltipWidth));
    const prescriptionPatientRows = isPrescriptionPatientsTooltip
      ? Math.max(
        1,
        ...items.map((item) => (
          item.patientItems?.length || item.patientNames?.length || 0
        ))
      )
      : 0;
    const therapistPatientRows = isTherapistPatientsTooltip
      ? items.reduce((sum, item) => sum + Math.max(1, (item.patientNames || []).length), 0)
      : 0;
    const estimatedHeight = isPrescriptionPatientsTooltip
      ? 92 + prescriptionPatientRows * 18
      : isPatientNamesTooltip
        ? 58 + items.length * 34 + therapistPatientRows * 18
        : 58 + estimatedRows * 27;
    const showAbove = rect.bottom + estimatedHeight + 12 > viewportHeight && rect.top > estimatedHeight + 12;
    setCountTooltip({
      ...tooltip,
      x,
      y: showAbove ? rect.top - 8 : rect.bottom + 8,
      width: tooltipWidth,
      placement: showAbove ? 'above' : 'below',
    });
  }, []);

  const visitTooltipHoverRef = useRef(null);
  const visitTooltipDebounceTimerRef = useRef(null);
  const clearVisitTooltipTimer = useCallback(() => {
    if (visitTooltipDebounceTimerRef.current) {
      clearTimeout(visitTooltipDebounceTimerRef.current);
      visitTooltipDebounceTimerRef.current = null;
    }
  }, []);
  useEffect(() => () => {
    clearVisitTooltipTimer();
  }, [clearVisitTooltipTimer]);
  const hideCountTooltip = useCallback(() => {
    clearVisitTooltipTimer();
    visitTooltipHoverRef.current = null;
    setCountTooltip(null);
  }, [clearVisitTooltipTimer]);

  const showVisitPrescriptionTooltip = useCallback((targetEl, row) => {
    clearVisitTooltipTimer();
    const patientTarget = resolveGridRowPatientHistoryTarget(row);
    const baseCacheKey = buildVisitHistoryCacheKey(row);
    if (!targetEl || !patientTarget || !baseCacheKey) return;

    const rowIsShinjang = isShinjangSprayPrescription(row?.prescription);
    const treatmentScope = (isShinjangSpray || rowIsShinjang)
      ? 'shinjang_spray'
      : (tableName === 'manual_therapy_patient_logs' ? 'manual_therapy' : 'shockwave');
    const queryTables = treatmentScope === 'shinjang_spray'
      ? ['shockwave_patient_logs', 'manual_therapy_patient_logs']
      : [treatmentScope === 'manual_therapy' ? 'manual_therapy_patient_logs' : 'shockwave_patient_logs'];
    const cacheKey = `${treatmentScope}|${baseCacheKey}`;
    const hoverToken = `${cacheKey}|${row?.date || ''}|${row?.id || ''}|${Date.now()}`;
    visitTooltipHoverRef.current = hoverToken;

    const visitLabel = String(row?.visit_count || '').trim();
    const headerTitle = `${patientTarget.patientName || patientTarget.chartNumber}${visitLabel ? (visitLabel === '-' ? ' · (-)' : ` · ${visitLabel}회차`) : ''}`;
    const getColor = (prescription) => getPrescriptionColor(prescription, settings);

    const renderFromHistory = (historyRows, isLoadingExtra = false) => {
      const breakdown = buildVisitPrescriptionBreakdown({
        historyRows,
        targetRow: row,
        treatmentScope,
        getPrescriptionColorFn: getColor,
      });
      if (breakdown.items.length === 0 && !isLoadingExtra) return;
      showCountTooltip(targetEl, {
        layout: 'list',
        date: headerTitle,
        summaryLabel: isLoadingExtra
          ? `누적 ${breakdown.totalCount}회 (전체 이력 조회 중...)`
          : `누적 ${breakdown.totalCount}회`,
        unit: '회',
        items: breakdown.items.length > 0
          ? breakdown.items
          : [{ label: '이력 조회 중...', count: '' }],
        backgroundColor: '#ffffff',
        tooltipAccentColor: '#2563eb',
      });
    };

    const currentMonthMatchingRows = safeInputLogs
      .filter((item) => matchesVisitHistoryPatient(item, row))
      .map((item) => ({
        ...item,
        _table: item?._table || tableName,
      }));

    // 1회차는 현재 행 정보만으로 충분하므로 DB 조회 생략
    if (visitLabel === '1' && currentMonthMatchingRows.length > 0) {
      renderFromHistory(currentMonthMatchingRows, false);
      return;
    }

    const cachedHistory = visitPrescriptionHistoryCache.get(cacheKey);
    if (Array.isArray(cachedHistory)) {
      renderFromHistory(cachedHistory, false);
      return;
    }

    // 즉시 현재 월 데이터로 미리보기 표시 후, 일정 시간 머무를 때만 DB 조회
    renderFromHistory(currentMonthMatchingRows, true);

    visitTooltipDebounceTimerRef.current = setTimeout(async () => {
      visitTooltipDebounceTimerRef.current = null;
      if (visitTooltipHoverRef.current !== hoverToken) return;

      try {
        let requestPromise = visitPrescriptionInFlightRequests.get(cacheKey);
        if (!requestPromise) {
          const fields = 'id,date,patient_name,chart_number,prescription,prescription_count,scheduler_cell_key,created_at';
          const buildQuery = (table) => {
            let query = supabase.from(table).select(fields);
            if (patientTarget.chartNumber) {
              query = query.eq('chart_number', patientTarget.chartNumber);
            } else if (patientTarget.patientName) {
              query = query.ilike('patient_name', `%${patientTarget.patientName}%`);
            }
            return query.order('date', { ascending: true }).order('id', { ascending: true }).limit(1000);
          };
          requestPromise = Promise.all(
            queryTables.map(async (table) => {
              const res = await buildQuery(table);
              return Array.isArray(res?.data) ? res.data.map((item) => ({ ...item, _table: table })) : [];
            })
          )
            .then((results) => {
              const merged = [...results.flat(), ...currentMonthMatchingRows];
              visitPrescriptionHistoryCache.set(cacheKey, merged);
              return merged;
            })
            .finally(() => {
              visitPrescriptionInFlightRequests.delete(cacheKey);
            });
          visitPrescriptionInFlightRequests.set(cacheKey, requestPromise);
        }

        const combinedHistory = await requestPromise;
        if (visitTooltipHoverRef.current === hoverToken) {
          renderFromHistory(combinedHistory, false);
        }
      } catch (error) {
        console.error('회차별 처방 이력 조회 실패:', error);
        if (visitTooltipHoverRef.current === hoverToken) {
          renderFromHistory(currentMonthMatchingRows, false);
        }
      }
    }, VISIT_TOOLTIP_HOVER_DEBOUNCE_MS);
  }, [clearVisitTooltipTimer, isShinjangSpray, safeInputLogs, settings, showCountTooltip, tableName]);

  const selNorm = sel ? {
    r1: Math.min(sel.r1, sel.r2), c1: Math.min(sel.c1, sel.c2),
    r2: Math.max(sel.r1, sel.r2), c2: Math.max(sel.c1, sel.c2),
  } : null;

  const inSel = (r, c) => selNorm && r >= selNorm.r1 && r <= selNorm.r2 && c >= selNorm.c1 && c <= selNorm.c2;

  // ─── 4. MERGE / UNMERGE ───────────────────────────────────
  const getMergeKey = (r, c) => `${r}-${c}`;
  const makeRowSnapshot = useCallback((row) => ({
    date: row?.date || '',
    patient_name: row?.patient_name || '',
    chart_number: row?.chart_number || '',
    visit_count: row?.visit_count || '',
    body_part: row?.body_part || '',
    therapist_name: row?.therapist_name || '',
    prescription: row?.prescription || '',
    prescription_count: row?.prescription_count || '',
  }), []);

  const setLocalDraftRow = useCallback((rowId, nextValues, isInsertedDraft) => {
    const normalized = {
      date: nextValues?.date || '',
      patient_name: nextValues?.patient_name || '',
      chart_number: nextValues?.chart_number || '',
      visit_count: nextValues?.visit_count || '',
      body_part: nextValues?.body_part || '',
      therapist_name: nextValues?.therapist_name || '',
      prescription: nextValues?.prescription || '',
      prescription_count: nextValues?.prescription_count || '',
    };

    if (isInsertedDraft) {
      setInsertedDraftRows((prev) => prev.map((item) => (
        item.id === rowId ? { ...item, ...normalized } : item
      )));
      return;
    }

    setDraftCellValues((prev) => ({
      ...prev,
      [rowId]: normalized,
    }));
  }, []);

  const clearLocalDraftRow = useCallback((rowId, isInsertedDraft) => {
    if (isInsertedDraft) {
      setInsertedDraftRows((prev) => prev.filter((item) => item.id !== rowId));
      return;
    }
    setDraftCellValues((prev) => {
      const next = { ...prev };
      delete next[rowId];
      return next;
    });
  }, []);

  const applyRowSnapshot = useCallback(async (targetRow, snapshot) => {
    if (!targetRow || !snapshot) return;
    const affectedDates = new Set();
    if (targetRow?.date) affectedDates.add(targetRow.date);
    if (snapshot?.date) affectedDates.add(snapshot.date);

    const payload = {
      date: snapshot.date || `${currentYear}-${String(currentMonth).padStart(2,'0')}-01`,
      patient_name: snapshot.patient_name || '',
      chart_number: snapshot.chart_number || '',
      visit_count: snapshot.visit_count || '',
      body_part: snapshot.body_part || '',
      therapist_name: snapshot.therapist_name || '',
      prescription: snapshot.prescription || '',
      prescription_count: snapshot.prescription_count || '',
      source: targetRow.source || 'manual',
    };

    try {
      if (targetRow.isDraft) {
        const { error } = await supabase.from(tableName).insert([payload]);
        if (error) throw error;
        clearLocalDraftRow(targetRow.id, targetRow.isInsertedDraft);
      } else {
        const { error } = await supabase.from(tableName).update(payload).eq('id', targetRow.id);
        if (error) throw error;
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('clinic-stats-cache-invalidate'));
      }
      rememberCurrentRowOrder();
      await fetchLogs();
      for (const date of affectedDates) {
        if (!date) continue;
        try {
          await runSyncForDate(date);
        } catch (error) {
          console.error('Failed to sync stats row snapshot to scheduler:', error);
        }
      }
    } catch (error) {
      console.error('Failed to apply stats row snapshot:', error);
      addToast('행 데이터를 저장하지 못했습니다. 다시 시도해 주세요.', 'error');
      await fetchLogs();
    }
  }, [addToast, clearLocalDraftRow, currentMonth, currentYear, fetchLogs, rememberCurrentRowOrder, runSyncForDate, tableName]);

  const insertDraftRow = useCallback((anchorRow, placement) => {
    if (!anchorRow) return;
    setInsertedDraftRows((prev) => ([
      ...prev,
      {
        id: `inserted-draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        anchorId: anchorRow.id,
        placement,
        date: anchorRow.date || '',
        patient_name: '',
        chart_number: '',
        visit_count: '',
        body_part: '',
        therapist_name: '',
        prescription: '',
        prescription_count: '',
      }
    ]));
  }, []);

  const getMergedInto = (r, c) => {
    for (const [key, { rs, cs }] of Object.entries(mergedCells)) {
      const [mr, mc] = key.split('-').map(Number);
      if (r >= mr && r < mr + rs && c >= mc && c < mc + cs && !(r === mr && c === mc)) {
        return key;
      }
    }
    return null;
  };

  const handleMerge = () => {
    if (!selNorm) return;
    const { r1, c1, r2, c2 } = selNorm;
    if (r1 === r2 && c1 === c2) return;
    const key = getMergeKey(r1, c1);
    setMergedCells(prev => ({
      ...prev,
      [key]: { rs: r2 - r1 + 1, cs: c2 - c1 + 1 }
    }));
  };

  const handleUnmerge = () => {
    if (!focus) return;
    const key = getMergeKey(focus.r, focus.c);
    if (mergedCells[key]) {
      setMergedCells(prev => { const n = { ...prev }; delete n[key]; return n; });
      return;
    }
    const into = getMergedInto(focus.r, focus.c);
    if (into) {
      setMergedCells(prev => { const n = { ...prev }; delete n[into]; return n; });
    }
  };

  // ─── 5. EDITING ───────────────────────────────────────────
  const startEdit = useCallback((r, c, isDblClick = false, initialChar = null) => {
    if (readOnly) return;
    if (c === totalCountColIndex || c === newPatientColIndex) return;
    
    const nextValue = initialChar !== null ? initialChar : getVal(gridData[r], c);
    const isKorean = initialChar && /[ㄱ-ㅎㅏ-ㅣ가-힣]/.test(initialChar);
    imeOpenRef.current = !!isKorean;

    editingValueRef.current = nextValue;
    setEditing({ r, c, val: nextValue, isDblClick });
  }, [gridData, newPatientColIndex, readOnly, totalCountColIndex]);

  const finishEdit = async () => {
    if (!editing) return;
    if (readOnly) {
      setEditing(null);
      wrapRef.current?.focus();
      return;
    }
    const saveRequestId = ++editSaveRequestRef.current;
    const { r, c } = editing;
    const val = editingValueRef.current ?? editing.val ?? '';
    setEditing(null);
    wrapRef.current?.focus();

    const row = gridData[r];
    const oldVal = getVal(row, c);
    if (val === oldVal) return;
    const affectedDates = new Set();
    if (row?.date) affectedDates.add(row.date);

    try {
    if (c < FIXED_FIELDS.length) {
      const field = FIXED_FIELDS[c].field;
      let v = val;
      if (field === 'date' && v.trim()) {
        v = parseFlexibleDate(v, currentYear, currentMonth);
      }

      let updatePayload = { [field]: v };
      if (field === 'body_part' && v.trim()) updatePayload.body_part = toTitleCaseBodyPart(v);

      if (field === 'patient_name' && v.trim()) {
        const queryName = v.trim().replace(/\*/g, '').replace(/\(-\)/g, '').trim();
        const lastLog = findLatestPatientHistoryLog(patientHistoryIndex, queryName, row.id);
        if (lastLog) {
          updatePayload.patient_name = queryName;
          updatePayload.chart_number = lastLog.chart_number || '';
          updatePayload.body_part = lastLog.body_part || '';
          const lastVisit = parseInt(lastLog.visit_count || '0', 10);
          updatePayload.visit_count = lastVisit > 0 ? String(lastVisit + 1) : '2';
        }
      }

      if (row.isDraft) {
        const fallbackDate = patientHistoryIndex.latestDate ||
          `${currentYear}-${String(currentMonth).padStart(2,'0')}-01`;
        const nextDraft = {
          date: row.date || fallbackDate,
          patient_name: row.patient_name || '',
          chart_number: row.chart_number || '',
          visit_count: row.visit_count || '',
          body_part: row.body_part || '',
          therapist_name: row.therapist_name || '',
          prescription: row.prescription || '',
          prescription_count: row.prescription_count || 0,
          ...updatePayload,
        };
        if (!nextDraft.date) nextDraft.date = fallbackDate;

        if (!String(nextDraft.patient_name || '').trim()) {
          setLocalDraftRow(row.id, nextDraft, row.isInsertedDraft);
          return;
        }

        if (nextDraft.date) affectedDates.add(nextDraft.date);
        const ins = { ...nextDraft, source: 'manual' };
        const { error } = await supabase.from(tableName).insert([ins]);
        if (error) throw error;
        if (editSaveRequestRef.current === saveRequestId) {
          clearLocalDraftRow(row.id, row.isInsertedDraft);
        }
      } else {
        const nextRow = { ...row, ...updatePayload };
        setLocalDraftRow(row.id, nextRow, false); // 낙관적 업데이트
        if (nextRow?.date) affectedDates.add(nextRow.date);
        
        const { error } = isRowEmpty(nextRow)
          ? await supabase.from(tableName).delete().eq('id', row.id)
          : await supabase.from(tableName).update(updatePayload).eq('id', row.id);
        if (error) throw error;
      }
    } else {
      const column = getTherapistPrescriptionColumn(c);
      const t = column?.therapist;
      if (!t) return;
      const pres = column.prescription;
      const intVal = parseInt(val.trim(), 10) || 0;

      if (row.isDraft) {
        if (!val.trim()) return;
        const fallbackDate = patientHistoryIndex.latestDate ||
          `${currentYear}-${String(currentMonth).padStart(2,'0')}-01`;
        const nextDraft = {
          date: row.date || fallbackDate,
          patient_name: row.patient_name || '',
          chart_number: row.chart_number || '',
          visit_count: row.visit_count || '',
          body_part: row.body_part || '',
          therapist_name: t.name,
          prescription: pres,
          prescription_count: intVal,
        };

        if (!String(nextDraft.patient_name || '').trim()) {
          setLocalDraftRow(row.id, nextDraft, row.isInsertedDraft);
          return;
        }

        if (nextDraft.date) affectedDates.add(nextDraft.date);
        const { error } = await supabase.from(tableName).insert([{ ...nextDraft, source: 'manual' }]);
        if (error) throw error;
        if (editSaveRequestRef.current === saveRequestId) {
          clearLocalDraftRow(row.id, row.isInsertedDraft);
        }
      } else {
        const expectedName = t.name;
        if (val.trim() === '') {
          if (row.therapist_name === expectedName && prescriptionsMatch(row.prescription, pres)) {
            const clearedFields = { therapist_name: '', prescription: '', prescription_count: 0 };
            const nextRow = { ...row, ...clearedFields };
            setLocalDraftRow(row.id, nextRow, false); // 낙관적 업데이트
            const { error } = isRowEmpty(nextRow)
              ? await supabase.from(tableName).delete().eq('id', row.id)
              : await supabase.from(tableName).update(clearedFields).eq('id', row.id);
            if (error) throw error;
          }
        } else {
          const updateFields = { therapist_name: expectedName, prescription: pres, prescription_count: intVal };
          const nextRow = { ...row, ...updateFields };
          setLocalDraftRow(row.id, nextRow, false); // 낙관적 업데이트
          const { error } = await supabase.from(tableName).update(updateFields).eq('id', row.id);
          if (error) throw error;
        }
      }
    }
    rememberCurrentRowOrder();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('clinic-stats-cache-invalidate'));
    }
    if (editSaveRequestRef.current === saveRequestId) {
      await fetchLogs();
      for (const date of affectedDates) {
        if (!date) continue;
        try {
          await runSyncForDate(date);
        } catch (error) {
          console.error('Failed to sync stats edit to scheduler:', error);
        }
      }
    }
    } catch (error) {
      console.error('Failed to save stats grid edit:', error);
      if (editSaveRequestRef.current === saveRequestId) {
        await fetchLogs();
      }
    }
  };

  const updateEditingValue = useCallback((r, c, value, isDblClick = false) => {
    if (readOnly) return;
    editingValueRef.current = value;
    setEditing((prev) => {
      if (prev && prev.r === r && prev.c === c) {
        return { ...prev, val: value, isDblClick };
      }
      return { r, c, val: value, isDblClick };
    });
  }, [readOnly]);

  // ─── 6. MOUSE HANDLERS ───────────────────────────────────
  const onMouseDown = (e, r, c) => {
    if (e.button === 2) return;
    if (editing) finishEdit();
    setFocus({ r, c });
    setSel({ r1: r, c1: c, r2: r, c2: c });
    setDragging(true);
    setCtxMenu(null);
  };
  const onMouseEnter = (r, c) => { if (dragging) setSel(prev => prev ? { ...prev, r2: r, c2: c } : prev); };
  const onMouseUp = () => setDragging(false);
  const onDblClick = (r, c) => { startEdit(r, c, true); };
  const onCtxMenu = (e, r, c) => {
    e.preventDefault();
    if (editing) finishEdit();
    if (!inSel(r, c)) { setFocus({ r, c }); setSel({ r1: r, c1: c, r2: r, c2: c }); }
    setCtxMenu({ x: e.clientX, y: e.clientY, r, c });
  };

  const onRowHeaderMouseDown = (e, r) => {
    if (e.button === 2) return;
    if (editing) finishEdit();
    selectRow(r);
    setDragging(false);
  };

  const onRowHeaderContextMenu = (e, r) => {
    e.preventDefault();
    if (editing) finishEdit();
    selectRow(r);
    setCtxMenu({ x: e.clientX, y: e.clientY, r, type: 'row' });
  };

  // ─── 7. CLIPBOARD ────────────────────────────────────────
  const doCopy = () => {
    if (!selNorm) return;
    setClipboardSource({ ...selNorm, mode: 'copy' });
    let tsv = '';
    for (let r = selNorm.r1; r <= selNorm.r2; r++) {
      const row = [];
      for (let c = selNorm.c1; c <= selNorm.c2; c++) row.push(getVal(gridData[r], c));
      tsv += row.join('\t') + '\n';
    }
    navigator.clipboard.writeText(tsv);
  };

  const recordUndo = (action) => {
    setUndoStack(prev => [action, ...prev].slice(0, 50));
  };

  const doUndo = async () => {
    if (readOnly) return;
    const action = undoStack[0];
    if (!action) return;
    const mutationRequestId = ++bulkMutationRequestRef.current;
    setUndoStack(prev => prev.slice(1));

    try {
      if (action.type === 'edit') {
        const { id, field, oldVal, date } = action;
        const { error } = await supabase.from(tableName).update({ [field]: oldVal }).eq('id', id);
        if (error) throw error;
        if (date) await runSyncForDate(date);
      } else if (action.type === 'bulk') {
        const upsertPayloadMap = new Map();

        action.changes.forEach(c => {
          const existing = upsertPayloadMap.get(c.id) || { id: c.id };
          if (c.field === 'prescription_stats') {
            existing.therapist_name = c.oldVal.t;
            existing.prescription = c.oldVal.p;
            existing.prescription_count = c.oldVal.c;
          } else {
            existing[c.field] = c.oldVal;
          }
          upsertPayloadMap.set(c.id, existing);
        });

        const upsertPayloads = Array.from(upsertPayloadMap.values());
        if (upsertPayloads.length > 0) {
          const { error } = await supabase.from(tableName).upsert(upsertPayloads);
          if (error) throw error;
        }

        for (const d of action.affectedDates) {
          if (d) await runSyncForDate(d);
        }
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('clinic-stats-cache-invalidate'));
      }
      if (bulkMutationRequestRef.current === mutationRequestId) {
        await fetchLogs();
      }
    } catch (error) {
      console.error('Failed to undo stats grid change:', error);
      addToast('실행 취소(Undo) 작업을 적용하지 못했습니다.', 'error');
      if (bulkMutationRequestRef.current === mutationRequestId) {
        await fetchLogs();
      }
    }
  };
  const doPaste = async (text, startR, startC) => {
    if (readOnly) return;
    const mutationRequestId = ++bulkMutationRequestRef.current;
    const affectedDates = new Set();
    const rows = text.split('\n').map(l => l.split('\t'));
    const undoChanges = [];
    const bulkUpdates = [];
    const bulkInserts = [];

    for (let i = 0; i < rows.length; i++) {
      if (rows[i].length === 1 && rows[i][0] === '') continue;
      const r = startR + i;
      if (r >= gridData.length) break;
      const row = gridData[r];
      if (row?.date) affectedDates.add(row.date);

      for (let j = 0; j < rows[i].length; j++) {
        const c = startC + j;
        if (c >= totalCountColIndex) break;
        const v = rows[i][j].trim();
        const oldVal = getVal(row, c);
        if (oldVal === v) continue;

        if (c < FIXED_FIELDS.length) {
          const field = FIXED_FIELDS[c].field;
          undoChanges.push({ id: row.id, field, oldVal, newVal: v });
          if (row.isDraft) {
            if (v) {
              const parsedDate = field === 'date' ? parseFlexibleDate(v, currentYear, currentMonth) : `${currentYear}-${String(currentMonth).padStart(2,'0')}-01`;
              const ins = { date: parsedDate, patient_name: '', chart_number: '', visit_count: '', body_part: '', therapist_name: '', prescription: '', prescription_count: '' };
              ins[field] = v;
              bulkInserts.push(ins);
              if (ins.date) affectedDates.add(ins.date);
            }
          } else {
            const nextVal = field === 'date' ? parseFlexibleDate(v, currentYear, currentMonth) : v;
            bulkUpdates.push({ id: row.id, data: { [field]: nextVal } });
            if (field === 'date') {
               affectedDates.add(nextVal);
            }
          }
        } else {
          const column = getTherapistPrescriptionColumn(c);
          const t = column?.therapist;
          if (!t) continue;
          const pres = column.prescription;
          const expectedName = t.name;
          undoChanges.push({ id: row.id, field: 'prescription_stats', oldVal: { t: row.therapist_name, p: row.prescription, c: row.prescription_count }, newVal: { t: expectedName, p: pres, c: v } });
          if (!row.isDraft) {
            bulkUpdates.push({ id: row.id, data: { therapist_name: expectedName, prescription: pres, prescription_count: v } });
          }
        }
      }
    }

    try {
      if (bulkInserts.length > 0) {
        const { error } = await supabase.from(tableName).insert(bulkInserts);
        if (error) throw error;
      }
      if (bulkUpdates.length > 0) {
        const upsertPayload = bulkUpdates.map(u => ({ id: u.id, ...u.data }));
        const { error } = await supabase.from(tableName).upsert(upsertPayload);
        if (error) throw error;
      }

      // Clear visual source highlight after a successful paste.
      if (clipboardSource?.mode === 'cut') {
        await clearRange(clipboardSource);
      }
      if (clipboardSource) {
        setClipboardSource(null);
      }

      recordUndo({ type: 'bulk', changes: undoChanges, affectedDates: Array.from(affectedDates) });
      rememberCurrentRowOrder();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('clinic-stats-cache-invalidate'));
      }
      if (bulkMutationRequestRef.current === mutationRequestId) {
        await fetchLogs();
        for (const d of affectedDates) {
          if (d) await runSyncForDate(d);
        }
      }
    } catch (error) {
      console.error('Failed to paste stats grid range:', error);
      addToast('붙여넣기한 데이터를 저장하는 중 일부 혹은 전체가 실패했습니다.', 'error');
      if (bulkMutationRequestRef.current === mutationRequestId) {
        await fetchLogs();
      }
    }
  };

  const clearRange = async (range) => {
    const affectedDates = new Set();
    const undoChanges = [];
    const deleteIds = [];
    const upsertPayloads = [];

    for (let r = range.r1; r <= range.r2; r++) {
      const row = gridData[r];
      if (row.isDraft) continue;
      if (row?.date) affectedDates.add(row.date);
      const updatePayload = {};
      for (let c = range.c1; c <= range.c2; c++) {
        if (c >= totalCountColIndex) continue;
        const oldVal = getVal(row, c);
        if (c < FIXED_FIELDS.length) {
          const field = FIXED_FIELDS[c].field;
          updatePayload[field] = '';
          undoChanges.push({ id: row.id, field, oldVal, newVal: '' });
        } else {
          const column = getTherapistPrescriptionColumn(c);
          const t = column?.therapist;
          if (t && row.therapist_name === t.name && prescriptionsMatch(row.prescription, column.prescription)) {
            updatePayload.therapist_name = '';
            updatePayload.prescription = '';
            updatePayload.prescription_count = '';
            undoChanges.push({ id: row.id, field: 'prescription_stats', oldVal: { t: row.therapist_name, p: row.prescription, c: row.prescription_count }, newVal: { t: '', p: '', c: '' } });
          }
        }
      }
      if (Object.keys(updatePayload).length > 0) {
        const nextRow = { ...row, ...updatePayload };
        if (isRowEmpty(nextRow)) {
          deleteIds.push(row.id);
        } else {
          upsertPayloads.push({ id: row.id, ...updatePayload });
        }
      }
    }

    try {
      if (upsertPayloads.length > 0) {
        const { error } = await supabase.from(tableName).upsert(upsertPayloads);
        if (error) throw error;
      }
      if (deleteIds.length > 0) {
        const { error } = await supabase.from(tableName).delete().in('id', deleteIds);
        if (error) throw error;
      }
    } catch (error) {
      console.error('Failed to clear stats grid range:', error);
      addToast('선택한 범위의 데이터를 비우는 중 오류가 발생했습니다.', 'error');
      throw error;
    }

    return { undoChanges, affectedDates: Array.from(affectedDates) };
  };

  const doDelete = async () => {
    if (readOnly) return;
    if (!selNorm) return;
    const mutationRequestId = ++bulkMutationRequestRef.current;
    const { undoChanges, affectedDates } = await clearRange(selNorm);
    recordUndo({ type: 'bulk', changes: undoChanges, affectedDates });
    rememberCurrentRowOrder();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('clinic-stats-cache-invalidate'));
    }
    if (bulkMutationRequestRef.current === mutationRequestId) {
      await fetchLogs();
      for (const date of affectedDates) {
        if (date) await runSyncForDate(date);
      }
    }
  };

  const doDeleteRow = async (r, options = {}) => {
    if (readOnly) return;
    const { skipConfirm = false } = options;
    const row = gridData[r];
    if (row?.isDraft) {
      clearLocalDraftRow(row.id, row.isInsertedDraft);
      setCtxMenu(null);
      return;
    }
    if (row && !row.isDraft && (skipConfirm || window.confirm(`${row.patient_name} 행을 삭제하시겠습니까?`))) {
      const affectedDate = row.date || '';
      try {
        const { error } = await supabase.from(tableName).delete().eq('id', row.id);
        if (error) throw error;
        setCtxMenu(null);
        rememberCurrentRowOrder();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('clinic-stats-cache-invalidate'));
        }
        await fetchLogs();
        if (affectedDate) {
          try {
            await runSyncForDate(affectedDate);
          } catch (error) {
            console.error('Failed to sync deleted stats row to scheduler:', error);
          }
        }
      } catch (error) {
        console.error('Failed to delete stats row:', error);
        addToast('행 삭제에 실패했습니다. 다시 시도해 주세요.', 'error');
      }
    }
  };

  const selectRow = useCallback((r) => {
    setFocus({ r, c: 0 });
    setSel({ r1: r, c1: 0, r2: r, c2: totalColCount - 1 });
    setCtxMenu(null);
    wrapRef.current?.focus();
  }, [totalColCount]);

  const copyRow = useCallback((r) => {
    const row = gridData[r];
    if (!row) return;
    const snapshot = makeRowSnapshot(row);
    rowClipboardRef.current = { row: snapshot, mode: 'copy' };
    const values = [snapshot.date, snapshot.patient_name, snapshot.chart_number, snapshot.visit_count, snapshot.body_part, snapshot.therapist_name, snapshot.prescription, snapshot.prescription_count];
    navigator.clipboard?.writeText(values.join('\t')).catch(() => {});
  }, [gridData, makeRowSnapshot]);

  const cutRow = useCallback(async (r) => {
    copyRow(r);
    rowClipboardRef.current.mode = 'cut';
    await doDeleteRow(r);
  }, [copyRow, doDeleteRow]);

  const pasteRow = useCallback(async (r) => {
    const clipboard = rowClipboardRef.current;
    const row = gridData[r];
    if (!clipboard?.row || !row) return;
    await applyRowSnapshot(row, clipboard.row);
    if (clipboard.mode === 'cut') rowClipboardRef.current = { row: null, mode: null };
  }, [applyRowSnapshot, gridData]);

  // ─── 8. KEYBOARD ─────────────────────────────────────────
  useEffect(() => {
    const kd = (e) => {
      if (ctxMenu && e.key === 'Escape') { setCtxMenu(null); return; }
      if (clipboardSource && e.key === 'Escape') { setClipboardSource(null); return; }
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); doUndo(); return; }
      if (editing) {
        if (e.key === 'Escape') { setEditing(null); return; }
        if (e.key === 'Enter') {
          if (e.isComposing || isComposingRef.current) {
            return;
          }
          e.preventDefault();
          finishEdit().then(() => {
            const nr = Math.min(editing.r + 1, gridData.length - 1);
            setFocus({ r: nr, c: editing.c });
            setSel({ r1: nr, c1: editing.c, r2: nr, c2: editing.c });
          });
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          finishEdit().then(() => {
            const nc = Math.min(editing.c + 1, totalColCount - 1);
            setFocus({ r: editing.r, c: nc });
            setSel({ r1: editing.r, c1: nc, r2: editing.r, c2: nc });
          });
          return;
        }
        return;
      }
      if (!focus) return;
      let { r, c } = focus;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'f' || e.key === 'F' || e.code === 'KeyF')) {
        if (wrapRef.current && wrapRef.current.offsetParent !== null) {
          const target = resolveGridRowPatientHistoryTarget(gridData[r]);
          if (target) {
            e.preventDefault();
            e.stopPropagation();
            openStatsPatientHistory(target);
            return;
          }
        }
      }
      if (e.key === 'Escape') {
        setFocus(null);
        setSel(null);
        return;
      }
      const isWholeRowSelected = !!selNorm && selNorm.r1 === selNorm.r2 && selNorm.r1 === r && selNorm.c1 === 0 && selNorm.c2 === totalColCount - 1;
      if (e.key === 'ArrowUp') r = Math.max(0, r - 1);
      if (e.key === 'ArrowDown') r = Math.min(gridData.length - 1, r + 1);
      if (e.key === 'ArrowLeft') c = Math.max(0, c - 1);
      if (e.key === 'ArrowRight') c = Math.min(totalColCount - 1, c + 1);
      if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        setFocus({ r, c });
        setSel(e.shiftKey && sel ? { ...sel, r2: r, c2: c } : { r1: r, c1: c, r2: r, c2: c });
        return;
      }
      if (e.key === 'Enter') { e.preventDefault(); startEdit(r, c, true); return; }
      if (e.key === 'Tab') { e.preventDefault(); const nc = Math.min(c+1, totalColCount-1); setFocus({r, c:nc}); setSel({r1:r,c1:nc,r2:r,c2:nc}); return; }
      if (!readOnly && (e.metaKey || e.ctrlKey) && (e.key === '+' || e.key === '=' || e.code === 'Equal' || e.code === 'NumpadAdd')) {
        if (isWholeRowSelected) {
          e.preventDefault();
          insertDraftRow(gridData[r], 'after');
          return;
        }
      }
      if (!readOnly && (e.metaKey || e.ctrlKey) && (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract')) {
        if (isWholeRowSelected) {
          e.preventDefault();
          doDeleteRow(r, { skipConfirm: true });
          return;
        }
      }
      if (!readOnly && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); doDelete(); return; }
      if (!readOnly && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'g') { e.preventDefault(); e.shiftKey ? handleUnmerge() : handleMerge(); return; }
      if ((e.metaKey || e.ctrlKey) && e.key === 'c') { e.preventDefault(); doCopy(); return; }
      if (!readOnly && (e.metaKey || e.ctrlKey) && e.key === 'x') { e.preventDefault(); doCopy(); doDelete(); return; }
      
      // Let keydown handle the first keystroke to prevent focus loss issues
      if (!readOnly && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && c < totalCountColIndex) {
        e.preventDefault();
        startEdit(r, c, false, e.key);
      }
    };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  }, [clipboardSource, doCopy, doDelete, doDeleteRow, doUndo, editing, finishEdit, focus, gridData, handleMerge, handleUnmerge, insertDraftRow, readOnly, sel, selNorm, startEdit, totalColCount, totalCountColIndex, ctxMenu]);

  useEffect(() => {
    const handleOutsideClick = (event) => {
      if (!focus && !sel) return;
      if (wrapRef.current?.contains(event.target)) return;
      if (event.target?.closest?.('[data-preserve-schedule-selection="true"]')) return;
      setFocus(null);
      setSel(null);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [focus, sel]);

  useEffect(() => {
    const isVisible = Boolean(wrapRef.current && wrapRef.current.offsetParent !== null);
    const target = isVisible && focus && gridData[focus.r]
      ? resolveGridRowPatientHistoryTarget(gridData[focus.r])
      : null;
    setActiveStatsPatientHistoryTarget(target);
    return () => setActiveStatsPatientHistoryTarget(null);
  }, [focus, gridData]);

  const scrollToTodayRow = useCallback(() => {
    const todayRowIndex = findNearestDateRowIndex(gridData, todayDateKey);
    if (todayRowIndex < 0) return false;

    setFocus({ r: todayRowIndex, c: 1 });
    setSel({ r1: todayRowIndex, c1: 1, r2: todayRowIndex, c2: 1 });

    requestAnimationFrame(() => {
      const targetRow = wrapRef.current?.querySelector(`[data-grid-row-index="${todayRowIndex}"]`);
      if (!targetRow) return;
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    });

    return true;
  }, [gridData, todayDateKey]);

  useEffect(() => {
    const handleTodayShortcut = (event) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 't') return;
      if (editing || isEditableShortcutTarget(event.target)) return;

      event.preventDefault();
      event.stopPropagation();
      scrollToTodayRow();
    };

    window.addEventListener('keydown', handleTodayShortcut, true);
    return () => window.removeEventListener('keydown', handleTodayShortcut, true);
  }, [editing, scrollToTodayRow]);

  useEffect(() => {
    const handler = (e) => {
      if (editing) return;
      if (readOnly) return;
      if (!focus) return;
      const text = (e.clipboardData || window.clipboardData).getData('text');
      if (text) { e.preventDefault(); doPaste(text, focus.r, focus.c); }
    };
    window.addEventListener('paste', handler);
    return () => window.removeEventListener('paste', handler);
  }, [focus, editing, doPaste, readOnly]);

  useEffect(() => {
    if (editing && inputRef.current) { 
      inputRef.current.focus(); 
      if (editing.isDblClick && editing.c === FIXED_FIELDS.findIndex(f => f.field === 'date') && datePickerRef.current) {
        try {
          datePickerRef.current.showPicker();
        } catch {
          // showPicker is best effort.
        }
      }
    }
  }, [editing]);

  useEffect(() => {
    if (editing && inputRef.current && !imeOpenRef.current) inputRef.current.select();
  }, [editing]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [ctxMenu]);

  useLayoutEffect(() => {
    if (!ctxMenu || !ctxMenuRef.current) return;

    const menuRect = ctxMenuRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const margin = 12;

    let nextX = ctxMenu.x;
    let nextY = ctxMenu.y;

    if (nextX + menuRect.width + margin > viewportWidth) {
      nextX = Math.max(margin, viewportWidth - menuRect.width - margin);
    }

    if (nextY + menuRect.height + margin > viewportHeight) {
      nextY = Math.max(margin, viewportHeight - menuRect.height - margin);
    }

    if (nextX < margin) nextX = margin;
    if (nextY < margin) nextY = margin;

    if (nextX !== ctxMenu.x || nextY !== ctxMenu.y) {
      setCtxMenu((prev) => (prev ? { ...prev, x: nextX, y: nextY } : prev));
    }
  }, [ctxMenu]);

  // ─── 9. COMPUTED TOTALS ───────────────────────────────────
  const {
    dateSummaries: headerDateSummaries,
    grandTotal,
    newPatientTotal,
    therapistTotals,
  } = useMemo(() => {
    return buildShockwaveCountSummaries({
      rows: patientViewFilter?.newPatientOnly
        ? filteredInputLogs
        : therapistFilteredInputLogs,
      prescriptions,
      therapists: visibleTherapists,
    });
  }, [
    filteredInputLogs,
    patientViewFilter?.newPatientOnly,
    prescriptions,
    therapistFilteredInputLogs,
    visibleTherapists,
  ]);

  const grandCountTooltipData = useMemo(() => {
    if (tableName === 'manual_therapy_patient_logs' || grandTotal <= 0) return null;

    const prescriptionCounts = Object.fromEntries(
      prescriptions.map((prescription) => [prescription, 0])
    );
    headerDateSummaries.forEach((summary) => {
      prescriptions.forEach((prescription) => {
        prescriptionCounts[prescription] += Number(summary?.byPrescription?.[prescription]) || 0;
      });
    });

    return {
      date: `${Number(currentYear)}년 ${Number(currentMonth)}월`,
      summaryLabel: `총 ${grandTotal}건`,
      backgroundColor: '#e2e8f0',
      tooltipAccentColor: '#334155',
      unit: '건',
      layout: 'list',
      items: prescriptions
        .map((prescription) => ({
          label: prescription,
          count: prescriptionCounts[prescription],
          prescriptionColor: getPrescriptionColor(
            prescription,
            effectivePrescriptionColors
          ),
        }))
        .filter((item) => item.count > 0),
    };
  }, [
    currentMonth,
    currentYear,
    effectivePrescriptionColors,
    grandTotal,
    headerDateSummaries,
    prescriptions,
    tableName,
  ]);

  const grandNewPatientTooltipData = useMemo(() => {
    if (tableName === 'manual_therapy_patient_logs' || newPatientTotal <= 0) return null;

    const therapistCounts = Object.fromEntries(
      visibleTherapists.map((therapist) => [therapist.name, 0])
    );
    headerDateSummaries.forEach((summary) => {
      visibleTherapists.forEach((therapist) => {
        therapistCounts[therapist.name] +=
          Number(summary?.newPatientByTherapist?.[therapist.name]) || 0;
      });
    });

    return {
      date: `${Number(currentYear)}년 ${Number(currentMonth)}월`,
      summaryLabel: `총 ${newPatientTotal}명`,
      backgroundColor: '#dcfce7',
      tooltipAccentColor: '#047857',
      unit: '명',
      layout: 'list',
      items: visibleTherapists.map((therapist) => ({
        label: therapist.displayName || therapist.name,
        count: therapistCounts[therapist.name],
      })),
    };
  }, [
    currentMonth,
    currentYear,
    headerDateSummaries,
    newPatientTotal,
    tableName,
    visibleTherapists,
  ]);
  const canFilterMonthlyNewPatients =
    isPrescriptionPatientFilterEnabled && newPatientTotal > 0;
  const isMonthlyNewPatientFilterActive = isSameNewPatientFilter(
    patientViewFilter,
    null
  );

  // ─── 10. RENDER ───────────────────────────────────────────
  const gridWrapperClassName = [
    'sw-grid-wrapper',
    tableName === 'manual_therapy_patient_logs' ? 'sw-grid-wrapper--manual' : 'sw-grid-wrapper--shockwave',
  ].join(' ');

  return (
    <div className="sw-grid-shell">
    <div
      className={gridWrapperClassName}
      ref={wrapRef}
      tabIndex={0}
      onMouseUp={onMouseUp}
      data-treatment={isShinjangSpray ? '신장분사' : undefined}
    >
      <table
        className="sw-grid-table"
        data-treatment={isShinjangSpray ? '신장분사' : undefined}
        style={{ minWidth: `${gridMinWidth}px` }}
      >
        <colgroup>
          {FIXED_FIELDS.map((f) => <col key={f.id} style={{ width: f.w, minWidth: f.w }} />)}
          {therapistPrescriptionColumns.map((column) => (
            <col
              key={`${column.therapist.key}-${column.prescription}`}
              style={{ width: therapistColumnWidth, minWidth: therapistColumnWidth }}
            />
          ))}
          <col style={{ width: SUMMARY_COL_WIDTH, minWidth: SUMMARY_COL_WIDTH }} />
          <col style={{ width: SUMMARY_COL_WIDTH, minWidth: SUMMARY_COL_WIDTH }} />
        </colgroup>

        <thead>
          {/* Row 1: Title */}
          <tr className="sw-header-row sw-header-row-title">
            <th
              colSpan={totalColCount}
              className={`grid-title ${patientViewFilter ? 'grid-title--filter-active' : ''}`}
              onDoubleClick={patientViewFilter
                ? () => setPatientViewFilter(null)
                : undefined}
              title={patientViewFilter
                ? '더블클릭하여 현황 필터 해제'
                : undefined}
            >
              <div className="grid-title-inner">
                <span className="grid-title-text">{gridTitle}</span>
              </div>
            </th>
          </tr>

          {/* Row 2: Fixed Fields + Therapist Names + Summary Labels */}
          <tr className="sw-header-row sw-header-row-therapists">
            {FIXED_FIELDS.map((f, i) => (
              <th
                key={f.id}
                rowSpan={3}
                className={frozenColumnCount > 0 && i < frozenColumnCount
                  ? `hdr-fixed hdr-fixed-${i + 1} ${i === frozenColumnCount - 1 ? 'hdr-fixed-last' : ''}`
                  : ''
                }
              >
                {f.label}
              </th>
            ))}
            {therapistPrescriptionGroups.map((group, idx) => {
              const therapistCount = therapistTotals[idx]?.total || 0;
              const hasSinglePrescription = group.prescriptions.length === 1;
              const canFilter = isPrescriptionPatientFilterEnabled && therapistCount > 0;
              const isActiveFilter = isSameTherapistPrescriptionFilter(
                patientViewFilter,
                group.therapist.name,
                null
              );
              return (
                <th
                  key={`tn-${group.therapist.key}`}
                  colSpan={group.prescriptions.length}
                  className={[
                    'hdr-therapist',
                    idx > 0 ? 'therapist-group-start' : '',
                    'therapist-group-end',
                    hasSinglePrescription ? 'hdr-therapist--single-prescription' : '',
                    canFilter ? 'hdr-therapist--filterable' : '',
                    isActiveFilter ? 'hdr-therapist--filter-active' : '',
                  ].filter(Boolean).join(' ')}
                  style={{ backgroundColor: THERAPIST_COLORS[idx % THERAPIST_COLORS.length] }}
                  onDoubleClick={canFilter
                    ? () => togglePatientFilter(group.therapist.name, null)
                    : undefined}
                  title={canFilter
                    ? isActiveFilter
                      ? '더블클릭하여 치료사 현황 필터 해제'
                      : `${group.therapist.displayName} 치료사 현황만 보기 (더블클릭)`
                    : undefined}
                >
                  <span className="sw-grid-therapist-name">{group.therapist.displayName}</span>
                  <span className="sw-grid-therapist-count"> ({therapistCount}건)</span>
                </th>
              );
            })}
            <th rowSpan={2} className="hdr-total total-group-start">총건수</th>
            <th rowSpan={2} className="hdr-total hdr-new-patient">{secondarySummaryLabel}</th>
          </tr>

          {/* Row 3: Prescription Names */}
          <tr className="sw-header-row sw-header-row-prescriptions">
            {therapistPrescriptionGroups.map((group, idx) => group.prescriptions.map((p, pIdx) => {
              const prescriptionHasPatients = Boolean(p) && therapistTotals.some(
                (total) => (total?.byPres?.[p] || 0) > 0
              );
              const canFilter = isPrescriptionPatientFilterEnabled && prescriptionHasPatients;
              const isActiveFilter = isSameTherapistPrescriptionFilter(
                patientViewFilter,
                null,
                p
              );
              return (
                <th
                  key={`${group.therapist.key}-${p || 'empty'}-${pIdx}`}
                  className={[
                    'hdr-pres',
                    !p ? 'hdr-pres--empty' : '',
                    pIdx === 0 ? 'therapist-group-start' : '',
                    pIdx === group.prescriptions.length - 1 ? 'therapist-group-end' : '',
                    canFilter ? 'hdr-pres--filterable' : '',
                    isActiveFilter ? 'hdr-pres--filter-active' : '',
                  ].filter(Boolean).join(' ')}
                  style={{ backgroundColor: THERAPIST_COLORS[idx % THERAPIST_COLORS.length] }}
                  onDoubleClick={canFilter
                    ? () => togglePatientFilter(null, p)
                    : undefined}
                  title={canFilter
                    ? isActiveFilter
                      ? '더블클릭하여 전체 치료사 처방 필터 해제'
                      : `${formatPrescriptionHeader(p)} 처방 환자를 모든 치료사에서 보기 (더블클릭)`
                    : !p ? '완료 처방 없음' : undefined}
                >
                  <span className="sw-grid-prescription-label">{formatPrescriptionHeader(p)}</span>
                </th>
              );
            }))}
          </tr>

          {/* Row 4: Column-wise totals (Prescription Totals + Grand Totals) */}
          <tr className="sw-header-row sw-header-row-prescription-totals">
            {therapistPrescriptionGroups.map((group, idx) => group.prescriptions.map((p, pIdx) => {
              const prescriptionCount = p ? therapistTotals[idx]?.byPres[p] || 0 : 0;
              const canFilter = isPrescriptionPatientFilterEnabled && prescriptionCount > 0;
              const isActiveFilter = isSameTherapistPrescriptionFilter(
                patientViewFilter,
                group.therapist.name,
                p
              );
              return (
                <th
                  key={`${group.therapist.key}-${p || 'empty'}-${pIdx}-inner`}
                  className={[
                    'hdr-pres-total',
                    !p ? 'hdr-pres-total--empty' : '',
                    pIdx === 0 ? 'therapist-group-start' : '',
                    pIdx === group.prescriptions.length - 1 ? 'therapist-group-end' : '',
                    canFilter ? 'hdr-pres-total--filterable' : '',
                    isActiveFilter ? 'hdr-pres-total--filter-active' : '',
                  ].filter(Boolean).join(' ')}
                  style={{ backgroundColor: THERAPIST_TOTAL_COLORS[idx % THERAPIST_TOTAL_COLORS.length] }}
                  onDoubleClick={canFilter
                    ? () => togglePatientFilter(group.therapist.name, p)
                    : undefined}
                  title={canFilter
                    ? isActiveFilter
                      ? '더블클릭하여 환자 필터 해제'
                      : `${group.therapist.displayName} · ${formatPrescriptionHeader(p)} 환자만 보기 (더블클릭)`
                    : undefined}
                >
                  {!p ? '-' : prescriptionCount}
                </th>
              );
            }))}
            <th
              className={`hdr-grand-total total-group-start ${grandCountTooltipData ? 'hdr-grand-total--hoverable' : ''}`}
              onMouseEnter={grandCountTooltipData
                ? (event) => showCountTooltip(event.currentTarget, grandCountTooltipData)
                : undefined}
              onMouseLeave={grandCountTooltipData ? hideCountTooltip : undefined}
            >
              {grandTotal}건
            </th>
            <th
              className={[
                'hdr-grand-total',
                'hdr-new-patient-total',
                grandNewPatientTooltipData ? 'hdr-grand-total--hoverable' : '',
                canFilterMonthlyNewPatients ? 'hdr-new-patient-total--filterable' : '',
                isMonthlyNewPatientFilterActive ? 'hdr-new-patient-total--filter-active' : '',
              ].filter(Boolean).join(' ')}
              onMouseEnter={grandNewPatientTooltipData
                ? (event) => showCountTooltip(event.currentTarget, grandNewPatientTooltipData)
                : undefined}
              onMouseLeave={grandNewPatientTooltipData ? hideCountTooltip : undefined}
              onDoubleClick={canFilterMonthlyNewPatients
                ? () => toggleNewPatientFilter(null)
                : undefined}
              title={canFilterMonthlyNewPatients
                ? isMonthlyNewPatientFilterActive
                  ? '더블클릭하여 당월 전체 신환 필터 해제'
                  : '당월 전체 신환 현황만 보기 (더블클릭)'
                : undefined}
            >
              {newPatientTotal}명
            </th>
          </tr>
        </thead>

        <tbody>
          {gridData.map((row, ri) => {
            const isWholeRowSelected = !!selNorm && selNorm.r1 === ri && selNorm.r2 === ri && selNorm.c1 === 0 && selNorm.c2 === totalColCount - 1;
            const isTodayRow = row._isFirst && row.date === todayDateKey;
            const rowClasses = [
              row._isFirst && row.date ? 'tr-date-start' : '',
              row._isLast && row.date ? 'tr-date-end' : '',
              isTodayRow ? 'tr-today-row' : '',
              isWholeRowSelected ? 'tr-row-selected' : '',
            ].filter(Boolean).join(' ');
            return (
            <tr key={row.id} data-grid-row-index={ri} className={rowClasses}>
              {Array.from({ length: totalColCount }, (_, ci) => {
                const isDateCol = ci === 1;
                const isTotalCol = ci === totalCountColIndex;
                const isNewPatientCol = ci === newPatientColIndex;

                const isDateGroupMergedCol = (isDateCol || isTotalCol || isNewPatientCol) && row.date;
                const isSingleDateGroupMergedCol = isDateGroupMergedCol && (row._groupSize || 1) === 1;

                // 날짜별 그룹 병합 셀의 경우 첫 행이 아닐 때는 td를 렌더링하지 않아야 정상 병합됨
                if (isDateGroupMergedCol && !row._isFirst) {
                  return null;
                }

                if (getMergedInto(ri, ci)) return null;

                const mergeInfo = mergedCells[getMergeKey(ri, ci)];
                const rs = isDateGroupMergedCol ? (row._groupSize || 1) : (mergeInfo?.rs || 1);
                const cs = isDateGroupMergedCol ? 1 : (mergeInfo?.cs || 1);

                const isSel = inSel(ri, ci);
                const isFoc = focus?.r === ri && focus?.c === ci;
                const isEdit = editing?.r === ri && editing?.c === ci;
                const isPatientNameCol = ci < FIXED_FIELDS.length && FIXED_FIELDS[ci]?.field === 'patient_name';
                const isVisitCountCol = ci < FIXED_FIELDS.length && FIXED_FIELDS[ci]?.field === 'visit_count';
                const patientHistoryTarget = isPatientNameCol
                  ? resolveGridRowPatientHistoryTarget(row)
                  : null;
                const canHoverVisitBreakdown = Boolean(
                  isVisitCountCol
                  && !isEdit
                  && String(row?.visit_count || '').trim()
                  && resolveGridRowPatientHistoryTarget(row)
                );
                let val = getVal(row, ci);
                if (isPatientNameCol && !isEdit) {
                  val = stripPatientPrescriptionTag(val);
                } else if (ci < FIXED_FIELDS.length && FIXED_FIELDS[ci]?.field === 'body_part' && !isEdit) {
                  val = formatBodyPartPresetDisplayText(val);
                }
                const canFilterDateNewPatients =
                  isPrescriptionPatientFilterEnabled
                  && isNewPatientCol
                  && val !== '';
                const isDateNewPatientFilterActive =
                  canFilterDateNewPatients
                  && isSameNewPatientFilter(patientViewFilter, row.date);

                let groupCls = '';
                if (isDateGroupMergedCol) {
                  if (!row._isFirst) { val = ''; groupCls = row._isLast ? 'grp-last' : 'grp-mid'; }
                  else if (!row._isLast) groupCls = 'grp-first';
                }
                let cls = 'gc';
                if (isSel) cls += ' gc-sel';
                if (isWholeRowSelected) cls += ' gc-row-selected';
                if (isFoc) cls += ' gc-foc';
                if (groupCls) cls += ' ' + groupCls;
                if (ci < frozenColumnCount) {
                    cls += ` gc-fixed gc-fixed-${ci + 1}`;
                }
                if (ci === 0) cls += ' gc-row-index';
                if (isDateCol) cls += ' gc-date-cell';
                if (isSingleDateGroupMergedCol) cls += ' gc-single-date-group';
                if (ci === FIXED_FIELDS.length - 1) cls += ' fixed-field-last';
                if (patientHistoryTarget) cls += ' gc-patient-name-cell';
                if (canHoverVisitBreakdown) cls += ' gc-visit-hoverable';
                if (clipboardSource && ri >= clipboardSource.r1 && ri <= clipboardSource.r2 && ci >= clipboardSource.c1 && ci <= clipboardSource.c2) {
                    cls += clipboardSource.mode === 'cut' ? ' gc-cut-source' : ' gc-copy-source';
                }
                if (ci < FIXED_FIELDS.length && FIXED_FIELDS[ci]?.bold) cls += ' gc-bold';
                if (ci >= FIXED_FIELDS.length && ci < totalCountColIndex) cls += ' gc-therapist-value';
                if (readOnly && ci >= FIXED_FIELDS.length && ci < totalCountColIndex) cls += ' gc-patient-filterable';
                if (isTotalCol) cls += ' gc-total total-group-start';
                if (isNewPatientCol) cls += ' gc-total gc-new-patient';
                if (isDateGroupMergedCol && row._isFirst && ri + rs === gridData.length) {
                  cls += ' gc-grid-bottom';
                }
                if (canFilterDateNewPatients) cls += ' gc-new-patient--filterable';
                if (isDateNewPatientFilterActive) cls += ' gc-new-patient--filter-active';
                if (isTherapistGroupStartCol(ci)) cls += ' therapist-group-start';
                if (isTherapistGroupEndCol(ci)) cls += ' therapist-group-end';

                const isFrozenCol = ci < frozenColumnCount;
                const fixedLeft = isFrozenCol ? getFrozenLeft(ci) : undefined;
                const frozenStyle = isFrozenCol ? {
                  position: 'sticky',
                  left: fixedLeft,
                  zIndex: isFoc || isEdit ? 35 : 28,
                  borderRight: ci === frozenColumnCount - 1 ? '1px solid var(--grid-strong)' : undefined,
                } : undefined;

                const showInput = isEdit || (!readOnly && isFoc);

                if (showInput) {
                  return (
                    <td
                      key={ci}
                      className={cls}
                      rowSpan={rs > 1 ? rs : undefined}
                      colSpan={cs > 1 ? cs : undefined}
                      style={{ padding: 0, ...frozenStyle }}
                      onMouseDown={e => (ci === 0 ? onRowHeaderMouseDown(e, ri) : onMouseDown(e, ri, ci))}
                      onMouseEnter={() => onMouseEnter(ri, ci)}
                      onContextMenu={e => (ci === 0 ? onRowHeaderContextMenu(e, ri) : onCtxMenu(e, ri, ci))}
                    >
                      <div style={{ position: 'relative', width: '100%', height: '100%', minHeight: '30px' }}>
                        {!isEdit && (
                          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', pointerEvents: 'none' }}>
                            <div style={{ padding: '0 8px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{val}</div>
                            <div className="gc-dot" />
                          </div>
                        )}
                        <input 
                          key={isEdit && editing.isDblClick ? 'edit' : 'hidden'}
                          ref={isEdit ? inputRef : (el) => { if (el && !isEdit) { el.focus(); } }} 
                          className="gc-input" 
                          data-hidden-input={!isEdit ? 'true' : undefined}
                          style={isEdit ? {
                            width: '100%', height: '100%', boxSizing: 'border-box',
                            position: 'relative',
                            zIndex: 2,
                          } : {
                            position: 'absolute',
                            top: 0, left: 0,
                            width: '1px', height: '1px',
                            opacity: 0,
                            padding: 0, border: 'none', outline: 'none',
                            pointerEvents: 'none',
                          }}
                          value={isEdit ? editing.val : ''} 
                          onCompositionStart={() => {
                            isComposingRef.current = true;
                          }}
                          onCompositionEnd={() => {
                            isComposingRef.current = false;
                          }}
                          onInput={(e) => {
                            if (!isEdit) {
                              updateEditingValue(ri, ci, e.target.value, false);
                            }
                          }}
                          onChange={(e) => {
                            if (isEdit) {
                              updateEditingValue(ri, ci, e.target.value, editing.isDblClick);
                            }
                          }}
                          onBlur={isEdit ? finishEdit : undefined} 
                        />
                        {isDateCol && isEdit && (
                          <input 
                            type="date"
                            ref={datePickerRef}
                            style={{ position: 'absolute', opacity: 0, right: 0, top: 0, width: 0, height: 0, pointerEvents: 'none' }}
                            onChange={e => {
                              if (e.target.value) {
                                updateEditingValue(ri, ci, e.target.value, true);
                                setTimeout(finishEdit, 50);
                              }
                            }}
                          />
                        )}
                      </div>
                    </td>
                  );
                }

                const countTooltipData = (!isTotalCol && !isNewPatientCol && ci >= FIXED_FIELDS.length && ci < totalCountColIndex)
                  ? getTherapistCountTooltip(row, ci)
                  : null;
                let cellTooltipData = countTooltipData;
                let displayVal = val;
                if (isTotalCol && val !== '') {
                  cellTooltipData = getTotalCountTooltip(row);
                  displayVal = (
                    <div className="sw-grid-total-cell sw-grid-count-hover">
                      <span className="sw-grid-summary-main-number">{val}</span>
                    </div>
                  );
                }
                if (isNewPatientCol && val !== '') {
                  cellTooltipData = getNewPatientTooltip(row);
                  displayVal = (
                    <div className="sw-grid-new-patient-cell sw-grid-count-hover">
                      <span className="sw-grid-new-patient-total">{val}</span>
                    </div>
                  );
                }
                if (countTooltipData) {
                  displayVal = (
                    <div className="sw-grid-count-hover">
                      <span className="sw-grid-count-value">{val}</span>
                    </div>
                  );
                }

                const cellStyle = {
                  ...frozenStyle,
                  ...(isDateGroupMergedCol
                    ? isSingleDateGroupMergedCol || isTotalCol || isNewPatientCol
                      ? { verticalAlign: 'middle', paddingTop: 0, paddingBottom: 0 }
                      : { verticalAlign: 'top', paddingTop: '4px' }
                    : {})
                };

                return (
                  <td
                    key={ci}
                    className={cls}
                    rowSpan={rs > 1 ? rs : undefined}
                    colSpan={cs > 1 ? cs : undefined}
                    style={cellStyle}
                    onMouseDown={e => (ci === 0 ? onRowHeaderMouseDown(e, ri) : onMouseDown(e, ri, ci))}
                    onMouseEnter={(e) => {
                      onMouseEnter(ri, ci);
                      if (canHoverVisitBreakdown) {
                        showVisitPrescriptionTooltip(e.currentTarget, row);
                      } else if (cellTooltipData) {
                        showCountTooltip(e.currentTarget, cellTooltipData);
                      }
                    }}
                    onMouseLeave={(canHoverVisitBreakdown || cellTooltipData) ? hideCountTooltip : undefined}
                    onDoubleClick={() => {
                      if (patientHistoryTarget && readOnly) {
                        openStatsPatientHistory(patientHistoryTarget);
                      } else if (canFilterDateNewPatients) {
                        toggleNewPatientFilter(row.date);
                      } else if (readOnly && ci >= FIXED_FIELDS.length && ci < totalCountColIndex) {
                        const colInfo = getTherapistPrescriptionColumn(ci);
                        if (colInfo?.therapist?.name) {
                          togglePatientFilter(colInfo.therapist.name, colInfo.prescription || null);
                        }
                      } else {
                        onDblClick(ri, ci);
                      }
                    }}
                    onContextMenu={e => (ci === 0 ? onRowHeaderContextMenu(e, ri) : onCtxMenu(e, ri, ci))}
                  >
                    {displayVal}
                  </td>
                );
              })}
            </tr>
          );
        })}
        </tbody>
      </table>

      <ShockwaveDataGridCountTooltip tooltip={countTooltip} />

      {/* Context Menu */}
      {ctxMenu && (
        <div ref={ctxMenuRef} className="shockwave-context-menu" style={{ top: ctxMenu.y, left: ctxMenu.x }} onMouseDown={e => e.stopPropagation()}>
          {ctxMenu.type === 'row' ? (
            <>
              <button type="button" className="context-menu-item" onClick={() => { selectRow(ctxMenu.r); setCtxMenu(null); }}>행 선택</button>
              <button type="button" className="context-menu-item" onClick={() => { copyRow(ctxMenu.r); setCtxMenu(null); }}>행 복사</button>
              {!readOnly && (
                <>
                  <button type="button" className="context-menu-item" onClick={() => { cutRow(ctxMenu.r); setCtxMenu(null); }}>행 잘라내기</button>
                  <button type="button" className="context-menu-item" onClick={() => { pasteRow(ctxMenu.r); setCtxMenu(null); }}>행 붙여넣기</button>
                  <div className="context-menu-divider" />
                  <button type="button" className="context-menu-item" onClick={() => { insertDraftRow(gridData[ctxMenu.r], 'before'); setCtxMenu(null); }}>위에 행 삽입</button>
                  <button type="button" className="context-menu-item" onClick={() => { insertDraftRow(gridData[ctxMenu.r], 'after'); setCtxMenu(null); }}>아래에 행 삽입</button>
                  <div className="context-menu-divider" />
                  <button type="button" className="context-menu-item context-menu-danger" onClick={() => { doDeleteRow(ctxMenu.r); setCtxMenu(null); }}>행 삭제</button>
                </>
              )}
            </>
          ) : (
            <>
              <button type="button" className="context-menu-item" onClick={() => { doCopy(); setCtxMenu(null); }}>복사 <span className="ctx-shortcut">⌘C</span></button>
              {!readOnly && (
                <>
                  <button type="button" className="context-menu-item" onClick={() => { doCopy(); doDelete(); setCtxMenu(null); }}>잘라내기 <span className="ctx-shortcut">⌘X</span></button>
                  <button type="button" className="context-menu-item" onClick={async () => {
                    try { const t = await navigator.clipboard.readText(); doPaste(t, ctxMenu.r, ctxMenu.c); } catch { alert('Ctrl+V를 사용하세요.'); }
                    setCtxMenu(null);
                  }}>붙여넣기 <span className="ctx-shortcut">⌘V</span></button>
                  <div className="context-menu-divider" />
                  <button type="button" className="context-menu-item" onClick={() => { handleMerge(); setCtxMenu(null); }}>셀 병합 <span className="ctx-shortcut">⌘G</span></button>
                  <button type="button" className="context-menu-item" onClick={() => { handleUnmerge(); setCtxMenu(null); }}>셀 병합 해제 <span className="ctx-shortcut">⌘⇧G</span></button>
                  <div className="context-menu-divider" />
                  <button type="button" className="context-menu-item" onClick={() => { doDelete(); setCtxMenu(null); }}>선택 내용 지우기 <span className="ctx-shortcut">Del</span></button>
                  <button type="button" className="context-menu-item context-menu-danger" onClick={() => { doDeleteRow(ctxMenu.r); setCtxMenu(null); }}>이 행 영구 삭제</button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
    </div>
  );
}
