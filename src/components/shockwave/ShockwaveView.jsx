import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useSchedule } from '../../contexts/ScheduleContext';

import { getTodayKST, isSameDate } from '../../lib/calendarUtils';
import { supabase } from '../../lib/supabaseClient';
import useInsuranceUsage from './useInsuranceUsage';
import useOutsideInsuranceCounts from './useOutsideInsuranceCounts';
import { formatOutsideInsuranceCounts, isOutsideInsuranceTableMissing, readOutsideInsuranceCounts } from '../../lib/outsideInsuranceCounts';
import { resolveLoadedSchedulePrescription } from '../../lib/scheduleLoadedPrescriptionUtils';
import { fetchInsurancePatientRecords } from '../../lib/insuranceUsageRepository';
import { getInsurancePatient } from '../../lib/insuranceUsageUtils';
import {
  CONTEXT_MENU_DISMISS_GRACE_MS,
  shouldIgnoreContextMenuDismissEvent,
} from '../../lib/contextMenuDismissUtils';
import {
  getPatientHistoryDraggedModalOffset,
  matchesPatientHistoryRowKey,
  getPatientHistoryNameOnlySearchTarget,
  getPatientHistoryTreatmentGroup,
  isNameOnlyPatientHistoryDraft,
} from '../../lib/patientHistoryModalUtils';
import { buildBlankScheduleCleanupPayload, sanitizeBlankScheduleCellData } from '../../lib/scheduleBlankCellCleanupUtils';
import {
  MAX_SCHEDULE_TIME_COL_WIDTH,
  MIN_SCHEDULE_TIME_COL_WIDTH,
} from '../../lib/scheduleGridSizeUtils';
import { markIntentionalClearPayload } from '../../lib/scheduleMergeUtils';
import { buildClearReservationGroupPayload, getReservationGroupFromMergeSpan } from '../../lib/scheduleReservationGroupUtils';
import {
  clearSupersededScheduleInputValue,
  consumeSupersededScheduleDraft,
  invalidateScheduleCellSaveVersions,
  supersedeDeletedScheduleCellDrafts,
} from '../../lib/scheduleSaveStateUtils';
import { isTreatmentCancelBg, isTreatmentCompleteBg } from '../../lib/scheduleStatusUtils';
import { buildManualTherapyUnmergePayload, getManualTherapyRowSpan } from '../../lib/manualTherapyMergeUtils';
import { buildManualTherapyAutoMergePayload } from '../../lib/scheduleManualTherapyAutoMergeUtils';
import {
  get4060PrescriptionFromContent,
  getActionDoseTagFromPrescription,
  has4060Pattern,
  normalize4060StarOrder,
  updateDoseTagForPrescriptionContent,
} from '../../lib/schedulerContentFormat';
import {
  getEffectiveSettlementSettings,
  getEffectiveShinjangSpraySettings,
} from '../../lib/settlementSettings';
import { getPrescriptionFromConfiguredDoseTag, getPrescriptionScheduleSettings } from '../../lib/prescriptionScheduleSettings';
import { DAY_NAMES, getMonthlyDayOverrides } from '../../lib/schedulerOperatingHours';
import {
  getScheduleShortcutKey,
  isMemoMenuShortcut,
  resolveSchedulePrescriptionShortcut,
} from '../../lib/scheduleKeyboardUtils';
import {
  buildScheduleRenderMergeSpans,
  getScheduleCellKey,
  normalizeScheduleCellToMergeMaster,
  normalizeScheduleKeysToMergeMasters,
} from '../../lib/scheduleSelectionUtils';
import { useToast } from '../common/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { isAdminUser } from '../../lib/authPermissions';
import MonthlyTherapistConfig from './MonthlyTherapistConfig';
import SchedulerPatientSelector from './SchedulerPatientSelector';
import ShockwaveContextMenu from './ShockwaveContextMenu';
import PatientHistoryModal from './PatientHistoryModal';
import MemoizedCell from './ShockwaveScheduleCell';
import ShockwaveHoverTooltip from './ShockwaveHoverTooltip';
import useContextMenuPositioning from './useContextMenuPositioning';
import usePatientHistoryActions from './usePatientHistoryActions';
import usePatientHistoryCellInteractions from './usePatientHistoryCellInteractions';
import useShockwaveTooltipPositioning from './useShockwaveTooltipPositioning';
import useSchedulerAutoText from './useSchedulerAutoText';
import useScheduleClipboardActions from './useScheduleClipboardActions';
import useScheduleContextMenuActions from './useScheduleContextMenuActions';
import useScheduleContextMenuOpening from './useScheduleContextMenuOpening';
import useScheduleGlobalEvents from './useScheduleGlobalEvents';
import useScheduleKeyboardActions from './useScheduleKeyboardActions';
import useScheduleMergeActions from './useScheduleMergeActions';
import useSchedulePendingPersistence from './useSchedulePendingPersistence';
import useScheduleImmediateState from './useScheduleImmediateState';
import useScheduleResizeState from './useScheduleResizeState';
import useScheduleSelectionModel from './useScheduleSelectionModel';
import useScheduleStatusActions from './useScheduleStatusActions';
import useStaffScheduleState from './useStaffScheduleState';
import useScheduleTodayNavigation from './useScheduleTodayNavigation';
import useScheduleTimeSlots from './useScheduleTimeSlots';
import useScheduleUndoActions from './useScheduleUndoActions';
import useScheduleViewState from './useScheduleViewState';
import {
  buildShockwaveHoverTooltipText,
  buildPatientHistoryLogGroups,
  buildPatientHistoryTreatmentFilterOptions,
  EMPTY_SCHEDULE_MERGE_SPAN,
  getPatientHistoryColumnWidths,
  getPatientHistoryModalLayout,
  getPatientHistoryInsuranceWidth,
  getPatientHistoryScheduleNavigationTarget,
  getPlainTextDefaultRowSpan,
  loadHiddenBodyPartOptionsByPatient,
  normalizeCommittedSchedulerContent,
  PATIENT_HISTORY_GROUPS,
  resolvePatientHistoryGroupTargetCell,
  SCHEDULE_INTERNAL_BORDER_COLOR,
  stepContextMenuVisitValue,
} from './shockwaveViewUtils';
import {
  HORIZONTAL_BORDER_COLOR,
  TREATMENT_COMPLETE_BG,
  TREATMENT_CANCEL_BG,
  SCHEDULER_HOLIDAY_BG,
  getShockwaveScheduleScrollKey,
  nextScheduleMutationTimestamp,
  rememberDeletedScheduleDraft,
  rememberPendingScheduleDraft,
  removePendingScheduleDraft,
  normalizeSchedulerVisitSuffix,
  getSchedulerVisitInputValue,
  applyVisitCountToSchedulerContent,
  stepVisitShortcutInputValue,
  isOnlySchedulerVisitSuffixChange,
  isStaleNumericVisitRestoreAfterNewPatientAutoFormat,
  buildMergeSpanWithReservationTime,
  isUndoShortcutEvent,
  getNonVisitParentheticalSuffix,
  getScheduleDisplaySlotMinutes,
} from '../../lib/schedulerUtils';
import {
  rememberDeletedShockwaveScheduleItem,
  removeDeletedShockwaveScheduleItem,
  wasShockwaveScheduleItemDeletedAfter,
} from '../../lib/scheduleDraftIdentityUtils';
import { normalizeLoadedScheduleMonthKey } from '../../lib/scheduleMonthLoadUtils';
import { buildReservationChangeWarnings, notifyLatestReservationWarnings, replaceReservationWarnings, prepareReservationPayload } from '../../lib/scheduleReservationWarningUtils';
import ReservationWarningDialog from './ReservationWarningDialog';

export default function ShockwaveView({
  displayYear,
  displayMonth,
  therapists,
  monthlyTherapistsOverride,
  monthlyTherapistsByMonthOverride,
  settings,
  memos = {},
  memosLoadedKey = '',
  onLoadMemos,
  onSaveMemo,
  holidays,
  staffMemos = {},
  pendingNavigationLabel = '',
}) {
  const {
    currentYear: contextYear,
    currentMonth: contextMonth,
    goToMonth,
    saveShockwaveMemosBulk,
    manualTherapists,
    monthlyTherapists: contextMonthlyTherapists,
    monthlyManualTherapists,
    monthlyShinjangSprayTherapists,
    monthlyTherapistsByMonth: contextMonthlyTherapistsByMonth,
    saveMonthlyTherapists,
    saveTherapistRoster,
    loadShockwaveSettings,
    saveShockwaveSettings,
    clipboardRef,
    clipboardSource,
    setClipboardSource,
  } = useSchedule();
  const currentYear = displayYear ?? contextYear;
  const currentMonth = displayMonth ?? contextMonth;
  const monthlyTherapists = monthlyTherapistsOverride ?? contextMonthlyTherapists;
  const monthlyTherapistsByMonth = monthlyTherapistsByMonthOverride ?? contextMonthlyTherapistsByMonth;
  const { addToast } = useToast();
  const { user } = useAuth();
  const canManageSchedulerSettings = isAdminUser(user);
  const viewRef = useRef(null);
  const [reservationWarning, setReservationWarning] = useState(null);
  const reservationWarningRequests = useRef(new Map());
  const answerReservationWarning = useCallback(() => {
    reservationWarningRequests.current.clear();
    setReservationWarning(null);
  }, []);
  useEffect(() => { answerReservationWarning(false); }, [currentYear, currentMonth, answerReservationWarning]);
  const scheduleBulkSaveQueueRef = useRef(Promise.resolve(true));
  const queuedSaveShockwaveMemosBulk = useCallback((payload, options) => {
    const nextSave = scheduleBulkSaveQueueRef.current
      .catch(() => false)
      .then(() => saveShockwaveMemosBulk(payload, options));
    scheduleBulkSaveQueueRef.current = nextSave.catch(() => false);
    return nextSave;
  }, [saveShockwaveMemosBulk]);

  const queuedOnSaveMemo = useCallback((...args) => {
    const nextSave = scheduleBulkSaveQueueRef.current
      .catch(() => false)
      .then(() => onSaveMemo(...args));
    scheduleBulkSaveQueueRef.current = nextSave.catch(() => false);
    return nextSave;
  }, [onSaveMemo]);
  const dragSelectionRef = useRef(null);
  const selectedCellRef = useRef(null);
  const [showTherapistConfig, setShowTherapistConfig] = useState(false);

  useEffect(() => {
    if (!canManageSchedulerSettings && showTherapistConfig) {
      setShowTherapistConfig(false);
    }
  }, [canManageSchedulerSettings, showTherapistConfig]);

  // ── 셀 조작 상태 (구글 시트 방식) ──
  const [selectedCell, setSelectedCell] = useState(null);     // { w, d, r, c }
  const [, setRangeEnd] = useState(null);                     // { w, d, r, c } (Shift 선택 끝점)
  const [selectedKeys, setSelectedKeys] = useState(() => new Set());
  const [editingCell, setEditingCell] = useState(null);       // "w-d-r-c" 키 문자열
  const [editValue, setEditValue] = useState('');
  const loadedMemosKey = normalizeLoadedScheduleMonthKey(
    memosLoadedKey,
    currentYear,
    currentMonth
  );
  const [contextMenu, setContextMenu] = useState(null); // { x, y, weekIdx, dayIdx, rowIdx, colIdx, currentPrescription }
  const [activeContextSubmenu, setActiveContextSubmenu] = useState(null);
  const [outsideInsuranceRevision, setOutsideInsuranceRevision] = useState(0);
  const handleOutsideInsuranceSaved = useCallback(() => {
    setOutsideInsuranceRevision((previous) => previous + 1);
    addToast('타병원 소진 회차를 저장했습니다.', 'success');
  }, [addToast]);
  const [contextMenuBodyPartOptions, setContextMenuBodyPartOptions] = useState([]);
  const [contextMenuHiddenBodyPartKeys, setContextMenuHiddenBodyPartKeys] = useState(() => new Set());
  const [hiddenBodyPartOptionsByPatient, setHiddenBodyPartOptionsByPatient] = useState(loadHiddenBodyPartOptionsByPatient);
  const [, setContextMenuBodyInput] = useState('');
  const [, setContextMenuNoteInput] = useState('');
  const [contextMenuMemoDrafts, setContextMenuMemoDrafts] = useState([]);
  const [contextMenuMemoFocusSignal, setContextMenuMemoFocusSignal] = useState(0);
  const [contextMenuVisitInput, setContextMenuVisitInput] = useState('');
  const [, setContextMenuReservationInput] = useState('');

  const {
    pendingCellBgColors,
    pendingDisplayValues,
    pendingMemoOverrides,
    pendingMergeSpans,
    pendingDisplayValuesRef,
    pendingMemoOverridesRef,
    setPendingDisplayValues,
    resetImmediateScheduleState,
    applyImmediateCellBg,
    applyImmediateCellDisplay,
    applyImmediateMergeSpan,
    clearImmediateCellBg,
    clearImmediateCellDisplay,
  } = useScheduleImmediateState({
    memos,
    setContextMenu,
    setEditingCell,
    currentYear,
    currentMonth,
  });

  const effectiveMemos = useMemo(
    () => {
      if (!pendingMemoOverrides || Object.keys(pendingMemoOverrides).length === 0) return memos;
      const next = { ...(memos || {}) };
      Object.entries(pendingMemoOverrides).forEach(([key, override]) => {
        next[key] = { ...(next[key] || {}), ...override };
      });
      return next;
    },
    [memos, pendingMemoOverrides]
  );
  const defaultEditMergeSpanRef = useRef({});
  const getDefaultEditingMergeSpanForKey = useCallback((key) => {
    const directMerge = defaultEditMergeSpanRef.current[key]?.mergeSpan;
    if (directMerge) return directMerge;

    const [, , rowIndex, colIndex] = String(key || '').split('-').map(Number);
    if (!Number.isFinite(rowIndex) || !Number.isFinite(colIndex)) return null;

    for (const [masterKey, entry] of Object.entries(defaultEditMergeSpanRef.current || {})) {
      const [w, d, masterRow, masterCol] = masterKey.split('-').map(Number);
      const span = entry?.mergeSpan;
      if (!span || ![w, d, masterRow, masterCol].every(Number.isFinite)) continue;
      const keyParts = String(key || '').split('-').map(Number);
      if (keyParts[0] !== w || keyParts[1] !== d || keyParts[3] !== masterCol) continue;
      if (rowIndex <= masterRow || rowIndex >= masterRow + (span.rowSpan || 1)) continue;
      return { rowSpan: 1, colSpan: 1, mergedInto: masterKey };
    }
    return null;
  }, []);
  const prescriptionScheduleSettings = useMemo(
    () => getPrescriptionScheduleSettings(settings, currentYear, currentMonth),
    [settings, currentYear, currentMonth]
  );

  // 환자 내역 검색 팝업 상태 (Cmd+F)
  const [patientHistoryModalOpen, setPatientHistoryModalOpen] = useState(false);
  const [patientHistoryModalData, setPatientHistoryModalData] = useState({ loading: false, logs: [], searchName: '', searchChart: '', chartOptions: [] });
  const [patientHistoryBodyFilters, setPatientHistoryBodyFilters] = useState({});
  const [patientHistoryPrescriptionFilters, setPatientHistoryPrescriptionFilters] = useState({});
  const [patientHistoryTreatmentTab, setPatientHistoryTreatmentTab] = useState('all');
  const [patientHistorySortOrder, setPatientHistorySortOrder] = useState('date');
  const [patientHistoryModalOffset, setPatientHistoryModalOffset] = useState({ x: 0, y: 0 });
  const [pendingPatientHistoryApplyLog, setPendingPatientHistoryApplyLog] = useState(null);
  const [pendingPatientHistoryNavigation, setPendingPatientHistoryNavigation] = useState(null);
  const patientHistoryTargetCellRef = useRef(null);
  const deferredPatientHistoryAutoFillRef = useRef(null);
  const selectedPatientHistoryGroupKey = useMemo(() => {
    if (!patientHistoryModalOpen) return 'shockwave';
    const groupTargetCell = resolvePatientHistoryGroupTargetCell({
      modalOpen: patientHistoryModalOpen,
      capturedCell: patientHistoryTargetCellRef.current,
      selectedCell,
    });
    if (!groupTargetCell) return 'shockwave';
    const key = `${groupTargetCell.w}-${groupTargetCell.d}-${groupTargetCell.r}-${groupTargetCell.c}`;
    const selectedMemo = effectiveMemos[key] || {};
    const selectedContent = editingCell === key
      ? editValue
      : (pendingDisplayValues[key] ?? selectedMemo.content ?? '');
    const selectedPrescription = String(selectedMemo.prescription || '').trim();
    return getPatientHistoryTreatmentGroup({
      type: 'draft',
      prescription: selectedPrescription,
      content: selectedContent,
      settings,
      year: currentYear,
      month: currentMonth,
    });
  }, [
    currentMonth,
    currentYear,
    editValue,
    editingCell,
    effectiveMemos,
    pendingDisplayValues,
    patientHistoryModalOpen,
    selectedCell,
    settings,
  ]);
  const [hoverCell, setHoverCell] = useState(null);
  const insuranceMemos = useMemo(() => {
    if (!pendingCellBgColors || Object.keys(pendingCellBgColors).length === 0) {
      return effectiveMemos;
    }
    return Object.fromEntries(Object.entries(effectiveMemos).map(([key, memo]) => [
      key, Object.prototype.hasOwnProperty.call(pendingCellBgColors, key) ? { ...memo, bg_color: pendingCellBgColors[key] } : memo,
    ]));
  }, [effectiveMemos, pendingCellBgColors]);
  const hoverInsuranceRow = useMemo(() => {
    if (!hoverCell) return null;
    const { weekIdx, dayIdx, rowIdx, colIdx } = hoverCell;
    const memo = insuranceMemos[`${weekIdx}-${dayIdx}-${rowIdx}-${colIdx}`];
    return memo ? { ...memo, year: currentYear, month: currentMonth,
      week_index: weekIdx, day_index: dayIdx, row_index: rowIdx, col_index: colIdx } : null;
  }, [hoverCell, insuranceMemos, currentYear, currentMonth]);
  const hoverScheduleKey = hoverCell
    ? `${hoverCell.weekIdx}-${hoverCell.dayIdx}-${hoverCell.rowIdx}-${hoverCell.colIdx}`
    : '';
  const hoverPatientContent = pendingDisplayValues[hoverScheduleKey] ?? hoverInsuranceRow?.content;
  const hoverOutsidePatient = getInsurancePatient({ content: hoverPatientContent });
  const hoverOutsideRelevant = Boolean(hoverOutsidePatient.key);
  const hoverOutsideInsurance = useOutsideInsuranceCounts(
    contextMenu || patientHistoryModalOpen || !hoverOutsideRelevant ? [] : [hoverOutsidePatient.chart],
    outsideInsuranceRevision,
    { delayMs: 90, cacheMs: 60_000 },
  );
  const hoverOutsideInsuranceSummary = hoverOutsideInsurance?.error
    ? '조회 실패'
    : formatOutsideInsuranceCounts(
        hoverOutsideInsurance?.counts?.get(hoverOutsidePatient.chart),
        { hideZero: true },
      ).join(' · ');
  const pendingHistoryPatientRow = useMemo(() => {
    if (!patientHistoryModalOpen || !patientHistoryModalData.loading) return null;
    const chart = String(patientHistoryModalData.searchChart || '').trim();
    const name = String(patientHistoryModalData.searchName || '').trim();
    return chart && name ? { chart_number: chart, patient_name: name } : null;
  }, [
    patientHistoryModalOpen,
    patientHistoryModalData.loading,
    patientHistoryModalData.searchChart,
    patientHistoryModalData.searchName,
  ]);
  const historyOutsideCharts = useMemo(() => {
    if (!patientHistoryModalOpen) return [];
    return [patientHistoryModalData.searchChart, ...patientHistoryModalData.logs.map((log) => log.chart_number)]
      .map((chart) => String(chart ?? '').trim());
  }, [patientHistoryModalOpen, patientHistoryModalData.logs, patientHistoryModalData.searchChart]);
  const historyOutsideInsurance = useOutsideInsuranceCounts(
    historyOutsideCharts,
    `${patientHistoryModalData.requestRevision ?? 0}:${outsideInsuranceRevision}`,
  );
  const insuranceUsage = useInsuranceUsage({
    logs: patientHistoryModalOpen ? patientHistoryModalData.logs : [],
    pendingPatientRow: pendingHistoryPatientRow,
    historyRevision: patientHistoryModalOpen
      ? (patientHistoryModalData.insuranceRevision || patientHistoryModalData.requestRevision || 0)
      : 0,
    hoverRow: hoverInsuranceRow, memos: insuranceMemos, year: currentYear, month: currentMonth, settings,
    historyOutsideInsurance, hoverOutsideInsurance, hoverOutsideRelevant,
  });
  const patientHistoryLogGroups = useMemo(() => {
    if (!patientHistoryModalOpen) return [];
    return buildPatientHistoryLogGroups({
      logs: insuranceUsage.logs,
      bodyFilters: patientHistoryBodyFilters,
      prescriptionFilters: patientHistoryPrescriptionFilters,
      selectedGroupKey: selectedPatientHistoryGroupKey,
      selectedTreatmentGroups: patientHistoryTreatmentTab === 'all'
        ? PATIENT_HISTORY_GROUPS.map((group) => group.key)
        : [patientHistoryTreatmentTab],
      sortOrder: patientHistorySortOrder,
    });
  }, [
    patientHistoryModalOpen,
    patientHistoryBodyFilters,
    insuranceUsage.logs,
    patientHistoryPrescriptionFilters,
    patientHistorySortOrder,
    patientHistoryTreatmentTab,
    selectedPatientHistoryGroupKey,
  ]);
  const patientHistoryTreatmentTabOptions = useMemo(
    () => (patientHistoryModalOpen
      ? [
          { key: 'all', label: '전체', count: patientHistoryModalData.logs.length },
          ...buildPatientHistoryTreatmentFilterOptions(patientHistoryModalData.logs)
            .map((option) => ({ ...option, label: option.label.replace(' 내역', '') })),
        ]
      : []),
    [patientHistoryModalOpen, patientHistoryModalData.logs]
  );
  const patientHistoryInsuranceWidth = useMemo(
    () => (patientHistoryModalOpen ? getPatientHistoryInsuranceWidth(patientHistoryLogGroups) : 0),
    [patientHistoryModalOpen, patientHistoryLogGroups]
  );
  const patientHistoryModalLayout = useMemo(
    () => getPatientHistoryModalLayout(patientHistoryLogGroups, patientHistoryInsuranceWidth),
    [patientHistoryLogGroups, patientHistoryInsuranceWidth]
  );
  const patientHistoryColumnWidths = useMemo(
    () => (patientHistoryModalOpen
      ? getPatientHistoryColumnWidths(
          patientHistoryLogGroups.length,
          patientHistoryTreatmentTab === 'all',
          patientHistoryTreatmentTab,
          patientHistoryInsuranceWidth
        )
      : []),
    [patientHistoryModalOpen, patientHistoryLogGroups.length, patientHistoryTreatmentTab, patientHistoryInsuranceWidth]
  );
  const patientHistoryPrescriptionOptions = useMemo(() => ({
    shockwave: Array.isArray(prescriptionScheduleSettings?.schedulerPrescriptions?.shockwave)
      ? prescriptionScheduleSettings.schedulerPrescriptions.shockwave.filter(Boolean)
      : [],
    manual: Array.isArray(prescriptionScheduleSettings?.schedulerPrescriptions?.manualTherapy)
      ? prescriptionScheduleSettings.schedulerPrescriptions.manualTherapy.filter(Boolean)
      : [],
    shinjang: Array.isArray(prescriptionScheduleSettings?.schedulerPrescriptions?.shinjangSpray)
      ? prescriptionScheduleSettings.schedulerPrescriptions.shinjangSpray.filter(Boolean)
      : [],
  }), [prescriptionScheduleSettings]);
  const updatePatientHistoryModalLog = useCallback((historyRowKey, updater) => {
    setPatientHistoryModalData((prev) => ({
      ...prev,
      logs: (prev.logs || []).map((item, index) => {
        const matches = matchesPatientHistoryRowKey(item, historyRowKey, index);
        if (!matches) return item;
        return typeof updater === 'function' ? updater(item) : { ...item, ...updater };
      }),
    }));
  }, []);

  // Presence 기능 비활성화 – 실시간 데이터 동기화만 유지

  useEffect(() => {
    selectedCellRef.current = selectedCell;
  }, [selectedCell]);

  useSchedulePendingPersistence({
    currentMonth,
    currentYear,
    loadedMemosKey,
    memos,
    onSaveMemo: queuedOnSaveMemo,
    setPendingDisplayValues,
  });

  useEffect(() => {
    const refreshSettingsOnFocus = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      loadShockwaveSettings?.();
    };
    window.addEventListener('focus', refreshSettingsOnFocus);
    document.addEventListener('visibilitychange', refreshSettingsOnFocus);
    return () => {
      window.removeEventListener('focus', refreshSettingsOnFocus);
      document.removeEventListener('visibilitychange', refreshSettingsOnFocus);
    };
  }, [loadShockwaveSettings]);

  const tooltipRef = useRef(null);
  const tooltipMousePosRef = useRef({ x: 0, y: 0 });
  const weekRefs = useRef([]);
  const [todayShortcutTooltip, setTodayShortcutTooltip] = useState(null);
  const [chartSelector, setChartSelector] = useState(null);
  const [imePreviewCell, setImePreviewCell] = useState(null);
  const contextMenuRef = useRef(null);
  const editInputRef = useRef(null);
  const patientHistorySearchInputRef = useRef(null);
  const patientHistoryModalOverlayRef = useRef(null);
  const patientHistoryModalDialogRef = useRef(null);
  const patientHistoryModalBodyRef = useRef(null);
  const patientHistoryModalDragRef = useRef(null);
  const imeOpenRef = useRef(false);
  const skipNextEditBlurSaveRef = useRef(false);
  const handleCellSaveRef = useRef(null);
  const editDraftRef = useRef(null);
  const editAutosaveTimerRef = useRef(null);
  const supersededScheduleDraftsRef = useRef(new Map());
  const cellSaveVersionRef = useRef({});
  const saveMemoRef = useRef(queuedOnSaveMemo);
  const scheduleDateRef = useRef({ year: currentYear, month: currentMonth });
  const {
    bodySubmenuMaxWidth,
    contextSubmenuMaxWidth,
    contextSubmenuOpenLeft,
    contextSubmenuOffsetX,
    contextSubmenuOffsetY,
  } = useContextMenuPositioning({
    activeContextSubmenu,
    contextMenu,
    contextMenuRef,
    setContextMenu,
  });
  const scheduleScrollKey = useMemo(
    () => getShockwaveScheduleScrollKey(currentYear, currentMonth),
    [currentYear, currentMonth]
  );

  const monthlyTherapistSlotCount = useMemo(
    () => {
      const visibleRows = Object.values(monthlyTherapistsByMonth?.shockwave || {}).flat();
      return [...(monthlyTherapists || []), ...visibleRows].reduce(
        (max, item) => Math.max(max, (Number(item?.slot_index) || 0) + 1),
        0
      );
    },
    [monthlyTherapists, monthlyTherapistsByMonth?.shockwave]
  );
  const colCount = Math.max(1, therapists.length, monthlyTherapistSlotCount);
  const {
    activeColRatios,
    dayColWidth,
    rowHeight,
    timeColWidth,
    resetColRatios,
    resetTimeColWidth,
    resizeTimeColWidthBy,
    startColResize,
    startDayResize,
    startRowResize,
    startTimeColResize,
    therapistColsCSS,
    isDeviceSettingsLoading,
  } = useScheduleResizeState({ colCount, settings });
  const effectiveDayOverrides = useMemo(
    () => getMonthlyDayOverrides(settings?.day_overrides, currentYear, currentMonth),
    [settings?.day_overrides, currentYear, currentMonth]
  );

  useEffect(() => {
    saveMemoRef.current = queuedOnSaveMemo;
    scheduleDateRef.current = { year: currentYear, month: currentMonth };
  }, [queuedOnSaveMemo, currentYear, currentMonth]);

  const {
    getStaffScheduleBlockForCell,
    getTherapistNameForDate,
    getTherapistWorkState,
    isLastHourSlot,
  } = useStaffScheduleState({
    colCount,
    currentMonth,
    currentYear,
    effectiveDayOverrides,
    monthlyTherapists,
    monthlyTherapistsByMonth: monthlyTherapistsByMonth?.shockwave || {},
    settings,
    staffMemos,
    therapists,
  });

  const rawToday = getTodayKST();
  const rawTodayYear = rawToday.getFullYear();
  const rawTodayMonth = rawToday.getMonth();
  const rawTodayDate = rawToday.getDate();
  const today = useMemo(
    () => new Date(rawTodayYear, rawTodayMonth, rawTodayDate),
    [rawTodayYear, rawTodayMonth, rawTodayDate]
  );
  const {
    baseTimeSlots,
    getDefaultReservationTime,
    getReservationTimeForMemo,
    getTimeSlotsForDay,
    weeks,
  } = useScheduleTimeSlots({
    currentMonth,
    currentYear,
    effectiveDayOverrides,
    holidays,
    settings,
  });

  // ── 활성 행의 시간 셀 하이라이트 ──
  useEffect(() => {
    // 활성 행 인덱스 결정: hover > editing > selected 우선순위
    let activeWeek = null;
    let activeRow = null;
    if (hoverCell) {
      activeWeek = hoverCell.weekIdx;
      activeRow = hoverCell.rowIdx;
    } else if (editingCell) {
      const parts = editingCell.split('-').map(Number);
      if (parts.length >= 3) {
        activeWeek = parts[0];
        activeRow = parts[2];
      }
    } else if (selectedCell) {
      activeWeek = selectedCell.w;
      activeRow = selectedCell.r;
    }

    const container = viewRef.current;
    if (!container) return;

    // 이전 하이라이트 제거 및 기본 시간 라벨 복원
    const prevActive = container.querySelectorAll('.sw-time-label.active-row');
    prevActive.forEach((el) => {
      el.classList.remove('active-row');
      const defaultLabel = el.dataset.defaultLabel;
      const textEl = el.querySelector('.sw-time-label-text');
      if (textEl && defaultLabel !== undefined && textEl.textContent !== defaultLabel) {
        textEl.textContent = defaultLabel;
      }
    });

    // 새 하이라이트 및 호버 서브슬롯 시간 라벨 적용
    if (activeWeek !== null && activeRow !== null) {
      const timeCell = container.querySelector(`[data-time-row="${activeWeek}-${activeRow}"]`)
        || Array.from(container.querySelectorAll(`[data-time-week="${activeWeek}"]`)).find((cell) => {
          const start = Number(cell.dataset.timeRowStart);
          const end = Number(cell.dataset.timeRowEnd);
          return Number.isFinite(start) && Number.isFinite(end) && activeRow >= start && activeRow <= end;
        });
      if (timeCell) {
        timeCell.classList.add('active-row');
        if (hoverCell) {
          const textEl = timeCell.querySelector('.sw-time-label-text');
          if (textEl) {
            const defaultLabel = timeCell.dataset.defaultLabel ?? textEl.textContent;
            let nextLabel = hoverCell.slotInfo?.time || hoverCell.slotInfo?.fullLabel || '';
            if (!nextLabel && timeCell.dataset.subslotLabels) {
              const match = timeCell.dataset.subslotLabels
                .split('|')
                .find((entry) => entry.startsWith(`${activeRow}:`));
              if (match) {
                nextLabel = match.slice(String(activeRow).length + 1);
              }
            }
            const resolvedLabel = nextLabel || defaultLabel;
            if (textEl.textContent !== resolvedLabel) {
              textEl.textContent = resolvedLabel;
            }
          }
        }
      }
    }
  }, [hoverCell, selectedCell, editingCell, weeks, settings?.interval_minutes, settings?.time_label_interval_minutes]);


  const { buildSchedulerAutoText } = useSchedulerAutoText({
    memos: effectiveMemos,
    weeks,
    settings,
    setChartSelector,
  });

  const confirmScheduleReservationWarnings = useCallback(async ({
    w,
    d,
    r,
    c,
    content,
    prescription,
    oldContent,
    oldPrescription,
    batch = [],
    bodyPart = insuranceMemos[`${w}-${d}-${r}-${c}`]?.body_part || '',
    oldBodyPart = insuranceMemos[`${w}-${d}-${r}-${c}`]?.body_part || '',
  }) => {
    const dayInfo = weeks?.[w]?.[d];
    if (!dayInfo) return true;
    const warningCellKey = `${currentYear}-${currentMonth}-${w}-${d}-${r}-${c}`;
    return notifyLatestReservationWarnings(reservationWarningRequests.current, warningCellKey, async () => {
    const target = {
      year: currentYear,
      month: currentMonth,
      week_index: w,
      day_index: d,
      row_index: r,
      col_index: c,
      content,
      prescription,
      body_part: bodyPart,
      date: `${dayInfo.year}-${String(dayInfo.month).padStart(2, '0')}-${String(dayInfo.day).padStart(2, '0')}`,
    };
    let remoteRows = [];
    let historyLogs = [];
    let outsideCounts;
    const patient = getInsurancePatient(target);
    if (patient.key) {
      try {
        const treatmentGroup = getPatientHistoryTreatmentGroup({ ...target, settings });
        const [result, reportedCounts] = await Promise.all([
          fetchInsurancePatientRecords(supabase, patient),
          treatmentGroup === 'shinjang' ? null : readOutsideInsuranceCounts(supabase, [patient.chart]).catch((error) => {
            if (isOutsideInsuranceTableMissing(error)) return null;
            throw error;
          }),
        ]);
        remoteRows = result.scheduleRows;
        historyLogs = result.historyLogs;
        outsideCounts = reportedCounts?.get(patient.chart);
      } catch {
        throw new Error('실비 소진 내역 조회 실패');
      }
    }
    const localRows = Object.entries(insuranceMemos).map(([memoKey, memo]) => {
      const [weekIndex, dayIndex, rowIndex, colIndex] = memoKey.split('-').map(Number);
      return {
        ...memo,
        year: currentYear,
        month: currentMonth,
        week_index: weekIndex,
        day_index: dayIndex,
        row_index: rowIndex,
        col_index: colIndex,
      };
    });
    const rowsByKey = new Map();
    [...remoteRows, ...localRows, ...batch].forEach((row) => {
      const rowKey = `${row.year}-${row.month}-${row.week_index}-${row.day_index}-${row.row_index}-${row.col_index}`;
      rowsByKey.set(rowKey, row);
    });
    const warningInput = {
      scheduleRows: [...rowsByKey.values()],
      historyLogs,
      outsideCounts,
      settings,
      year: currentYear,
      month: currentMonth,
    };
    return buildReservationChangeWarnings({
      ...warningInput,
      target,
      previousTarget: { ...target, content: oldContent, prescription: oldPrescription, body_part: oldBodyPart },
    });
    }, (warnings) => setReservationWarning((previous) => replaceReservationWarnings(previous, warningCellKey, warnings)),
    () => addToast('실비소진 조회 실패로 예약 조건 알림을 확인하지 못했습니다.', 'error'));
  }, [addToast, currentMonth, currentYear, insuranceMemos, settings, weeks]);

  const prepareScheduleReservations = useCallback(async (payload) => {
    const prepared = await prepareReservationPayload(payload, (row, batch) => {
    const key = `${row.week_index}-${row.day_index}-${row.row_index}-${row.col_index}`;
    const previous = effectiveMemos[key] || {};
    if (row.content === previous.content && row.prescription === previous.prescription && row.body_part === previous.body_part) return true;
    return confirmScheduleReservationWarnings({
      w: row.week_index, d: row.day_index, r: row.row_index, c: row.col_index,
      content: row.content, prescription: row.prescription,
      bodyPart: row.body_part, oldBodyPart: previous.body_part,
      oldContent: previous.content, oldPrescription: previous.prescription, batch,
    });
    });
    if (!prepared) return null;
    const keyOf = (row) => `${row.week_index}-${row.day_index}-${row.row_index}-${row.col_index}`;
    const preparedMap = new Map(prepared.map((row) => [`${row.year}-${row.month}-${keyOf(row)}`, row]));
    const virtualMemos = { ...effectiveMemos };
    prepared.forEach((row) => {
      if (row.year === currentYear && row.month === currentMonth) virtualMemos[keyOf(row)] = row;
    });
    for (let index = 0; index < prepared.length; index++) {
      const row = prepared[index];
      const previous = payload[index];
      if (row.prescription === previous.prescription) continue;
      row.content = updateDoseTagForPrescriptionContent(row.content,
        getActionDoseTagFromPrescription(row.prescription, prescriptionScheduleSettings.doseTags),
        getActionDoseTagFromPrescription(previous.prescription, prescriptionScheduleSettings.doseTags),
        prescriptionScheduleSettings.doseTags);
      const args = {
        key: keyOf(row), memos: virtualMemos, currentYear, currentMonth,
        rowCount: baseTimeSlots.length, content: row.content, prescription: row.prescription,
        bgColor: row.bg_color, bodyPart: row.body_part, mergeSpan: row.merge_span,
        durationMinutesMap: prescriptionScheduleSettings.durationMinutesMap,
        doseTags: prescriptionScheduleSettings.doseTags,
        slotMinutes: getScheduleDisplaySlotMinutes(settings, 20),
      };
      const merged = buildManualTherapyAutoMergePayload(args);
      const adjusted = merged.ok ? merged : merged.reason === 'not-merged'
        ? buildManualTherapyUnmergePayload(args) : null;
      if (adjusted?.ok) adjusted.payload.forEach((item) => {
        virtualMemos[keyOf(item)] = item;
        preparedMap.set(`${item.year}-${item.month}-${keyOf(item)}`, item);
      });
      else if (merged.reason === 'occupied' || merged.reason === 'bounds') {
        addToast('변경한 처방의 치료 시간을 확보할 수 없어 예약하지 않았습니다.', 'warning');
        return null;
      }
    }
    return [...preparedMap.values()];
  }, [confirmScheduleReservationWarnings, effectiveMemos, currentYear, currentMonth, prescriptionScheduleSettings, baseTimeSlots.length, settings, addToast]);

  // ── 기존 40/60 셀과 빈 셀 잔여 메타데이터 보정 ──
  const prescriptionPatchKeyRef = useRef(null);
  useEffect(() => {
    const monthKey = getShockwaveScheduleScrollKey(currentYear, currentMonth);
    const patchKey = `${monthKey}-${settings?.interval_minutes || 10}`;
    if (loadedMemosKey !== monthKey) return;
    if (prescriptionPatchKeyRef.current === patchKey) return; // 이미 이번 설정으로 패치 완료
    prescriptionPatchKeyRef.current = patchKey; // 패치 시도 표시 (초기 빈 배열일 때도 즉시 기록하여 첫 셀 입력 시 오작동 방지)
    if (!memos || Object.keys(memos).length === 0) return;

    const explicitPrescriptionsByPatient = new Map();
    Object.values(memos).forEach((entry) => {
      const explicitPres = String(entry?.prescription || '').trim();
      if (!explicitPres || !entry?.content) return;
      const patient = getInsurancePatient({ content: entry.content });
      const identityKey = patient.chart ? `chart:${patient.chart}` : (patient.name ? `name:${patient.name}` : '');
      if (!identityKey) return;
      const list = explicitPrescriptionsByPatient.get(identityKey) || [];
      if (!list.includes(explicitPres)) list.push(explicitPres);
      explicitPrescriptionsByPatient.set(identityKey, list);
    });

    const fixEntries = [];
    Object.entries(memos).forEach(([key, memo]) => {
      const content = String(memo?.content || '').trim();
      if (!content) return;
      const mergeSpan = memo?.merge_span || { rowSpan: 1, colSpan: 1, mergedInto: null };
      if (mergeSpan.mergedInto) return;

      const patient = getInsurancePatient({ content });
      const preferredPrescriptions = [
        ...(patient.chart ? (explicitPrescriptionsByPatient.get(`chart:${patient.chart}`) || []) : []),
        ...(patient.name ? (explicitPrescriptionsByPatient.get(`name:${patient.name}`) || []) : []),
      ];
      const { content: normalizedContent, prescription: targetPres } = resolveLoadedSchedulePrescription(
        memo,
        settings,
        currentYear,
        currentMonth,
        { preferredPrescriptions }
      );

      const expectedPrescriptionRowSpan = targetPres
        ? getManualTherapyRowSpan(targetPres, {
            durationMinutesMap: prescriptionScheduleSettings?.durationMinutesMap,
            slotMinutes: getScheduleDisplaySlotMinutes(settings, 10),
          })
        : 1;
      const expectedPlainTextRowSpan = getPlainTextDefaultRowSpan({
        intervalMinutes: settings?.interval_minutes,
        timeLabelIntervalMinutes: settings?.time_label_interval_minutes,
      });
      const expectedRowSpan = Math.max(expectedPrescriptionRowSpan, expectedPlainTextRowSpan);
      if (expectedRowSpan <= 1) return;

      const hasExpectedMerge = (
        expectedRowSpan > 1 &&
        !mergeSpan.mergedInto &&
        (mergeSpan.rowSpan || 1) === expectedRowSpan &&
        (mergeSpan.colSpan || 1) === 1
      );
      const hasExpectedPrescription = targetPres
        ? memo?.prescription === targetPres
        : !String(memo?.prescription || '').trim();
      if (content === normalizedContent && hasExpectedPrescription && hasExpectedMerge) return;
      fixEntries.push({ key, prescription: targetPres, content: normalizedContent, expectedRowSpan });
    });

    const blankCleanupPayload = buildBlankScheduleCleanupPayload({
      memos,
      currentYear,
      currentMonth,
    });

    prescriptionPatchKeyRef.current = patchKey; // 패치 시도 표시 (빈 배열이어도)

    if (fixEntries.length === 0 && blankCleanupPayload.length === 0) return;

    (async () => {
      const payloadByKey = new Map();
      blankCleanupPayload.forEach((item) => {
        payloadByKey.set(`${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`, item);
      });
      fixEntries.forEach(({ key, prescription, content, expectedRowSpan }) => {
        const [weekIndex, dayIndex, rowIndex, colIndex] = key.split('-').map(Number);
        const manualTherapyMerge = buildManualTherapyAutoMergePayload({
          key,
          memos,
          currentYear,
          currentMonth,
          rowCount: baseTimeSlots.length,
          content,
          bgColor: memos[key]?.bg_color || null,
          prescription,
          preservePrescription: true,
          bodyPart: memos[key]?.body_part || null,
          mergeSpan: memos[key]?.merge_span,
          durationMinutesMap: prescriptionScheduleSettings.durationMinutesMap,
          doseTags: prescriptionScheduleSettings.doseTags,
          slotMinutes: getScheduleDisplaySlotMinutes(settings, 10),
        });
        let updates = manualTherapyMerge.ok ? manualTherapyMerge.payload : null;
        if (!updates && expectedRowSpan > 1 && rowIndex + expectedRowSpan <= baseTimeSlots.length) {
          let canMergePlainText = true;
          const defaultReservationTime = getDefaultReservationTime(weekIndex, dayIndex, rowIndex);
          const masterMergeSpan = buildMergeSpanWithReservationTime(
            { rowSpan: expectedRowSpan, colSpan: 1, mergedInto: null },
            defaultReservationTime
          );
          updates = [];
          for (let rowOffset = 0; rowOffset < expectedRowSpan; rowOffset += 1) {
            const targetRow = rowIndex + rowOffset;
            const targetKey = getScheduleCellKey(weekIndex, dayIndex, targetRow, colIndex);
            const targetMemo = memos[targetKey] || {};
            const targetMergeSpan = targetMemo.merge_span || { rowSpan: 1, colSpan: 1, mergedInto: null };
            const isCurrentMergeChild = targetMergeSpan.mergedInto === key;
            if (
              rowOffset > 0 &&
              (
                String(targetMemo.content || '').trim() ||
                (targetMergeSpan.mergedInto && !isCurrentMergeChild) ||
                (!isCurrentMergeChild && ((targetMergeSpan.rowSpan || 1) > 1 || (targetMergeSpan.colSpan || 1) > 1))
              )
            ) {
              canMergePlainText = false;
              break;
            }
            updates.push({
              year: currentYear,
              month: currentMonth,
              week_index: weekIndex,
              day_index: dayIndex,
              row_index: targetRow,
              col_index: colIndex,
              content: rowOffset === 0 ? content : '',
              bg_color: rowOffset === 0 ? (memos[key]?.bg_color || null) : null,
              merge_span: rowOffset === 0
                ? masterMergeSpan
                : { rowSpan: 1, colSpan: 1, mergedInto: key },
              prescription: rowOffset === 0 ? (prescription || null) : null,
              body_part: rowOffset === 0 ? (memos[key]?.body_part || null) : null,
            });
          }
          if (!canMergePlainText) updates = null;
        }
        if (!updates) {
          updates = [{
            year: currentYear,
            month: currentMonth,
            week_index: weekIndex,
            day_index: dayIndex,
            row_index: rowIndex,
            col_index: colIndex,
            content: memos[key]?.content || '',
            bg_color: memos[key]?.bg_color || null,
            merge_span: memos[key]?.merge_span || { rowSpan: 1, colSpan: 1, mergedInto: null },
            prescription,
            body_part: memos[key]?.body_part || null,
          }];
        }
        updates.forEach((item) => {
          payloadByKey.set(`${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`, item);
        });
      });
      const hasCompletedFix = fixEntries.some(({ key }) => isTreatmentCompleteBg(memos[key]?.bg_color));
      const bulkUpdates = Array.from(payloadByKey.values());
      const ok = await queuedSaveShockwaveMemosBulk(bulkUpdates, {
        deferStatsSync: true,
        skipStatsSync: !hasCompletedFix,
      });
      if (ok && Object.keys(pendingMemoOverridesRef.current || {}).length === 0) {
        await onLoadMemos(currentYear, currentMonth, { silent: true });
      }
    })();
  }, [loadedMemosKey, currentYear, currentMonth, settings, memos, baseTimeSlots.length, queuedSaveShockwaveMemosBulk, onLoadMemos, pendingMemoOverridesRef, prescriptionScheduleSettings.durationMinutesMap, prescriptionScheduleSettings.doseTags, prescriptionScheduleSettings.schedulerPrescriptions, getDefaultReservationTime]);

  const isEditableTarget = useCallback((target) => {
    return (
      (target instanceof HTMLInputElement && !target.dataset.hiddenInput) ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable
    );
  }, []);

  const isContextMenuTarget = useCallback((target) => {
    return Boolean(target && contextMenuRef.current?.contains(target));
  }, []);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (shouldIgnoreContextMenuDismissEvent(contextMenu, e)) return;
      if (contextMenu && !isContextMenuTarget(e.target)) {
        setContextMenu(null);
      }
      const isInsideScheduleGrid =
        e.target.closest('.shockwave-grid') ||
        e.target.closest('.shockwave-week') ||
        e.target.closest('.shockwave-schedule-cell') ||
        e.target.closest('.shockwave-cell') ||
        e.target.closest('.shockwave-context-menu') ||
        e.target.closest('.context-menu') ||
        e.target.closest('[data-preserve-schedule-selection="true"]');

      if (!isInsideScheduleGrid) {
        setSelectedCell(null);
        setSelectedKeys(new Set());
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [contextMenu, isContextMenuTarget, setSelectedCell, setSelectedKeys]);

  const prepareCellUndo = useCallback((payload) => {
    const entries = Array.isArray(payload) ? payload : (payload ? [payload] : []);
    if (entries.length === 0) return;

    invalidateScheduleCellSaveVersions(cellSaveVersionRef.current, entries);
    entries.forEach((item) => {
      if (!item) return;
      const key = item.key || `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
      if (key && !key.includes('undefined')) {
        supersededScheduleDraftsRef.current.delete(key);
        removePendingScheduleDraft(item.year ?? currentYear, item.month ?? currentMonth, key);
      }
      const mergeSpan = item.merge_span || item.mergeSpan;
      const hasRestoredValue = Boolean(
        String(item.content ?? '').trim() ||
        item.bg_color ||
        String(item.prescription ?? '').trim() ||
        String(item.body_part ?? '').trim() ||
        mergeSpan?.mergedInto ||
        (mergeSpan?.rowSpan || 1) > 1 ||
        (mergeSpan?.colSpan || 1) > 1
      );
      if (hasRestoredValue) {
        removeDeletedShockwaveScheduleItem(item, currentYear, currentMonth);
      }
    });
  }, [currentMonth, currentYear]);

  const {
    buildMemoSnapshotForKeys,
    doUndo,
    recordUndo,
  } = useScheduleUndoActions({
    applyImmediateCellDisplay,
    applyImmediateMergeSpan,
    clearImmediateCellDisplay,
    currentMonth,
    currentYear,
    memos,
    onSaveMemo: queuedOnSaveMemo,
    onUndoPayloadStart: prepareCellUndo,
    pendingDisplayValues,
    saveShockwaveMemosBulk: queuedSaveShockwaveMemosBulk,
    setContextMenu,
    setEditingCell,
  });

  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if (patientHistoryModalOpen) return;
      if (e.key === 'Escape' && document.querySelector('.reservation-warning-dialog')) return;
      if (clipboardSource && (e.key === 'Escape' || e.key === 'Backspace' || isUndoShortcutEvent(e))) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        if (isUndoShortcutEvent(e)) e.__shockwaveUndoHandled = true;
        setClipboardSource(null);
        return;
      }
      if (isUndoShortcutEvent(e)) {
        if (e.__shockwaveUndoHandled) return;
        e.__shockwaveUndoHandled = true;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        doUndo();
        return;
      } else if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null);
        } else if (editingCell) {
          setEditingCell(null);
        } else if (selectedCell || selectedKeys?.size > 0) {
          setSelectedCell(null);
          setSelectedKeys(new Set());
          setClipboardSource(null);
        } else {
          setClipboardSource(null);
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown, true);
    document.addEventListener('keydown', handleGlobalKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown, true);
      document.removeEventListener('keydown', handleGlobalKeyDown, true);
    };
  }, [doUndo, contextMenu, clipboardSource, patientHistoryModalOpen, setClipboardSource, editingCell, selectedCell, selectedKeys, setEditingCell, setSelectedCell, setSelectedKeys]);

  const {
    cellKey,
    computeSelectionInfo,
    getEffectiveMergeSpan,
    normalizeCellToMergeMaster,
    normalizeKeysToMergeMasters,
    buildRangeKeys,
  } = useScheduleSelectionModel({
    selectedCell,
    selectedKeys,
    memos: effectiveMemos,
    pendingMergeSpans,
  });

  const scheduleEditDraftAutosave = useCallback((key, value) => {
    const nextValue = value ?? '';
    supersededScheduleDraftsRef.current.delete(key);
    setPendingDisplayValues((prev) => ({ ...prev, [key]: nextValue }));
    editDraftRef.current = { key, value: nextValue, dirty: true };
    if (String(nextValue || '').trim()) {
      rememberPendingScheduleDraft(currentYear, currentMonth, key, nextValue, { source: 'editing-draft' });
    } else {
      cellSaveVersionRef.current[key] = (cellSaveVersionRef.current[key] || 0) + 1;
      rememberDeletedScheduleDraft(currentYear, currentMonth, key);
      removePendingScheduleDraft(currentYear, currentMonth, key);
    }
    // DB 저장은 handleCellSave(편집 완료 시)에서 처방 정보와 함께 수행.
    // 여기서 미리 저장하면 처방 없이 저장되어 노란색 '처방 없음'이 잠깐 보이는 문제 발생.
    if (editAutosaveTimerRef.current) {
      clearTimeout(editAutosaveTimerRef.current);
      editAutosaveTimerRef.current = null;
    }
  }, [currentMonth, currentYear, setPendingDisplayValues]);

  const flushEditDraft = useCallback(() => {
    if (editAutosaveTimerRef.current) {
      clearTimeout(editAutosaveTimerRef.current);
      editAutosaveTimerRef.current = null;
    }
    const draft = editDraftRef.current;
    if (!draft?.key || !draft.dirty) return;
    const draftValue = draft.value;
    const draftKey = draft.key;
    editDraftRef.current = null;
    const [w, d, r, c] = draftKey.split('-').map(Number);
    if (![w, d, r, c].every(Number.isFinite)) return;
    if (!draftValue || !String(draftValue).trim()) return;
    // handleCellSave를 통해 처방 조회 포함 저장
    Promise.resolve(handleCellSaveRef.current?.(w, d, r, c, draftValue))
      .then(() => {})
      .catch((error) => {
        console.error('Failed to flush schedule draft:', error);
      });
  }, []);

  useEffect(() => {
    window.addEventListener('clinic-before-route-change', flushEditDraft);
    return () => window.removeEventListener('clinic-before-route-change', flushEditDraft);
  }, [flushEditDraft]);

  const previousScheduleMonthRef = useRef(
    getShockwaveScheduleScrollKey(currentYear, currentMonth)
  );
  useLayoutEffect(() => {
    const monthKey = getShockwaveScheduleScrollKey(currentYear, currentMonth);
    if (previousScheduleMonthRef.current === monthKey) return;
    previousScheduleMonthRef.current = monthKey;

    dragSelectionRef.current = null;
    selectedCellRef.current = null;
    editDraftRef.current = null;
    defaultEditMergeSpanRef.current = {};
    supersededScheduleDraftsRef.current = new Map();
    cellSaveVersionRef.current = {};
    imeOpenRef.current = false;
    if (editAutosaveTimerRef.current) {
      clearTimeout(editAutosaveTimerRef.current);
      editAutosaveTimerRef.current = null;
    }

    skipNextEditBlurSaveRef.current = true;
    window.setTimeout(() => {
      skipNextEditBlurSaveRef.current = false;
    }, 0);

    chartSelector?.resolve?.(null);
    patientHistoryTargetCellRef.current = null;
    deferredPatientHistoryAutoFillRef.current = null;
    resetImmediateScheduleState();
    setSelectedCell(null);
    setRangeEnd(null);
    setSelectedKeys(new Set());
    setEditingCell(null);
    setEditValue('');
    setContextMenu(null);
    setActiveContextSubmenu(null);
    setContextMenuBodyPartOptions([]);
    setContextMenuHiddenBodyPartKeys(new Set());
    setContextMenuMemoDrafts([]);
    setContextMenuVisitInput('');
    setHoverCell(null);
    setTodayShortcutTooltip(null);
    setChartSelector(null);
    setImePreviewCell(null);
    setShowTherapistConfig(false);
    setPatientHistoryModalOpen(false);
    setPatientHistoryModalData({
      loading: false,
      logs: [],
      searchName: '',
      searchChart: '',
    });
    setPatientHistoryBodyFilters({});
    setPatientHistoryPrescriptionFilters({});
    setPatientHistoryTreatmentTab('all');
    setPatientHistorySortOrder('date');
    setPendingPatientHistoryApplyLog(null);
    setClipboardSource(null);
  }, [
    chartSelector,
    currentMonth,
    currentYear,
    resetImmediateScheduleState,
    setClipboardSource,
  ]);

  const focusSelectedCellInput = useCallback((expectedKey = null) => {
    const tryFocusHiddenInput = () => {
      const input = editInputRef.current;
      if (!input || !input.dataset.hiddenInput) return false;
      if (expectedKey && input.dataset.cellKey !== expectedKey) return false;
      if (document.activeElement !== input) {
        input.focus({ preventScroll: true });
      }
      return document.activeElement === input;
    };

    if (tryFocusHiddenInput()) return;

    requestAnimationFrame(() => {
      tryFocusHiddenInput();
    });
  }, []);

  const selectSingleCell = useCallback((cell, options = {}) => {
    const normalizedCell = options.normalize === false ? cell : normalizeCellToMergeMaster(cell);
    const key = cellKey(normalizedCell.w, normalizedCell.d, normalizedCell.r, normalizedCell.c);
    setSelectedCell(normalizedCell);
    setRangeEnd(null);
    setSelectedKeys(new Set([key]));
    if (editInputRef.current?.dataset?.hiddenInput && editInputRef.current.dataset.cellKey === key) {
      focusSelectedCellInput(key);
    } else {
      viewRef.current?.focus({ preventScroll: true });
      focusSelectedCellInput(key);
    }
  }, [cellKey, focusSelectedCellInput, normalizeCellToMergeMaster]);

  const updateDraggedSelection = useCallback((targetCell) => {
    const dragState = dragSelectionRef.current;
    if (!dragState) return;

    const nextKeys = buildRangeKeys(dragState.anchor, targetCell);
    setSelectedCell(dragState.anchor);
    setRangeEnd(targetCell);
    setSelectedKeys(nextKeys);
  }, [buildRangeKeys]);

  // ── 셀 클릭 = 선택 (편집 아님) ──
  const handleCellMouseDown = useCallback((w, d, r, c, e) => {
    const cell = normalizeCellToMergeMaster({ w, d, r, c });
    const key = cellKey(cell.w, cell.d, cell.r, cell.c);
    const isMeta = e?.metaKey || e?.ctrlKey;

    if (e?.button === 2) {
      e.preventDefault();
      dragSelectionRef.current = null;
      if (!selectedKeys || selectedKeys.size <= 1 || !selectedKeys.has(key)) {
        selectSingleCell(cell);
      } else {
        viewRef.current?.focus({ preventScroll: true });
        focusSelectedCellInput();
      }
      skipNextEditBlurSaveRef.current = true;
      window.setTimeout(() => {
        skipNextEditBlurSaveRef.current = false;
      }, CONTEXT_MENU_DISMISS_GRACE_MS);
      return;
    }
    if (e?.button !== 0) return;
    e.preventDefault();

    setContextMenu(null);

    if (editingCell) {
      const [editW, editD, editR, editC] = editingCell.split('-').map(Number);
      if ([editW, editD, editR, editC].every(Number.isFinite)) {
        const value = editInputRef.current?.value ?? editValue;
        const draft = editDraftRef.current;
        const visibleValue = Object.prototype.hasOwnProperty.call(pendingDisplayValues || {}, editingCell)
          ? pendingDisplayValues[editingCell]
          : (effectiveMemos[editingCell]?.content ?? '');
        const isCleanCommittedDraft = (
          draft?.key === editingCell &&
          draft.dirty === false &&
          normalizeCommittedSchedulerContent(value) === normalizeCommittedSchedulerContent(visibleValue)
        );
        skipNextEditBlurSaveRef.current = true;
        if (isCleanCommittedDraft) {
          setEditingCell(null);
          removePendingScheduleDraft(currentYear, currentMonth, editingCell);
        } else {
          handleCellSaveRef.current?.(editW, editD, editR, editC, value);
          setEditingCell(null);
        }
        window.setTimeout(() => {
          skipNextEditBlurSaveRef.current = false;
        }, 0);
      }
    }

    if (isMeta || (e?.shiftKey && selectedCell)) {
      viewRef.current?.focus({ preventScroll: true });
    }

    if (isMeta) {
      setSelectedCell(cell);
      setRangeEnd(null);
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next.size ? next : new Set([key]);
      });
      dragSelectionRef.current = null;
    } else if (e?.shiftKey && selectedCell) {
      setSelectedCell(selectedCell);
      setRangeEnd(cell);
      setSelectedKeys(buildRangeKeys(selectedCell, cell));
      dragSelectionRef.current = { anchor: selectedCell };
    } else {
      selectSingleCell(cell);
      dragSelectionRef.current = { anchor: cell };
    }
    if (!editingCell) setEditingCell(null);
  }, [selectedCell, selectedKeys, editingCell, editValue, pendingDisplayValues, effectiveMemos, currentYear, currentMonth, buildRangeKeys, selectSingleCell, normalizeCellToMergeMaster, cellKey, focusSelectedCellInput]);

  const handleCellMouseEnter = useCallback((w, d, r, c) => {
    if (!dragSelectionRef.current) return;
    updateDraggedSelection({ w, d, r, c });
  }, [updateDraggedSelection]);

  const prepareDefaultEditMerge = useCallback((w, d, r, c, content) => {
    const key = cellKey(w, d, r, c);
    const defaultRowSpan = getPlainTextDefaultRowSpan({
      intervalMinutes: settings?.interval_minutes,
      timeLabelIntervalMinutes: settings?.time_label_interval_minutes,
    });
    const currentMergeSpan = pendingMergeSpans[key] || effectiveMemos[key]?.merge_span || { rowSpan: 1, colSpan: 1, mergedInto: null };
    const canUseDefaultMerge = (
      !String(content || '').trim() &&
      defaultRowSpan > 1 &&
      !currentMergeSpan.mergedInto &&
      (currentMergeSpan.rowSpan || 1) === 1 &&
      r + defaultRowSpan <= baseTimeSlots.length
    );

    if (!canUseDefaultMerge) return;

    const defaultReservationTime = getDefaultReservationTime(w, d, r);
    const masterDefaultMergeSpan = buildMergeSpanWithReservationTime(
      { rowSpan: defaultRowSpan, colSpan: 1, mergedInto: null },
      defaultReservationTime
    );
    const updates = [];
    const revertUpdates = [];
    let canMerge = true;
    for (let rowOffset = 0; rowOffset < defaultRowSpan; rowOffset += 1) {
      const targetRow = r + rowOffset;
      const targetKey = cellKey(w, d, targetRow, c);
      const memo = effectiveMemos[targetKey] || {};
      const mergeSpan = pendingMergeSpans[targetKey] || memo.merge_span || { rowSpan: 1, colSpan: 1, mergedInto: null };
      const hasContent = String(memo.content || '').trim();
      if (
        hasContent ||
        mergeSpan.mergedInto ||
        (targetKey !== key && ((mergeSpan.rowSpan || 1) > 1 || (mergeSpan.colSpan || 1) > 1))
      ) {
        canMerge = false;
        break;
      }
      revertUpdates.push({
        year: currentYear,
        month: currentMonth,
        week_index: w,
        day_index: d,
        row_index: targetRow,
        col_index: c,
        merge_span: mergeSpan,
      });
      updates.push({
        year: currentYear,
        month: currentMonth,
        week_index: w,
        day_index: d,
        row_index: targetRow,
        col_index: c,
        merge_span: rowOffset === 0
          ? masterDefaultMergeSpan
          : { rowSpan: 1, colSpan: 1, mergedInto: key },
      });
    }

    if (!canMerge) return;

    defaultEditMergeSpanRef.current[key] = {
      mergeSpan: masterDefaultMergeSpan,
      revertUpdates,
    };
    applyImmediateMergeSpan(updates);
  }, [
    applyImmediateMergeSpan,
    baseTimeSlots.length,
    cellKey,
    currentMonth,
    currentYear,
    effectiveMemos,
    getDefaultReservationTime,
    pendingMergeSpans,
    settings?.interval_minutes,
    settings?.time_label_interval_minutes,
  ]);

  // ── 더블 클릭 = 편집 모드 진입 ──
  const handleCellDoubleClick = useCallback((e, w, d, r, c, content) => {
    selectSingleCell({ w, d, r, c });
    const key = cellKey(w, d, r, c);
    supersededScheduleDraftsRef.current.delete(key);
    prepareDefaultEditMerge(w, d, r, c, content);
    
    let offset = content?.length || 0;
    try {
      if (e && document.caretRangeFromPoint) {
        const range = document.caretRangeFromPoint(e.clientX, e.clientY);
        if (range && range.startContainer.nodeType === 3) {
          offset = range.startOffset;
        }
      } else if (e && document.caretPositionFromPoint) {
        const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
        if (pos && pos.offsetNode.nodeType === 3) {
          offset = pos.offset;
        }
      }
    } catch {
      // Browser caret APIs can fail on non-text nodes.
    }

    flushSync(() => {
      setEditingCell(key);
      setEditValue(content || '');
    });
    
    if (editInputRef.current) {
      editInputRef.current.value = content || '';
      editInputRef.current.focus();
      try {
        editInputRef.current.setSelectionRange(offset, offset);
      } catch {
        // Selection range is best effort.
      }
    }
  }, [
    cellKey,
    prepareDefaultEditMerge,
    selectSingleCell,
  ]);

  // ── 편집 저장 ──
  const handleCellSave = useCallback(async (w, d, r, c, nextValue, forcedPrescription, forcedBgColor, forcedBodyPart) => {
    const finalValue = nextValue !== undefined ? nextValue : (editInputRef.current?.value ?? editValue);
    const key = cellKey(w, d, r, c);
    if (
      forcedPrescription === undefined &&
      forcedBgColor === undefined &&
      forcedBodyPart === undefined &&
      consumeSupersededScheduleDraft(
        supersededScheduleDraftsRef.current,
        key,
        finalValue
      )
    ) {
      if (editDraftRef.current?.key === key) {
        editDraftRef.current = null;
      }
      if (editAutosaveTimerRef.current) {
        clearTimeout(editAutosaveTimerRef.current);
        editAutosaveTimerRef.current = null;
      }
      setEditingCell(null);
      removePendingScheduleDraft(currentYear, currentMonth, key);
      return false;
    }
    const saveVersion = (cellSaveVersionRef.current[key] || 0) + 1;
    cellSaveVersionRef.current[key] = saveVersion;
    const saveStartedAt = nextScheduleMutationTimestamp();
    const visibleSaveItem = {
      year: currentYear,
      month: currentMonth,
      week_index: w,
      day_index: d,
      row_index: r,
      col_index: c,
    };
    const wasDeletedAfterSaveStarted = () => wasShockwaveScheduleItemDeletedAfter(
      visibleSaveItem,
      currentYear,
      currentMonth,
      saveStartedAt
    );
    const isSaveVersionCurrent = () => cellSaveVersionRef.current[key] === saveVersion;
    if (editDraftRef.current?.key === key) {
      editDraftRef.current = null;
    }
    if (editAutosaveTimerRef.current) {
      clearTimeout(editAutosaveTimerRef.current);
      editAutosaveTimerRef.current = null;
    }
    const currentCommittedMemo = effectiveMemos[key] || memos[key] || {};
    const oldContent = currentCommittedMemo.content || '';
    const oldPrescription = currentCommittedMemo.prescription || '';
    const oldBodyPart = currentCommittedMemo.body_part || null;
    const oldMergeSpan = pendingMergeSpans[key] || currentCommittedMemo.merge_span || EMPTY_SCHEDULE_MERGE_SPAN;
    const defaultEditMerge = defaultEditMergeSpanRef.current[key];
    delete defaultEditMergeSpanRef.current[key];
    const defaultEditMergeSpan = defaultEditMerge?.mergeSpan;
    const immediateContent = String(finalValue ?? '').trim();
    const hasForcedCellUpdate = forcedPrescription !== undefined || forcedBgColor !== undefined || forcedBodyPart !== undefined;
    const reservationGroup = getReservationGroupFromMergeSpan(pendingMergeSpans[key] || oldMergeSpan);
    const shouldBreakReservationGroup = Boolean(reservationGroup?.id) && (
      !immediateContent ||
      immediateContent !== String(oldContent || '').trim() ||
      forcedPrescription !== undefined ||
      forcedBodyPart !== undefined
    );
    const buildReservationGroupBreakPayload = () => buildClearReservationGroupPayload({
      keys: new Set([key]),
      memos: effectiveMemos,
      pendingDisplayValues,
      pendingMergeSpans,
      currentYear,
      currentMonth,
    });
    if (!hasForcedCellUpdate && immediateContent === String(oldContent || '').trim()) {
      if (defaultEditMerge?.revertUpdates?.length) {
        applyImmediateMergeSpan(defaultEditMerge.revertUpdates);
      }
      setEditingCell(null);
      setPendingDisplayValues((prev) => {
        if (prev[key] === undefined) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      removePendingScheduleDraft(currentYear, currentMonth, key);
      return;
    }
    const hasManualParentheticalNote = Boolean(getNonVisitParentheticalSuffix(immediateContent));
    const isVisitOnlyEdit = !hasForcedCellUpdate && isOnlySchedulerVisitSuffixChange(oldContent, immediateContent);
    const shouldIgnoreStaleNumericVisitRestore = !hasForcedCellUpdate && isStaleNumericVisitRestoreAfterNewPatientAutoFormat(
      oldContent,
      immediateContent,
      pendingDisplayValues[key]
    );
    if (shouldIgnoreStaleNumericVisitRestore) {
      const stableNewPatientContent = normalizeSchedulerVisitSuffix(oldContent);
      setEditingCell(null);
      setPendingDisplayValues((prev) => ({ ...prev, [key]: stableNewPatientContent }));
      removePendingScheduleDraft(currentYear, currentMonth, key);
      return;
    }
    let result;
    try {
      result = hasManualParentheticalNote || isVisitOnlyEdit
        ? { text: immediateContent }
        : await buildSchedulerAutoText(w, d, r, c, finalValue, false, oldContent);
    } catch (autoErr) {
      addToast(`[오류] 자동완성 실패: ${autoErr?.message || autoErr}`, 'error');
      result = { text: immediateContent };
    }
    if (wasDeletedAfterSaveStarted()) return;
    if (!isSaveVersionCurrent()) return;
    let newContent = normalizeSchedulerVisitSuffix(
      normalize4060StarOrder(typeof result === 'string' ? result : (result?.text || ''))
    );
    if (forcedPrescription !== undefined) {
      const targetDoseTag = getActionDoseTagFromPrescription(
        forcedPrescription,
        prescriptionScheduleSettings.doseTags
      );
      const resultPrescription = String(result?.prescription || oldPrescription || '').trim();
      const previousDoseTag = prescriptionScheduleSettings.doseTags?.[resultPrescription]
        || resultPrescription.match(/(\d{2,3})/)?.[1]
        || get4060PrescriptionFromContent(newContent)?.match(/(\d{2,3})/)?.[1]
        || '';
      newContent = normalizeSchedulerVisitSuffix(
        normalize4060StarOrder(
          updateDoseTagForPrescriptionContent(
            newContent,
            targetDoseTag,
            previousDoseTag,
            prescriptionScheduleSettings.doseTags
          )
        )
      );
    }
    if (editInputRef.current?.dataset?.cellKey === key) {
      if (!editInputRef.current.dataset.hiddenInput) {
        editInputRef.current.value = newContent;
        setEditValue(newContent);
      } else {
        editInputRef.current.value = '';
      }
    }
    let newPrescription = forcedPrescription !== undefined ? forcedPrescription : result?.prescription;
    const newBodyPart = forcedBodyPart !== undefined ? forcedBodyPart : (result?.bodyPart !== undefined ? result.bodyPart : oldBodyPart);
    const cellReservationTime = getDefaultReservationTime(w, d, r);
    const withCellReservationTime = (mergeSpan) => (
      buildMergeSpanWithReservationTime(
        mergeSpan || { rowSpan: 1, colSpan: 1, mergedInto: null },
        cellReservationTime
      )
    );
    const effectiveResultMergeSpan = (
      forcedPrescription !== undefined &&
      result?.mergeSpan &&
      forcedPrescription !== String(result?.prescription || '').trim()
    )
      ? {
          rowSpan: 1,
          colSpan: 1,
          mergedInto: null,
          ...(result.mergeSpan.meta ? { meta: result.mergeSpan.meta } : {}),
        }
      : result?.mergeSpan;
    const resultMergeSpanWithTime = effectiveResultMergeSpan
      ? withCellReservationTime(effectiveResultMergeSpan)
      : undefined;
    const defaultEditMergeSpanWithTime = defaultEditMergeSpan
      ? withCellReservationTime(defaultEditMergeSpan)
      : undefined;
    let newMergeSpan = resultMergeSpanWithTime || defaultEditMergeSpanWithTime;
    const hasPrescriptionResult = forcedPrescription !== undefined || (typeof result === 'object' && result !== null && Object.prototype.hasOwnProperty.call(result, 'prescription'));
    const hasBodyPartResult = forcedBodyPart !== undefined || (typeof result === 'object' && result !== null && Object.prototype.hasOwnProperty.call(result, 'bodyPart'));
    const hasMergeSpanResult = Boolean(defaultEditMergeSpan) || (typeof result === 'object' && result !== null && Object.prototype.hasOwnProperty.call(result, 'mergeSpan'));

    const targetBgColor = forcedBgColor !== undefined ? forcedBgColor : (currentCommittedMemo.bg_color || null);

    // 이름에 도수치료 숫자 패턴이 있으면 해당 처방을 자동 설정 (처방 강제지정이 없을 때만)
    if (forcedPrescription === undefined) {
      const preferredDosePrescriptions = [newPrescription, oldPrescription].filter(Boolean);
      const configuredDosePrescription = getPrescriptionFromConfiguredDoseTag(
        settings,
        currentYear,
        currentMonth,
        newContent,
        { preferredPrescriptions: preferredDosePrescriptions }
      );
      const legacyDosePrescription = get4060PrescriptionFromContent(newContent);
      const activeLegacyDosePrescription = legacyDosePrescription &&
        prescriptionScheduleSettings.schedulerPrescriptions.all.includes(legacyDosePrescription)
        ? legacyDosePrescription
        : '';
      const userTypedDoseTag = Boolean(
        getPrescriptionFromConfiguredDoseTag(
          settings,
          currentYear,
          currentMonth,
          immediateContent,
          { preferredPrescriptions: preferredDosePrescriptions }
        ) ||
        get4060PrescriptionFromContent(immediateContent)
      );
      const shouldPreferDoseTagPrescription = !hasPrescriptionResult || !newPrescription || userTypedDoseTag;
      const autoDosePrescription = shouldPreferDoseTagPrescription
        ? (configuredDosePrescription || activeLegacyDosePrescription)
        : '';
      if (autoDosePrescription) {
        newPrescription = autoDosePrescription;
      } else if (
        !hasPrescriptionResult &&
        has4060Pattern(oldContent) &&
        !has4060Pattern(newContent) &&
        /^\d{2,3}분$/.test(oldPrescription)
      ) {
        // 이름에서 숫자 태그가 없어졌는데 기존 처방이 도수치료 처방이면 처방 없음으로 변경
        newPrescription = '';
      }
    }

    let shouldWritePrescription = hasPrescriptionResult || (newPrescription !== undefined && newPrescription !== null);
    let finalPrescription = newContent.trim()
      ? (shouldWritePrescription ? (newPrescription || '') : oldPrescription)
      : '';
    const finalBodyPart = newContent.trim()
      ? (hasBodyPartResult ? newBodyPart : oldBodyPart)
      : null;
    if (newContent.trim()) {
      const approved = await confirmScheduleReservationWarnings({
        w,
        d,
        r,
        c,
        content: newContent,
        prescription: finalPrescription,
        bodyPart: finalBodyPart,
        oldBodyPart,
        oldContent,
        oldPrescription,
      });
      if (wasDeletedAfterSaveStarted() || !isSaveVersionCurrent()) return false;
      if (!approved) {
        editDraftRef.current = null;
        if (defaultEditMerge?.revertUpdates?.length) applyImmediateMergeSpan(defaultEditMerge.revertUpdates);
        if (editInputRef.current?.dataset?.cellKey === key) {
          editInputRef.current.value = oldContent;
        }
        setEditingCell(null);
        setEditValue(oldContent);
        setPendingDisplayValues((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
        removePendingScheduleDraft(currentYear, currentMonth, key);
        return false;
      }
      if (typeof approved === 'string') {
        newContent = updateDoseTagForPrescriptionContent(newContent,
          getActionDoseTagFromPrescription(approved, prescriptionScheduleSettings.doseTags),
          getActionDoseTagFromPrescription(finalPrescription, prescriptionScheduleSettings.doseTags),
          prescriptionScheduleSettings.doseTags);
        finalPrescription = approved;
        shouldWritePrescription = true;
      }
    }
    const manualTherapyMerge = buildManualTherapyAutoMergePayload({
      key, memos: effectiveMemos, pendingMergeSpans, currentYear, currentMonth,
      rowCount: baseTimeSlots.length, content: newContent, bgColor: targetBgColor,
      prescription: finalPrescription,
      preservePrescription: Boolean(
        finalPrescription &&
        prescriptionScheduleSettings.schedulerPrescriptions.all.includes(finalPrescription)
      ),
      bodyPart: newBodyPart,
      mergeSpan: newMergeSpan || withCellReservationTime(oldMergeSpan),
      durationMinutesMap: prescriptionScheduleSettings.durationMinutesMap,
      doseTags: prescriptionScheduleSettings.doseTags,
      slotMinutes: getScheduleDisplaySlotMinutes(settings, 20), oldContent, oldPrescription,
    });
    const scheduleSlotMinutes = getScheduleDisplaySlotMinutes(settings, 20);
    const finalPrescriptionRowSpan = finalPrescription
      ? getManualTherapyRowSpan(finalPrescription, {
          durationMinutesMap: prescriptionScheduleSettings.durationMinutesMap,
          slotMinutes: scheduleSlotMinutes,
        })
      : 1;
    const plainTextDefaultRowSpan = getPlainTextDefaultRowSpan({
      intervalMinutes: settings?.interval_minutes,
      timeLabelIntervalMinutes: settings?.time_label_interval_minutes,
    });
    const canApplyPlainTextDefaultMerge = () => {
      if (plainTextDefaultRowSpan <= 1 || r + plainTextDefaultRowSpan > baseTimeSlots.length) return false;
      for (let rowOffset = 1; rowOffset < plainTextDefaultRowSpan; rowOffset += 1) {
        const targetKey = cellKey(w, d, r + rowOffset, c);
        const targetMemo = effectiveMemos[targetKey] || {};
        const targetMergeSpan = pendingMergeSpans[targetKey] || targetMemo.merge_span || { rowSpan: 1, colSpan: 1, mergedInto: null };
        const isCurrentEditPreviewMerge = targetMergeSpan.mergedInto === key;
        if (
          String(targetMemo.content || '').trim() ||
          (targetMergeSpan.mergedInto && !isCurrentEditPreviewMerge) ||
          (!isCurrentEditPreviewMerge && (targetMergeSpan.rowSpan || 1) > 1) ||
          (!isCurrentEditPreviewMerge && (targetMergeSpan.colSpan || 1) > 1)
        ) {
          return false;
        }
      }
      return true;
    };
    const shouldUsePlainTextDefaultMerge = Boolean(
      newContent.trim() &&
      !finalPrescription &&
      !(newMergeSpan?.mergedInto) &&
      (!newMergeSpan || (newMergeSpan.rowSpan || 1) <= 1) &&
      canApplyPlainTextDefaultMerge()
    );
    const plainTextDefaultMergeSpan = shouldUsePlainTextDefaultMerge
      ? { rowSpan: plainTextDefaultRowSpan, colSpan: 1, mergedInto: null }
      : null;
    if (
      shouldUsePlainTextDefaultMerge &&
      defaultEditMergeSpanWithTime &&
      (!resultMergeSpanWithTime || (resultMergeSpanWithTime.rowSpan || 1) <= 1)
    ) {
      newMergeSpan = defaultEditMergeSpanWithTime;
    }
    const finalMergeSpan = newContent.trim()
      ? (hasMergeSpanResult ? newMergeSpan : oldMergeSpan)
      : { rowSpan: 1, colSpan: 1, mergedInto: null };
    const effectiveFinalMergeSpan = plainTextDefaultMergeSpan || finalMergeSpan;
    const finalMergeSpanWithTime = newContent.trim() && !effectiveFinalMergeSpan?.mergedInto
      ? withCellReservationTime(effectiveFinalMergeSpan)
      : finalMergeSpan;
    const prescriptionChanged = oldPrescription !== finalPrescription;
    const bodyPartChanged = (oldBodyPart || '') !== (finalBodyPart || '');
    const mergeSpanChanged = JSON.stringify(oldMergeSpan || null) !== JSON.stringify(finalMergeSpanWithTime || null);
    const bgChanged = forcedBgColor !== undefined && memos[key]?.bg_color !== targetBgColor;
    if (newContent === oldContent && !prescriptionChanged && !bodyPartChanged && !mergeSpanChanged && !bgChanged && !manualTherapyMerge.ok) {
      setEditingCell(null);
      setPendingDisplayValues((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }
    const reservationGroupBreakBatch = shouldBreakReservationGroup ? buildReservationGroupBreakPayload() : null;
    const combineWithReservationGroupBreak = (payload) => {
      if (!reservationGroupBreakBatch?.payload?.length) return payload;
      const payloadMap = new Map();
      reservationGroupBreakBatch.payload.forEach((item) => {
        payloadMap.set(`${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`, item);
      });
      (Array.isArray(payload) ? payload : [payload]).forEach((item) => {
        payloadMap.set(`${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`, item);
      });
      return Array.from(payloadMap.values());
    };
    const getUndoKeysWithReservationGroupBreak = (keys) => {
      const next = new Set(keys || []);
      (reservationGroupBreakBatch?.payload || []).forEach((item) => {
        next.add(`${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`);
      });
      return next;
    };

    if (manualTherapyMerge.ok) {
      const combinedPayload = combineWithReservationGroupBreak(manualTherapyMerge.payload);
      const undoKeys = getUndoKeysWithReservationGroupBreak(manualTherapyMerge.affectedKeys);
      setPendingDisplayValues((prev) => ({ ...prev, [key]: newContent }));
      applyImmediateCellDisplay(combinedPayload);
      applyImmediateMergeSpan(combinedPayload);
      recordUndo({
        type: 'bulk-edit',
        oldMemos: buildMemoSnapshotForKeys(undoKeys, { includePendingDisplay: false }),
      });
      const success = await queuedSaveShockwaveMemosBulk(combinedPayload, { actionTimestamp: saveStartedAt });
      if (wasDeletedAfterSaveStarted() || !isSaveVersionCurrent()) return;
      if (success) {
        removePendingScheduleDraft(currentYear, currentMonth, key);
        combinedPayload.forEach((item) => removeDeletedShockwaveScheduleItem(item, currentYear, currentMonth));
        clearImmediateCellDisplay(combinedPayload);
      } else {
        rememberPendingScheduleDraft(currentYear, currentMonth, key, newContent);
        const errMsg = window.lastDbError?.message || window.lastDbError?.error_description || (typeof window.lastDbError === 'string' ? window.lastDbError : '') || '상세 에러 없음';
        addToast(`저장 실패 (${errMsg})`, 'error');
      }
      return;
    }

    const currentEffectiveMergeSpan = pendingMergeSpans[key] || oldMergeSpan || EMPTY_SCHEDULE_MERGE_SPAN;
    const isCurrentlyMergedCell = Boolean(
      currentEffectiveMergeSpan?.mergedInto ||
      (currentEffectiveMergeSpan?.rowSpan || 1) > 1 ||
      (currentEffectiveMergeSpan?.colSpan || 1) > 1
    );
    const shouldUnmergeSingleSlotContent = Boolean(
      newContent.trim() &&
      finalPrescriptionRowSpan <= 1 &&
      !shouldUsePlainTextDefaultMerge &&
      (shouldWritePrescription || isCurrentlyMergedCell)
    );

    if (shouldUnmergeSingleSlotContent) {
      const prescriptionUnmerge = buildManualTherapyUnmergePayload({
        key,
        memos: effectiveMemos,
        pendingMergeSpans,
        currentYear,
        currentMonth,
        content: newContent,
        bgColor: targetBgColor,
        prescription: finalPrescription,
        bodyPart: finalBodyPart,
      });

      if (prescriptionUnmerge.ok) {
        const combinedPayload = combineWithReservationGroupBreak(prescriptionUnmerge.payload);
        const undoKeys = getUndoKeysWithReservationGroupBreak(prescriptionUnmerge.affectedKeys);
        const displayKey = prescriptionUnmerge.masterKey || key;

        setPendingDisplayValues((prev) => {
          const next = { ...prev };
          undoKeys.forEach((undoKey) => {
            delete next[undoKey];
          });
          next[displayKey] = newContent;
          return next;
        });
        applyImmediateCellDisplay(combinedPayload);
        applyImmediateMergeSpan(combinedPayload);
        recordUndo({
          type: 'bulk-edit',
          oldMemos: buildMemoSnapshotForKeys(undoKeys, { includePendingDisplay: false }),
        });
        const success = await queuedSaveShockwaveMemosBulk(combinedPayload, { actionTimestamp: saveStartedAt });
        if (wasDeletedAfterSaveStarted() || !isSaveVersionCurrent()) return;
        if (success) {
          undoKeys.forEach((undoKey) => {
            removePendingScheduleDraft(currentYear, currentMonth, undoKey);
            const [uw, ud, ur, uc] = String(undoKey).split('-').map(Number);
            if ([uw, ud, ur, uc].every(Number.isFinite)) {
              removeDeletedShockwaveScheduleItem(
                { year: currentYear, month: currentMonth, week_index: uw, day_index: ud, row_index: ur, col_index: uc },
                currentYear,
                currentMonth
              );
            }
          });
          clearImmediateCellDisplay(combinedPayload);
        } else {
          rememberPendingScheduleDraft(currentYear, currentMonth, displayKey, newContent);
          const errMsg = window.lastDbError?.message || window.lastDbError?.error_description || (typeof window.lastDbError === 'string' ? window.lastDbError : '') || '상세 에러 없음';
          addToast(`저장 실패 (${errMsg})`, 'error');
        }
        return;
      }
    }

    if (!newContent.trim()) {
      const getBlankClearMergeTarget = () => {
        const previewMergeSpan = pendingMergeSpans[key] || getDefaultEditingMergeSpanForKey(key);
        const directMergeSpan = previewMergeSpan || effectiveMemos[key]?.merge_span || oldMergeSpan || EMPTY_SCHEDULE_MERGE_SPAN;
        const masterKey = directMergeSpan?.mergedInto || key;
        const [masterW, masterD, masterR, masterC] = masterKey.split('-').map(Number);
        const masterMemo = effectiveMemos[masterKey] || memos[masterKey] || {};
        const masterPreview = pendingMergeSpans[masterKey] || defaultEditMergeSpanRef.current[masterKey]?.mergeSpan;
        const masterMergeSpan = masterPreview || masterMemo.merge_span || directMergeSpan || EMPTY_SCHEDULE_MERGE_SPAN;
        const rowSpan = Math.max(
          1,
          masterMergeSpan?.rowSpan || 1,
          defaultEditMergeSpan?.rowSpan || 1
        );
        const colSpan = Math.max(1, masterMergeSpan?.colSpan || 1);
        return {
          masterKey,
          w: Number.isFinite(masterW) ? masterW : w,
          d: Number.isFinite(masterD) ? masterD : d,
          r: Number.isFinite(masterR) ? masterR : r,
          c: Number.isFinite(masterC) ? masterC : c,
          rowSpan,
          colSpan,
        };
      };
      const clearTarget = getBlankClearMergeTarget();
      const shouldBulkClearBlank = clearTarget.rowSpan > 1 || clearTarget.colSpan > 1 || clearTarget.masterKey !== key;
      if (shouldBulkClearBlank) {
        const payload = [];
        const affectedKeys = [];
        for (let rowOffset = 0; rowOffset < clearTarget.rowSpan; rowOffset += 1) {
          for (let colOffset = 0; colOffset < clearTarget.colSpan; colOffset += 1) {
            const targetRow = clearTarget.r + rowOffset;
            const targetCol = clearTarget.c + colOffset;
            const targetKey = cellKey(clearTarget.w, clearTarget.d, targetRow, targetCol);
            affectedKeys.push(targetKey);
            payload.push(markIntentionalClearPayload({
              year: currentYear,
              month: currentMonth,
              week_index: clearTarget.w,
              day_index: clearTarget.d,
              row_index: targetRow,
              col_index: targetCol,
              content: '',
              bg_color: null,
              merge_span: EMPTY_SCHEDULE_MERGE_SPAN,
              prescription: null,
              body_part: null,
            }));
          }
        }
        const combinedPayload = combineWithReservationGroupBreak(payload);
        const undoKeys = getUndoKeysWithReservationGroupBreak(affectedKeys);

        setPendingDisplayValues((prev) => {
          const next = { ...prev };
          undoKeys.forEach((k) => delete next[k]);
          return next;
        });
        applyImmediateCellDisplay(combinedPayload);
        applyImmediateMergeSpan(combinedPayload);
        recordUndo({
          type: 'bulk-edit',
          oldMemos: buildMemoSnapshotForKeys(undoKeys, { includePendingDisplay: false }),
        });
        payload.forEach((item) => {
          const draftKey = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
          rememberDeletedShockwaveScheduleItem(item, currentYear, currentMonth, saveStartedAt);
          cellSaveVersionRef.current[draftKey] = (cellSaveVersionRef.current[draftKey] || 0) + 1;
          removePendingScheduleDraft(currentYear, currentMonth, draftKey);
        });
        const success = await queuedSaveShockwaveMemosBulk(combinedPayload, { actionTimestamp: saveStartedAt });
        if (success) {
          clearImmediateCellDisplay(combinedPayload, { force: true });
        } else {
          payload.forEach((item) => {
            removeDeletedShockwaveScheduleItem(item, currentYear, currentMonth);
          });
          rememberPendingScheduleDraft(currentYear, currentMonth, key, '');
          const errMsg = window.lastDbError?.message || window.lastDbError?.error_description || (typeof window.lastDbError === 'string' ? window.lastDbError : '') || '상세 에러 없음';
          addToast(`저장 실패 (${errMsg})`, 'error');
        }
        return;
      }
    }

    if (manualTherapyMerge.reason === 'occupied') {
      addToast('아래 셀이 비어있지 않아 자동 병합하지 않았습니다.', 'warning');
    } else if (manualTherapyMerge.reason === 'bounds') {
      addToast('아래 시간이 부족해 자동 병합하지 않았습니다.', 'warning');
    }

    if (newContent.trim() && (defaultEditMergeSpan?.rowSpan > 1 || shouldUsePlainTextDefaultMerge) && (finalMergeSpanWithTime.rowSpan || 1) > 1) {
      const payload = [];
      const affectedKeys = [];
      for (let rowOffset = 0; rowOffset < finalMergeSpanWithTime.rowSpan; rowOffset += 1) {
        const targetRow = r + rowOffset;
        const targetKey = cellKey(w, d, targetRow, c);
        affectedKeys.push(targetKey);
        payload.push({
          year: currentYear,
          month: currentMonth,
          week_index: w,
          day_index: d,
          row_index: targetRow,
          col_index: c,
          content: rowOffset === 0 ? newContent : '',
          bg_color: rowOffset === 0 ? targetBgColor : null,
          merge_span: rowOffset === 0
            ? finalMergeSpanWithTime
            : { rowSpan: 1, colSpan: 1, mergedInto: key },
          prescription: rowOffset === 0 ? finalPrescription : null,
          body_part: rowOffset === 0 ? finalBodyPart : null,
        });
      }
      const combinedPayload = combineWithReservationGroupBreak(payload);
      const undoKeys = getUndoKeysWithReservationGroupBreak(affectedKeys);

      setPendingDisplayValues((prev) => ({ ...prev, [key]: newContent }));
      applyImmediateCellDisplay(combinedPayload);
      applyImmediateMergeSpan(combinedPayload);
      recordUndo({
        type: 'bulk-edit',
        oldMemos: buildMemoSnapshotForKeys(undoKeys, { includePendingDisplay: false }),
      });
      const success = await queuedSaveShockwaveMemosBulk(combinedPayload, { actionTimestamp: saveStartedAt });
      if (wasDeletedAfterSaveStarted() || !isSaveVersionCurrent()) return;
      if (success) {
        removePendingScheduleDraft(currentYear, currentMonth, key);
        combinedPayload.forEach((item) => removeDeletedShockwaveScheduleItem(item, currentYear, currentMonth));
        clearImmediateCellDisplay(combinedPayload);
      } else {
        rememberPendingScheduleDraft(currentYear, currentMonth, key, newContent);
        const errMsg = window.lastDbError?.message || window.lastDbError?.error_description || (typeof window.lastDbError === 'string' ? window.lastDbError : '') || '상세 에러 없음';
        addToast(`저장 실패 (${errMsg})`, 'error');
      }
      return;
    }

    const singleCellPayload = [{
      year: currentYear,
      month: currentMonth,
      week_index: w,
      day_index: d,
      row_index: r,
      col_index: c,
      content: newContent,
      bg_color: targetBgColor,
      merge_span: finalMergeSpanWithTime,
      prescription: finalPrescription,
      body_part: finalBodyPart,
    }];
    if (!newContent.trim()) {
      singleCellPayload[0] = markIntentionalClearPayload(singleCellPayload[0]);
    }
    const finalSinglePayload = combineWithReservationGroupBreak(singleCellPayload);
    const singleUndoKeys = getUndoKeysWithReservationGroupBreak([key]);
    applyImmediateCellDisplay(finalSinglePayload);
    applyImmediateMergeSpan(finalSinglePayload);
    if (reservationGroupBreakBatch?.payload?.length) {
      recordUndo({
        type: 'bulk-edit',
        oldMemos: buildMemoSnapshotForKeys(singleUndoKeys, { includePendingDisplay: false }),
      });
    } else {
      recordUndo({
        type: 'edit',
        year: currentYear,
        month: currentMonth,
        w,
        d,
        r,
        c,
        oldContent,
        oldBg: currentCommittedMemo.bg_color,
        oldMergeSpan,
        oldPrescription: oldPrescription || null,
        oldBodyPart: oldBodyPart || null,
      });
    }
    if (!newContent.trim()) {
      rememberDeletedShockwaveScheduleItem(singleCellPayload[0], currentYear, currentMonth, saveStartedAt);
      removePendingScheduleDraft(currentYear, currentMonth, key);
    }
    const success = reservationGroupBreakBatch?.payload?.length
      ? await queuedSaveShockwaveMemosBulk(finalSinglePayload, { actionTimestamp: saveStartedAt })
      : await queuedOnSaveMemo(
          currentYear,
          currentMonth,
          w,
          d,
          r,
          c,
          newContent,
          forcedBgColor !== undefined ? forcedBgColor : undefined,
          finalMergeSpanWithTime,
          finalPrescription,
          finalBodyPart,
          { actionTimestamp: saveStartedAt }
        );
    if (wasDeletedAfterSaveStarted() || !isSaveVersionCurrent()) return;
    if (success) {
      removePendingScheduleDraft(currentYear, currentMonth, key);
      if (newContent.trim()) {
        removeDeletedShockwaveScheduleItem(singleCellPayload[0], currentYear, currentMonth);
      } else {
        clearImmediateCellDisplay(finalSinglePayload, { force: true });
      }
    } else {
      if (!newContent.trim()) removeDeletedShockwaveScheduleItem(singleCellPayload[0], currentYear, currentMonth);
      rememberPendingScheduleDraft(currentYear, currentMonth, key, newContent);
    }
    // pendingDisplayValues는 즉시 삭제하지 않음.
    // memos 컨텍스트가 새 값을 반영할 때까지 유지하여 깜빡임 방지.
    // 아래 useEffect(cleanupStalePendingValues)에서 memos 업데이트 후 자동 정리.
    if (!success) {
      const errMsg = window.lastDbError?.message || window.lastDbError?.error_description || (typeof window.lastDbError === 'string' ? window.lastDbError : '') || '상세 에러 없음';
      addToast(`저장 실패 (${errMsg})`, 'error');
    }
  }, [editValue, currentYear, currentMonth, settings, memos, effectiveMemos, pendingMergeSpans, pendingDisplayValues, baseTimeSlots.length, queuedOnSaveMemo, addToast, buildSchedulerAutoText, confirmScheduleReservationWarnings, recordUndo, buildMemoSnapshotForKeys, queuedSaveShockwaveMemosBulk, applyImmediateCellDisplay, applyImmediateMergeSpan, clearImmediateCellDisplay, cellKey, setPendingDisplayValues, prescriptionScheduleSettings.doseTags, prescriptionScheduleSettings.durationMinutesMap, prescriptionScheduleSettings.schedulerPrescriptions, getDefaultEditingMergeSpanForKey, getDefaultReservationTime]);

  handleCellSaveRef.current = handleCellSave;

  const commitCurrentEditForContextMenu = useCallback(() => {
    const draft = editDraftRef.current;
    const activeKey = draft?.key || editingCell;
    if (!activeKey) return null;

    const shouldCommit = Boolean(draft?.dirty) || editingCell === activeKey;
    if (!shouldCommit) return null;

    const nextValue = (
      editInputRef.current?.dataset?.cellKey === activeKey && !editInputRef.current.dataset.hiddenInput
        ? editInputRef.current.value
        : undefined
    ) ?? draft?.value ?? editValue ?? '';
    editDraftRef.current = null;
    if (editInputRef.current?.dataset?.cellKey === activeKey) {
      editInputRef.current.value = '';
    }

    setPendingDisplayValues((prev) => ({ ...prev, [activeKey]: nextValue }));
    rememberPendingScheduleDraft(currentYear, currentMonth, activeKey, nextValue, { source: 'context-menu-edit-commit' });

    const [w, d, r, c] = activeKey.split('-').map(Number);
    if ([w, d, r, c].every(Number.isFinite)) {
      skipNextEditBlurSaveRef.current = true;
      Promise.resolve(handleCellSaveRef.current?.(w, d, r, c, nextValue)).catch((error) => {
        console.error('Failed to save schedule edit before context menu:', error);
      });
    }

    return { key: activeKey, value: nextValue };
  }, [currentMonth, currentYear, editValue, editingCell, setPendingDisplayValues]);

  const prepareCellDeletion = useCallback((payload) => {
    const activeDraft = editDraftRef.current;
    const activeInput = editInputRef.current;
    const deletedKeys = supersedeDeletedScheduleCellDrafts(
      cellSaveVersionRef.current,
      supersededScheduleDraftsRef.current,
      payload,
      (key) => {
        if (activeDraft?.key === key && activeDraft.dirty && String(activeDraft.value || '').trim()) {
          return activeDraft.value;
        }
        if (
          editingCell === key &&
          activeInput?.dataset?.cellKey === key &&
          !activeInput.dataset.hiddenInput &&
          String(activeInput.value || '').trim()
        ) {
          return activeInput.value;
        }
        return '';
      }
    );
    if (deletedKeys.length === 0) return;

    const deletedKeySet = new Set(deletedKeys);
    let shouldSkipBlurSave = false;
    deletedKeys.forEach((key) => {
      removePendingScheduleDraft(currentYear, currentMonth, key);
      delete defaultEditMergeSpanRef.current[key];
      if (clearSupersededScheduleInputValue(activeInput, key)) {
        shouldSkipBlurSave = true;
      }
    });

    if (activeDraft?.key && deletedKeySet.has(activeDraft.key)) {
      editDraftRef.current = null;
      shouldSkipBlurSave = true;
    }
    if (editingCell && deletedKeySet.has(editingCell)) {
      setEditingCell(null);
      shouldSkipBlurSave = true;
    }
    if (editAutosaveTimerRef.current) {
      clearTimeout(editAutosaveTimerRef.current);
      editAutosaveTimerRef.current = null;
    }
    if (shouldSkipBlurSave) {
      skipNextEditBlurSaveRef.current = true;
      window.setTimeout(() => {
        skipNextEditBlurSaveRef.current = false;
      }, 0);
    }
  }, [
    currentMonth,
    currentYear,
    editingCell,
  ]);

  const invalidateCellSavesForPayload = useCallback((payload) => {
    const entries = Array.isArray(payload) ? payload : (payload ? [payload] : []);
    invalidateScheduleCellSaveVersions(cellSaveVersionRef.current, entries);
    entries.forEach((item) => {
      if (!item) return;
      const key = item.key || `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
      if (!key || key.includes('undefined')) return;
      if (editDraftRef.current?.key === key && !editDraftRef.current.dirty) {
        editDraftRef.current = null;
      }
      if (editInputRef.current?.dataset?.cellKey === key && editInputRef.current.dataset.hiddenInput) {
        editInputRef.current.value = '';
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      flushEditDraft();
    };
  }, [flushEditDraft]);

  const { handleCellContextMenu } = useScheduleContextMenuOpening({
    cellKey,
    commitCurrentEditForContextMenu,
    contextMenu,
    getDefaultReservationTime,
    memos: effectiveMemos,
    normalizeCellToMergeMaster,
    pendingDisplayValues,
    selectSingleCell,
    selectedKeys,
    setActiveContextSubmenu,
    setContextMenu,
    setContextMenuBodyInput,
    setContextMenuBodyPartOptions,
    setContextMenuHiddenBodyPartKeys,
    setContextMenuMemoDrafts,
    setContextMenuNoteInput,
    setContextMenuReservationInput,
    setContextMenuVisitInput,
    setEditingCell,
    skipNextEditBlurSaveRef,
  });

  const {
    deleteCells,
    tryMergeSelection,
  } = useScheduleMergeActions({
    currentYear,
    currentMonth,
    memos: effectiveMemos,
    pendingDisplayValues,
    pendingMergeSpans,
    selectSingleCell,
    cellKey,
    computeSelectionInfo,
    saveShockwaveMemosBulk: queuedSaveShockwaveMemosBulk,
    recordUndo,
    applyImmediateCellDisplay,
    applyImmediateMergeSpan,
    clearImmediateCellDisplay,
    addToast,
    setContextMenu,
    onDeletePayloadStart: prepareCellDeletion,
  });

  const selectionInfo = computeSelectionInfo();
  const {
    effectivePrescriptionColors,
    effectiveShinjangPatientDelimiterStyles,
    effectiveSchedulerTextSettings,
    hasCompletableSelection,
    isTextSettingsLoading,
    shortcutLabels,
    treatmentCompleteButtonLabel,
  } = useScheduleViewState({
    currentMonth,
    currentYear,
    memos: effectiveMemos,
    normalizeKeysToMergeMasters,
    selectedKeys,
    settings,
    treatmentCompleteBg: TREATMENT_COMPLETE_BG,
  });

  const getAdjacentCell = useCallback((cell, direction) => {
    let { w, d, r, c } = normalizeCellToMergeMaster(cell);
    const key = cellKey(w, d, r, c);
    const mergeSpan = getEffectiveMergeSpan(key) || { rowSpan: 1, colSpan: 1, mergedInto: null };
    const rowSpan = Math.max(1, mergeSpan.rowSpan || 1);
    const colSpan = Math.max(1, mergeSpan.colSpan || 1);

    const normalizeTarget = (targetCell) => normalizeCellToMergeMaster(targetCell);

    if (direction === 'ArrowLeft') {
      if (c > 0) return normalizeTarget({ w, d, r, c: c - 1 });
      if (d > 0) return normalizeTarget({ w, d: d - 1, r, c: colCount - 1 });
      if (w > 0) return normalizeTarget({ w: w - 1, d: weeks[w - 1].length - 1, r, c: colCount - 1 });
      return { w, d, r, c };
    }

    if (direction === 'ArrowRight') {
      const nextCol = c + colSpan;
      if (nextCol < colCount) return normalizeTarget({ w, d, r, c: nextCol });
      if (d < weeks[w].length - 1) return normalizeTarget({ w, d: d + 1, r, c: 0 });
      if (w < weeks.length - 1) return normalizeTarget({ w: w + 1, d: 0, r, c: 0 });
      return { w, d, r, c };
    }

    if (direction === 'ArrowUp') {
      if (r > 0) return normalizeTarget({ w, d, r: r - 1, c });
      if (w > 0) return normalizeTarget({ w: w - 1, d, r: baseTimeSlots.length - 1, c });
      return { w, d, r, c };
    }

    if (direction === 'ArrowDown') {
      const nextRow = r + rowSpan;
      if (nextRow < baseTimeSlots.length) return normalizeTarget({ w, d, r: nextRow, c });
      if (w < weeks.length - 1) return normalizeTarget({ w: w + 1, d, r: 0, c });
      return { w, d, r, c };
    }

    return { w, d, r, c };
  }, [baseTimeSlots.length, cellKey, colCount, getEffectiveMergeSpan, normalizeCellToMergeMaster, weeks]);

  const {
    handleCopySelection,
    handleCutSelection,
    handlePasteSelection,
  } = useScheduleClipboardActions({
    selectedCell,
    selectedCellRef,
    selectionInfo,
    memos: effectiveMemos,
    pendingDisplayValues,
    pendingMergeSpans,
    clipboardRef,
    clipboardSource,
    setClipboardSource,
    currentYear,
    currentMonth,
    settings,
    baseTimeSlotsLength: baseTimeSlots.length,
    colCount,
    cellKey,
    buildSchedulerAutoText,
    saveShockwaveMemosBulk: queuedSaveShockwaveMemosBulk,
    prepareScheduleReservations,
    recordUndo,
    applyImmediateCellDisplay,
    applyImmediateMergeSpan,
    clearImmediateCellDisplay,
    addToast,
    setContextMenu,
  });

  const {
    handleToggleTreatmentComplete,
    handleToggleTreatmentCancel,
    handleToggleHolidayBackground,
  } = useScheduleStatusActions({
    selectedKeys,
    memos: effectiveMemos,
    currentYear,
    currentMonth,
    normalizeKeysToMergeMasters,
    cellKey,
    saveShockwaveMemosBulk: queuedSaveShockwaveMemosBulk,
    addToast,
    recordUndo,
    setContextMenu,
    pendingCellBgColors,
    applyImmediateCellBg,
    clearImmediateCellBg,
  });

  const {
    fetchPatientHistory,
    cancelPatientHistorySearch,
    handleUpdateLogVisitCount,
    handleUpdatePatientHistoryField,
    handleUpdatePatientHistoryMemo,
    handleUpdateCurrentCellVisitCount,
    handleUpdateDraftHistoryVisitCount,
    handleOpenPatientHistoryModal,
    handleApplyHistoryToCell,
  } = usePatientHistoryActions({
    currentYear,
    currentMonth,
    holidays,
    settings,
    therapists,
    manualTherapists,
    monthlyTherapists,
    monthlyManualTherapists,
    monthlyTherapistsByMonth,
    selectedCell,
    editingCell,
    editValue,
    editInputRef,
    memos: effectiveMemos,
    pendingCellBgColors,
    pendingDisplayValues,
    baseTimeSlotsLength: baseTimeSlots.length,
    colCount,
    cellKey,
    saveShockwaveMemosBulk: queuedSaveShockwaveMemosBulk,
    addToast,
    setPendingDisplayValues,
    prepareScheduleReservations,
    applyImmediateCellDisplay,
    applyImmediateMergeSpan,
    clearImmediateCellDisplay,
    setPatientHistoryModalOpen,
    setPatientHistoryModalData,
    setPatientHistoryBodyFilters,
    setPatientHistoryPrescriptionFilters,
    patientHistoryTargetCellRef,
    invalidateCellSavesForPayload,
  });

  const handleUpdatePatientHistoryVisitCount = useCallback(async (log, nextValue) => {
    if (log.id === 'draft' || log.isCurrentCell) {
      return handleUpdateCurrentCellVisitCount(nextValue, log);
    }
    if (String(log.id || '').startsWith('draft-')) {
      return handleUpdateDraftHistoryVisitCount(log, nextValue);
    }
    return handleUpdateLogVisitCount(log, nextValue);
  }, [
    handleUpdateCurrentCellVisitCount,
    handleUpdateDraftHistoryVisitCount,
    handleUpdateLogVisitCount,
  ]);

  const {
    cancelPatientHistoryInlineCellEdit,
    commitPatientHistoryInlineCellEdit,
    dismissPatientHistoryCellInteraction,
    handlePatientHistoryContextAction,
    openPatientHistoryCellEditor,
    patientHistoryClipboardCell,
    patientHistoryInlineEditor,
    patientHistorySelectedCellIds,
    patientHistoryFillCellIds,
    selectPatientHistoryCell,
    selectedPatientHistoryCell,
    startPatientHistoryCellFill,
    startPatientHistoryCellRangeSelection,
    updatePatientHistoryInlineCellDraft,
  } = usePatientHistoryCellInteractions({
    modalOpen: patientHistoryModalOpen,
    logs: patientHistoryModalData.logs,
    contextMenu,
    updateModalLog: updatePatientHistoryModalLog,
    updateHistoryField: handleUpdatePatientHistoryField,
    updateHistoryMemo: handleUpdatePatientHistoryMemo,
    updateHistoryVisitCount: handleUpdatePatientHistoryVisitCount,
    addToast,
    setClipboardSource,
    setContextMenu,
    setActiveContextSubmenu,
    setContextMenuBodyPartOptions,
    setContextMenuHiddenBodyPartKeys,
    setContextMenuMemoDrafts,
    setContextMenuMemoFocusSignal,
  });

  const handleOpenPatientHistoryFromShortcut = useCallback(() => {
    setPatientHistoryTreatmentTab('all');
    setContextMenu(null);
    setActiveContextSubmenu(null);
    setPatientHistoryModalOffset({ x: 0, y: 0 });
    patientHistoryModalDragRef.current = null;
    const targetCell = selectedCellRef.current || selectedCell;
    if (targetCell) {
      patientHistoryTargetCellRef.current = targetCell;
      const key = cellKey(targetCell.w, targetCell.d, targetCell.r, targetCell.c);
      const activeDraft = editDraftRef.current;
      const activeEditKey = editingCell || activeDraft?.key;
      const inputValue = editInputRef.current?.dataset?.cellKey === key
        ? editInputRef.current.value
        : (activeDraft?.key === key ? activeDraft.value : editValue);

      if (activeEditKey === key && isNameOnlyPatientHistoryDraft(inputValue)) {
        // Moving focus into the history modal normally blurs and saves the
        // editor. Hold that save until the user applies a row or closes.
        skipNextEditBlurSaveRef.current = true;
        deferredPatientHistoryAutoFillRef.current = {
          key,
          value: String(inputValue || '').trim(),
          targetCell: { ...targetCell },
        };
      } else {
        deferredPatientHistoryAutoFillRef.current = null;
      }
    }

    handleOpenPatientHistoryModal();
  }, [cellKey, editValue, editingCell, handleOpenPatientHistoryModal, selectedCell]);

  const handlePatientHistoryModalDragStart = useCallback((event) => {
    if (event.button !== 0) return;
    if (event.target.closest('input, select, button, textarea, a')) return;
    const dialog = patientHistoryModalDialogRef.current;
    if (!dialog) return;

    patientHistoryModalDragRef.current = {
      pointerId: event.pointerId,
      startOffset: patientHistoryModalOffset,
      startPointer: { x: event.clientX, y: event.clientY },
      startRect: dialog.getBoundingClientRect(),
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }, [patientHistoryModalOffset]);

  const handlePatientHistoryModalDragMove = useCallback((event) => {
    const drag = patientHistoryModalDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setPatientHistoryModalOffset(getPatientHistoryDraggedModalOffset({
      startOffset: drag.startOffset,
      startPointer: drag.startPointer,
      currentPointer: { x: event.clientX, y: event.clientY },
      startRect: drag.startRect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }));
  }, []);

  const handlePatientHistoryModalDragEnd = useCallback((event) => {
    const drag = patientHistoryModalDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    patientHistoryModalDragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const rerunPatientHistorySearch = useCallback((searchName, searchChart = '') => {
    if (!searchName || patientHistoryModalData.loading) return;
    const targetCell = patientHistoryTargetCellRef.current || selectedCell;
    const selectedKey = targetCell
      ? cellKey(targetCell.w, targetCell.d, targetCell.r, targetCell.c)
      : '';
    const selectedContent = selectedKey
      ? (
          editInputRef.current?.dataset?.cellKey === selectedKey
            ? editInputRef.current.value
            : (editingCell === selectedKey
                ? editValue
                : (pendingDisplayValues[selectedKey] ?? effectiveMemos[selectedKey]?.content ?? ''))
        )
      : '';

    if (patientHistorySearchInputRef.current) {
      patientHistorySearchInputRef.current.value = searchChart || searchName;
    }
    fetchPatientHistory(searchName, searchChart, {
      selectedKey,
      selectedContent,
    });
  }, [
    cellKey,
    editValue,
    editingCell,
    effectiveMemos,
    fetchPatientHistory,
    patientHistoryModalData.loading,
    pendingDisplayValues,
    selectedCell,
  ]);

  const handleSearchPatientHistoryByName = useCallback(() => {
    const { shouldFetch, searchName, searchChart } = getPatientHistoryNameOnlySearchTarget(
      patientHistoryModalData.searchName
    );
    if (!shouldFetch) return;
    rerunPatientHistorySearch(searchName, searchChart);
  }, [patientHistoryModalData.searchName, rerunPatientHistorySearch]);

  const handleSelectPatientHistoryChart = useCallback((event) => {
    rerunPatientHistorySearch(patientHistoryModalData.searchName, event.target.value);
  }, [patientHistoryModalData.searchName, rerunPatientHistorySearch]);

  const discardDeferredPatientHistoryAutoFill = useCallback(() => {
    const deferred = deferredPatientHistoryAutoFillRef.current;
    deferredPatientHistoryAutoFillRef.current = null;
    skipNextEditBlurSaveRef.current = false;
    const targetCell = deferred?.targetCell || patientHistoryTargetCellRef.current;
    const targetKey = deferred?.key || (
      targetCell
        ? cellKey(targetCell.w, targetCell.d, targetCell.r, targetCell.c)
        : ''
    );
    if (!targetKey) return;

    const activeDraft = editDraftRef.current;
    const discardedValue = deferred?.value ?? (
      activeDraft?.key === targetKey
        ? activeDraft.value
        : (editInputRef.current?.dataset?.cellKey === targetKey
            ? editInputRef.current.value
            : '')
    );
    if (String(discardedValue || '').trim()) {
      supersededScheduleDraftsRef.current.set(targetKey, discardedValue);
    }

    // defaultValue does not reset the mounted hidden input after editing ends.
    // Empty the abandoned DOM value so focusing another cell cannot blur-save
    // the original name over the history row that was just applied.
    clearSupersededScheduleInputValue(editInputRef.current, targetKey);
    if (editDraftRef.current?.key === targetKey) {
      editDraftRef.current = null;
    }
    if (editAutosaveTimerRef.current) {
      clearTimeout(editAutosaveTimerRef.current);
      editAutosaveTimerRef.current = null;
    }
    const previewMerge = defaultEditMergeSpanRef.current[targetKey];
    delete defaultEditMergeSpanRef.current[targetKey];
    if (previewMerge?.revertUpdates?.length) {
      applyImmediateMergeSpan(previewMerge.revertUpdates);
    }
    removePendingScheduleDraft(currentYear, currentMonth, targetKey);
    setEditingCell(null);
  }, [applyImmediateMergeSpan, cellKey, currentMonth, currentYear]);

  const closePatientHistoryModal = useCallback(() => {
    cancelPatientHistorySearch();
    const deferred = deferredPatientHistoryAutoFillRef.current;
    deferredPatientHistoryAutoFillRef.current = null;
    skipNextEditBlurSaveRef.current = false;
    setPendingPatientHistoryApplyLog(null);
    patientHistoryTargetCellRef.current = null;
    setPatientHistoryModalOpen(false);

    if (!deferred) return;
    const { w, d, r, c } = deferred.targetCell;
    setEditingCell(null);
    Promise.resolve(
      handleCellSaveRef.current?.(w, d, r, c, deferred.value)
    ).catch((error) => {
      console.error('Failed to run deferred patient automation after closing history:', error);
      addToast('환자 자동화 적용에 실패했습니다.', 'error');
    });
  }, [addToast, cancelPatientHistorySearch]);

  const handlePatientHistoryDateClick = useCallback((log) => {
    const target = getPatientHistoryScheduleNavigationTarget(log);
    if (!target) {
      addToast('이동할 스케줄 날짜를 확인하지 못했습니다.', 'error');
      return;
    }

    setPendingPatientHistoryNavigation(target);
    closePatientHistoryModal();
    if (target.year !== currentYear || target.month !== currentMonth) {
      goToMonth(target.year, target.month);
    }
  }, [addToast, closePatientHistoryModal, currentMonth, currentYear, goToMonth]);

  const handlePatientHistoryDateScrollComplete = useCallback(() => {
    const targetCell = pendingPatientHistoryNavigation?.cell;
    if (targetCell) {
      const normalizedCell = normalizeCellToMergeMaster(targetCell);
      selectSingleCell(normalizedCell, { normalize: false });
    }
    setPendingPatientHistoryNavigation(null);
  }, [normalizeCellToMergeMaster, pendingPatientHistoryNavigation, selectSingleCell]);

  const requestApplyPatientHistoryToCell = useCallback((log) => {
    if (!log) return;
    setPendingPatientHistoryApplyLog(log);
  }, []);

  const confirmApplyPatientHistoryToCell = useCallback(() => {
    if (!pendingPatientHistoryApplyLog) return;
    const targetLog = pendingPatientHistoryApplyLog;
    setPendingPatientHistoryApplyLog(null);
    discardDeferredPatientHistoryAutoFill();
    handleApplyHistoryToCell(targetLog);
    patientHistoryTargetCellRef.current = null;
    setPatientHistoryModalOpen(false);
  }, [discardDeferredPatientHistoryAutoFill, handleApplyHistoryToCell, pendingPatientHistoryApplyLog]);

  useEffect(() => {
    if (!patientHistoryModalOpen) return;
    const focusFrame = requestAnimationFrame(() => {
      patientHistorySearchInputRef.current?.focus({ preventScroll: true });
      patientHistorySearchInputRef.current?.select?.();
    });
    return () => cancelAnimationFrame(focusFrame);
  }, [patientHistoryModalOpen]);

  useEffect(() => {
    if (!patientHistoryModalOpen) return;

    const handlePatientHistoryEscape = (event) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.reservation-warning-dialog')) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      if (dismissPatientHistoryCellInteraction()) return;
      closePatientHistoryModal();
    };

    window.addEventListener('keydown', handlePatientHistoryEscape, true);
    document.addEventListener('keydown', handlePatientHistoryEscape, true);
    return () => {
      window.removeEventListener('keydown', handlePatientHistoryEscape, true);
      document.removeEventListener('keydown', handlePatientHistoryEscape, true);
    };
  }, [patientHistoryModalOpen, closePatientHistoryModal, dismissPatientHistoryCellInteraction]);

  useEffect(() => {
    if (!patientHistoryModalOpen) return;

    const overlay = patientHistoryModalOverlayRef.current;
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    let touchStartY = 0;

    const shouldBlockScroll = (target, deltaY) => {
      const modalBody = patientHistoryModalBodyRef.current;
      if (!modalBody || !modalBody.contains(target)) return true;

      const canScroll = modalBody.scrollHeight > modalBody.clientHeight;
      if (!canScroll) return true;

      const atTop = modalBody.scrollTop <= 0;
      const atBottom = modalBody.scrollTop + modalBody.clientHeight >= modalBody.scrollHeight - 1;
      return (deltaY < 0 && atTop) || (deltaY > 0 && atBottom);
    };

    const handleWheel = (event) => {
      if (shouldBlockScroll(event.target, event.deltaY)) {
        event.preventDefault();
      }
    };

    const handleTouchStart = (event) => {
      touchStartY = event.touches?.[0]?.clientY ?? 0;
    };

    const handleTouchMove = (event) => {
      const currentY = event.touches?.[0]?.clientY ?? touchStartY;
      const deltaY = touchStartY - currentY;
      if (shouldBlockScroll(event.target, deltaY)) {
        event.preventDefault();
      }
    };

    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    overlay?.addEventListener('wheel', handleWheel, { passive: false });
    overlay?.addEventListener('touchstart', handleTouchStart, { passive: true });
    overlay?.addEventListener('touchmove', handleTouchMove, { passive: false });

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
      overlay?.removeEventListener('wheel', handleWheel);
      overlay?.removeEventListener('touchstart', handleTouchStart);
      overlay?.removeEventListener('touchmove', handleTouchMove);
    };
  }, [patientHistoryModalOpen]);

  const handleScheduleContextAction = useScheduleContextMenuActions({
    confirmScheduleReservationWarnings,
    selectedKeys,
    contextMenu,
    memos: effectiveMemos,
    pendingDisplayValues,
    currentYear,
    currentMonth,
    settings,
    onSaveMemo: queuedOnSaveMemo,
    saveShockwaveMemosBulk: queuedSaveShockwaveMemosBulk,
    addToast,
    handleCopySelection,
    handleCutSelection,
    handlePasteSelection,
    handleToggleTreatmentComplete,
    handleToggleTreatmentCancel,
    tryMergeSelection,
    buildMemoSnapshotForKeys,
    recordUndo,
    setContextMenu,
    setContextMenuBodyPartOptions,
    setContextMenuMemoDrafts,
    setContextMenuReservationInput,
    setContextMenuVisitInput,
    getDefaultReservationTime,
    cellKey,
    rowCount: baseTimeSlots.length,
    pendingMergeSpans,
    prescriptionScheduleSettings,
    applyImmediateCellDisplay,
    applyImmediateMergeSpan,
    clearImmediateCellDisplay,
    invalidateCellSavesForPayload,
  });

  const handleContextAction = useCallback(async (action) => {
    if (contextMenu?.patientHistoryCell) {
      await handlePatientHistoryContextAction(action);
      return;
    }
    await handleScheduleContextAction(action);
  }, [contextMenu?.patientHistoryCell, handlePatientHistoryContextAction, handleScheduleContextAction]);

  const stepContextMenuVisitInput = useCallback((delta) => {
    const nextValue = stepContextMenuVisitValue(contextMenuVisitInput, delta);
    flushSync(() => setContextMenuVisitInput(nextValue));
    handleContextAction({ type: 'visitCount', value: nextValue });
  }, [contextMenuVisitInput, handleContextAction]);

  const focusEditInputImmediately = useCallback(() => {
    const input = editInputRef.current;
    if (!input) return;
    input.focus();
    if (!imeOpenRef.current && document.activeElement === input) {
      const len = input.value?.length || 0;
      input.setSelectionRange(len, len);
    }
  }, []);

  const beginEditingCell = useCallback((key, nextValue, _preserveValue = false) => {
    supersededScheduleDraftsRef.current.delete(key);
    editDraftRef.current = { key, value: nextValue || '', dirty: false };
    flushSync(() => {
      setEditingCell(key);
      setEditValue(nextValue);
    });
    if (editInputRef.current) {
      editInputRef.current.value = nextValue || '';
    }
    focusEditInputImmediately();
  }, [focusEditInputImmediately]);

  const promoteFocusedInputToEditor = useCallback((key, value) => {
    supersededScheduleDraftsRef.current.delete(key);
    const [w, d, r, c] = String(key || '').split('-').map(Number);
    if ([w, d, r, c].every(Number.isFinite)) {
      prepareDefaultEditMerge(w, d, r, c, effectiveMemos[key]?.content || '');
    }
    editDraftRef.current = { key, value: value || '', dirty: true };
    flushSync(() => {
      setEditingCell(key);
      setEditValue(value);
    });
  }, [effectiveMemos, prepareDefaultEditMerge]);

  const openSelectedCellContextSubmenu = useCallback((submenu, { standaloneSubmenu = false, focusMemoInput = false } = {}) => {
    if (!selectedCell) return;
    const { w, d, r, c } = selectedCell;
    const keyStr = cellKey(w, d, r, c);
    const memo = effectiveMemos[keyStr] || {};
    const standalonePanelWidth = submenu === 'memo' ? 340 : 320;
    
    let targetX = window.innerWidth / 2;
    let targetY = window.innerHeight / 2;
    
    let targetKeyStr = keyStr;
    const mergeSpan = getEffectiveMergeSpan(keyStr, effectiveMemos);
    if (mergeSpan && mergeSpan.mergedInto) {
      targetKeyStr = mergeSpan.mergedInto;
    }
    
    const activeCellEl = document.getElementById(`cell-${targetKeyStr}`);
    if (activeCellEl) {
      const rect = activeCellEl.getBoundingClientRect();
      targetX = rect.right + 8; // 셀 바로 우측
      targetY = rect.top;
      
      // 우측 공간이 입력 패널 너비보다 부족하면 좌측에 배치
      if (targetX + standalonePanelWidth > window.innerWidth) {
        targetX = Math.max(10, rect.left - standalonePanelWidth);
      }
    } else {
      // DOM을 못 찾을 경우 폴백 (마우스 위치)
      const mouseX = tooltipMousePosRef.current?.x || targetX;
      const mouseY = tooltipMousePosRef.current?.y || targetY;
      targetX = mouseX + 160;
      targetY = Math.max(10, mouseY + 15);
      if (targetX + standalonePanelWidth > window.innerWidth) {
        targetX = Math.max(10, mouseX - standalonePanelWidth);
      }
    }
    
    const mockEvent = {
      preventDefault: () => {},
      stopPropagation: () => {},
      clientX: targetX,
      clientY: targetY,
    };
    
    handleCellContextMenu(mockEvent, w, d, r, c, memo.prescription || '', '');
    if (standaloneSubmenu) {
      setContextMenu(prev => prev ? { ...prev, isStandaloneSubmenu: true } : null);
    }
    setActiveContextSubmenu(submenu);
    if (focusMemoInput) {
      setContextMenuMemoFocusSignal((signal) => signal + 1);
    }
  }, [selectedCell, cellKey, effectiveMemos, handleCellContextMenu, setActiveContextSubmenu, setContextMenu, getEffectiveMergeSpan]);

  const handleOpenBodyPartMenu = useCallback(() => {
    openSelectedCellContextSubmenu('body', { standaloneSubmenu: true });
  }, [openSelectedCellContextSubmenu]);

  const handleOpenMemoMenu = useCallback(() => {
    openSelectedCellContextSubmenu('memo', { standaloneSubmenu: true, focusMemoInput: true });
  }, [openSelectedCellContextSubmenu]);

  const {
    handleTimeLabelMouseLeave,
    handleTimeLabelMouseMove,
    positionTooltip,
  } = useShockwaveTooltipPositioning({
    contextMenu,
    hoverCell,
    setHoverCell,
    tooltipMousePosRef,
    tooltipRef,
  });

  const handleKeyboardSelectionMoved = useCallback((cell, movedKeys = []) => {
    if (!cell) return;
    const dayInfo = weeks?.[cell.w]?.[cell.d];
    if (!dayInfo) return;

    const daySlots = getTimeSlotsForDay(dayInfo);
    const slotInfo = daySlots.find((slot) => slot.idx === cell.r);
    if (!slotInfo) return;

    const dateKey = `${dayInfo.year}-${dayInfo.month}-${dayInfo.day}`;
    const therapistName = getTherapistNameForDate(cell.c, dayInfo.day, dayInfo.year, dayInfo.month) || '';
    const staffBlockRule = getStaffScheduleBlockForCell(dateKey, therapistName, slotInfo.time);

    const movedCells = movedKeys
      .map((key) => key.split('-').map(Number))
      .filter((parts) => parts.length === 4 && parts.every(Number.isFinite))
      .map(([w, d, r, c]) => ({ w, d, r, c }))
      .filter((item) => item.w === cell.w && item.d === cell.d);
    const selectionHoverInfo = movedCells.length > 1
      ? {
          w: cell.w,
          d: cell.d,
          minRow: Math.min(...movedCells.map((item) => item.r)),
          maxRow: Math.max(...movedCells.map((item) => item.r)),
          minCol: Math.min(...movedCells.map((item) => item.c)),
          maxCol: Math.max(...movedCells.map((item) => item.c)),
        }
      : null;

    const nextHoverCell = {
      weekIdx: cell.w,
      dayIdx: cell.d,
      rowIdx: cell.r,
      colIdx: cell.c,
      staffBlockRule,
      slotInfo,
      selectionInfo: selectionHoverInfo,
      isKeyboardMove: true,
    };
    setHoverCell(nextHoverCell);

    window.requestAnimationFrame(() => {
      const targetEl = document.getElementById(`cell-${cellKey(cell.w, cell.d, cell.r, cell.c)}`);
      if (!targetEl) {
        positionTooltip(tooltipMousePosRef.current.x, tooltipMousePosRef.current.y);
        return;
      }
      const rect = targetEl.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      tooltipMousePosRef.current = { x, y };
      positionTooltip(x, y);
    });
  }, [cellKey, getStaffScheduleBlockForCell, getTherapistNameForDate, getTimeSlotsForDay, positionTooltip, weeks]);

  const handleKeyDown = useScheduleKeyboardActions({
    confirmScheduleReservationWarnings,
    disabled: patientHistoryModalOpen,
    contextMenu,
    clipboardSource,
    setClipboardSource,
    selectedCell,
    selectedCellRef,
    editingCell,
    selectedKeys,
    pendingDisplayValues,
    pendingMemoOverrides,
    pendingMergeSpans,
    pendingDisplayValuesRef,
    pendingMemoOverridesRef,
    pendingCellBgColors,
    applyImmediateCellBg,
    applyImmediateCellDisplay,
    applyImmediateMergeSpan,
    clearImmediateCellDisplay,
    currentYear,
    currentMonth,
    memos: effectiveMemos,
    shockwaveSettings: settings,
    editInputRef,
    imeOpenRef,
    cellKey,
    colCount,
    rowCount: baseTimeSlots.length,
    deleteCells,
    buildRangeKeys,
    selectSingleCell,
    getAdjacentCell,
    beginEditingCell,
    handleCopySelection,
    handleCutSelection,
    handleToggleTreatmentComplete,
    handleToggleTreatmentCancel,
    handleToggleHolidayBackground,
    tryMergeSelection,
    doUndo,
    isEditableTarget,
    isContextMenuTarget,
    handleOpenPatientHistoryModal: handleOpenPatientHistoryFromShortcut,
    buildMemoSnapshotForKeys,
    onSaveMemo: queuedOnSaveMemo,
    saveShockwaveMemosBulk: queuedSaveShockwaveMemosBulk,
    recordUndo,
    addToast,
    setEditingCell,
    setRangeEnd,
    setSelectedKeys,
    setContextMenu,
    getDefaultReservationTime,
    handleOpenBodyPartMenu,
    handleOpenMemoMenu,
    invalidateCellSavesForPayload,
    onSelectionMoved: handleKeyboardSelectionMoved,
  });

  useScheduleGlobalEvents({
    keyboardDisabled: patientHistoryModalOpen,
    viewRef,
    contextMenuRef,
    contextMenu,
    dragSelectionRef,
    selectedCell,
    selectedCellRef,
    selectedKeys,
    editingCell,
    handleKeyDown,
    handlePasteSelection,
    handleOpenPatientHistoryModal: handleOpenPatientHistoryFromShortcut,
    isEditableTarget,
    isContextMenuTarget,
    setActiveContextSubmenu,
    setContextMenu,
  });

  useEffect(() => {
    if (!editingCell) return;
    // Double rAF ensures the input DOM node exists after React re-renders the cell
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (editInputRef.current && document.activeElement !== editInputRef.current) {
          editInputRef.current.focus();
        }
      });
    });
  }, [editingCell]);

  useLayoutEffect(() => {
    if (!selectedCell || editingCell || contextMenu || patientHistoryModalOpen) return;
    if (isEditableTarget(document.activeElement)) return;
    const key = cellKey(selectedCell.w, selectedCell.d, selectedCell.r, selectedCell.c);
    focusSelectedCellInput(key);
  }, [selectedCell, editingCell, contextMenu, patientHistoryModalOpen, cellKey, isEditableTarget, focusSelectedCellInput]);

  useEffect(() => {
    const handleWindowFocus = () => {
      const activeCell = selectedCellRef.current;
      if (!activeCell || editingCell || contextMenu || patientHistoryModalOpen) return;
      if (isEditableTarget(document.activeElement)) return;
      const key = cellKey(activeCell.w, activeCell.d, activeCell.r, activeCell.c);
      focusSelectedCellInput(key);
    };

    window.addEventListener('focus', handleWindowFocus);
    return () => window.removeEventListener('focus', handleWindowFocus);
  }, [cellKey, contextMenu, editingCell, focusSelectedCellInput, isEditableTarget, patientHistoryModalOpen]);

  const moveEditInputCaret = useCallback((input, key, extendSelection = false) => {
    if (!input || typeof input.selectionStart !== 'number') return;

    const length = input.value.length;
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? start;

    if (!extendSelection) {
      const position = start !== end
        ? (key === 'ArrowLeft' ? Math.min(start, end) : Math.max(start, end))
        : Math.max(0, Math.min(length, start + (key === 'ArrowLeft' ? -1 : 1)));
      input.setSelectionRange(position, position);
      return;
    }

    const direction = input.selectionDirection || 'none';
    const anchor = direction === 'backward' ? end : start;
    const focus = direction === 'backward' ? start : end;
    const nextFocus = Math.max(0, Math.min(length, focus + (key === 'ArrowLeft' ? -1 : 1)));

    if (nextFocus < anchor) {
      input.setSelectionRange(nextFocus, anchor, 'backward');
    } else {
      input.setSelectionRange(anchor, nextFocus, 'forward');
    }
  }, []);

  // 편집 완료 후 아래로 이동
  const handleEditKeyDown = useCallback((e, w, d, r, c) => {
    const isMeta = e.metaKey || e.ctrlKey;
    const hasValue = Boolean(e.target.value?.trim());
    const shortcutKey = getScheduleShortcutKey(e);

    const effectiveManualSettings = getEffectiveSettlementSettings(settings, currentYear, currentMonth, 'manual_therapy');
    const effectiveShockwaveSettings = getEffectiveSettlementSettings(settings, currentYear, currentMonth, 'shockwave');
    const effectiveShinjangSettings = getEffectiveShinjangSpraySettings(settings, currentYear, currentMonth);
    // Explicit prescription bindings take precedence, matching selected-cell behavior.
    // Unassigned keys continue to use their normal editing commands.
    const shortcutMatch = resolveSchedulePrescriptionShortcut(e, {
      manualShortcuts: effectiveManualSettings?.shortcuts,
      shockwaveShortcuts: effectiveShockwaveSettings?.shortcuts,
      shinjangShortcuts: effectiveShinjangSettings?.shortcuts,
      hiddenPrescriptions: prescriptionScheduleSettings.hiddenPrescriptions,
    });

    if (shortcutMatch) {
      e.preventDefault();
      e.stopPropagation();
      if (hasValue) {
        const targetPrescription = shortcutMatch.prescription;

        const currentVal = e.target.value;
        const currentPrescription = memos[cellKey(w, d, r, c)]?.prescription || '';
        const previousDoseTag = prescriptionScheduleSettings.doseTags?.[currentPrescription]
          || currentPrescription.match(/(\d{2,3})/)?.[1]
          || get4060PrescriptionFromContent(currentVal)?.match(/(\d{2,3})/)?.[1]
          || '';
        const doseTag = getActionDoseTagFromPrescription(targetPrescription, prescriptionScheduleSettings.doseTags);
        const updatedContent = updateDoseTagForPrescriptionContent(
          currentVal,
          doseTag,
          previousDoseTag,
          prescriptionScheduleSettings.doseTags
        );
        skipNextEditBlurSaveRef.current = true;
        editDraftRef.current = null;
        e.target.blur?.();
        window.setTimeout(() => {
          skipNextEditBlurSaveRef.current = false;
        }, 0);
        handleCellSave(w, d, r, c, updatedContent, targetPrescription);
      }
      return;
    }

    // 2. Ctrl/Cmd + Enter (부위 입력 메뉴 열기)
    if (e.key === 'Enter' && isMeta) {
      e.preventDefault();
      e.stopPropagation();
      if (hasValue) {
        const currentVal = e.target.value;
        skipNextEditBlurSaveRef.current = true;
        editDraftRef.current = null;
        e.target.blur?.();
        window.setTimeout(() => {
          skipNextEditBlurSaveRef.current = false;
        }, 0);
        handleCellSave(w, d, r, c, currentVal).then(() => {
          handleOpenBodyPartMenu();
        });
      }
      return;
    }

    // 3. Ctrl/Cmd + + (메모 입력 메뉴 열기)
    if (isMemoMenuShortcut(e)) {
      e.preventDefault();
      e.stopPropagation();
      const openMemoMenu = () => handleOpenMemoMenu();
      if (hasValue) {
        const currentVal = e.target.value;
        skipNextEditBlurSaveRef.current = true;
        editDraftRef.current = null;
        e.target.blur?.();
        window.setTimeout(() => {
          skipNextEditBlurSaveRef.current = false;
        }, 0);
        handleCellSave(w, d, r, c, currentVal).then(openMemoMenu);
      } else {
        openMemoMenu();
      }
      return;
    }

    // 4. Ctrl/Cmd + S (치료 완료 토글)
    if (shortcutKey === 'S' && isMeta) {
      e.preventDefault();
      e.stopPropagation();
      if (hasValue) {
        const currentVal = e.target.value;
        const key = cellKey(w, d, r, c);
        const currentBg = Object.prototype.hasOwnProperty.call(pendingCellBgColors || {}, key)
          ? pendingCellBgColors[key]
          : memos[key]?.bg_color;
        const nextBgColor = isTreatmentCompleteBg(currentBg) ? null : TREATMENT_COMPLETE_BG;
        skipNextEditBlurSaveRef.current = true;
        editDraftRef.current = null;
        e.target.blur?.();
        window.setTimeout(() => {
          skipNextEditBlurSaveRef.current = false;
        }, 0);
        handleCellSave(w, d, r, c, currentVal, undefined, nextBgColor);
      }
      return;
    }

    // 5. Ctrl/Cmd + D (예약 취소 토글)
    if (shortcutKey === 'D' && isMeta) {
      e.preventDefault();
      e.stopPropagation();
      if (hasValue) {
        const currentVal = e.target.value;
        const key = cellKey(w, d, r, c);
        const currentBg = Object.prototype.hasOwnProperty.call(pendingCellBgColors || {}, key)
          ? pendingCellBgColors[key]
          : memos[key]?.bg_color;
        const nextBgColor = isTreatmentCancelBg(currentBg) ? null : TREATMENT_CANCEL_BG;
        skipNextEditBlurSaveRef.current = true;
        editDraftRef.current = null;
        e.target.blur?.();
        window.setTimeout(() => {
          skipNextEditBlurSaveRef.current = false;
        }, 0);
        handleCellSave(w, d, r, c, currentVal, undefined, nextBgColor);
      }
      return;
    }

    // 6. Ctrl/Cmd + B (공휴일/녹색 배경 토글)
    if (shortcutKey === 'B' && isMeta) {
      e.preventDefault();
      e.stopPropagation();
      if (hasValue) {
        const currentVal = e.target.value;
        const key = cellKey(w, d, r, c);
        const currentBg = memos[key]?.bg_color;
        const nextBgColor = currentBg === SCHEDULER_HOLIDAY_BG ? null : SCHEDULER_HOLIDAY_BG;
        skipNextEditBlurSaveRef.current = true;
        editDraftRef.current = null;
        e.target.blur?.();
        window.setTimeout(() => {
          skipNextEditBlurSaveRef.current = false;
        }, 0);
        handleCellSave(w, d, r, c, currentVal, undefined, nextBgColor);
      }
      return;
    }

    // 7. Ctrl/Cmd + ↑/↓ (편집 중 회차 증감)
    if (isMeta && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent?.stopImmediatePropagation?.();
      if (hasValue) {
        const currentVal = e.target.value;
        const currentVisit = getSchedulerVisitInputValue(currentVal);
        const nextVisit = stepVisitShortcutInputValue(currentVisit, e.key === 'ArrowUp' ? 1 : -1);
        const nextValue = applyVisitCountToSchedulerContent(currentVal, nextVisit);
        e.target.value = nextValue;
        setEditValue(nextValue);
        handleCellSave(w, d, r, c, nextValue);
      }
      return;
    }

    if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent?.stopImmediatePropagation?.();
      moveEditInputCaret(e.currentTarget, e.key, e.shiftKey);
      return; // 편집 중에는 좌우 방향키로 다른 셀 이동 방지 (텍스트 커서 이동만 허용)
    }
    
    if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      e.target.blur();
      const nextCell = getAdjacentCell({ w, d, r, c }, e.key);
      selectSingleCell(nextCell);
      return;
    }

    if (e.key === 'Enter') {
      if (e.nativeEvent?.isComposing) return;
      e.target.blur();
      // Enter 후 아래 셀로 이동
      const nr = Math.min(baseTimeSlots.length - 1, r + 1);
      selectSingleCell({ w, d, r: nr, c });
    }
    if (e.key === 'Escape') {
      setEditingCell(null);
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      e.target.blur();
      const nc = e.shiftKey ? Math.max(0, c - 1) : Math.min(colCount - 1, c + 1);
      selectSingleCell({ w, d, r, c: nc });
    }
  }, [baseTimeSlots.length, colCount, selectSingleCell, getAdjacentCell, moveEditInputCaret, settings, currentYear, currentMonth, handleCellSave, memos, pendingCellBgColors, cellKey, handleOpenBodyPartMenu, handleOpenMemoMenu, setEditingCell, prescriptionScheduleSettings.doseTags, prescriptionScheduleSettings.hiddenPrescriptions]);

  const isMonthTransitioning = Boolean(pendingNavigationLabel);
  const isMonthTransitioningRef = useRef(isMonthTransitioning);
  isMonthTransitioningRef.current = isMonthTransitioning;

  const handleKeyDownRef = useRef(handleKeyDown);
  handleKeyDownRef.current = handleKeyDown;
  const cellHandleKeyDown = useCallback((event) => {
    if (isMonthTransitioningRef.current) return;
    handleKeyDownRef.current?.(event);
  }, []);

  const handleEditKeyDownRef = useRef(handleEditKeyDown);
  handleEditKeyDownRef.current = handleEditKeyDown;
  const cellHandleEditKeyDown = useCallback((event, w, d, r, c) => {
    if (isMonthTransitioningRef.current) return;
    handleEditKeyDownRef.current?.(event, w, d, r, c);
  }, []);

  const handleChartSelectorClose = useCallback((selected) => {
    if (!chartSelector) return;
    chartSelector.resolve(selected || null);
    setChartSelector(null);
  }, [chartSelector]);

  useEffect(() => {
    if (!hoverCell || !tooltipRef.current) return undefined;
    const { x, y } = tooltipMousePosRef.current;
    const rafId = window.requestAnimationFrame(() => {
      positionTooltip(x, y);
    });
    const timer = setTimeout(() => {
      positionTooltip(x, y);
    }, 40);
    return () => {
      window.cancelAnimationFrame(rafId);
      clearTimeout(timer);
    };
  }, [hoverCell, contextMenu, activeContextSubmenu, hoverOutsideInsuranceSummary, positionTooltip]);

  const isScheduleMonthLoading = loadedMemosKey !== scheduleScrollKey;
  const handleNavigateToTodayMonth = useCallback((targetToday) => {
    if (!(targetToday instanceof Date) || Number.isNaN(targetToday.getTime())) return;
    setPendingPatientHistoryNavigation({
      date: new Date(targetToday.getTime()),
      cell: null,
      source: 'today-shortcut',
    });
    goToMonth(targetToday.getFullYear(), targetToday.getMonth() + 1);
  }, [goToMonth]);
  const shouldDeferNavigationShortcut = useCallback((event) => Boolean(
    (selectedCellRef.current || selectedCell || editingCell) && resolveSchedulePrescriptionShortcut(event, {
      manualShortcuts: getEffectiveSettlementSettings(settings, currentYear, currentMonth, 'manual_therapy').shortcuts,
      shockwaveShortcuts: getEffectiveSettlementSettings(settings, currentYear, currentMonth, 'shockwave').shortcuts,
      shinjangShortcuts: getEffectiveShinjangSpraySettings(settings, currentYear, currentMonth).shortcuts,
      hiddenPrescriptions: prescriptionScheduleSettings.hiddenPrescriptions,
    })
  ), [selectedCellRef, selectedCell, editingCell, settings, currentYear, currentMonth, prescriptionScheduleSettings.hiddenPrescriptions]);
  const { todayWeekIdx } = useScheduleTodayNavigation({
    shouldDeferShortcut: shouldDeferNavigationShortcut,
    weeks,
    today,
    weekRefs,
    scheduleScrollKey,
    currentYear,
    currentMonth,
    isInitialScrollReady: !isScheduleMonthLoading && !isDeviceSettingsLoading && !isTextSettingsLoading,
    targetDate: pendingPatientHistoryNavigation?.date || null,
    onTargetDateScrolled: handlePatientHistoryDateScrollComplete,
    onNavigateToTodayMonth: handleNavigateToTodayMonth,
    shortcutLabel: shortcutLabels.today,
    setTodayShortcutTooltip,
  });

  const renderMemos = useMemo(
    () => {
      if (isScheduleMonthLoading) return {};
      return effectiveMemos;
    },
    [effectiveMemos, isScheduleMonthLoading]
  );
  const renderPendingDisplayValues = useMemo(
    () => (isScheduleMonthLoading ? {} : pendingDisplayValues),
    [isScheduleMonthLoading, pendingDisplayValues]
  );
  const renderPendingMergeSpans = useMemo(
    () => (isScheduleMonthLoading ? {} : pendingMergeSpans),
    [isScheduleMonthLoading, pendingMergeSpans]
  );
  const renderPendingCellBgColors = useMemo(
    () => (isScheduleMonthLoading ? {} : pendingCellBgColors),
    [isScheduleMonthLoading, pendingCellBgColors]
  );
  const renderMergeSpans = useMemo(
    () => buildScheduleRenderMergeSpans({
      memos: renderMemos,
      pendingMergeSpans: renderPendingMergeSpans,
    }),
    [renderMemos, renderPendingMergeSpans]
  );
  const renderSelectedKeys = useMemo(
    () => normalizeScheduleKeysToMergeMasters({
      keys: selectedKeys,
      memos: renderMemos,
      pendingMergeSpans: renderMergeSpans,
    }),
    [renderMergeSpans, renderMemos, selectedKeys]
  );
  const renderSelectedCell = useMemo(
    () => normalizeScheduleCellToMergeMaster({
      cell: selectedCell,
      memos: renderMemos,
      pendingMergeSpans: renderMergeSpans,
    }),
    [renderMergeSpans, renderMemos, selectedCell]
  );
  const renderClipboardSource = useMemo(() => {
    if (!clipboardSource) return null;
    return {
      ...clipboardSource,
      keys: normalizeScheduleKeysToMergeMasters({
        keys: clipboardSource.keys,
        memos: renderMemos,
        pendingMergeSpans: renderMergeSpans,
      }),
    };
  }, [clipboardSource, renderMergeSpans, renderMemos]);
  const reservationGroupEdgeMap = useMemo(() => {
    if (isScheduleMonthLoading) return {};
    const groups = new Map();
    Object.entries(renderMemos || {}).forEach(([key, memo]) => {
      const mergeSpan = renderPendingMergeSpans[key] || memo?.merge_span;
      const group = getReservationGroupFromMergeSpan(mergeSpan);
      if (!group?.id) return;
      const [w, d, r, c] = key.split('-').map(Number);
      if (![w, d, r, c].every(Number.isFinite)) return;
      if (!groups.has(group.id)) groups.set(group.id, []);
      groups.get(group.id).push({ key, w, d, r, c });
    });
    Object.entries(renderPendingMergeSpans || {}).forEach(([key, mergeSpan]) => {
      if (renderMemos[key]) return;
      const group = getReservationGroupFromMergeSpan(mergeSpan);
      if (!group?.id) return;
      const [w, d, r, c] = key.split('-').map(Number);
      if (![w, d, r, c].every(Number.isFinite)) return;
      if (!groups.has(group.id)) groups.set(group.id, []);
      groups.get(group.id).push({ key, w, d, r, c });
    });

    const edgeMap = {};
    groups.forEach((items) => {
      if (!items.length) return;
      const minRow = Math.min(...items.map((item) => item.r));
      const maxRow = Math.max(...items.map((item) => item.r));
      const minCol = Math.min(...items.map((item) => item.c));
      const maxCol = Math.max(...items.map((item) => item.c));
      items.forEach((item) => {
        edgeMap[item.key] = {
          top: item.r === minRow,
          bottom: item.r === maxRow,
          left: item.c === minCol,
          right: item.c === maxCol,
        };
      });
    });
    return edgeMap;
  }, [isScheduleMonthLoading, renderMemos, renderPendingMergeSpans]);

  // selectedCell 변경 시 이전 셀 드래프트 자동 flush
  const prevSelectedRef = useRef(null);
  useEffect(() => {
    const prev = prevSelectedRef.current;
    const curr = selectedCell;
    if (prev && curr && (prev.w !== curr.w || prev.d !== curr.d || prev.r !== curr.r || prev.c !== curr.c)) {
      const draft = editDraftRef.current;
      if (draft?.dirty && draft?.value?.trim()) {
        const [w, d, r, c] = draft.key.split('-').map(Number);
        if ([w, d, r, c].every(Number.isFinite)) {
          editDraftRef.current = null;
          handleCellSaveRef.current?.(w, d, r, c, draft.value);
        }
      }
    }
    prevSelectedRef.current = curr ? { ...curr } : null;
  }, [selectedCell]);

  return (
    <>
      <div 
        className={`shockwave-view animate-fade-in${(isScheduleMonthLoading || isDeviceSettingsLoading || isTextSettingsLoading) ? ' is-month-loading' : ''}${isMonthTransitioning ? ' is-month-transitioning' : ''}`}
        ref={viewRef} 
        tabIndex={0} 
        aria-busy={isScheduleMonthLoading || isDeviceSettingsLoading || isMonthTransitioning}
        style={{
          outline: 'none',
          '--sw-row-height': `${rowHeight}px`,
          '--sw-cell-font-size': `${effectiveSchedulerTextSettings.font_size}px`,
          '--sw-cell-font-weight': effectiveSchedulerTextSettings.font_weight,
          '--sw-time-font-size': `${effectiveSchedulerTextSettings.time_font_size}px`,
          '--sw-time-font-weight': effectiveSchedulerTextSettings.time_font_weight,
          '--sw-header-font-size': `${effectiveSchedulerTextSettings.header_font_size}px`,
          '--sw-header-font-weight': effectiveSchedulerTextSettings.header_font_weight,
          '--sw-header-row-height': `${effectiveSchedulerTextSettings.header_height}px`,
          '--sw-therapist-font-size': `${effectiveSchedulerTextSettings.therapist_font_size}px`,
          '--sw-therapist-font-weight': effectiveSchedulerTextSettings.therapist_font_weight,
          '--sw-therapist-row-height': `${effectiveSchedulerTextSettings.therapist_height}px`,
          '--sw-therapist-cols': therapistColsCSS,
          '--sw-time-col-width': `${timeColWidth}px`,
        }}
        onMouseLeave={() => setHoverCell(null)}
        onMouseMove={(e) => {
          tooltipMousePosRef.current = { x: e.clientX, y: e.clientY };
          if (tooltipRef.current) positionTooltip(e.clientX, e.clientY);
        }}
      >
      {(isScheduleMonthLoading || isDeviceSettingsLoading || isTextSettingsLoading || isMonthTransitioning) && (
        <div className="shockwave-month-loading" role="status" aria-live="polite">
          <div className="shockwave-month-loading-card">
            <span className="shockwave-month-loading-spinner" />
            <span>{pendingNavigationLabel || `${currentYear}년 ${String(currentMonth).padStart(2, '0')}월`} 스케줄 불러오는 중</span>
          </div>
        </div>
      )}
      {useMemo(() => {
        if (isScheduleMonthLoading || isDeviceSettingsLoading || isTextSettingsLoading) return null;
        return weeks.map((weekDays, weekIdx) => {
          const daysContainerWidth = dayColWidth
            ? dayColWidth * weekDays.length + timeColWidth + 4
            : null;
        return (
        <div
          key={`${currentYear}-${currentMonth}-${weekIdx}`}
          className={`shockwave-week${weekIdx === todayWeekIdx ? ' is-today-week' : ''}`}
          style={daysContainerWidth
            ? { width: `${daysContainerWidth}px`, minWidth: 0 }
            : { width: '100%', minWidth: '1000px' }
          }
          ref={(el) => {
            if (el) {
              weekRefs.current[weekIdx] = el;
            } else if (weekRefs.current[weekIdx] && !weekRefs.current[weekIdx].isConnected) {
              weekRefs.current[weekIdx] = null;
            }
          }}
        >
          {weekIdx === 0 && (
            <>
              {canManageSchedulerSettings && (
                <div className="shockwave-week-floating-actions shockwave-week-floating-actions--right" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    type="button"
                    className="shockwave-week-today-btn"
                    onClick={() => setShowTherapistConfig(true)}
                    title="설정"
                    aria-label="설정"
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      viewBox="0 0 24 24"
                      strokeWidth={2}
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.43l-1.003.828c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.954.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.43l1.004-.827c.292-.24.437-.613.43-.991a6.936 6.936 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.645-.869L9.594 3.94Z"
                      />
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
                      />
                    </svg>
                  </button>
                </div>
              )}
            </>
          )}
          <div className="shockwave-days" style={{ position: 'relative', width: '100%' }}>
            {weekDays.map((dayInfo, dayIdx) => {
              const isToday = isSameDate(dayInfo.date, today);
              const isEditingDay = editingCell?.startsWith(`${weekIdx}-${dayIdx}-`);
              const daySlots = getTimeSlotsForDay(dayInfo);
              // 첫 번째 요일에만 시간 열 표사
              const showTimeCol = dayIdx === 0;
              const gridCols = showTimeCol
                ? `${timeColWidth}px ${therapistColsCSS}`
                : therapistColsCSS;
              const interval = Math.max(1, Number(settings?.interval_minutes) || 10);
              const labelInterval = Math.max(interval, Number(settings?.time_label_interval_minutes) || interval);
              const labelSpan = Math.max(1, Math.round(labelInterval / interval));
              const getScheduleCellBorderColor = (startSlotRenderIndex, visualRowSpan = 1) => {
                const endSlotRenderIndex = startSlotRenderIndex + Math.max(1, visualRowSpan) - 1;
                return (endSlotRenderIndex + 1) % labelSpan === 0
                  ? HORIZONTAL_BORDER_COLOR
                  : SCHEDULE_INTERNAL_BORDER_COLOR;
              };

              let headerClass = 'sw-day-header-cell';
              if (dayInfo.isHoliday) headerClass += ' holiday';
              else if (!dayInfo.isCurrentMonth) headerClass += ' other-month';
              else if (isToday) headerClass += ' today';
              else if (dayInfo.dow === 6) headerClass += ' saturday';

              const targetColWidth = showTimeCol && dayColWidth ? dayColWidth + timeColWidth : dayColWidth;
              const flexBasis = showTimeCol ? timeColWidth : 0;
              const mobileDayWidth = targetColWidth
                ? `${targetColWidth}px`
                : 'min(84vw, 360px)';
              const dayFlexStyle = targetColWidth
                ? {
                    flex: `0 0 ${targetColWidth}px`,
                    width: `${targetColWidth}px`,
                    minWidth: 0,
                    '--sw-mobile-day-width': mobileDayWidth,
                  }
                : {
                    flex: `1 1 ${flexBasis}px`,
                    minWidth: 0,
                    '--sw-mobile-day-width': mobileDayWidth,
                  };

              return (
                <div key={dayIdx} className={`shockwave-day${isToday ? ' is-today' : ''}${showTimeCol ? ' has-time-col' : ''}`} style={dayFlexStyle}>
                  {/* 날짜 헤더 */}
                  <div className="sw-day-header-row" style={{ gridTemplateColumns: gridCols }}>
                    {showTimeCol && (
                      <div className="sw-week-header-cell">{weekIdx + 1}주차</div>
                    )}
                    <div className={`${headerClass}${showTimeCol ? ' with-week-col' : ''}`}>
                      {dayInfo.month}월 {dayInfo.day}일 {DAY_NAMES[dayInfo.dow]}요일
                    </div>
                  </div>

                  {/* 치료사 이름 헤더 + 열 리사이즈 */}
                  <div className="sw-therapist-header-wrapper" style={{ position: 'relative' }}>
                    <div className="sw-therapist-header" style={{ gridTemplateColumns: gridCols }}>
                      {showTimeCol && (
                        <div className="sw-time-label" style={{ borderBottom: 'none' }}>
                          <span className="sw-time-label-text">시간</span>
                        </div>
                      )}
                      {Array.from({ length: colCount }, (_, ci) => {
                        let nameClass = 'sw-therapist-name';
                        if (dayInfo.isHoliday) nameClass += ' holiday';
                        else if (!dayInfo.isCurrentMonth) nameClass += ' other-month';
                        else if (isToday) nameClass += ' today';
                        return (
                          <div key={ci} className={nameClass} style={ci === colCount - 1 ? { borderRight: 'none' } : undefined}>
                            {getTherapistNameForDate(ci, dayInfo.day, dayInfo.year, dayInfo.month) || `치료사${ci + 1}`}
                          </div>
                        );
                      })}
                    </div>
                    {/* 열 리사이즈 핸들 오버레이 */}
                    {colCount > 1 && Array.from({ length: colCount - 1 }, (_, ci) => {
                      const ratios = activeColRatios || Array(colCount).fill(1);
                      const totalR = ratios.reduce((a, b) => a + b, 0);
                      const leftPct = ratios.slice(0, ci + 1).reduce((a, b) => a + b, 0) / totalR * 100;
                      const timeColPx = showTimeCol ? timeColWidth : 0;
                      return (
                        <div
                          key={`col-resize-${ci}`}
                          className="sw-col-resize-handle"
                          title="더블클릭: 치료사 열 같은 너비로 초기화"
                          aria-label="치료사 열 너비 같은 비율로 초기화"
                          style={{
                            position: 'absolute', top: 0, height: '100%',
                            left: `calc(${timeColPx}px + (100% - ${timeColPx}px) * ${leftPct / 100})`,
                            transform: 'translateX(-4px)',
                          }}
                          onMouseDown={(e) => {
                            if (e.detail > 1) {
                              resetColRatios(e);
                              return;
                            }
                            startColResize(e, ci, timeColPx, activeColRatios);
                          }}
                          onTouchStart={(e) => {
                            startColResize(e, ci, timeColPx, activeColRatios);
                          }}
                          onDoubleClick={resetColRatios}
                        />
                      );
                    })}
                  </div>

                  {/* 스케줄 바디 */}
                  <div className={`sw-schedule-body${isEditingDay ? ' has-editing-cell' : ''}`} style={{ display: 'grid', gridTemplateColumns: gridCols, gridAutoRows: 'var(--sw-row-height)' }}>
                    {daySlots.flatMap((slotInfo, slotRenderIndex) => {
                      const rowIdx = slotInfo.idx;
                      const gridRowStart = slotRenderIndex + 1;
                      const isLastRenderedRow = slotRenderIndex === daySlots.length - 1;
                      const elements = [];
                      
                      // 1. Time Label
                      if (showTimeCol) {
                        if (slotInfo.showLabel) {
                          const subSlotLabelsAttr = labelSpan > 1
                            ? daySlots
                                .slice(slotRenderIndex, slotRenderIndex + labelSpan)
                                .map((slot) => `${slot.idx}:${slot.time || slot.fullLabel || slotInfo.label}`)
                                .join('|')
                            : undefined;
                          elements.push(
                            <div
                              key={`time-${rowIdx}`}
                              className={`sw-time-label${slotInfo.isLunch ? ' lunch' : ''}${slotInfo.disabled ? ' disabled' : ''}`}
                              data-time-row={`${weekIdx}-${rowIdx}`}
                              data-time-week={weekIdx}
                              data-time-row-start={rowIdx}
                              data-time-row-end={rowIdx + labelSpan - 1}
                              data-default-label={slotInfo.label}
                              data-subslot-labels={subSlotLabelsAttr}
                              style={{
                                gridColumn: '1',
                                gridRow: `${gridRowStart} / span ${labelSpan}`,
                                borderBottom: (isLastRenderedRow || (slotRenderIndex + labelSpan >= daySlots.length)) ? 'none' : `1px solid ${HORIZONTAL_BORDER_COLOR}`,
                              }}
                              onMouseEnter={(e) => handleTimeLabelMouseMove(e, weekIdx, dayIdx, slotRenderIndex, labelSpan, daySlots)}
                              onMouseMove={(e) => handleTimeLabelMouseMove(e, weekIdx, dayIdx, slotRenderIndex, labelSpan, daySlots)}
                              onMouseLeave={handleTimeLabelMouseLeave}
                            >
                              <span className="sw-time-label-text">{slotInfo.label}</span>
                            </div>
                          );
                        }
                      }

                      // 2. Cells
                      for (let colIdx = 0; colIdx < colCount; colIdx++) {
                        const key = cellKey(weekIdx, dayIdx, rowIdx, colIdx);
                        const rawCellData = renderMemos[key] || null;
                        const hasPendingBg = Object.prototype.hasOwnProperty.call(renderPendingCellBgColors, key);
                        const pendingAdjustedCellData = hasPendingBg
                          ? {
                              ...(rawCellData || {}),
                              bg_color: renderPendingCellBgColors[key],
                            }
                          : rawCellData;
                        const rawContent = normalizeSchedulerVisitSuffix(renderPendingDisplayValues[key] ?? rawCellData?.content ?? '');
                        const defaultEditingMergeSpan = getDefaultEditingMergeSpanForKey(key);
                        const rawMergeSpan = defaultEditingMergeSpan || renderMergeSpans[key] || EMPTY_SCHEDULE_MERGE_SPAN;
                        const sanitizedBlankCell = sanitizeBlankScheduleCellData({
                          key,
                          memos: renderMemos,
                          cellData: pendingAdjustedCellData,
                          pendingDisplayValues: renderPendingDisplayValues,
                          pendingMergeSpans: renderPendingMergeSpans,
                        });
                        const displayCellData = sanitizedBlankCell.cellData;
                        const content = sanitizedBlankCell.wasSanitized ? '' : rawContent;
                        let mergeSpan = rawMergeSpan;
                        if (sanitizedBlankCell.mergeSpan && !rawMergeSpan.mergedInto) {
                          mergeSpan = sanitizedBlankCell.mergeSpan;
                        }

                          if (mergeSpan.mergedInto) {
                            continue; // 병합된 하위 셀은 묶어서 렌더링 생략
                          }

                          // View Span Calculation
                          let visualRowSpan = 1;
                          if (mergeSpan.rowSpan > 1) {
                            const endRowIdx = rowIdx + mergeSpan.rowSpan - 1;
                            visualRowSpan = daySlots.filter(s => s.idx >= rowIdx && s.idx <= endRowIdx).length;
                          }
                          const finalMergeSpan = { ...mergeSpan, rowSpan: visualRowSpan };
                          const isCellLastRenderedRow = slotRenderIndex + visualRowSpan >= daySlots.length;
                          const cellBorderBottomColor = getScheduleCellBorderColor(slotRenderIndex, visualRowSpan);

                          const dateKey = `${dayInfo.year}-${dayInfo.month}-${dayInfo.day}`;
                          const therapistName = getTherapistNameForDate(colIdx, dayInfo.day, dayInfo.year, dayInfo.month) || '';
                          let workState = getTherapistWorkState(dateKey, therapistName);
                          if (workState === 'early-leave' && isLastHourSlot(dayInfo, slotInfo.time)) {
                            workState = 'off';
                          }
                          const staffBlockRule = getStaffScheduleBlockForCell(dateKey, therapistName, slotInfo.time);

                          elements.push(
                            <MemoizedCell
                              key={key}
                              cellKey={key}
                              weekIdx={weekIdx} dayIdx={dayIdx} rowIdx={rowIdx} colIdx={colIdx}
                              dayInfo={dayInfo} slotInfo={slotInfo} showTimeCol={showTimeCol}
                              gridRowStart={gridRowStart} isLastRenderedRow={isCellLastRenderedRow} colCount={colCount}
                              cellData={displayCellData} pendingContent={content} pendingMergeSpan={renderPendingMergeSpans[key]} mergeSpan={finalMergeSpan}
                              editingCell={editingCell} imePreviewCell={imePreviewCell}
                              selectedKeys={renderSelectedKeys} selectedCell={renderSelectedCell} clipboardSource={renderClipboardSource}
                              workState={workState} staffBlockRule={staffBlockRule}
                              effectivePrescriptionColors={effectivePrescriptionColors}
                              effectiveShinjangPatientDelimiterStyles={effectiveShinjangPatientDelimiterStyles}
                              reservationGroupEdge={reservationGroupEdgeMap[key]}
                              cellBorderBottomColor={cellBorderBottomColor}
                              visitLineBreakPrescriptions={prescriptionScheduleSettings.visitLineBreakPrescriptions}
                              editValue={editValue} setEditValue={setEditValue}
                              handleCellMouseDown={handleCellMouseDown} handleCellMouseEnter={handleCellMouseEnter}
                              setHoverCell={setHoverCell} handleCellDoubleClick={handleCellDoubleClick}
                              handleCellContextMenu={handleCellContextMenu} editInputRef={editInputRef}
                              handleCellSave={handleCellSave} handleEditKeyDown={cellHandleEditKeyDown}
                              handleKeyDown={cellHandleKeyDown}
                              imeOpenRef={imeOpenRef} setImePreviewCell={setImePreviewCell}
                              editDraftRef={editDraftRef} scheduleEditDraftAutosave={scheduleEditDraftAutosave}
                              promoteFocusedInputToEditor={promoteFocusedInputToEditor}
                              skipNextEditBlurSaveRef={skipNextEditBlurSaveRef}
                            />
                          );
                        }
                      return elements;
                    })}
                  </div>

                  {showTimeCol && (
                    <div
                      className="sw-time-col-resize-handle"
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`시간 열 너비 조절, 현재 ${timeColWidth}px`}
                      aria-valuemin={MIN_SCHEDULE_TIME_COL_WIDTH}
                      aria-valuemax={MAX_SCHEDULE_TIME_COL_WIDTH}
                      aria-valuenow={timeColWidth}
                      title={`시간 열 너비 조절 (${timeColWidth}px) · 더블클릭: 기본 너비`}
                      tabIndex={0}
                      style={{ left: `${timeColWidth}px` }}
                      onMouseDown={startTimeColResize}
                      onTouchStart={startTimeColResize}
                      onDoubleClick={resetTimeColWidth}
                      onKeyDown={(event) => {
                        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                        event.preventDefault();
                        event.stopPropagation();
                        const direction = event.key === 'ArrowLeft' ? -1 : 1;
                        resizeTimeColWidthBy(direction * (event.shiftKey ? 5 : 1));
                      }}
                    />
                  )}

                  {(
                    <div
                      className="sw-day-resize-handle"
                      onMouseDown={(e) => {
                        startDayResize(e, showTimeCol);
                      }}
                      onTouchStart={(e) => {
                        startDayResize(e, showTimeCol);
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
          <div
            className="shockwave-week-row-resize-handle"
            title={`행 높이 조절 (${rowHeight}px)`}
            aria-label={`${weekIdx + 1}주차 시간 행 높이 조절`}
            onMouseDown={startRowResize}
            onTouchStart={startRowResize}
          />
        </div>
        );
      });
      }, [
        isScheduleMonthLoading, isDeviceSettingsLoading, isTextSettingsLoading, currentYear, currentMonth, weeks, dayColWidth, timeColWidth, todayWeekIdx, today, getTimeSlotsForDay,
        therapistColsCSS, colCount, getTherapistNameForDate, activeColRatios,
        resetColRatios, resetTimeColWidth, resizeTimeColWidthBy,
        startColResize, startDayResize, startRowResize, startTimeColResize,
        renderMemos, renderPendingDisplayValues, renderPendingMergeSpans, renderPendingCellBgColors, renderMergeSpans, reservationGroupEdgeMap, editingCell, imePreviewCell,
        renderSelectedKeys, renderSelectedCell, renderClipboardSource,
        getTherapistWorkState, getStaffScheduleBlockForCell,
        isLastHourSlot, effectivePrescriptionColors, effectiveShinjangPatientDelimiterStyles, editValue,
        handleCellMouseDown, handleCellMouseEnter, setHoverCell,
        handleCellDoubleClick, handleCellContextMenu,
        cellHandleEditKeyDown, cellHandleKeyDown, scheduleEditDraftAutosave, promoteFocusedInputToEditor, handleCellSave,
        cellKey, rowHeight, canManageSchedulerSettings,
        prescriptionScheduleSettings.visitLineBreakPrescriptions,
        getDefaultEditingMergeSpanForKey,
        handleTimeLabelMouseLeave,
        handleTimeLabelMouseMove,
        settings?.interval_minutes,
        settings?.time_label_interval_minutes
      ])}
      </div>
      <ShockwaveContextMenu
        contextMenu={contextMenu}
        contextMenuRef={contextMenuRef}
        contextSubmenuOpenLeft={contextSubmenuOpenLeft}
        bodySubmenuMaxWidth={bodySubmenuMaxWidth}
        contextSubmenuMaxWidth={contextSubmenuMaxWidth}
        contextSubmenuOffsetX={contextSubmenuOffsetX}
        contextSubmenuOffsetY={contextSubmenuOffsetY}
        selectedKeys={selectedKeys}
        renderMemos={renderMemos}
        renderPendingMergeSpans={renderPendingMergeSpans}
        selectionInfo={selectionInfo}
        settings={settings}
        currentYear={currentYear}
        currentMonth={currentMonth}
        weeks={weeks}
        prescriptionScheduleSettings={prescriptionScheduleSettings}
        effectivePrescriptionColors={effectivePrescriptionColors}
        contextMenuBodyPartOptions={contextMenuBodyPartOptions}
        setContextMenuBodyPartOptions={setContextMenuBodyPartOptions}
        contextMenuHiddenBodyPartKeys={contextMenuHiddenBodyPartKeys}
        setContextMenuHiddenBodyPartKeys={setContextMenuHiddenBodyPartKeys}
        hiddenBodyPartOptionsByPatient={hiddenBodyPartOptionsByPatient}
        setHiddenBodyPartOptionsByPatient={setHiddenBodyPartOptionsByPatient}
        contextMenuMemoDrafts={contextMenuMemoDrafts}
        setContextMenuMemoDrafts={setContextMenuMemoDrafts}
        contextMenuMemoFocusSignal={contextMenuMemoFocusSignal}
        contextMenuVisitInput={contextMenuVisitInput}
        setContextMenuVisitInput={setContextMenuVisitInput}
        treatmentCompleteButtonLabel={treatmentCompleteButtonLabel}
        hasCompletableSelection={hasCompletableSelection}
        shortcutLabels={shortcutLabels}
        activeContextSubmenu={activeContextSubmenu}
        setActiveContextSubmenu={setActiveContextSubmenu}
        handleContextAction={handleContextAction}
        handleOpenPatientHistoryFromShortcut={handleOpenPatientHistoryFromShortcut}
        stepContextMenuVisitInput={stepContextMenuVisitInput}
        onOutsideInsuranceSaved={handleOutsideInsuranceSaved}
        imeOpenRef={imeOpenRef}
      />

      {reservationWarning && <ReservationWarningDialog key={`${reservationWarning.type}:${reservationWarning.prescription}`} request={reservationWarning} onAnswer={answerReservationWarning} />}
      <SchedulerPatientSelector
        selector={chartSelector}
        onSelect={handleChartSelectorClose}
        onCancel={() => handleChartSelectorClose(null)}
      />

      <PatientHistoryModal
        open={patientHistoryModalOpen}
        patientHistoryModalOverlayRef={patientHistoryModalOverlayRef}
        patientHistoryModalDialogRef={patientHistoryModalDialogRef}
        patientHistoryModalLayout={patientHistoryModalLayout}
        patientHistoryModalOffset={patientHistoryModalOffset}
        handlePatientHistoryModalDragStart={handlePatientHistoryModalDragStart}
        handlePatientHistoryModalDragMove={handlePatientHistoryModalDragMove}
        handlePatientHistoryModalDragEnd={handlePatientHistoryModalDragEnd}
        patientHistorySearchInputRef={patientHistorySearchInputRef}
        patientHistoryModalData={patientHistoryModalData}
        outsideInsurance={historyOutsideInsurance}
        fetchPatientHistory={fetchPatientHistory}
        handleSelectPatientHistoryChart={handleSelectPatientHistoryChart}
        handleSearchPatientHistoryByName={handleSearchPatientHistoryByName}
        closePatientHistoryModal={closePatientHistoryModal}
        patientHistoryTreatmentTabOptions={patientHistoryTreatmentTabOptions}
        patientHistoryTreatmentTab={patientHistoryTreatmentTab}
        setPatientHistoryTreatmentTab={setPatientHistoryTreatmentTab}
        patientHistorySortOrder={patientHistorySortOrder}
        setPatientHistorySortOrder={setPatientHistorySortOrder}
        patientHistoryModalBodyRef={patientHistoryModalBodyRef}
        patientHistoryLogGroups={patientHistoryLogGroups}
        setPatientHistoryBodyFilters={setPatientHistoryBodyFilters}
        setPatientHistoryPrescriptionFilters={setPatientHistoryPrescriptionFilters}
        patientHistoryColumnWidths={patientHistoryColumnWidths}
        selectedCell={selectedCell}
        patientHistoryPrescriptionOptions={patientHistoryPrescriptionOptions}
        effectivePrescriptionColors={effectivePrescriptionColors}
        updatePatientHistoryModalLog={updatePatientHistoryModalLog}
        handleUpdatePatientHistoryField={handleUpdatePatientHistoryField}
        handlePatientHistoryDateClick={handlePatientHistoryDateClick}
        patientHistoryClipboardCell={patientHistoryClipboardCell}
        patientHistoryInlineEditor={patientHistoryInlineEditor}
        patientHistorySelectedCellIds={patientHistorySelectedCellIds}
        patientHistoryFillCellIds={patientHistoryFillCellIds}
        selectedPatientHistoryCell={selectedPatientHistoryCell}
        cancelPatientHistoryInlineCellEdit={cancelPatientHistoryInlineCellEdit}
        commitPatientHistoryInlineCellEdit={commitPatientHistoryInlineCellEdit}
        openPatientHistoryCellEditor={openPatientHistoryCellEditor}
        selectPatientHistoryCell={selectPatientHistoryCell}
        startPatientHistoryCellFill={startPatientHistoryCellFill}
        startPatientHistoryCellRangeSelection={startPatientHistoryCellRangeSelection}
        updatePatientHistoryInlineCellDraft={updatePatientHistoryInlineCellDraft}
        requestApplyPatientHistoryToCell={requestApplyPatientHistoryToCell}
        pendingPatientHistoryApplyLog={pendingPatientHistoryApplyLog}
        setPendingPatientHistoryApplyLog={setPendingPatientHistoryApplyLog}
        confirmApplyPatientHistoryToCell={confirmApplyPatientHistoryToCell}
      />

      <ShockwaveHoverTooltip
        tooltipRef={tooltipRef}
        text={buildShockwaveHoverTooltipText({
          hoverCell,
          renderMemos,
          pendingDisplayValues,
          pendingMergeSpans,
          selectedKeys,
          cellKey,
          getTimeSlotsForDay,
          getReservationTimeForMemo,
          slotMinutes: getScheduleDisplaySlotMinutes(settings, 30),
          insuranceUsage: insuranceUsage.hoverUsage,
          insuranceUsages: insuranceUsage.hoverUsages,
          insuranceUsageStatus: hoverInsuranceRow && getInsurancePatient(hoverInsuranceRow).key ? insuranceUsage.hoverStatus : '',
        })}
        visible={Boolean(hoverCell)}
        outsideInsuranceSummary={hoverOutsideInsuranceSummary}
      />

      {todayShortcutTooltip && (
        <div
          className="sw-shortcut-floating-tooltip"
          style={{
            left: todayShortcutTooltip.x,
            top: todayShortcutTooltip.y,
          }}
        >
          {todayShortcutTooltip.text}
        </div>
      )}

      {canManageSchedulerSettings && showTherapistConfig && (
        <MonthlyTherapistConfig
          year={currentYear}
          month={currentMonth}
          therapists={therapists}
          manualTherapists={manualTherapists}
          monthlyTherapists={monthlyTherapists}
          monthlyManualTherapists={monthlyManualTherapists}
          monthlyShinjangSprayTherapists={monthlyShinjangSprayTherapists}
          onSave={saveMonthlyTherapists}
          onSaveRoster={saveTherapistRoster}
          settings={settings}
          onSaveSettings={saveShockwaveSettings}
          onClose={() => setShowTherapistConfig(false)}
        />
      )}
    </>
  );
}
