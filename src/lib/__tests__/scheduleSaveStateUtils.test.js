import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  applyRealtimeShockwaveMemoUpdate,
  applyShockwaveMemoStateUpdate,
  buildOptimisticShockwaveMemos,
  clearSupersededScheduleInputValue,
  consumeSupersededScheduleDraft,
  invalidateScheduleCellSaveVersions,
  rollbackShockwaveMemoState,
  supersedeDeletedScheduleCellDrafts,
} from '../scheduleSaveStateUtils.js';
import {
  nextScheduleMutationTimestamp,
  readDeletedScheduleDrafts,
} from '../schedulerUtils.js';
import {
  rememberDeletedShockwaveScheduleItem,
  removeDeletedShockwaveScheduleItem,
  wasShockwaveScheduleItemDeletedAfter,
} from '../scheduleDraftIdentityUtils.js';

const shouldKeepMemo = (memo) => Boolean(memo?.content || memo?.bg_color);

describe('schedule save state helpers', () => {
  it('invalidates an older cell save before patient history applies a newer value', () => {
    const versions = {
      '0-0-2-1': 4,
    };
    const staleSaveVersion = versions['0-0-2-1'];

    invalidateScheduleCellSaveVersions(versions, [{
      week_index: 0,
      day_index: 0,
      row_index: 2,
      col_index: 1,
    }]);

    assert.equal(versions['0-0-2-1'], 5);
    assert.notEqual(versions['0-0-2-1'], staleSaveVersion);
  });

  it('consumes the abandoned name draft instead of saving it after history apply', () => {
    const discardedDrafts = new Map([
      ['0-0-2-1', '주한솔'],
    ]);

    assert.equal(
      consumeSupersededScheduleDraft(discardedDrafts, '0-0-2-1', ' 주한솔 '),
      true
    );
    assert.equal(discardedDrafts.has('0-0-2-1'), false);
  });

  it('allows a genuinely new edit after clearing the abandoned history draft', () => {
    const discardedDrafts = new Map([
      ['0-0-2-1', '주한솔'],
    ]);

    assert.equal(
      consumeSupersededScheduleDraft(discardedDrafts, '0-0-2-1', '9307/주한솔(2)'),
      false
    );
    assert.equal(discardedDrafts.has('0-0-2-1'), false);
  });

  it('clears the mounted hidden input so a later cell click cannot blur-save the old name', () => {
    const input = {
      dataset: { cellKey: '0-0-2-1' },
      value: '주한솔',
    };

    assert.equal(clearSupersededScheduleInputValue(input, '0-0-2-1'), true);
    assert.equal(input.value, '');
    assert.equal(clearSupersededScheduleInputValue(input, '0-0-3-1'), false);
  });

  it('invalidates and remembers deleted cell drafts before a late blur can save them again', () => {
    const versions = {
      '0-0-2-1': 4,
    };
    const discardedDrafts = new Map();
    const deletedKeys = supersedeDeletedScheduleCellDrafts(
      versions,
      discardedDrafts,
      [{
        week_index: 0,
        day_index: 0,
        row_index: 2,
        col_index: 1,
      }],
      () => '9307/주한솔(2)'
    );

    assert.deepEqual(deletedKeys, ['0-0-2-1']);
    assert.equal(versions['0-0-2-1'], 5);
    assert.equal(discardedDrafts.get('0-0-2-1'), '9307/주한솔(2)');
    assert.equal(
      consumeSupersededScheduleDraft(discardedDrafts, '0-0-2-1', '9307/주한솔(2)'),
      true
    );
  });

  it('rolls a failed optimistic single-cell save back to the previous memo', () => {
    const previous = {
      '0-0-0-0': { content: '1234/홍길동', bg_color: null },
    };
    const optimistic = applyShockwaveMemoStateUpdate(
      previous,
      '0-0-0-0',
      { content: '9999/홍길동', bg_color: '#ffe599' },
      shouldKeepMemo
    );

    assert.deepEqual(optimistic['0-0-0-0'], { content: '9999/홍길동', bg_color: '#ffe599' });
    assert.deepEqual(
      rollbackShockwaveMemoState(optimistic, { '0-0-0-0': previous['0-0-0-0'] }),
      previous
    );
  });

  it('removes a newly-created optimistic memo when the save fails', () => {
    const optimistic = applyShockwaveMemoStateUpdate(
      {},
      '0-0-0-0',
      { content: '1234/신환', bg_color: null },
      shouldKeepMemo
    );

    assert.equal(optimistic['0-0-0-0'].content, '1234/신환');
    assert.deepEqual(rollbackShockwaveMemoState(optimistic, { '0-0-0-0': undefined }), {});
  });

  it('builds bulk optimistic snapshots with previous values for rollback', () => {
    const current = {
      '0-0-0-0': { content: '1234/홍길동', bg_color: null },
    };

    const { previousMemos, optimisticMemos } = buildOptimisticShockwaveMemos(
      current,
      [
        {
          week_index: 0,
          day_index: 0,
          row_index: 0,
          col_index: 0,
          content: '1234/홍길동',
          bg_color: '#ffe599',
        },
      ],
      '2026-05-18T00:00:00.000Z'
    );

    assert.deepEqual(previousMemos['0-0-0-0'], current['0-0-0-0']);
    assert.equal(optimisticMemos['0-0-0-0'].bg_color, '#ffe599');
    assert.equal(optimisticMemos['0-0-0-0'].updated_at, '2026-05-18T00:00:00.000Z');
  });

  it('removes one older duplicate when a realtime move target arrives first', () => {
    const current = {
      '0-0-2-1': {
        content: '123/홍길동(2)',
        prescription: 'F/R',
        body_part: 'Lumbar',
        bg_color: null,
        updated_at: '2026-06-24T01:00:00.000Z',
      },
    };

    const next = applyRealtimeShockwaveMemoUpdate(
      current,
      '0-0-3-1',
      {
        content: '123/홍길동(2)',
        prescription: 'F/R',
        body_part: 'Lumbar',
        bg_color: null,
        updated_at: '2026-06-24T01:01:00.000Z',
      },
      shouldKeepMemo
    );

    assert.equal(next['0-0-2-1'], undefined);
    assert.equal(next['0-0-3-1'].content, '123/홍길동(2)');
  });

  it('keeps existing duplicates when a realtime update cannot identify one move source', () => {
    const current = {
      '0-0-1-1': { content: '123/홍길동(2)', prescription: 'F/R', body_part: 'Lumbar' },
      '0-0-2-1': { content: '123/홍길동(2)', prescription: 'F/R', body_part: 'Lumbar' },
    };

    const next = applyRealtimeShockwaveMemoUpdate(
      current,
      '0-0-3-1',
      { content: '123/홍길동(2)', prescription: 'F/R', body_part: 'Lumbar' },
      shouldKeepMemo
    );

    assert.equal(next['0-0-1-1'].content, '123/홍길동(2)');
    assert.equal(next['0-0-2-1'].content, '123/홍길동(2)');
    assert.equal(next['0-0-3-1'].content, '123/홍길동(2)');
  });

  it('orders delete, undo, and same-millisecond re-entry across boundary-week and merged child cells', () => {
    const previousWindow = globalThis.window;
    const storage = new Map();
    globalThis.window = {
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
    };

    try {
      const fixedNow = Date.now() + 10_000;
      const staleSaveTs = nextScheduleMutationTimestamp(fixedNow);
      const deleteTs = nextScheduleMutationTimestamp(fixedNow);
      const undoOrReentryTs = nextScheduleMutationTimestamp(fixedNow);

      assert.equal(deleteTs > staleSaveTs, true);
      assert.equal(undoOrReentryTs > deleteTs, true);

      // 2026-11 week 4 day 1 maps canonically to 2026-12-01 (week 0 day 1)
      const masterCell = {
        year: 2026,
        month: 11,
        week_index: 4,
        day_index: 1,
        row_index: 4,
        col_index: 0,
        content: '1234/가상고객(3)',
        merge_span: { rowSpan: 2, colSpan: 1, mergedInto: null },
        prescription: 'F/R',
      };
      const mergedChildCell = {
        year: 2026,
        month: 11,
        week_index: 4,
        day_index: 1,
        row_index: 5,
        col_index: 0,
        content: '',
        merge_span: { rowSpan: 1, colSpan: 1, mergedInto: '4-1-4-0' },
        prescription: null,
      };

      rememberDeletedShockwaveScheduleItem(masterCell, 2026, 11, deleteTs);
      rememberDeletedShockwaveScheduleItem(mergedChildCell, 2026, 11, deleteTs);

      // Stale save started before delete is blocked
      assert.equal(wasShockwaveScheduleItemDeletedAfter(masterCell, 2026, 11, staleSaveTs), true);
      assert.equal(wasShockwaveScheduleItemDeletedAfter(mergedChildCell, 2026, 11, staleSaveTs), true);

      // Undo or re-entry started after delete (even in the same millisecond) is never blocked
      assert.equal(wasShockwaveScheduleItemDeletedAfter(masterCell, 2026, 11, undoOrReentryTs), false);
      assert.equal(wasShockwaveScheduleItemDeletedAfter(mergedChildCell, 2026, 11, undoOrReentryTs), false);

      // Restoring clears both visible (2026-11) and canonical (2026-12) deleted identities
      removeDeletedShockwaveScheduleItem(masterCell, 2026, 11);
      removeDeletedShockwaveScheduleItem(mergedChildCell, 2026, 11);
      assert.deepEqual(readDeletedScheduleDrafts(), {});
    } finally {
      if (previousWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = previousWindow;
      }
    }
  });

  it('keeps undo and re-entry overrides safe from forced delete cleanup and committed-cell draft poisoning', () => {
    const immediateStateSrc = fs.readFileSync(
      new URL('../../components/shockwave/useScheduleImmediateState.js', import.meta.url),
      'utf8'
    );
    const shockwaveViewSrc = fs.readFileSync(
      new URL('../../components/shockwave/ShockwaveView.jsx', import.meta.url),
      'utf8'
    );
    const scheduleContextSrc = fs.readFileSync(
      new URL('../../contexts/ScheduleContext.jsx', import.meta.url),
      'utf8'
    );

    assert.equal(
      immediateStateSrc.includes('force || expectedMemoOverrideMatches'),
      false,
      'clearImmediateCellDisplay must not wipe newer pendingMemoOverrides when force is true'
    );
    assert.equal(
      immediateStateSrc.includes('if (!isBlankExpectedItem(item))'),
      true,
      'applyImmediateCellDisplay must clear deleted drafts for restored merged child rows too'
    );
    assert.equal(
      shockwaveViewSrc.includes('return effectiveMemos[key]?.content || \'\';'),
      false,
      'prepareCellDeletion must not poison supersededScheduleDraftsRef with committed cell content'
    );
    assert.equal(
      scheduleContextSrc.includes('rememberDeletedScheduleDraft('),
      false,
      'ScheduleContext must use identity-aware deleted draft tracking before network awaits'
    );
  });

  it('protects Korean IME composition from mid-jamo input resets and synchronous state churn', () => {
    const cellSrc = fs.readFileSync(
      new URL('../../components/shockwave/ShockwaveScheduleCell.jsx', import.meta.url),
      'utf8'
    );
    const keyboardSrc = fs.readFileSync(
      new URL('../../components/shockwave/useScheduleKeyboardActions.js', import.meta.url),
      'utf8'
    );

    const onInputBlock = cellSrc.slice(
      cellSrc.indexOf('onInput={(e) => {'),
      cellSrc.indexOf('onBlur={(e) => {')
    );
    const composingGuardIdx = onInputBlock.indexOf('if (imeOpenRef.current || e.nativeEvent?.isComposing) return;');
    const setEditValueIdx = onInputBlock.indexOf('if (isEditing) setEditValue(nextValue);');
    const autosaveIdx = onInputBlock.indexOf('scheduleEditDraftAutosave(cellKey, nextValue);');

    assert.equal(composingGuardIdx > -1, true);
    assert.equal(
      composingGuardIdx < setEditValueIdx && composingGuardIdx < autosaveIdx,
      true,
      'onInput must skip React state updates while Hangul IME jamos are actively composing'
    );
    assert.equal(
      cellSrc.includes('defaultValue={isEditing ? inputDefaultValueRef.current : \'\'}'),
      true,
      'cell input defaultValue must stay stable while focused or composing'
    );
    assert.equal(
      keyboardSrc.includes('isTargetSelectedCellInput'),
      true,
      'useScheduleKeyboardActions must not reset an already-focused cell input on IME keydown'
    );
    assert.equal(
      keyboardSrc.includes("e.key === 'HangulMode'"),
      true,
      'Hangul/English mode toggle keys must not prematurely trigger cell edit mode'
    );
  });

  it('prevents hidden cell input and clean context-menu commits from reverting an immediately changed prescription', () => {
    const cellSrc = fs.readFileSync(
      new URL('../../components/shockwave/ShockwaveScheduleCell.jsx', import.meta.url),
      'utf8'
    );
    const shockwaveViewSrc = fs.readFileSync(
      new URL('../../components/shockwave/ShockwaveView.jsx', import.meta.url),
      'utf8'
    );

    assert.equal(
      cellSrc.includes('if (isEditing || ((isImePreview || hasDirtyDraft) && blurValue && blurValue.trim()))'),
      true,
      'hidden input blur must not re-run handleCellSave when there is no active edit or dirty draft'
    );
    assert.equal(
      shockwaveViewSrc.includes('editDraftRef.current = { key, value: newContent, dirty: false };'),
      false,
      'handleCellSave must not leave a post-save draft object that triggers context-menu re-saves'
    );
    assert.equal(
      shockwaveViewSrc.includes('if (!shouldCommit && !String(nextValue || \'\').trim()) return null;'),
      false,
      'commitCurrentEditForContextMenu must never re-commit an already-saved cell on right-click'
    );
    assert.equal(
      shockwaveViewSrc.includes('memos: effectiveMemos,'),
      true,
      'useSchedulerAutoText and prescription actions must read optimistic effectiveMemos'
    );
  });
});
