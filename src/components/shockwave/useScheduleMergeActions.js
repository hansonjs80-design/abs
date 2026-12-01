import { useCallback } from 'react';
import {
  buildDeleteCellsPayload,
  buildMergeSelectionPayload,
} from '../../lib/scheduleMergeUtils.js';
import {
  rememberDeletedShockwaveScheduleItem,
  removeDeletedShockwaveScheduleItem,
} from '../../lib/scheduleDraftIdentityUtils.js';
import { buildClearReservationGroupPayload } from '../../lib/scheduleReservationGroupUtils.js';
import {
  nextScheduleMutationTimestamp,
  removePendingScheduleDraft,
} from '../../lib/schedulerUtils.js';

export default function useScheduleMergeActions({
  currentYear,
  currentMonth,
  memos,
  pendingDisplayValues,
  pendingMergeSpans,
  selectSingleCell,
  cellKey,
  computeSelectionInfo,
  saveShockwaveMemosBulk,
  recordUndo,
  applyImmediateCellDisplay,
  applyImmediateMergeSpan,
  clearImmediateCellDisplay,
  addToast,
  setContextMenu,
  onDeletePayloadStart,
}) {
  const deleteCells = useCallback(async (keys) => {
    const deleteBatch = buildDeleteCellsPayload({
      keys,
      memos,
      pendingDisplayValues,
      pendingMergeSpans,
      currentYear,
      currentMonth,
      cellKey,
    });
    const clearGroupBatch = buildClearReservationGroupPayload({
      keys,
      memos,
      pendingDisplayValues,
      pendingMergeSpans,
      currentYear,
      currentMonth,
    });
    const payloadByKey = new Map();
    (clearGroupBatch.payload || []).forEach((item) => {
      payloadByKey.set(`${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`, item);
    });
    deleteBatch.payload.forEach((item) => {
      payloadByKey.set(`${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`, item);
    });
    const deletedKeys = new Set(
      deleteBatch.payload.map((item) => (
        `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`
      ))
    );
    const payload = Array.from(payloadByKey.values());
    const oldMemoByKey = new Map();
    [...(clearGroupBatch.oldMemos || []), ...deleteBatch.oldMemos].forEach((item) => {
      oldMemoByKey.set(`${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`, item);
    });
    const oldMemos = Array.from(oldMemoByKey.values());
    if (payload.length > 0) {
      const actionTimestamp = nextScheduleMutationTimestamp();
      onDeletePayloadStart?.(deleteBatch.payload);
      recordUndo({ type: 'bulk-edit', oldMemos });
      payload.forEach((item) => {
        const visibleKey = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
        if (!deletedKeys.has(visibleKey)) return;
        const draftYear = item.year ?? currentYear;
        const draftMonth = item.month ?? currentMonth;
        rememberDeletedShockwaveScheduleItem(item, currentYear, currentMonth, actionTimestamp);
        removePendingScheduleDraft(draftYear, draftMonth, visibleKey);
      });
      applyImmediateCellDisplay(payload);
      applyImmediateMergeSpan(payload);
      const success = await saveShockwaveMemosBulk(payload, { actionTimestamp });
      if (success) {
        clearImmediateCellDisplay(payload, { force: true });
      } else {
        payload.forEach((item) => {
          const visibleKey = `${item.week_index}-${item.day_index}-${item.row_index}-${item.col_index}`;
          if (!deletedKeys.has(visibleKey)) return;
          removeDeletedShockwaveScheduleItem(item, currentYear, currentMonth);
        });
        applyImmediateCellDisplay(oldMemos);
        applyImmediateMergeSpan(oldMemos);
        addToast('삭제 실패', 'error');
      }
    }
  }, [
    currentYear,
    currentMonth,
    memos,
    pendingDisplayValues,
    pendingMergeSpans,
    saveShockwaveMemosBulk,
    recordUndo,
    cellKey,
    applyImmediateCellDisplay,
    applyImmediateMergeSpan,
    clearImmediateCellDisplay,
    addToast,
    onDeletePayloadStart,
  ]);

  const tryMergeSelection = useCallback(async () => {
    const selection = computeSelectionInfo();
    if (!selection) return;
    const isAlreadyMerged = selection.isMergedMaster &&
                            selection.selectionRowSpan === (selection.masterSpan?.rowSpan || 1) &&
                            selection.selectionColSpan === (selection.masterSpan?.colSpan || 1);
    if (!isAlreadyMerged && selection.hasCrossDaySelection) {
      addToast('셀 병합은 같은 날짜 안에서 선택한 셀끼리만 가능합니다.', 'info');
      setContextMenu(null);
      return;
    }
    if (!isAlreadyMerged && !selection.selectionMultiple) return;

    const { oldMemos, payload } = buildMergeSelectionPayload({
      selection,
      memos,
      currentYear,
      currentMonth,
      cellKey,
    });

    if (payload.length > 0) {
      recordUndo({ type: 'bulk-edit', oldMemos });
      applyImmediateCellDisplay(payload);
      applyImmediateMergeSpan(payload);
      selectSingleCell({
        w: selection.w,
        d: selection.d,
        r: selection.minRow,
        c: selection.minCol,
      }, { normalize: false });
      setContextMenu(null);

      const success = await saveShockwaveMemosBulk(payload);
      if (success) {
        clearImmediateCellDisplay(payload);
      } else {
        applyImmediateCellDisplay(oldMemos);
        applyImmediateMergeSpan(oldMemos);
        addToast(isAlreadyMerged ? '병합 해제 실패' : '병합 실패', 'error');
      }
    }
  }, [
    computeSelectionInfo,
    currentYear,
    currentMonth,
    memos,
    saveShockwaveMemosBulk,
    addToast,
    cellKey,
    recordUndo,
    selectSingleCell,
    setContextMenu,
    applyImmediateCellDisplay,
    applyImmediateMergeSpan,
    clearImmediateCellDisplay,
  ]);

  return {
    deleteCells,
    tryMergeSelection,
  };
}
