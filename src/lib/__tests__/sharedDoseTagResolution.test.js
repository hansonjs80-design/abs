import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getMatchingPrescriptionsForConfiguredDoseTag,
  getPrescriptionFromConfiguredDoseTag,
  getPrescriptionScheduleSettings,
  getScheduleItemTreatmentGroup,
} from '../prescriptionScheduleSettings.js';
import { setMonthlyShinjangSpraySettings } from '../settlementSettings.js';
import { buildManualTherapyAutoMergePayload } from '../scheduleManualTherapyAutoMergeUtils.js';
import { resolveLoadedSchedulePrescription } from '../scheduleLoadedPrescriptionUtils.js';
import { collectCompletedShockwaveScheduleRowsForMonth } from '../shockwaveSyncUtils.js';
import { collectCompletedManualScheduleRowsForMonth } from '../manualTherapyUtils.js';
import { normalizeManualTherapyLogRows } from '../manualTherapyLogUtils.js';
import { isShinjangSprayPrescription, mergeShinjangSprayLogs } from '../shinjangSprayStatsUtils.js';
import { buildCombinedStatsMonthSummary } from '../combinedStatsUtils.js';
import { TREATMENT_COMPLETE_BG } from '../schedulerUtils.js';

function createSharedTagSettings() {
  const base = {
    interval_minutes: 10,
    time_label_interval_minutes: 20,
    prescriptions: ['F/R', '집중충격파'],
    prescription_prices: {
      'F/R': 80000,
      집중충격파: 100000,
      도수40분: 120000,
      도수60분: 180000,
    },
    incentive_percentage: 10,
    dose_tags: { 집중충격파: '40' },
    duration_minutes: { 'F/R': 20, 집중충격파: 20 },
    manual_therapy_prescriptions: ['도수40분', '도수60분'],
    manual_therapy_incentive_percentage: 20,
    manual_therapy_dose_tags: { 도수40분: '40', 도수60분: '60' },
    manual_therapy_duration_minutes: { 도수40분: 40, 도수60분: 60 },
  };
  const monthly_settlement_settings = setMonthlyShinjangSpraySettings(
    base,
    2026,
    11,
    {
      prescriptions: ['신장분사 1', '신장분사 2'],
      prescription_prices: { '신장분사 1': 50000, '신장분사 2': 70000 },
      prescription_incentive_percentages: { '신장분사 1': 7, '신장분사 2': 15 },
      dose_tags: { '신장분사 1': '40' },
      duration_minutes: { '신장분사 1': 20, '신장분사 2': 20 },
    }
  );
  return {
    ...base,
    monthly_settlement_settings,
  };
}

describe('공유 태그(예: 충격파·신장분사·도수 모두 40 태그 사용) 이전 처방 참조 및 통계 분리', () => {
  it('동일한 40 태그가 설정된 경우 환자의 이전 처방 이력을 우선 참조해 처방을 결정한다', () => {
    const settings = createSharedTagSettings();

    const matches = getMatchingPrescriptionsForConfiguredDoseTag(
      settings,
      2026,
      11,
      '1234/가상분사40(4)'
    );
    assert.deepEqual(matches, ['집중충격파', '도수40분', '신장분사 1']);

    // 가상분사 환자: 이전 처방이 신장분사 1이고 도수40분 이력이 없는 경우 -> 신장분사 1 유지
    assert.equal(
      getPrescriptionFromConfiguredDoseTag(settings, 2026, 11, '1234/가상분사40(4)', {
        preferredPrescriptions: ['신장분사 1'],
      }),
      '신장분사 1'
    );

    // 이전 처방이 도수40분(또는 레거시 40분)인 환자 -> 도수40분 선택
    assert.equal(
      getPrescriptionFromConfiguredDoseTag(settings, 2026, 11, '5678/가상도수40(2)', {
        preferredPrescriptions: ['도수40분'],
      }),
      '도수40분'
    );
    assert.equal(
      getPrescriptionFromConfiguredDoseTag(settings, 2026, 11, '5678/가상도수40(2)', {
        preferredPrescriptions: ['40분'],
      }),
      '도수40분'
    );

    // 여러 공유 태그 처방을 받은 적이 있으면 가장 최근 처방(배열 앞쪽)을 선택
    assert.equal(
      getPrescriptionFromConfiguredDoseTag(settings, 2026, 11, '9012/가상복합40(5)', {
        preferredPrescriptions: ['신장분사 1', '도수40분'],
      }),
      '신장분사 1'
    );
    assert.equal(
      getPrescriptionFromConfiguredDoseTag(settings, 2026, 11, '9012/가상복합40(5)', {
        preferredPrescriptions: ['집중충격파', '신장분사 1'],
      }),
      '집중충격파'
    );
  });

  it('자동 병합 시 신장분사 1(40 태그, 20분)이 도수40분(40분, 4칸)으로 덮어써지지 않고 고유 처방과 칸 수를 유지한다', () => {
    const settings = createSharedTagSettings();
    const config = getPrescriptionScheduleSettings(settings, 2026, 11);

    const shinjangMerge = buildManualTherapyAutoMergePayload({
      key: '1-1-0-0',
      memos: {},
      currentYear: 2026,
      currentMonth: 11,
      rowCount: 60,
      content: '1234/가상분사40(4)',
      prescription: '신장분사 1',
      durationMinutesMap: config.durationMinutesMap,
      doseTags: config.doseTags,
      slotMinutes: 10,
    });
    assert.equal(shinjangMerge.ok, true);
    assert.equal(shinjangMerge.resolvedPrescription, '신장분사 1');
    assert.equal(shinjangMerge.payload.length, 2);
    assert.equal(shinjangMerge.payload[0].merge_span.rowSpan, 2);
    assert.equal(shinjangMerge.payload[0].prescription, '신장분사 1');

    const manualMerge = buildManualTherapyAutoMergePayload({
      key: '1-1-4-0',
      memos: {},
      currentYear: 2026,
      currentMonth: 11,
      rowCount: 60,
      content: '5678/가상도수40(2)',
      prescription: '도수40분',
      durationMinutesMap: config.durationMinutesMap,
      doseTags: config.doseTags,
      slotMinutes: 10,
    });
    assert.equal(manualMerge.ok, true);
    assert.equal(manualMerge.resolvedPrescription, '도수40분');
    assert.equal(manualMerge.payload.length, 4);
    assert.equal(manualMerge.payload[0].merge_span.rowSpan, 4);
    assert.equal(manualMerge.payload[0].prescription, '도수40분');

    // 단독 태그(60 -> 도수60분)로 직접 변경하면 해당 처방으로 정상 전환
    const switchedTo60 = buildManualTherapyAutoMergePayload({
      key: '1-1-0-0',
      memos: {},
      currentYear: 2026,
      currentMonth: 11,
      rowCount: 60,
      content: '1234/가상분사60(4)',
      prescription: '신장분사 1',
      durationMinutesMap: config.durationMinutesMap,
      doseTags: config.doseTags,
      slotMinutes: 10,
    });
    assert.equal(switchedTo60.ok, true);
    assert.equal(switchedTo60.resolvedPrescription, '도수60분');
    assert.equal(switchedTo60.payload.length, 6);
    assert.equal(switchedTo60.payload[0].merge_span.rowSpan, 6);
  });

  it('월 스케줄 로드 보정 시 명시된 처방을 보존하고 미지정 셀은 이력·병합 칸 수로 구분한다', () => {
    const settings = createSharedTagSettings();

    assert.equal(
      resolveLoadedSchedulePrescription(
        { content: '1234/가상분사40(4)', prescription: '신장분사 1' },
        settings,
        2026,
        11
      ).prescription,
      '신장분사 1'
    );
    assert.equal(
      resolveLoadedSchedulePrescription(
        { content: '1234/가상분사40(5)', prescription: '' },
        settings,
        2026,
        11,
        { preferredPrescriptions: ['신장분사 1'] }
      ).prescription,
      '신장분사 1'
    );
    assert.equal(
      resolveLoadedSchedulePrescription(
        { content: '5678/가상도수40(2)', prescription: '', merge_span: { rowSpan: 4, colSpan: 1, mergedInto: null } },
        settings,
        2026,
        11
      ).prescription,
      '도수40분'
    );
  });

  it('통계 및 결산 집계에서 40 태그를 공유하더라도 충격파·신장분사·도수치료가 절대 서로 섞이지 않는다', () => {
    const settings = createSharedTagSettings();
    const therapists = [{ id: 'sw-1', slot_index: 0, name: '김치료' }];
    const manualTherapists = [{ id: 'mt-1', slot_index: 0, name: '김치료' }];

    // 2026년 11월 2일(월): week 0, day 0 (2026-11-01은 일요일이므로 week 1, day 0 = 2026-11-02)
    const memos = {
      '1-0-0-0': {
        content: '1234/가상분사40(4)',
        prescription: '신장분사 1',
        bg_color: TREATMENT_COMPLETE_BG,
        body_part: '어깨',
        merge_span: { rowSpan: 2, colSpan: 1, mergedInto: null },
      },
      '1-0-1-0': {
        content: '',
        merge_span: { rowSpan: 1, colSpan: 1, mergedInto: '1-0-0-0' },
      },
      '1-0-2-0': {
        content: '5678/가상도수40(2)',
        prescription: '도수40분',
        bg_color: TREATMENT_COMPLETE_BG,
        body_part: '허리',
        merge_span: { rowSpan: 4, colSpan: 1, mergedInto: null },
      },
      '1-0-6-0': {
        content: '9012/가상충격40(3)',
        prescription: '집중충격파',
        bg_color: TREATMENT_COMPLETE_BG,
        body_part: '무릎',
        merge_span: { rowSpan: 2, colSpan: 1, mergedInto: null },
      },
    };

    assert.equal(getScheduleItemTreatmentGroup(memos['1-0-0-0'], settings, 2026, 11), 'shinjang_spray');
    assert.equal(getScheduleItemTreatmentGroup(memos['1-0-2-0'], settings, 2026, 11), 'manual_therapy');
    assert.equal(getScheduleItemTreatmentGroup(memos['1-0-6-0'], settings, 2026, 11), 'shockwave');

    const shockwaveAndShinjangRows = collectCompletedShockwaveScheduleRowsForMonth({
      year: 2026,
      month: 11,
      memos,
      therapists,
      monthlyTherapists: [],
      settings,
      upToToday: false,
    });
    const manualRows = collectCompletedManualScheduleRowsForMonth({
      year: 2026,
      month: 11,
      memos,
      therapists: manualTherapists,
      monthlyTherapists: [],
      settings,
      upToToday: false,
    });

    // 1. 도수치료 로그에는 오직 가상도수(도수40분) 1건만 포함 (가상분사·가상충격 제외)
    assert.equal(manualRows.length, 1);
    assert.equal(manualRows[0].patient_name, '가상도수');
    assert.equal(manualRows[0].prescription, '도수40분');

    // 2. 충격파 테이블 수집분에는 가상분사(신장분사 1)과 가상충격(집중충격파)만 포함되고 도수40분은 절대 포함되지 않음
    assert.deepEqual(
      shockwaveAndShinjangRows.map((row) => ({ name: row.patient_name, prescription: row.prescription })),
      [
        { name: '가상분사', prescription: '신장분사 1' },
        { name: '가상충격', prescription: '집중충격파' },
      ]
    );

    // 3. 충격파 통계 화면 필터에서는 신장분사 1이 제외되어 가상충격(집중충격파) 1건만 집계됨
    const pureShockwaveRows = shockwaveAndShinjangRows.filter(
      (row) => !isShinjangSprayPrescription(row.prescription)
    );
    assert.equal(pureShockwaveRows.length, 1);
    assert.equal(pureShockwaveRows[0].patient_name, '가상충격');
    assert.equal(pureShockwaveRows[0].prescription, '집중충격파');

    // 4. 신장분사 통계(mergeShinjangSprayLogs)에서는 가상분사(신장분사 1) 1건만 집계되고 도수40분·집중충격파는 제외됨
    const shinjangMerged = mergeShinjangSprayLogs({
      shockwaveRows: shockwaveAndShinjangRows,
      manualTherapyRows: manualRows,
      shockwavePrescriptionPrices: { '신장분사 1': 50000, '신장분사 2': 70000 },
      manualTherapyPrescriptionPrices: { '신장분사 1': 50000, '신장분사 2': 70000 },
    });
    assert.equal(shinjangMerged.length, 1);
    assert.equal(shinjangMerged[0].patient_name, '가상분사');
    assert.equal(shinjangMerged[0].prescription, '신장분사 1');

    // 5. 전체 통계(CombinedStatsPage) 월별 합산에서도 세 항목이 각각 정확히 1건씩 완전히 분리 집계됨
    const combinedSummary = buildCombinedStatsMonthSummary({
      year: 2026,
      month: 11,
      shockwaveRows: shockwaveAndShinjangRows,
      manualTherapyRows: manualRows,
      shockwaveTherapists: therapists,
      manualTherapists,
      settings,
      isAdmin: true,
    });
    assert.equal(combinedSummary.treatmentTotals.shockwave.count, 1);
    assert.equal(combinedSummary.treatmentTotals.shockwave.amount, 100000);
    assert.equal(combinedSummary.treatmentTotals.shinjang_spray.count, 1);
    assert.equal(combinedSummary.treatmentTotals.shinjang_spray.amount, 50000);
    assert.equal(combinedSummary.treatmentTotals.manual_therapy.count, 1);
    assert.equal(combinedSummary.treatmentTotals.manual_therapy.amount, 120000);

    // 6. 혹시 과거 도수 로그에 신장분사 1 스케줄 셀과 연결된 잔여 행이 남아 있어도 도수 통계 정규화에서 제거됨
    const cleanedManualRows = normalizeManualTherapyLogRows(
      [
        ...manualRows,
        {
          id: 'stale-manual-row',
          scheduler_cell_key: '2026:11:1:0:0:0',
          date: '2026-11-02',
          patient_name: '가상분사40',
          prescription: '도수40분',
          prescription_count: 1,
          source: 'scheduler',
        },
      ],
      ['도수40분', '도수60분'],
      {
        memos,
        year: 2026,
        month: 11,
        settings,
        scheduleAuthoritative: false,
      }
    );
    assert.equal(cleanedManualRows.length, 1);
    assert.equal(cleanedManualRows[0].patient_name, '가상도수');
  });
});
