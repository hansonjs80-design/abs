import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSchedule } from '../../contexts/ScheduleContext';
import { useToast } from '../common/Toast';
import PatientHistoryModal from './PatientHistoryModal';
import usePatientHistoryActions from './usePatientHistoryActions';
import usePatientHistoryCellInteractions from './usePatientHistoryCellInteractions';
import useInsuranceUsage from './useInsuranceUsage';
import { getPrescriptionScheduleSettings } from '../../lib/prescriptionScheduleSettings';
import {
  getPatientHistoryDraggedModalOffset,
  matchesPatientHistoryRowKey,
} from '../../lib/patientHistoryModalUtils';
import {
  buildPatientHistoryLogGroups,
  buildPatientHistoryTreatmentFilterOptions,
  getPatientHistoryColumnWidths,
  getPatientHistoryInsuranceWidth,
  getPatientHistoryModalLayout,
  getPatientHistoryScheduleNavigationTarget,
  PATIENT_HISTORY_GROUPS,
} from './shockwaveViewUtils';
import {
  getActiveStatsPatientHistoryTarget,
  STATS_PATIENT_HISTORY_EVENT,
} from '../../lib/statsPatientHistoryEvent';
import '../../styles/shockwave.css';

const EMPTY_HISTORY_MODAL_DATA = {
  loading: false,
  logs: [],
  searchName: '',
  searchChart: '',
  chartOptions: [],
};

const EMPTY_OBJECT = {};
const EMPTY_ARRAY = [];

class StatsPatientHistoryErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    console.error('[StatsPatientHistoryModal] 렌더링 오류:', error);
  }

  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

function StatsPatientHistoryModalContent() {
  const {
    currentYear,
    currentMonth,
    shockwaveSettings: settings,
    therapists,
    manualTherapists,
    monthlyTherapistsByMonth,
    shockwaveMemos: memos,
    goToMonth,
    saveShockwaveMemosBulk,
  } = useSchedule();
  const { addToast } = useToast();
  const navigate = useNavigate();

  const [open, setOpen] = useState(false);
  const [modalData, setModalData] = useState(EMPTY_HISTORY_MODAL_DATA);
  const [treatmentTab, setTreatmentTab] = useState('all');
  const [sortOrder, setSortOrder] = useState('date-desc');
  const [bodyFilters, setBodyFilters] = useState({});
  const [prescriptionFilters, setPrescriptionFilters] = useState({});
  const [modalOffset, setModalOffset] = useState({ x: 0, y: 0 });
  const [pendingApplyLog, setPendingApplyLog] = useState(null);

  const overlayRef = useRef(null);
  const dialogRef = useRef(null);
  const bodyRef = useRef(null);
  const searchInputRef = useRef(null);
  const targetCellRef = useRef(null);
  const dragStateRef = useRef(null);

  const currentMonthKey = `${currentYear}-${currentMonth}`;
  const monthlyTherapists = monthlyTherapistsByMonth?.shockwave?.[currentMonthKey] || EMPTY_ARRAY;
  const monthlyManualTherapists = monthlyTherapistsByMonth?.manual_therapy?.[currentMonthKey] || EMPTY_ARRAY;

  const prescriptionScheduleSettings = useMemo(
    () => getPrescriptionScheduleSettings(settings, currentYear, currentMonth),
    [currentMonth, currentYear, settings]
  );

  const effectivePrescriptionColors = useMemo(
    () => ({
      ...(settings?.prescription_colors || {}),
      ...(prescriptionScheduleSettings?.prescriptionColors || {}),
    }),
    [prescriptionScheduleSettings?.prescriptionColors, settings?.prescription_colors]
  );

  const cellKey = useCallback((w, d, r, c) => `${w}-${d}-${r}-${c}`, []);

  const {
    cancelPatientHistorySearch,
    fetchPatientHistory,
    handleSelectPatientHistoryChart,
    handleSearchPatientHistoryByName,
    handleUpdatePatientHistoryField,
  } = usePatientHistoryActions({
    currentYear,
    currentMonth,
    holidays: EMPTY_ARRAY,
    settings,
    therapists,
    manualTherapists,
    monthlyTherapists,
    monthlyManualTherapists,
    monthlyTherapistsByMonth,
    selectedCell: null,
    editingCell: null,
    editValue: '',
    editInputRef: null,
    memos: memos || EMPTY_OBJECT,
    pendingCellBgColors: EMPTY_OBJECT,
    pendingDisplayValues: EMPTY_OBJECT,
    baseTimeSlotsLength: 60,
    colCount: Math.max(1, Array.isArray(therapists) ? therapists.length : 1),
    cellKey,
    saveShockwaveMemosBulk,
    prepareScheduleReservations: null,
    addToast,
    setPendingDisplayValues: () => {},
    applyImmediateCellDisplay: () => {},
    applyImmediateMergeSpan: () => {},
    clearImmediateCellDisplay: () => {},
    setPatientHistoryModalOpen: setOpen,
    setPatientHistoryModalData: setModalData,
    setPatientHistoryBodyFilters: setBodyFilters,
    setPatientHistoryPrescriptionFilters: setPrescriptionFilters,
    patientHistoryTargetCellRef: targetCellRef,
    invalidateCellSavesForPayload: () => {},
  });

  const updateModalLog = useCallback((historyRowKey, updater) => {
    setModalData((prev) => ({
      ...prev,
      logs: (prev.logs || []).map((item, index) => {
        if (!matchesPatientHistoryRowKey(item, historyRowKey, index)) return item;
        return typeof updater === 'function' ? updater(item) : { ...item, ...updater };
      }),
    }));
  }, []);

  const noop = useCallback(() => {}, []);
  const noopAsync = useCallback(async () => false, []);

  const {
    patientHistoryClipboardCell,
    patientHistoryInlineEditor,
    patientHistorySelectedCellIds,
    patientHistoryFillCellIds,
    selectedPatientHistoryCell,
    cancelPatientHistoryInlineCellEdit,
    commitPatientHistoryInlineCellEdit,
    openPatientHistoryCellEditor,
    selectPatientHistoryCell,
    startPatientHistoryCellFill,
    startPatientHistoryCellRangeSelection,
    updatePatientHistoryInlineCellDraft,
    dismissPatientHistoryCellInteraction,
  } = usePatientHistoryCellInteractions({
    modalOpen: open,
    logs: modalData.logs,
    contextMenu: null,
    updateModalLog,
    updateHistoryField: handleUpdatePatientHistoryField,
    updateHistoryMemo: noopAsync,
    updateHistoryVisitCount: noopAsync,
    addToast,
    setClipboardSource: noop,
    setContextMenu: noop,
    setActiveContextSubmenu: noop,
    setContextMenuBodyPartOptions: noop,
    setContextMenuHiddenBodyPartKeys: noop,
    setContextMenuMemoDrafts: noop,
    setContextMenuMemoFocusSignal: noop,
  });

  const pendingHistoryPatientRow = useMemo(() => {
    if (!open || !modalData.loading) return null;
    const chart = String(modalData.searchChart || '').trim();
    const name = String(modalData.searchName || '').trim();
    return chart && name ? { chart_number: chart, patient_name: name } : null;
  }, [modalData.loading, modalData.searchChart, modalData.searchName, open]);

  const insuranceUsage = useInsuranceUsage({
    logs: open ? modalData.logs : EMPTY_ARRAY,
    pendingPatientRow: pendingHistoryPatientRow,
    historyRevision: open ? (modalData.insuranceRevision || modalData.requestRevision || 0) : 0,
    hoverRow: null,
    memos: memos || EMPTY_OBJECT,
    year: currentYear,
    month: currentMonth,
    settings,
  });

  const patientHistoryLogGroups = useMemo(() => {
    if (!open) return [];
    return buildPatientHistoryLogGroups({
      logs: insuranceUsage.logs,
      bodyFilters,
      prescriptionFilters,
      selectedGroupKey: null,
      selectedTreatmentGroups: treatmentTab === 'all'
        ? PATIENT_HISTORY_GROUPS.map((group) => group.key)
        : [treatmentTab],
      sortOrder,
    });
  }, [bodyFilters, insuranceUsage.logs, open, prescriptionFilters, sortOrder, treatmentTab]);

  const patientHistoryTreatmentTabOptions = useMemo(
    () => (open
      ? [
          { key: 'all', label: '전체', count: modalData.logs.length },
          ...buildPatientHistoryTreatmentFilterOptions(modalData.logs)
            .map((option) => ({ ...option, label: option.label.replace(' 내역', '') })),
        ]
      : []),
    [modalData.logs, open]
  );

  const patientHistoryInsuranceWidth = useMemo(
    () => (open ? getPatientHistoryInsuranceWidth(patientHistoryLogGroups) : 0),
    [open, patientHistoryLogGroups]
  );

  const patientHistoryModalLayout = useMemo(
    () => getPatientHistoryModalLayout(patientHistoryLogGroups, patientHistoryInsuranceWidth),
    [patientHistoryInsuranceWidth, patientHistoryLogGroups]
  );

  const patientHistoryColumnWidths = useMemo(
    () => (open
      ? getPatientHistoryColumnWidths(
          patientHistoryLogGroups.length,
          treatmentTab === 'all',
          treatmentTab,
          patientHistoryInsuranceWidth
        )
      : []),
    [open, patientHistoryInsuranceWidth, patientHistoryLogGroups.length, treatmentTab]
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

  const closeModal = useCallback(() => {
    cancelPatientHistorySearch();
    dismissPatientHistoryCellInteraction();
    setPendingApplyLog(null);
    setOpen(false);
  }, [cancelPatientHistorySearch, dismissPatientHistoryCellInteraction]);

  const openModalForPatient = useCallback(({ patientName = '', chartNumber = '' } = {}) => {
    const cleanName = String(patientName || '').trim();
    const cleanChart = String(chartNumber || '').trim();
    setModalOffset({ x: 0, y: 0 });
    setTreatmentTab('all');
    setSortOrder('date-desc');
    setBodyFilters({});
    setPrescriptionFilters({});
    setPendingApplyLog(null);
    dismissPatientHistoryCellInteraction();

    if (cleanName || cleanChart) {
      setOpen(true);
      setModalData({
        loading: true,
        logs: [],
        searchName: cleanName,
        searchChart: cleanChart,
        chartOptions: [],
      });
      fetchPatientHistory(cleanName, cleanChart);
    } else {
      cancelPatientHistorySearch();
      setOpen(true);
      setModalData(EMPTY_HISTORY_MODAL_DATA);
      setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select?.();
      }, 30);
    }
  }, [cancelPatientHistorySearch, dismissPatientHistoryCellInteraction, fetchPatientHistory]);

  useEffect(() => {
    const handleOpenEvent = (event) => {
      openModalForPatient(event?.detail || {});
    };
    window.addEventListener(STATS_PATIENT_HISTORY_EVENT, handleOpenEvent);
    return () => window.removeEventListener(STATS_PATIENT_HISTORY_EVENT, handleOpenEvent);
  }, [openModalForPatient]);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && (event.key === 'f' || event.key === 'F' || event.code === 'KeyF')) {
        if (event.defaultPrevented) return;
        event.preventDefault();
        openModalForPatient(getActiveStatsPatientHistoryTarget() || {});
        return;
      }
      if (event.key === 'Escape' && open) {
        event.preventDefault();
        closeModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [closeModal, open, openModalForPatient]);

  useEffect(() => {
    if (!open) return undefined;
    const handleOutsidePointerDown = (event) => {
      if (event.target === overlayRef.current) {
        dismissPatientHistoryCellInteraction();
        closeModal();
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown);
  }, [closeModal, dismissPatientHistoryCellInteraction, open]);

  const handleDragStart = useCallback((event) => {
    if (event.button !== 0) return;
    if (event.target.closest('input, select, button, textarea, a')) return;
    const rect = dialogRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragStateRef.current = {
      pointerId: event.pointerId,
      startPointer: { x: event.clientX, y: event.clientY },
      startOffset: modalOffset,
      startRect: rect,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, [modalOffset]);

  const handleDragMove = useCallback((event) => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    setModalOffset(getPatientHistoryDraggedModalOffset({
      startOffset: state.startOffset,
      startPointer: state.startPointer,
      currentPointer: { x: event.clientX, y: event.clientY },
      startRect: state.startRect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }));
  }, []);

  const handleDragEnd = useCallback((event) => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    dragStateRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }, []);

  const handleDateClick = useCallback((dateStr) => {
    const target = getPatientHistoryScheduleNavigationTarget(dateStr);
    if (!target) return;
    closeModal();
    if (target.year !== currentYear || target.month !== currentMonth) {
      goToMonth(target.year, target.month);
    }
    navigate('/shockwave');
  }, [closeModal, currentMonth, currentYear, goToMonth, navigate]);

  return (
    <PatientHistoryModal
      open={open}
      patientHistoryModalOverlayRef={overlayRef}
      patientHistoryModalDialogRef={dialogRef}
      patientHistoryModalLayout={patientHistoryModalLayout}
      patientHistoryModalOffset={modalOffset}
      handlePatientHistoryModalDragStart={handleDragStart}
      handlePatientHistoryModalDragMove={handleDragMove}
      handlePatientHistoryModalDragEnd={handleDragEnd}
      patientHistorySearchInputRef={searchInputRef}
      patientHistoryModalData={modalData}
      fetchPatientHistory={fetchPatientHistory}
      handleSelectPatientHistoryChart={handleSelectPatientHistoryChart}
      handleSearchPatientHistoryByName={handleSearchPatientHistoryByName}
      closePatientHistoryModal={closeModal}
      patientHistoryTreatmentTabOptions={patientHistoryTreatmentTabOptions}
      patientHistoryTreatmentTab={treatmentTab}
      setPatientHistoryTreatmentTab={setTreatmentTab}
      patientHistorySortOrder={sortOrder}
      setPatientHistorySortOrder={setSortOrder}
      patientHistoryModalBodyRef={bodyRef}
      patientHistoryLogGroups={patientHistoryLogGroups}
      setPatientHistoryBodyFilters={setBodyFilters}
      setPatientHistoryPrescriptionFilters={setPrescriptionFilters}
      patientHistoryColumnWidths={patientHistoryColumnWidths}
      selectedCell={null}
      patientHistoryPrescriptionOptions={patientHistoryPrescriptionOptions}
      effectivePrescriptionColors={effectivePrescriptionColors}
      updatePatientHistoryModalLog={updateModalLog}
      handleUpdatePatientHistoryField={handleUpdatePatientHistoryField}
      handlePatientHistoryDateClick={handleDateClick}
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
      requestApplyPatientHistoryToCell={null}
      pendingPatientHistoryApplyLog={pendingApplyLog}
      setPendingPatientHistoryApplyLog={setPendingApplyLog}
      confirmApplyPatientHistoryToCell={null}
    />
  );
}

export default function StatsPatientHistoryModal() {
  return (
    <StatsPatientHistoryErrorBoundary>
      <StatsPatientHistoryModalContent />
    </StatsPatientHistoryErrorBoundary>
  );
}
