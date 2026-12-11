import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getEffectiveShinjangSpraySettings,
  setMonthlyShinjangSpraySettings,
} from '../settlementSettings.js';
import {
  filterShinjangSprayRowsByIncentiveRate,
  getShinjangSprayPrescriptionsByIncentiveRate,
} from '../shinjangSprayStatsUtils.js';
import {
  buildCryoAdjustedPrescriptionPrices,
  buildManualTherapySettlementSummary,
} from '../shockwaveStatsCountUtils.js';
import { buildCombinedStatsMonthSummary } from '../combinedStatsUtils.js';
import { buildPatientAverageStats } from '../patientAverageVisitsUtils.js';

function createTestSettings() {
  const base = {
    prescriptions: ['F/R', '집중충격파'],
    prescription_prices: {
      'F/R': 80000,
      집중충격파: 100000,
      도수40분: 120000,
      도수60분: 180000,
    },
    incentive_percentage: 7,
    manual_therapy_prescriptions: ['도수40분', '도수60분'],
    manual_therapy_incentive_percentage: 15,
  };
  const monthly_settlement_settings = setMonthlyShinjangSpraySettings(
    base,
    2026,
    11,
    {
      prescriptions: ['신장분사 7%', '신장분사 15%C'],
      prescription_prices: { '신장분사 7%': 50000, '신장분사 15%C': 100000 },
      prescription_incentive_percentages: { '신장분사 7%': 7, '신장분사 15%C': 15 },
      cryo_prescriptions: ['신장분사 15%C'],
      cryo_prices: { '신장분사 15%C': 20000 },
    }
  );
  return {
    ...base,
    monthly_settlement_settings,
  };
}

describe('도수 신장분사 15% 적용 및 크라이오 차감', () => {
  it('신장분사 인센티브 15% 처방만 추출해 도수 결산 및 크라이오 차감 적용/비적용을 정확히 계산한다', () => {
    const settings = createTestSettings();
    const spraySettings = getEffectiveShinjangSpraySettings(settings, 2026, 11);
    const shockwaveRows = [
      { id: 'sw-1', date: '2026-11-02', patient_name: '김충격*', chart_number: '1001', therapist_name: '김치료', prescription: 'F/R', prescription_count: 1 },
      { id: 'sj-7', date: '2026-11-02', patient_name: '이칠퍼*', chart_number: '1002', therapist_name: '김치료', prescription: '신장분사 7%', prescription_count: 1 },
      { id: 'sj-15', date: '2026-11-03', patient_name: '박십오*', chart_number: '1003', therapist_name: '김치료', prescription: '신장분사 15%C', prescription_count: 1 },
    ];
    const manualRows = [
      { id: 'mt-1', date: '2026-11-02', patient_name: '최도수', chart_number: '1004', therapist_name: '김치료', prescription: '도수40분', prescription_count: 1 },
    ];

    assert.deepEqual(
      getShinjangSprayPrescriptionsByIncentiveRate(spraySettings, 15),
      ['신장분사 15%C']
    );

    const shinjang15 = filterShinjangSprayRowsByIncentiveRate({
      shockwaveRows,
      manualTherapyRows: manualRows,
      spraySettings,
      targetRate: 15,
    });
    assert.equal(shinjang15.rows.length, 1);
    assert.equal(shinjang15.rows[0].patient_name, '박십오*');

    const mergedRows = [...manualRows, ...shinjang15.rows];
    const mergedPrescriptions = ['도수40분', '신장분사 15%C'];
    const basePrices = { 도수40분: 120000, '신장분사 15%C': 100000 };
    const cryoAdjustedPrices = buildCryoAdjustedPrescriptionPrices({
      prescriptionPrices: basePrices,
      cryoPrescriptions: ['신장분사 15%C'],
      cryoPrices: { '신장분사 15%C': 20000 },
    });

    const withoutCryo = buildManualTherapySettlementSummary({
      rows: mergedRows,
      prescriptions: mergedPrescriptions,
      therapists: [{ id: 't1', name: '김치료' }],
      prescriptionPrices: basePrices,
      incentivePercentage: 15,
      prescriptionIncentivePercentages: { '신장분사 15%C': 15 },
    });
    assert.equal(withoutCryo.grandTotalCount, 2);
    assert.equal(withoutCryo.grandAmount, 220000);
    assert.equal(withoutCryo.grandIncentive, 33000);

    const withCryo = buildManualTherapySettlementSummary({
      rows: mergedRows,
      prescriptions: mergedPrescriptions,
      therapists: [{ id: 't1', name: '김치료' }],
      prescriptionPrices: cryoAdjustedPrices,
      incentivePercentage: 15,
      prescriptionIncentivePercentages: { '신장분사 15%C': 15 },
    });
    assert.equal(withCryo.grandTotalCount, 2);
    assert.equal(withCryo.grandAmount, 200000);
    assert.equal(withCryo.grandIncentive, 30000);
  });
});

describe('전체 통계 전체 결산 신장분사 적용 (충격파 7% / 도수 15%)', () => {
  it('충격파는 신장분사 7%만, 도수치료는 신장분사 15%만 합산하고 크라이오 차감 적용/비적용을 반영한다', () => {
    const settings = createTestSettings();
    const therapists = [{ id: 't1', slot_index: 0, name: '김치료' }];
    const shockwaveRows = [
      { id: 'sw-1', date: '2026-11-02', patient_name: '김충격*', chart_number: '1001', therapist_name: '김치료', prescription: 'F/R', prescription_count: 1 },
      { id: 'sj-7', date: '2026-11-02', patient_name: '이칠퍼*', chart_number: '1002', therapist_name: '김치료', prescription: '신장분사 7%', prescription_count: 1 },
      { id: 'sj-15', date: '2026-11-03', patient_name: '박십오*', chart_number: '1003', therapist_name: '김치료', prescription: '신장분사 15%C', prescription_count: 1 },
    ];
    const manualTherapyRows = [
      { id: 'mt-1', date: '2026-11-02', patient_name: '최도수', chart_number: '1004', therapist_name: '김치료', prescription: '도수40분', prescription_count: 1 },
    ];

    const withCryo = buildCombinedStatsMonthSummary({
      year: 2026,
      month: 11,
      shockwaveRows,
      manualTherapyRows,
      shockwaveTherapists: therapists,
      manualTherapists: therapists,
      settings,
      isAdmin: true,
      applyCryoDeduction: true,
    });

    // 순수 충격파: F/R 1건 (80,000원, 신환 1명)
    assert.equal(withCryo.recentTreatments.shockwave.count, 1);
    assert.equal(withCryo.recentTreatments.shockwave.amount, 80000);
    assert.equal(withCryo.recentTreatments.shockwave.newPatientCount, 1);

    // 충격파 + 신장분사 7%: 2건 (80,000 + 50,000 = 130,000원, 신환 2명)
    assert.equal(withCryo.recentTreatmentsWithShinjang.shockwave.count, 2);
    assert.equal(withCryo.recentTreatmentsWithShinjang.shockwave.amount, 130000);
    assert.equal(withCryo.recentTreatmentsWithShinjang.shockwave.newPatientCount, 2);

    // 도수 + 신장분사 15% (크라이오 차감 적용): 2건 (120,000 + 80,000 = 200,000원, 신환 1명)
    assert.equal(withCryo.recentTreatmentsWithShinjang.manual_therapy.count, 2);
    assert.equal(withCryo.recentTreatmentsWithShinjang.manual_therapy.amount, 200000);
    assert.equal(withCryo.recentTreatmentsWithShinjang.manual_therapy.newPatientCount, 1);

    const withoutCryo = buildCombinedStatsMonthSummary({
      year: 2026,
      month: 11,
      shockwaveRows,
      manualTherapyRows,
      shockwaveTherapists: therapists,
      manualTherapists: therapists,
      settings,
      isAdmin: true,
      applyCryoDeduction: false,
    });

    // 도수 + 신장분사 15% (크라이오 차감 비적용): 2건 (120,000 + 100,000 = 220,000원)
    assert.equal(withoutCryo.recentTreatmentsWithShinjang.manual_therapy.amount, 220000);
  });
});

describe('환자당 평균 치료 횟수 통계 (달별·기간별·연별 + 신장분사 적용)', () => {
  it('고유 환자 기준으로 달별·기간별·연별 평균 횟수를 계산하고 신장분사 적용 시 동일 환자를 중복 집계하지 않는다', () => {
    const settings = createTestSettings();
    const shockwaveRows = [
      // 환자 A (1001): 충격파 2회 + 신장분사 7% 2회 (2026-11)
      { id: '1', date: '2026-11-01', patient_name: '환자A', chart_number: '1001', prescription: 'F/R', prescription_count: 1 },
      { id: '2', date: '2026-11-05', patient_name: '환자A', chart_number: '1001', prescription: 'F/R', prescription_count: 1 },
      { id: '3', date: '2026-11-07', patient_name: '환자A', chart_number: '1001', prescription: '신장분사 7%', prescription_count: 1 },
      { id: '4', date: '2026-11-10', patient_name: '환자A', chart_number: '1001', prescription: '신장분사 7%', prescription_count: 1 },
      // 환자 B (1002): 충격파 4회 (2026-11)
      { id: '5', date: '2026-11-02', patient_name: '환자B', chart_number: '1002', prescription: 'F/R', prescription_count: 4 },
      // 환자 C (1003): 신장분사 15%C 3회 (2026-11)
      { id: '6', date: '2026-11-04', patient_name: '환자C', chart_number: '1003', prescription: '신장분사 15%C', prescription_count: 3 },
      // 2025년 데이터
      { id: '7', date: '2025-10-10', patient_name: '환자D', chart_number: '1004', prescription: 'F/R', prescription_count: 2 },
    ];
    const manualTherapyRows = [
      // 환자 C (1003): 도수40분 1회 (2026-11)
      { id: 'm1', date: '2026-11-03', patient_name: '환자C', chart_number: '1003', prescription: '도수40분', prescription_count: 1 },
    ];

    // 1. 달별 (2026년, 신장분사 미적용)
    const monthlyBase = buildPatientAverageStats({
      shockwaveRows,
      manualTherapyRows,
      settings,
      isAdmin: true,
      mode: 'monthly',
      year: 2026,
      includeShinjangInShockwave: false,
      includeShinjangInManual: false,
    });
    const novBase = monthlyBase.buckets.find((b) => b.key === '2026-11');
    assert.equal(novBase.shockwave.totalSessions, 6);
    assert.equal(novBase.shockwave.uniquePatients, 2);
    assert.equal(novBase.shockwave.averageVisits, 3);
    assert.equal(novBase.manual_therapy.totalSessions, 1);
    assert.equal(novBase.manual_therapy.uniquePatients, 1);
    assert.equal(novBase.manual_therapy.averageVisits, 1);
    assert.equal(novBase.shinjang_spray.totalSessions, 5);
    assert.equal(novBase.shinjang_spray.uniquePatients, 2);
    assert.equal(novBase.shinjang_spray.averageVisits, 2.5);

    // 2. 달별 (2026년, 충격파 신장분사 7% 적용 + 도수 신장분사 15% 적용)
    const monthlyWithShinjang = buildPatientAverageStats({
      shockwaveRows,
      manualTherapyRows,
      settings,
      isAdmin: true,
      mode: 'monthly',
      year: 2026,
      includeShinjangInShockwave: true,
      includeShinjangInManual: true,
    });
    const novMerged = monthlyWithShinjang.buckets.find((b) => b.key === '2026-11');
    // 충격파 + 신장분사 7%: 환자A(2+2=4) + 환자B(4) = 8건 / 2명 = 4.00회 (환자A 중복 카운트 안 됨)
    assert.equal(novMerged.shockwave.totalSessions, 8);
    assert.equal(novMerged.shockwave.uniquePatients, 2);
    assert.equal(novMerged.shockwave.averageVisits, 4);
    // 도수 + 신장분사 15%: 환자C(1+3=4) = 4건 / 1명 = 4.00회 (환자C 중복 카운트 안 됨)
    assert.equal(novMerged.manual_therapy.totalSessions, 4);
    assert.equal(novMerged.manual_therapy.uniquePatients, 1);
    assert.equal(novMerged.manual_therapy.averageVisits, 4);

    // 3. 연별 (2025, 2026 모두 집계)
    const yearly = buildPatientAverageStats({
      shockwaveRows,
      manualTherapyRows,
      settings,
      isAdmin: true,
      mode: 'yearly',
      year: 2026,
      includeShinjangInShockwave: false,
      includeShinjangInManual: false,
    });
    assert.deepEqual(yearly.buckets.map((b) => b.key), ['2026', '2025']);
    assert.equal(yearly.buckets.find((b) => b.key === '2025').shockwave.averageVisits, 2);
    assert.equal(yearly.overall.shockwave.totalSessions, 8);
    assert.equal(yearly.overall.shockwave.uniquePatients, 3);
  });
});
