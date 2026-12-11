import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildNewPatientsSummary } from '../newPatientsSummaryUtils.js';
import { buildPatientAverageStats } from '../patientAverageVisitsUtils.js';

describe('newPatientsSummaryUtils', () => {
  const therapists = [
    { id: 't1', name: '주한솔' },
    { id: 't2', name: '신수민' },
  ];

  it('counts follow-up visits across other therapists, prescription tags, and missing visit_count', () => {
    const logs = [
      {
        id: '1',
        date: '2026-12-05',
        patient_name: '이경수*',
        chart_number: '1001',
        therapist_name: '주한솔',
        body_part: 'Rt. 경추근막통증(M79180)',
        visit_count: '1',
        prescription: 'F/R',
        prescription_count: 1,
      },
      {
        id: '2',
        date: '2026-12-09',
        patient_name: '이경수',
        chart_number: '1001',
        therapist_name: '신수민',
        body_part: 'Rt. 경추근막통증(M79180)',
        visit_count: '2',
        prescription: 'F/R',
        prescription_count: 1,
      },
      {
        id: '3',
        date: '2026-12-03',
        patient_name: '홍수정*',
        chart_number: '1002',
        therapist_name: '주한솔',
        body_part: '요추',
        visit_count: '1',
        prescription: 'F/R',
        prescription_count: 1,
      },
      {
        id: '4',
        date: '2026-12-08',
        patient_name: '홍수정 c',
        chart_number: '',
        therapist_name: '주한솔',
        body_part: '요추',
        visit_count: '-',
        prescription: 'F/R',
        prescription_count: 1,
      },
    ];

    const summary = buildNewPatientsSummary({ logs, displayTherapists: therapists });
    const joo = summary.byTherapist.find((item) => item.therapist.name === '주한솔');
    assert.equal(joo.totalCount, 2);

    const lee = joo.patients.find((p) => p.patientName === '이경수*');
    const hong = joo.patients.find((p) => p.patientName === '홍수정*');
    assert.equal(lee.visitLabel, '2회');
    assert.equal(hong.visitLabel, '2회');
  });

  it('upgrades visitCountDisplay leading number when effectiveVisitCount is higher', () => {
    const logs = [
      {
        id: '10',
        date: '2026-12-03',
        patient_name: '홍수정*',
        chart_number: '2001',
        therapist_name: '주한솔',
        body_part: '요추',
        visit_count: '1',
        prescription: 'F/R',
        prescription_count: 1,
      },
      {
        id: '11',
        date: '2026-12-07',
        patient_name: '홍수정',
        chart_number: '2001',
        therapist_name: '주한솔',
        body_part: '요추',
        visit_count: '1',
        prescription: '신장분사1',
        prescription_count: 1,
      },
    ];

    const summary = buildNewPatientsSummary({
      logs,
      displayTherapists: therapists,
      visitCountDisplay: { '11': '1회(신장1회)' },
    });
    const joo = summary.byTherapist.find((item) => item.therapist.name === '주한솔');
    assert.equal(joo.patients[0].visitLabel, '2회(신장1회)');
  });
});

describe('patientAverageVisitsUtils bucketAverage', () => {
  it('computes monthly bucket average alongside cumulative overall average', () => {
    const shockwaveRows = [
      { id: 1, date: '2026-04-02', patient_name: '김철수', chart_number: '1', prescription: 'F/R', prescription_count: 1 },
      { id: 2, date: '2026-04-10', patient_name: '김철수', chart_number: '1', prescription: 'F/R', prescription_count: 1 },
      { id: 3, date: '2026-05-03', patient_name: '김철수', chart_number: '1', prescription: 'F/R', prescription_count: 1 },
      { id: 4, date: '2026-05-12', patient_name: '김철수', chart_number: '1', prescription: 'F/R', prescription_count: 1 },
    ];

    const result = buildPatientAverageStats({
      shockwaveRows,
      manualTherapyRows: [],
      mode: 'period',
      startDate: '2026-04-01',
      endDate: '2026-05-31',
    });

    // Cumulative overall: 4 sessions / 1 unique patient = 4.0
    assert.equal(result.overall.shockwave.averageVisits, 4);
    // Monthly average: (2+2) sessions / (1+1) patient-months = 2.0
    assert.equal(result.bucketAverage.shockwave.averageVisits, 2);
    assert.equal(result.bucketAverage.shockwave.totalSessions, 4);
    assert.equal(result.bucketAverage.shockwave.uniquePatients, 2);
  });

  it('excludes new patients (*) from average when excludeNewPatients is enabled', () => {
    const shockwaveRows = [
      { id: 1, date: '2026-12-01', patient_name: '신환A*', chart_number: '10', prescription: 'F/R', prescription_count: 1 },
      { id: 2, date: '2026-12-05', patient_name: '신환A', chart_number: '10', prescription: 'F/R', prescription_count: 1 },
      { id: 3, date: '2026-12-02', patient_name: '기존B', chart_number: '20', prescription: 'F/R', prescription_count: 1 },
      { id: 4, date: '2026-12-06', patient_name: '기존B', chart_number: '20', prescription: 'F/R', prescription_count: 1 },
      { id: 5, date: '2026-12-10', patient_name: '기존B', chart_number: '20', prescription: 'F/R', prescription_count: 1 },
    ];

    const withNew = buildPatientAverageStats({
      shockwaveRows,
      manualTherapyRows: [],
      mode: 'monthly',
      year: 2026,
      excludeNewPatients: false,
    });
    assert.equal(withNew.overall.shockwave.totalSessions, 5);
    assert.equal(withNew.overall.shockwave.uniquePatients, 2);
    assert.equal(withNew.overall.shockwave.newPatients, 1);
    assert.equal(withNew.overall.shockwave.averageVisits, 2.5);

    const withoutNew = buildPatientAverageStats({
      shockwaveRows,
      manualTherapyRows: [],
      mode: 'monthly',
      year: 2026,
      excludeNewPatients: true,
    });
    assert.equal(withoutNew.overall.shockwave.totalSessions, 3);
    assert.equal(withoutNew.overall.shockwave.uniquePatients, 1);
    assert.equal(withoutNew.overall.shockwave.newPatients, 1);
    assert.equal(withoutNew.overall.shockwave.averageVisits, 3);
  });
});
