import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  PATIENT_HISTORY_SORT_OPTIONS,
  buildShockwaveHoverTooltipText,
  buildPatientHistoryLogGroups,
  buildPatientHistoryTreatmentFilterOptions,
  getPatientHistoryColumnWidths,
  getContextMenuPrescriptionLayout,
  getPatientHistoryFilterWidthWeight,
  getPatientHistoryModalLayout,
  getPatientHistoryPrescriptionColor,
  getPatientHistoryScheduleNavigationTarget,
  resolvePatientHistoryGroupTargetCell,
  togglePatientHistoryFilterSelection,
  togglePatientHistoryTreatmentSelection,
} from '../shockwaveViewUtils.js';

describe('shockwave view patient history model', () => {
  it('grows the shinjang prescription menu column with the longest configured label', () => {
    const compact = getContextMenuPrescriptionLayout(['신장분사 1', '신장분사 2.5']);
    const expanded = getContextMenuPrescriptionLayout([
      '신장분사 1',
      '신장분사 3.0 DC 장문 처방',
    ]);

    const currentMenu = getContextMenuPrescriptionLayout([
      '신장분사 2.5',
      '신장분사 3.0 DC',
    ]);

    assert.equal(compact.shinjangColumnWidth, 112);
    assert.equal(currentMenu.shinjangColumnWidth, 128);
    assert.ok(expanded.shinjangColumnWidth > compact.shinjangColumnWidth);
    assert.ok(expanded.preferredWidth > compact.preferredWidth);
    assert.ok(expanded.shinjangColumnRatio > compact.shinjangColumnRatio);
  });

  it('offers forward and reverse directions for every history sort field', () => {
    assert.deepEqual(PATIENT_HISTORY_SORT_OPTIONS.map((option) => option.key), [
      'date',
      'date-reverse',
      'prescription',
      'prescription-reverse',
      'body',
      'body-reverse',
    ]);
  });

  it('orders the selected treatment group first and applies body filters', () => {
    const groups = buildPatientHistoryLogGroups({
      selectedGroupKey: 'manual',
      bodyFilters: { manual: 'shoulder' },
      logs: [
        { id: 'shockwave-1', history_group: 'shockwave', body_part: 'Knee' },
        { id: 'manual-1', history_group: 'manual', body_part: 'Shoulder' },
        { id: 'manual-2', history_group: 'manual', body_part: 'Lumbar' },
      ],
    });

    assert.equal(groups[0].key, 'manual');
    assert.deepEqual(groups[0].logs.map((log) => log.id), ['manual-1']);
    assert.equal(groups[0].totalLogs.length, 2);
    assert.deepEqual(groups[0].activeBodyFilters, ['shoulder']);
  });

  it('keeps the captured schedule cell as the group-order source while history is open', () => {
    const capturedCell = { w: 0, d: 1, r: 2, c: 3 };
    const selectedCell = { w: 1, d: 2, r: 3, c: 4 };

    assert.equal(resolvePatientHistoryGroupTargetCell({
      modalOpen: true,
      capturedCell,
      selectedCell: null,
    }), capturedCell);
    assert.equal(resolvePatientHistoryGroupTargetCell({
      modalOpen: false,
      capturedCell,
      selectedCell,
    }), selectedCell);
  });

  it('derives visit sequence colors from the currently visible group rows', () => {
    const groups = buildPatientHistoryLogGroups({
      logs: [
        { id: 'visit-3', history_group: 'shockwave', date: '2026-08-03', visit_count: '3' },
        { id: 'visit-2', history_group: 'shockwave', date: '2026-08-02', visit_count: '2' },
        { id: 'visit-1', history_group: 'shockwave', date: '2026-08-01', visit_count: '1' },
      ],
    });

    assert.deepEqual(groups[0].visitSequenceColors, ['#93c5fd', '#93c5fd', '#93c5fd']);
  });

  it('keeps shinjang visit colors continuous across different prescriptions', () => {
    const groups = buildPatientHistoryLogGroups({
      logs: [
        { id: 'shinjang-3', history_group: 'shinjang_spray', date: '2026-09-03', visit_count: '3', prescription: '신장분사 3.0' },
        { id: 'shinjang-2', history_group: 'shinjang_spray', date: '2026-09-02', visit_count: '2', prescription: '신장분사 2' },
        { id: 'shinjang-1', history_group: 'shinjang_spray', date: '2026-09-01', visit_count: '1', prescription: '신장분사 1' },
      ],
      selectedTreatmentGroups: ['shinjang'],
    });

    assert.equal(groups[0].key, 'shinjang');
    assert.deepEqual(groups[0].visitSequenceColors, ['#bbf7d0', '#bbf7d0', '#bbf7d0']);
  });

  it('combines all three treatment groups chronologically and splits exactly two selections', () => {
    const logs = [
      { id: 'manual', history_group: 'manual', date: '2026-09-02', prescription: '40분' },
      { id: 'shockwave', history_group: 'shockwave', date: '2026-09-03', prescription: 'F2.5' },
      { id: 'shinjang', history_group: 'shinjang', date: '2026-09-01', prescription: 'F3.0(신장분사DC)' },
    ];
    const combined = buildPatientHistoryLogGroups({
      logs,
      selectedTreatmentGroups: ['shockwave', 'manual', 'shinjang'],
    });
    assert.equal(combined.length, 1);
    assert.equal(combined[0].key, 'all');
    assert.deepEqual(combined[0].logs.map((log) => log.id), [
      'shockwave',
      'manual',
      'shinjang',
    ]);

    const split = buildPatientHistoryLogGroups({
      logs,
      selectedGroupKey: 'manual',
      selectedTreatmentGroups: ['shockwave', 'manual'],
    });
    assert.deepEqual(split.map((group) => group.key), ['manual', 'shockwave']);

    const shinjangOnly = buildPatientHistoryLogGroups({
      logs,
      selectedTreatmentGroups: ['shinjang'],
    });
    assert.deepEqual(shinjangOnly.map((group) => group.key), ['shinjang']);
    assert.deepEqual(shinjangOnly[0].logs.map((log) => log.id), ['shinjang']);
  });

  it('sorts every history order forward or in reverse while keeping recent rows first within a label', () => {
    const logs = [
      { id: 'b-new', history_group: 'shockwave', date: '2026-09-03', prescription: 'B', body_part: 'Shoulder' },
      { id: 'a-old', history_group: 'manual', date: '2026-09-01', prescription: 'A', body_part: 'Knee' },
      { id: 'a-new', history_group: 'shinjang', date: '2026-09-02', prescription: 'A', body_part: 'Lumbar' },
    ];
    const build = (sortOrder) => buildPatientHistoryLogGroups({
      logs,
      selectedTreatmentGroups: ['shockwave', 'manual', 'shinjang'],
      sortOrder,
    })[0].logs.map((log) => log.id);

    assert.deepEqual(build('date'), ['b-new', 'a-new', 'a-old']);
    assert.deepEqual(build('date-reverse'), ['a-old', 'a-new', 'b-new']);
    assert.deepEqual(build('prescription'), ['a-new', 'a-old', 'b-new']);
    assert.deepEqual(build('prescription-reverse'), ['b-new', 'a-new', 'a-old']);
    assert.deepEqual(build('body'), ['a-old', 'a-new', 'b-new']);
    assert.deepEqual(build('body-reverse'), ['b-new', 'a-new', 'a-old']);
  });

  it('tracks treatment filter counts and never lets the final treatment be unchecked', () => {
    const options = buildPatientHistoryTreatmentFilterOptions([
      { history_group: 'shockwave' },
      { history_group: 'shinjang' },
      { history_group: 'shinjang' },
    ]);
    assert.deepEqual(options.map(({ key, count }) => [key, count]), [
      ['shockwave', 1],
      ['manual', 0],
      ['shinjang', 2],
    ]);
    assert.deepEqual(
      togglePatientHistoryTreatmentSelection(['shockwave', 'manual', 'shinjang'], 'manual'),
      ['shockwave', 'shinjang']
    );
    assert.deepEqual(
      togglePatientHistoryTreatmentSelection(['shinjang'], 'shinjang'),
      ['shinjang']
    );
  });

  it('filters by body and prescription together and recalculates both option counts', () => {
    const groups = buildPatientHistoryLogGroups({
      selectedGroupKey: 'manual',
      bodyFilters: { manual: 'shoulder' },
      prescriptionFilters: { manual: '40분' },
      logs: [
        { id: 'manual-1', history_group: 'manual', body_part: 'Shoulder', prescription: '40분' },
        { id: 'manual-2', history_group: 'manual', body_part: 'Shoulder', prescription: '60분' },
        { id: 'manual-3', history_group: 'manual', body_part: 'Lumbar', prescription: '40분' },
        { id: 'manual-4', history_group: 'manual', body_part: 'Lumbar', prescription: '30분' },
        { id: 'manual-5', history_group: 'manual', body_part: '', prescription: '' },
      ],
    });

    assert.deepEqual(groups[0].logs.map((log) => log.id), ['manual-1']);
    assert.deepEqual(groups[0].activeBodyFilters, ['shoulder']);
    assert.deepEqual(groups[0].activePrescriptionFilters, ['40분']);
    assert.deepEqual(
      groups[0].bodyFilterOptions.map(({ label, count }) => [label, count]),
      [
        ['전체', 2],
        ['Shoulder', 1],
        ['Lumbar', 1],
        ['부위 없음', 0],
      ]
    );
    assert.deepEqual(
      groups[0].prescriptionFilterOptions.map(({ label, count }) => [label, count]),
      [
        ['전체', 2],
        ['40분', 1],
        ['60분', 1],
        ['30분', 0],
        ['처방 없음', 0],
      ]
    );
  });

  it('combines checked values within each filter and intersects body with prescription', () => {
    const groups = buildPatientHistoryLogGroups({
      selectedGroupKey: 'manual',
      bodyFilters: { manual: ['shoulder', 'lumbar'] },
      prescriptionFilters: { manual: ['40분', '60분'] },
      logs: [
        { id: 'manual-1', history_group: 'manual', body_part: 'Shoulder', prescription: '40분' },
        { id: 'manual-2', history_group: 'manual', body_part: 'Shoulder', prescription: '60분' },
        { id: 'manual-3', history_group: 'manual', body_part: 'Lumbar', prescription: '40분' },
        { id: 'manual-4', history_group: 'manual', body_part: 'Lumbar', prescription: '30분' },
        { id: 'manual-5', history_group: 'manual', body_part: 'Knee', prescription: '40분' },
      ],
    });

    assert.deepEqual(groups[0].logs.map((log) => log.id), [
      'manual-1',
      'manual-2',
      'manual-3',
    ]);
    assert.deepEqual(groups[0].activeBodyFilters, ['shoulder', 'lumbar']);
    assert.deepEqual(groups[0].activePrescriptionFilters, ['40분', '60분']);
    assert.deepEqual(
      groups[0].bodyFilterOptions.map(({ label, count }) => [label, count]),
      [
        ['전체', 4],
        ['Shoulder', 2],
        ['Lumbar', 1],
        ['Knee', 1],
      ]
    );
    assert.deepEqual(
      groups[0].prescriptionFilterOptions.map(({ label, count }) => [label, count]),
      [
        ['전체', 4],
        ['40분', 2],
        ['60분', 1],
        ['30분', 1],
      ]
    );
  });

  it('orders body and prescription checkbox options by their newest history date', () => {
    const groups = buildPatientHistoryLogGroups({
      selectedGroupKey: 'manual',
      logs: [
        { id: 'older', date: '2026-05-10', history_group: 'manual', body_part: 'Shoulder', prescription: '40분' },
        { id: 'newer', date: '2026-08-10', history_group: 'manual', body_part: 'Knee', prescription: '60분' },
        { id: 'middle', date: '2026-07-10', history_group: 'manual', body_part: 'Lumbar', prescription: '30분' },
        { id: 'newest', date: '2026-09-10', history_group: 'manual', body_part: 'Shoulder', prescription: '40분' },
      ],
    });

    assert.deepEqual(
      groups[0].bodyFilterOptions.map(({ label }) => label),
      ['전체', 'Shoulder', 'Knee', 'Lumbar']
    );
    assert.deepEqual(
      groups[0].prescriptionFilterOptions.map(({ label }) => label),
      ['전체', '40분', '60분', '30분']
    );
  });

  it('groups legacy spaced and compact preset labels into one body filter', () => {
    const groups = buildPatientHistoryLogGroups({
      selectedGroupKey: 'shockwave',
      logs: [
        { id: 'legacy', date: '2026-08-10', history_group: 'shockwave', body_part: 'Rt. 석회성 건염(M6521)' },
        { id: 'compact', date: '2026-08-11', history_group: 'shockwave', body_part: 'Rt. 석회성건염(M6521)' },
      ],
    });

    assert.deepEqual(
      groups[0].bodyFilterOptions.map(({ label, count }) => [label, count]),
      [['전체', 2], ['Rt. 석회성건염(M6521)', 2]]
    );
  });

  it('toggles checkbox selections and uses all as a reset', () => {
    assert.deepEqual(togglePatientHistoryFilterSelection(undefined, 'shoulder'), ['shoulder']);
    assert.deepEqual(togglePatientHistoryFilterSelection(['shoulder'], 'lumbar'), ['shoulder', 'lumbar']);
    assert.deepEqual(togglePatientHistoryFilterSelection(['shoulder', 'lumbar'], 'shoulder'), ['lumbar']);
    assert.deepEqual(togglePatientHistoryFilterSelection(['lumbar'], '__all__'), []);
  });

  it('allocates more filter width to the section with more option content', () => {
    const bodyWeight = getPatientHistoryFilterWidthWeight([
      { label: '전체', count: 3 },
      { label: '어깨', count: 3 },
    ]);
    const prescriptionWeight = getPatientHistoryFilterWidthWeight([
      { label: '전체', count: 3 },
      { label: 'F2.5', count: 1 },
      { label: 'F2.5(본인)', count: 1 },
      { label: 'F3.0', count: 1 },
    ]);

    assert.ok(prescriptionWeight > bodyWeight);
    assert.equal(getPatientHistoryFilterWidthWeight([]), 1);
  });

  it('returns stable modal sizing for single and split layouts', () => {
    assert.equal(getPatientHistoryModalLayout(1).maxWidth, 1119);
    assert.equal(getPatientHistoryModalLayout(1).width, 'min(calc(85% + 282px), calc(100vw - 24px))');
    assert.equal(getPatientHistoryModalLayout(2).maxWidth, 2210);
    assert.equal(getPatientHistoryModalLayout(2).width, 'min(calc(100% + 564px), calc(100vw - 24px))');
    const combinedLayout = getPatientHistoryModalLayout([{ key: 'all' }]);
    const shinjangLayout = getPatientHistoryModalLayout([{ key: 'shinjang' }]);
    assert.equal(combinedLayout.maxWidth, 1209);
    assert.equal(combinedLayout.width, 'min(calc(95% + 282px), calc(100vw - 24px))');
    assert.equal(shinjangLayout.maxWidth, 1137);
    assert.equal(shinjangLayout.width, 'min(calc(85% + 282px), calc(100vw - 24px))');
    const columnWidths = getPatientHistoryColumnWidths(1);
    const combinedColumnWidths = getPatientHistoryColumnWidths(1, true);
    const shinjangColumnWidths = getPatientHistoryColumnWidths(1, false, 'shinjang');
    assert.ok(
      Math.abs(
        columnWidths
          .reduce((sum, width) => sum + Number.parseFloat(width), 0) - 100
      ) < 0.0001
    );
    assert.deepEqual(
      getPatientHistoryColumnWidths(2),
      getPatientHistoryColumnWidths(1)
    );
    assert.equal(combinedColumnWidths.length, columnWidths.length + 1);
    assert.ok(
      Math.abs(
        combinedColumnWidths
          .reduce((sum, width) => sum + Number.parseFloat(width), 0) - 100
      ) < 0.0001
    );

    const projectedWidths = columnWidths
      .map((width) => (Number.parseFloat(width) / 100) * getPatientHistoryModalLayout(1).maxWidth);
    const combinedProjectedWidths = combinedColumnWidths
      .map((width) => (Number.parseFloat(width) / 100) * combinedLayout.maxWidth);
    assert.ok(projectedWidths[1] >= (735 * 0.114) * 1.15);
    assert.ok(projectedWidths[2] >= 735 * 0.078);
    assert.ok(projectedWidths[3] >= (770 * 0.108) * 1.1);
    assert.ok(projectedWidths[5] >= (780 * 0.2183) * 1.1);
    assert.equal(columnWidths.length, 12);
    assert.ok(projectedWidths[7] >= 63 && projectedWidths[7] <= 65);
    assert.ok(projectedWidths[8] >= 107 && projectedWidths[8] <= 109);
    assert.ok(projectedWidths[9] >= 109 && projectedWidths[9] <= 111);
    assert.ok(projectedWidths[10] >= 735 * 0.069);
    assert.ok(projectedWidths[11] >= (780 * 0.0363) * 1.1);
    assert.ok(projectedWidths[11] < (780 * 0.0363) * 1.11);
    assert.ok(combinedProjectedWidths[4] >= projectedWidths[3] * 1.319);
    assert.ok(combinedProjectedWidths[4] <= projectedWidths[3] * 1.321);
    assert.ok(Math.abs(combinedProjectedWidths[2] - projectedWidths[1]) < 0.2);

    const shinjangProjectedWidths = shinjangColumnWidths.map(
      (width) => (Number.parseFloat(width) / 100) * shinjangLayout.maxWidth
    );
    assert.ok(shinjangProjectedWidths[3] >= projectedWidths[3] * 1.19);
    assert.ok(shinjangProjectedWidths[3] <= projectedWidths[3] * 1.21);
    assert.ok(Math.abs(shinjangProjectedWidths[1] - projectedWidths[1]) < 0.2);
  });

  it('uses each configured prescription color in the patient history list', () => {
    const colorMap = {
      'F2.5': '#2563eb',
      'F2.5(본인)': '#db2777',
    };

    assert.equal(getPatientHistoryPrescriptionColor('F2.5', colorMap), '#2563eb');
    assert.equal(getPatientHistoryPrescriptionColor('F 2.5(본인)', colorMap), '#db2777');
    assert.equal(
      getPatientHistoryPrescriptionColor('색상 미설정', colorMap),
      'var(--text-primary, #1f2937)'
    );
  });

  it('parses a patient-history date into a local schedule navigation target', () => {
    const target = getPatientHistoryScheduleNavigationTarget({
      date: '2026-08-31',
      scheduler_cell_key: '2026:08:1:2:3:4',
    });

    assert.deepEqual(
      { year: target.year, month: target.month, day: target.day },
      { year: 2026, month: 8, day: 31 }
    );
    assert.equal(target.date.getFullYear(), 2026);
    assert.equal(target.date.getMonth(), 7);
    assert.equal(target.date.getDate(), 31);
    assert.deepEqual(target.cell, { w: 1, d: 2, r: 3, c: 4 });
    assert.deepEqual(
      getPatientHistoryScheduleNavigationTarget({
        id: 'draft-2-3-4-5',
        type: 'draft',
        date: '2026-08-31',
        schedule_cell_key: '2-3-4-5',
      })?.cell,
      { w: 2, d: 3, r: 4, c: 5 }
    );
    assert.equal(
      getPatientHistoryScheduleNavigationTarget({
        date: '2026-08-31',
        scheduler_cell_key: '2026:07:1:2:3:4',
      })?.cell,
      null
    );
    assert.equal(getPatientHistoryScheduleNavigationTarget('2026-02-30'), null);
    assert.equal(getPatientHistoryScheduleNavigationTarget('날짜 없음'), null);
  });
});

describe('shockwave hover tooltip model', () => {
  const cellKey = (weekIdx, dayIdx, rowIdx, colIdx) => (
    `${weekIdx}-${dayIdx}-${rowIdx}-${colIdx}`
  );

  it('keeps cell details and memo formatting in the extracted helper', () => {
    const text = buildShockwaveHoverTooltipText({
      hoverCell: {
        weekIdx: 0,
        dayIdx: 1,
        rowIdx: 2,
        colIdx: 0,
        slotInfo: { label: '10:00' },
        staffBlockRule: { keyword: '연차' },
      },
      renderMemos: {
        '0-1-2-0': {
          content: '100/홍길동(2)',
          prescription: 'F2.5',
          body_part: 'Rt. Shoulder',
          merge_span: {
            rowSpan: 2,
            colSpan: 1,
            mergedInto: null,
            meta: { memo_list: ['첫 메모', '둘째 메모'] },
          },
        },
      },
      cellKey,
      getReservationTimeForMemo: () => '10:00',
    });

    assert.equal(
      text,
      [
        '⏱ 10:00',
        '👤 100/홍길동(2)',
        '근무표: 연차',
        '💊 처방: F2.5',
        '🦴 부위: Rt. Shoulder',
        '📝 메모:',
        '  • 첫 메모',
        '  • 둘째 메모',
      ].join('\n')
    );
  });

  it('puts bulleted insurance usage and renewal after the body-part and memo details', () => {
    const text = buildShockwaveHoverTooltipText({
      hoverCell: { weekIdx: 0, dayIdx: 1, rowIdx: 2, colIdx: 0, slotInfo: { label: '10:00' } },
      renderMemos: { '0-1-2-0': { content: '100/가상환자(2)', prescription: '신장분사1', body_part: 'Lt. Knee', merge_span: { meta: { memo_list: ['메모1', '메모2'] } } } },
      cellKey, getReservationTimeForMemo: () => '10:00',
      insuranceUsage: { category: 'manual', count: 4, periodEnd: '2027-01-01' },
    });
    assert.ok(text.indexOf('🦴 부위:') < text.indexOf('📝 메모:'));
    assert.ok(text.indexOf('메모2') < text.indexOf('• 실비소진: 도수치료 4/15회'));
    assert.ok(text.endsWith('• 갱신 일자: 2027-01-01'));
  });

  it('hides shinjang insurance details when there is no linked treatment history', () => {
    const text = buildShockwaveHoverTooltipText({
      hoverCell: { weekIdx: 0, dayIdx: 1, rowIdx: 2, colIdx: 0, slotInfo: { label: '10:00' } },
      renderMemos: { '0-1-2-0': { content: '100/가상환자', prescription: '신장분사1', merge_span: { meta: { memo_list: ['메모 유지'] } } } },
      cellKey, getReservationTimeForMemo: () => '10:00',
      insuranceUsage: { category: 'manual', count: 0, periodEnd: '2027-01-01', isShinjang: true, hasHistory: false },
    });
    assert.ok(text.includes('메모 유지'));
    assert.ok(!text.includes('실비소진'));
    assert.ok(!text.includes('갱신 일자'));
  });

  it('shows shockwave insurance usage and renewal date for shinjang C tooltip when linked history exists', () => {
    const text = buildShockwaveHoverTooltipText({
      hoverCell: { weekIdx: 0, dayIdx: 1, rowIdx: 2, colIdx: 0, slotInfo: { label: '10:00' } },
      renderMemos: { '0-1-2-0': { content: '100/가상환자(2)', prescription: '신장분사C', body_part: '척추' } },
      cellKey, getReservationTimeForMemo: () => '10:00',
      insuranceUsage: {
        category: 'shockwave',
        count: 2,
        bodyParts: [{ key: '척추', label: '척추', count: 2, limit: 6 }],
        periodEnd: '2027-09-01',
        isShinjang: true,
        hasHistory: true,
      },
    });
    assert.ok(text.includes('• 실비소진: 충격파 2회(척추 2/6)'));
    assert.ok(text.includes('• 갱신 일자: 2027-09-01'));
  });

  it('keeps selected range time and duration formatting', () => {
    const selectedKey = '0-1-2-0';
    const text = buildShockwaveHoverTooltipText({
      hoverCell: {
        weekIdx: 0,
        dayIdx: 1,
        rowIdx: 2,
        colIdx: 0,
        slotInfo: { label: '10:00' },
        selectionInfo: {
          w: 0,
          d: 1,
          minRow: 2,
          maxRow: 3,
        },
      },
      renderMemos: {
        [selectedKey]: { content: '200/김환자(1)' },
      },
      selectedKeys: new Set([selectedKey]),
      cellKey,
      getTimeSlotsForDay: () => [
        { idx: 2, time: '10:00' },
        { idx: 3, time: '10:30' },
      ],
      getReservationTimeForMemo: () => '10:00',
      slotMinutes: 30,
    });

    assert.equal(text, '⏱ 10:00 ~ 11:00 (총 1시간)\n👤 200/김환자(1)');
  });

  it('uses compact preset labels in scheduler cell hover details', () => {
    const text = buildShockwaveHoverTooltipText({
      hoverCell: {
        weekIdx: 0,
        dayIdx: 1,
        rowIdx: 2,
        colIdx: 0,
        slotInfo: { label: '10:00' },
      },
      renderMemos: {
        '0-1-2-0': {
          content: '100/홍길동(2)',
          body_part: 'Rt. 석회성 건염(M6521), 외측 상과염(M771)',
        },
      },
      cellKey,
      getReservationTimeForMemo: () => '10:00',
    });

    assert.match(text, /🦴 부위: Rt\. 석회성건염\(M6521\), 외측상과염\(M771\)/);
  });
});
