import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateShockwaveCalendar } from '../calendarUtils.js';
import { buildInsuranceRecords, formatInsuranceUsage, getInsuranceUsage, getShinjangSprayInsuranceCategory, isInsuranceSelfPay, overlayInsuranceScheduleRows, verifiedInsuranceScheduleRows, overlayInsuranceHistorySchedules } from '../insuranceUsageUtils.js';
import { fetchInsurancePatientRecords, readAllInsuranceRows } from '../insuranceUsageRepository.js';
import { buildScheduleReservationWarnings } from '../scheduleReservationWarningUtils.js';

const settings = {
  prescriptions: ['F2.5', 'F2.5(본인)', 'F3.0'],
  manual_therapy_prescriptions: ['30분', '30분(본인)'],
};
function row(date, prescription = 'F2.5', index = 0, extra = {}) {
  const [year, month, day] = date.split('-').map(Number);
  const weeks = generateShockwaveCalendar(year, month);
  const week_index = weeks.findIndex((week) => week.some((item) => item.isCurrentMonth && item.day === day));
  const day_index = weeks[week_index].findIndex((item) => item.isCurrentMonth && item.day === day);
  return { year, month, week_index, day_index, row_index: index, col_index: 0, date, content: '1001/가상환자(99)', prescription, ...extra };
}
function usage(rows, target, historyLogs = []) {
  return getInsuranceUsage(buildInsuranceRecords({ scheduleRows: rows, historyLogs, settings }), target, settings);
}

describe('clinic annual insurance usage', () => {
  const partRow = (index, body_part, prescription = 'F2.5') => row('2026-09-01', prescription, index, { body_part });
  const visitWarnings = (rows, target) => buildScheduleReservationWarnings({ target, scheduleRows: rows, settings, year: target.year, month: target.month })
    .filter((warning) => warning.type.endsWith('visit-limit'));
  it('combines lateral and medial epicondylitis into one elbow allowance', () => {
    const rows = Array.from({ length: 6 }, (_, i) => partRow(i, i < 3 ? 'Rt. 외측 상과염(M771)' : 'Lt. 내측상과염(M770)'));
    assert.equal(formatInsuranceUsage(usage(rows, rows[5])), '6회(팔꿈치 6/6)');
    const seventh = partRow(6, '외측상과염(M771)');
    assert.equal(visitWarnings(rows, seventh).length, 1);
    assert.equal(visitWarnings(rows, partRow(6, '석회성건염(M6521)')).length, 0);
    const mixed = [...rows.slice(0, 3), ...Array.from({ length: 3 }, (_, i) => partRow(i + 3, '경추근막통증(M79180)'))];
    assert.equal(formatInsuranceUsage(usage(mixed, mixed[5])), '6회(팔꿈치 3/6, 척추 3/6)');
    assert.equal(visitWarnings(mixed, seventh).length, 0);
  });
  it('combines spinal subdiagnoses and counts duplicate subdiagnoses within a visit once per region', () => {
    const rows = Array.from({ length: 6 }, (_, i) => partRow(i, i < 3 ? '경추근막통증(M79180)' : '요추/척추부 근막통(M79180)'));
    assert.equal(formatInsuranceUsage(usage(rows, rows[5])), '6회(척추 6/6)');
    assert.equal(visitWarnings(rows, partRow(6, '경추근막통증(M79180)')).length, 1);
    assert.equal(formatInsuranceUsage(usage([], partRow(0, '외측상과염(M771), 내측상과염(M770)'))), '1회(팔꿈치 1/6)');
  });
  it('returns both treatment histories at a shinjang cell without incrementing either count', () => {
    const rows = [partRow(0, '어깨'), partRow(1, '허리', '30분')];
    const records = buildInsuranceRecords({ scheduleRows: rows, settings });
    const target = partRow(2, '허리', '신장분사1');
    const shock = getInsuranceUsage(records, target, settings, 'shockwave');
    const manual = getInsuranceUsage(records, target, settings, 'manual');
    assert.equal(shock.count, 1);
    assert.equal(manual.count, 1);
    assert.equal(shock.periodEnd, '2027-09-01');
    assert.equal(manual.periodEnd, '2027-01-01');
    assert.equal(shock.hasHistory && manual.hasHistory, true);
  });
  it('adds fixed outside counts to category totals without assigning a region or counting shinjang', () => {
    const outside = { shockwave: 4, manual: 6 };
    const first = partRow(0, '목');
    const next = partRow(1, '목');
    const manual = partRow(2, '어깨', '30분');
    const spray = partRow(3, '어깨', '신장분사1');
    const records = buildInsuranceRecords({ scheduleRows: [first, next, manual, spray], settings });
    const combined = (target, category) => getInsuranceUsage(records, target, settings, category, outside);

    assert.equal(formatInsuranceUsage(combined(first)), '5회(목 1/6)');
    assert.equal(formatInsuranceUsage(combined(next)), '6회(목 2/6)');
    assert.equal(formatInsuranceUsage(combined(manual)), '7/15회');
    assert.equal(combined(next).outsideCount, 4);
    assert.equal(combined(next).clinicCount, 2);
    assert.equal(combined(next).periodEnd, '2027-09-01');
    assert.equal(combined(spray, 'shockwave').count, 6);
    assert.equal(combined(spray, 'manual').count, 7);
    assert.equal(combined(row('2027-01-05', '30분')).count, 7);
  });

  it('shows two reported shockwave visits after three shinjang sessions and no clinic shockwave', () => {
    const sprays = Array.from({ length: 3 }, (_, index) => partRow(index, '목', '신장분사2.5'));
    const records = buildInsuranceRecords({ scheduleRows: sprays, settings });
    const result = getInsuranceUsage(records, sprays[2], settings, undefined, { shockwave: 2 });
    assert.equal(result.count, 2);
    assert.equal(result.clinicCount, 0);
    assert.equal(result.isShinjang, true);
    assert.equal(result.periodEnd, '');
    assert.equal(formatInsuranceUsage(result), '2회');
  });

  it('uses combined totals for overall limits and keeps the original shockwave regional limit', () => {
    const shockwave = partRow(0, '목');
    const manual = partRow(0, '어깨', '30분');
    const warnings = (target, outsideCounts) => buildScheduleReservationWarnings({
      target, outsideCounts, settings, year: target.year, month: target.month,
    });
    assert.deepEqual(warnings(shockwave, { shockwave: 6 }), []);
    assert.match(warnings(shockwave, { shockwave: 12 })[0].message, /합산 13\/12회/);
    assert.match(warnings(manual, { manual: 15 })[0].message, /16회차/);
    const oldRows = Array.from({ length: 6 }, (_, index) => partRow(index, '목'));
    const regional = getInsuranceUsage(buildInsuranceRecords({ scheduleRows: oldRows, settings }),
      partRow(6, '목'), settings, undefined, { shockwave: 2 });
    assert.equal(regional.exceededParts[0].count, 7);
    assert.equal(regional.count, 9);
  });

  it('allows a new body part after six visits without restarting the anniversary', () => {
    const rows = Array.from({ length: 6 }, (_, i) => partRow(i, '목'));
    const target = partRow(6, '어깨');
    const result = usage(rows, target);
    assert.equal(result.count, 7);
    assert.equal(result.limit, 12);
    assert.equal(result.periodEnd, '2027-09-01');
    assert.equal(result.overLimit, false);
    assert.equal(visitWarnings(rows, target).length, 0);
    assert.equal(formatInsuranceUsage(result), '7회(목 6/6, 어깨 1/6)');
  });
  it('warns on the seventh visit to the same body part, including after a different part', () => {
    const rows = Array.from({ length: 6 }, (_, i) => partRow(i, '목'));
    const seventh = partRow(6, '목');
    assert.equal(formatInsuranceUsage(usage(rows, seventh)), '7회(목 7/6)');
    assert.equal(visitWarnings(rows, seventh).length, 1);
    rows.push(partRow(6, '어깨'));
    const target = partRow(7, '목');
    assert.equal(usage(rows, target).exceededParts[0].count, 7);
    assert.equal(visitWarnings(rows, target).length, 1);
    assert.equal(usage(rows, target).periodEnd, '2027-09-01');
  });
  it('allows twelve visits across parts and warns at thirteen even when every part is below six', () => {
    const rows = Array.from({ length: 12 }, (_, i) => partRow(i, ['목', '어깨', '허리'][i % 3]));
    assert.equal(visitWarnings(rows, rows[11]).length, 0);
    const target = partRow(12, '어깨');
    assert.equal(visitWarnings(rows, target).length, 1);
    assert.equal(formatInsuranceUsage(usage(rows, target)), '13/12회(목 4/6, 어깨 5/6, 허리 4/6)');
    assert.equal(usage(rows, target).periodEnd, '2027-09-01');
  });
  it('counts manual therapy across all parts against fifteen and resets on January first', () => {
    const rows = Array.from({ length: 15 }, (_, i) => partRow(i, i % 2 ? '목' : '어깨', '30분'));
    assert.equal(visitWarnings(rows, rows[14]).length, 0);
    const target = partRow(15, '허리', '30분');
    assert.equal(visitWarnings(rows, target).length, 1);
    assert.equal(formatInsuranceUsage(usage(rows, target)), '16/15회');
    assert.equal(formatInsuranceUsage(usage(rows, target), true), '16/15회');
    assert.equal(usage(rows, target).periodEnd, '2027-01-01');
    assert.equal(usage(rows, row('2027-01-01', '30분')).count, 1);
  });
  it('excludes self-pay from body counts, carries shinjang counts and resets all parts together', () => {
    const rows = [partRow(0, '목'), partRow(1, '어깨', 'F2.5(본인)'), partRow(2, '목')];
    assert.equal(formatInsuranceUsage(usage(rows, partRow(3, '어깨', '신장분사2.5'))), '2회(목 2/6)');
    const renewed = usage(rows, row('2027-09-01', 'F2.5', 0, { body_part: '어깨' }));
    assert.equal(formatInsuranceUsage(renewed), '1회(어깨 1/6)');
    assert.equal(renewed.periodEnd, '2028-09-01');
  });
  it('counts a multi-part appointment once overall and once per listed part, deduplicating labels', () => {
    const target = partRow(0, '목, 어깨\n목');
    const result = usage([], target);
    assert.equal(result.count, 1);
    assert.equal(formatInsuranceUsage(result), '1회(목 1/6, 어깨 1/6)');
  });
  it('shows usage and renewal for a previous-month cell without double-counting its canonical record', () => {
    const actual = row('2026-09-28', 'F3.0', 0, { body_part: '목' });
    const weeks = generateShockwaveCalendar(2026, 10);
    const week_index = weeks.findIndex((week) => week.some((day) => day.month === 9 && day.day === 28));
    const day_index = weeks[week_index].findIndex((day) => day.month === 9 && day.day === 28);
    const adjacent = { ...actual, month: 10, week_index, day_index };
    const rows = [row('2026-08-11'), actual, adjacent];
    assert.equal(usage(rows, adjacent).count, 2);
    assert.equal(usage(rows, adjacent).periodEnd, '2027-08-11');
    assert.equal(usage(rows, { ...adjacent, prescription: 'F2.5(본인)' }).count, 1);
  });
  it('resets on the anniversary, not January 1 or a rolling 365-day window', () => {
    const rows = [row('2026-09-01'), row('2027-01-01'), row('2027-08-31')];
    assert.equal(usage(rows, rows[2]).count, 3);
    assert.equal(usage(rows, row('2027-09-01')).count, 1);
    assert.equal(usage(rows, row('2028-09-01')).count, 1);
    assert.equal(usage(rows, row('2027-09-01')).periodStart, '2027-09-01');
  });
  it('clamps leap-day anniversaries and keeps the original anchor', () => {
    const rows = [row('2028-02-29'), row('2029-02-27')];
    assert.equal(usage(rows, rows[1]).count, 2);
    assert.equal(usage(rows, row('2029-02-28')).count, 1);
    assert.equal(usage(rows, row('2036-02-28')).periodStart, '2035-02-28');
    assert.equal(usage(rows, row('2036-02-29')).periodStart, '2036-02-29');
  });
  it('excludes self-pay, cancelled and merged children, and matches both patient identifiers', () => {
    const rows = [row('2026-09-01'), row('2026-09-02', 'F2.5(본인)'),
      row('2026-09-03', 'F2.5', 0, { bg_color: '#f4cccc' }),
      row('2026-09-04', 'F2.5', 0, { merge_span: { mergedInto: '0-0-0-0' } }),
      row('2026-09-05', 'F2.5', 0, { content: '1002/가상환자(99)' }),
      row('2026-09-05', 'F2.5', 1, { content: '1001/다른환자(99)' })];
    assert.equal(usage(rows, row('2026-09-07')).count, 2);
    assert.equal(usage(rows, rows[1]).count, 1);
    assert.equal(isInsuranceSelfPay('30분（ 본인 ）'), true);
  });
  it('does not start a period from self-pay or shinjang treatments', () => {
    const rows = [row('2026-07-01', 'F2.5(본인)'), row('2026-08-01', '신장분사2.5'), row('2026-09-01')];
    assert.equal(usage(rows, rows[1]).count, 0);
    assert.equal(usage(rows, row('2027-08-31')).count, 2);
  });
  it('keeps categories separate and carries counts for integer/decimal shinjang without incrementing', () => {
    const rows = [row('2026-09-01', '30분'), row('2026-09-02', '30분'), row('2026-09-03')];
    assert.equal(usage(rows, row('2026-09-04', '신장분사1')).count, 2);
    assert.equal(usage(rows, row('2026-09-04', '신장분사2')).category, 'manual');
    assert.equal(usage(rows, row('2026-09-04', '신장분사2.5')).count, 1);
    assert.equal(usage(rows, row('2026-09-04', '신장분사3.0')).category, 'shockwave');
    assert.equal(usage(rows, row('2027-09-03', '신장분사3.0')).count, 0);
  });
  it('carries the preceding manual prescription count for shinjang 1 and 2 without counting sprays', () => {
    const rows = [row('2026-08-01', '40분'), row('2026-08-03', '40분'),
      ...[1, 2, 3, 4, 5, 7, 8, 9].map((day) => row(`2026-09-${String(day).padStart(2, '0')}`, '30분')),
      row('2026-09-10', '신장분사 1'), row('2026-09-11', '신장분사 2'),
      row('2026-09-12', '30분(본인)'), row('2026-09-14', '40분', 0, { cancelled: true }),
      row('2026-09-21', '40분')];
    for (const prescription of ['신장분사 1', '신장분사 2']) {
      const result = usage(rows, row('2026-09-15', prescription));
      assert.equal(result.count, 8);
      assert.equal(result.isShinjang, true);
      assert.equal(result.periodEnd, '2027-01-01');
      assert.equal(formatInsuranceUsage(result), '8/15회');
      assert.equal(usage(rows, row('2027-01-01', prescription)).count, 0);
    }
    assert.equal(usage(rows, row('2026-09-16', '30분')).count, 9);
    assert.equal(formatInsuranceUsage(usage([], row('2026-09-01', '신장분사 1'))), '0/15회');
  });
  it('carries only earlier manual visits on the same day into a spray history row', () => {
    const rows = [row('2026-09-01', '30분', 1), row('2026-09-01', '신장분사 2', 2), row('2026-09-01', '40분', 3)];
    assert.equal(usage(rows, rows[1]).count, 1);
    assert.equal(formatInsuranceUsage(usage(rows, rows[1])), '1/15회');
  });
  it('does not inherit a countable manual visit when the current cell is changed to shinjang 1 or 2', () => {
    const rows = [row('2026-09-01', '30분'), row('2026-09-02', '30분')];
    for (const prescription of ['신장분사 1', '신장분사 2']) {
      const currentCell = { ...rows[1], content: '', chart_number: '1001', patient_name: '가상환자', prescription };
      const result = usage(rows, currentCell);
      assert.equal(result.count, 1);
      assert.equal(formatInsuranceUsage(result), '1/15회');
    }
  });
  it('reuses freshly verified history cells when the hover cache still contains old spray prescriptions', () => {
    const actual = [row('2026-08-01', '40분'), row('2026-09-05', '40분'),
      row('2026-09-08', '40분'), row('2026-09-11', '40분'), row('2026-09-15', '신장분사 1')];
    const stale = actual.map((r, i) => i > 0 && i < 4 ? { ...r, prescription: '신장분사 1' } : r);
    const logs = actual.map((r, i) => ({ id: i, type: 'schedule', date: r.date,
      chart_number: '1001', patient_name: '가상환자', prescription: r.prescription, visit_count: String(i + 1),
      scheduler_cell_key: `2026:${String(r.month).padStart(2, '0')}:${r.week_index}:${r.day_index}:${r.row_index}:${r.col_index}`,
      _insuranceScheduleRow: r,
    }));
    const oldRecords = buildInsuranceRecords({ scheduleRows: stale, historyLogs: logs, settings });
    assert.deepEqual(logs.map(log => getInsuranceUsage(oldRecords, log, settings).count), [1, 2, 2, 2, 1]);
    const schedules = overlayInsuranceScheduleRows(stale, verifiedInsuranceScheduleRows(logs));
    const records = buildInsuranceRecords({ scheduleRows: schedules, historyLogs: logs, settings });
    assert.deepEqual(logs.map(log => formatInsuranceUsage(getInsuranceUsage(records, log, settings))),
      ['1/15회', '2/15회', '3/15회', '4/15회', '4/15회']);
    assert.equal(getInsuranceUsage(records, { ...logs[4], prescription: '신장분사 2' }, settings).count, 4);
    assert.equal(stale[1].prescription, '신장분사 1', 'never mutate cached source data');
    const cancelled = { ...actual[1], cancelled: true };
    const cancelledSnapshot = verifiedInsuranceScheduleRows([{ ...logs[1], _insuranceScheduleRow: cancelled }]);
    assert.equal(buildInsuranceRecords({ scheduleRows: cancelledSnapshot, settings })[0].contributes, false);
    assert.equal(verifiedInsuranceScheduleRows([{ ...logs[1], chart_number: '9999' }]).length, 0);
  });
  it('keeps the original spray sequence at one manual visit even when the cache has old manual prescriptions', () => {
    const actual = [row('2026-08-01', '40분'), ...['05','08','11','15'].map(day => row(`2026-09-${day}`, '신장분사 1'))];
    const logs = actual.map((r, i) => ({id: i, type:'schedule', date:r.date,
      patient_name:'가상환자', chart_number:'1001', prescription:r.prescription, visit_count:String(i+1),
      scheduler_cell_key:`2026:${String(r.month).padStart(2,'0')}:${r.week_index}:${r.day_index}:${r.row_index}:${r.col_index}`,
      _insuranceScheduleRow:r}));
    const stale = actual.map((r,i)=>i>0&&i<4?{...r,prescription:'40분'}:r);
    const snapshot = JSON.stringify(actual);
    const records = buildInsuranceRecords({scheduleRows:overlayInsuranceScheduleRows(stale,verifiedInsuranceScheduleRows(logs)), historyLogs:logs, settings});
    assert.deepEqual(logs.map(log=>formatInsuranceUsage(getInsuranceUsage(records,log,settings))), Array(5).fill('1/15회'));
    assert.equal(JSON.stringify(actual), snapshot);
  });
  it('does not let a stale month-view cache replace fresh history or revive deleted visits', () => {
    const saved = row('2026-09-05', '신장분사 1');
    const stale = { ...saved, prescription:'40분' };
    const logs=[{id:'display',date:'2026-09-05',patient_name:'가상환자',chart_number:'1001',prescription:'신장분사 1',type:'schedule'}];
    assert.deepEqual(overlayInsuranceHistorySchedules([saved],logs,[stale]),[saved]);
    assert.deepEqual(overlayInsuranceHistorySchedules([],logs,[stale]),[]);
    const draft={...logs[0],type:'draft',schedule_cell_key:`${saved.week_index}-${saved.day_index}-${saved.row_index}-${saved.col_index}`};
    assert.deepEqual(overlayInsuranceHistorySchedules([saved],[draft],[stale]),[stale]);
  });
  it('links shinjang C with shockwave, carrying counts, body limits and renewal date without incrementing', () => {
    assert.equal(getShinjangSprayInsuranceCategory('신장분사C'), 'shockwave');
    assert.equal(getShinjangSprayInsuranceCategory('신장분사c'), 'shockwave');
    assert.equal(getShinjangSprayInsuranceCategory('신장분사 C'), 'shockwave');
    assert.equal(getShinjangSprayInsuranceCategory('신장분사 2.5'), 'shockwave');
    assert.equal(getShinjangSprayInsuranceCategory('신장분사 1'), 'manual');

    const rows = [
      partRow(0, '척추', '충격파 1.5'),
      partRow(1, '척추', '충격파 1.5'),
    ];
    const shinjangC = usage(rows, partRow(2, '척추', '신장분사C'));
    assert.equal(shinjangC.category, 'shockwave');
    assert.equal(shinjangC.isShinjang, true);
    assert.equal(shinjangC.hasHistory, true);
    assert.equal(shinjangC.count, 2);
    assert.equal(formatInsuranceUsage(shinjangC), '2회(척추 2/6)');
    assert.equal(shinjangC.periodEnd, '2027-09-01');

    const shinjangLowerC = usage(rows, partRow(2, '척추', '신장분사c'));
    assert.equal(shinjangLowerC.category, 'shockwave');
    assert.equal(shinjangLowerC.isShinjang, true);
    assert.equal(shinjangLowerC.hasHistory, true);
    assert.equal(shinjangLowerC.count, 2);
    assert.equal(formatInsuranceUsage(shinjangLowerC), '2회(척추 2/6)');
    assert.equal(shinjangLowerC.periodEnd, '2027-09-01');

    const kneeHistory = [
      { id: 'h1', date: '2026-08-06', chart_number: '15307', patient_name: '김시호', prescription: 'F1.5', body_part: 'Rt. 슬개건염(M765)', type: 'shockwave' },
      { id: 'h2', date: '2026-08-27', chart_number: '15307', patient_name: '김시호', prescription: 'F1.5', body_part: 'Rt. 슬개건염(M765)', type: 'shockwave' },
      { id: 'h3', date: '2026-09-04', chart_number: '15307', patient_name: '김시호', prescription: 'F1.5', body_part: 'Rt. 슬개건염(M765)', type: 'shockwave' },
      { id: 'h4', date: '2026-09-11', chart_number: '15307', patient_name: '김시호', prescription: 'F1.5', body_part: 'Rt. 슬개건염(M765)', type: 'shockwave' },
    ];
    const targetKnee = {
      id: 'draft-2-4-16-1',
      date: '2026-09-18',
      chart_number: '15307',
      patient_name: '김시호',
      prescription: '신장분사C',
      body_part: 'Rt. 슬개건염(M765)',
      history_group: 'shinjang',
      schedule_cell_key: '2-4-16-1',
    };
    const kneeUsage = usage([], targetKnee, kneeHistory);
    assert.equal(kneeUsage.category, 'shockwave');
    assert.equal(kneeUsage.count, 4);
    assert.equal(formatInsuranceUsage(kneeUsage), '4회(무릎 4/6)');
    assert.equal(kneeUsage.periodEnd, '2027-08-06');
    assert.equal(kneeUsage.isShinjang, true);
    assert.equal(kneeUsage.hasHistory, true);
  });
  it('respects same-day chronological order and does not include future appointments', () => {
    const rows = [row('2026-09-01', '30분', 1), row('2026-09-01', '신장분사1', 2), row('2026-09-01', '30분', 3), row('2026-09-02', '30분')];
    assert.equal(usage(rows, rows[1]).count, 1);
    assert.equal(usage(rows, rows[2]).count, 2);
  });
  it('marks shinjang history only when its linked category has an earlier eligible treatment', () => {
    const rows = [row('2026-09-01', '30분'), row('2026-09-03', 'F2.5')];
    const manual = usage(rows, row('2026-09-02', '신장분사 1'));
    assert.equal(manual.category, 'manual');
    assert.equal(manual.hasHistory, true);
    assert.equal(manual.periodEnd, '2027-01-01');
    const shock = usage(rows, row('2026-09-02', '신장분사 2.5'));
    assert.equal(shock.isShinjang, true);
    assert.equal(shock.hasHistory, false);
    const later = usage(rows, row('2026-09-04', '신장분사 2.5'));
    assert.equal(later.hasHistory, true);
    assert.equal(later.count, 1);
    assert.equal(later.periodEnd, '2027-09-03');
    assert.equal(usage([row('2026-09-02', 'F2.5', 3)], row('2026-09-02', '신장분사2.5', 1)).hasHistory, false);
  });
  it('preserves counts for a cut and increments for a copy, without changing the original rows', () => {
    const original = row('2026-09-01');
    const destination = row('2026-09-08');
    assert.equal(usage([original], destination).count, 2);
    const moved = overlayInsuranceScheduleRows([original], [{ ...original, content: '' }, destination]);
    assert.equal(usage(moved, destination).count, 1);
    assert.equal(original.content, '1001/가상환자(99)');
    assert.equal(usage([original], original).count, 1);
  });
  it('uses schedule authority for linked logs and includes standalone history exactly once', () => {
    const rows = [row('2026-09-01')];
    const baseLog = { patient_name: '가상환자', chart_number: '1001', date: '2026-09-01', prescription: 'F2.5', type: 'shockwave' };
    const logs = [{ ...baseLog, id: 'duplicate' }, { ...baseLog, id: 'linked', source: 'scheduler', scheduler_cell_key: '2026:09:0:1:0:0' }, { ...baseLog, id: 'older', date: '2026-08-01' }];
    assert.equal(usage(rows, row('2026-09-02'), logs).count, 3);
    assert.equal(usage(rows, logs[0], logs).count, 2);
  });
  it('uses the same counts for the dialog, and resets visit warnings annually', () => {
    const rows = ['2026-09-01', '2026-09-08', '2026-09-15', '2026-09-22', '2026-09-29', '2026-10-06'].map((date) => row(date));
    const warnings = (target) => buildScheduleReservationWarnings({ target, scheduleRows: rows, settings, year: target.year, month: target.month });
    assert.equal(warnings(row('2027-08-31')).find((w) => w.type === 'shockwave-visit-limit').insuranceUsage.count, 7);
    assert.equal(warnings(row('2027-09-01')).length, 0);
    assert.equal(warnings(row('2027-08-31', 'F2.5(본인)')).length, 0);
  });
  it('starts both categories on July 1, 2026 inclusive and excludes all earlier visits', () => {
    for (const prescription of ['F2.5', '30분']) {
      const rows = [row('2025-09-01', prescription), row('2026-06-30', prescription), row('2026-07-01', prescription)];
      assert.equal(usage(rows, rows[1]).count, 0);
      assert.equal(usage(rows, rows[2]).count, 1);
      assert.equal(usage(rows, row('2026-07-02', prescription)).count, 2);
    }
  });
  it('counts a star-marked schedule visit as the first manual therapy insurance visit', () => {
    const scheduleRows = [
      { year: 2026, month: 9, week_index: 0, day_index: 1, row_index: 44, col_index: 1, content: '3275/손연희*', prescription: '30분' },
      { year: 2026, month: 9, week_index: 1, day_index: 2, row_index: 44, col_index: 1, content: '3275/손연희(2)', prescription: '30분' },
    ];
    const records = buildInsuranceRecords({ scheduleRows, settings });
    assert.equal(getInsuranceUsage(records, scheduleRows[0], settings).count, 1);
    assert.equal(getInsuranceUsage(records, scheduleRows[1], settings).count, 2);
  });

  it('keeps a new manual-therapy prescription at its own first insurance visit despite older numeric schedules', () => {
    const scheduleRows = [
      { year: 2026, month: 7, week_index: 3, day_index: 2, row_index: 44, col_index: 1, content: '3275/손연희40(1)', prescription: '40분' },
      { year: 2026, month: 8, week_index: 2, day_index: 2, row_index: 44, col_index: 1, content: '3275/손연희40(2)', prescription: '40분' },
      { year: 2026, month: 9, week_index: 2, day_index: 2, row_index: 32, col_index: 1, content: '3275/손연희M(4)', prescription: '30분' },
    ];
    const historyLogs = [
      { id: 1, date: '2026-09-04', chart_number: '3275', patient_name: '손연희', prescription: '30분', visit_count: '1', type: 'manual' },
      { id: 2, date: '2026-09-08', chart_number: '3275', patient_name: '손연희', prescription: '30분', visit_count: '2', type: 'manual' },
      { id: 3, date: '2026-09-11', chart_number: '3275', patient_name: '손연희', prescription: '30분', visit_count: '3', type: 'manual' },
    ];
    const records = buildInsuranceRecords({ scheduleRows, historyLogs, settings });
    assert.equal(getInsuranceUsage(records, historyLogs[0], settings).count, 1);
    assert.equal(getInsuranceUsage(records, historyLogs[1], settings).count, 2);
    assert.equal(getInsuranceUsage(records, historyLogs[2], settings).count, 3);
    assert.equal(getInsuranceUsage(records, scheduleRows[2], settings).count, 4);
    const dialogCurrentCell = {
      id: 'draft-2-2-32-1',
      schedule_cell_key: '2-2-32-1',
      date: '2026-09-15',
      year: 2026,
      month: 9,
      week_index: 2,
      day_index: 2,
      row_index: 32,
      col_index: 1,
      chart_number: '3275',
      patient_name: '손연희',
      prescription: '30분',
      history_group: 'manual',
    };
    assert.equal(getInsuranceUsage(records, dialogCurrentCell, settings).count, 4);
  });

  it('uses missing scheduler-linked history as a fallback and does not increment shinjang 2.5', () => {
    const current = row('2026-09-17', 'F2.5', 3, {
      content: '15388/최희원(4)', body_part: 'Rt. 슬개건염(M765)',
    });
    const historyLogs = [
      { id: 'first', scheduler_cell_key: '2026:09:0:1:16:1', source: 'scheduler', date: '2026-09-01', chart_number: '15388', patient_name: '최희원', prescription: 'F2.5', body_part: 'Rt. 슬개건염(M765)', visit_count: '*', type: 'shockwave' },
      { id: 'second', scheduler_cell_key: '2026:09:1:1:16:1', source: 'scheduler', date: '2026-09-08', chart_number: '15388', patient_name: '최희원', prescription: 'F2.5', body_part: 'Rt. 슬개건염(M765)', visit_count: '2', type: 'shockwave' },
      { id: 'linked', scheduler_cell_key: '2026:09:1:5:16:1', source: 'scheduler', date: '2026-09-12', chart_number: '15388', patient_name: '최희원', prescription: '신장분사 2.5', body_part: 'Rt. 슬개건염(M765)', visit_count: '3', history_group: 'shinjang', type: 'shinjang' },
    ];
    const records = buildInsuranceRecords({ scheduleRows: [current], historyLogs, settings });
    assert.equal(getInsuranceUsage(records, historyLogs[0], settings).count, 1);
    assert.equal(getInsuranceUsage(records, historyLogs[1], settings).count, 2);
    assert.equal(getInsuranceUsage(records, historyLogs[2], settings).count, 2);
    assert.equal(getInsuranceUsage(records, current, settings).count, 3);
  });

  it('does not duplicate shockwave counts when schedule rows and history logs coexist on same dates', () => {
    const scheduleRows = [
      row('2026-08-04', 'F2.5', 1, { content: '8364/최정원(*)' }),
      row('2026-08-12', '', 2, { content: '8364/최정원(2)' }), // 처방 비어있는 스케줄
      row('2026-09-02', 'F2.5', 3, { content: '8364/최정원(3)' }),
      row('2026-09-16', '', 4, { content: '8364/최정원(4)' }), // 처방 비어있는 스케줄
      row('2026-09-22', '신장분사 2.5', 5, { content: '8364/최정원(5)' }),
      row('2026-09-30', 'F2.5', 6, { content: '8364/최정원(6)' }),
      row('2026-10-07', 'F2.5', 7, { content: '8364/최정원(7)' }),
      row('2026-10-20', '신장분사 2.5', 8, { content: '8364/최정원(8)' }),
      row('2026-10-26', '신장분사 2.5', 9, { content: '8364/최정원(9)' }),
    ];
    const historyLogs = [
      { id: 'h1', date: '2026-08-04', chart_number: '8364', patient_name: '최정원', prescription: 'F2.5', body_part: 'Lt. 족저근막염(M722)', visit_count: '*', type: 'shockwave' },
      { id: 'h2', date: '2026-08-12', chart_number: '8364', patient_name: '최정원', prescription: 'F2.5', body_part: 'Lt. 족저근막염(M722)', visit_count: '2', type: 'shockwave' },
      { id: 'h3', date: '2026-09-02', chart_number: '8364', patient_name: '최정원', prescription: 'F2.5', body_part: 'Lt. 족저근막염(M722)', visit_count: '3', type: 'shockwave' },
      { id: 'h4', date: '2026-09-16', chart_number: '8364', patient_name: '최정원', prescription: 'F2.5', body_part: 'Lt. 족저근막염(M722)', visit_count: '4', type: 'shockwave' },
      { id: 'h5', date: '2026-09-22', chart_number: '8364', patient_name: '최정원', prescription: '신장분사 2.5', body_part: 'Lt. 족저근막염(M722)', visit_count: '5', history_group: 'shinjang', type: 'shinjang' },
      { id: 'h6', date: '2026-09-30', chart_number: '8364', patient_name: '최정원', prescription: 'F2.5', body_part: 'Lt. 족저근막염(M722)', visit_count: '6', type: 'shockwave' },
      { id: 'h7', date: '2026-10-07', chart_number: '8364', patient_name: '최정원', prescription: 'F2.5', body_part: 'Lt. 족저근막염(M722)', visit_count: '7', type: 'shockwave' },
      { id: 'h8', date: '2026-10-20', chart_number: '8364', patient_name: '최정원', prescription: '신장분사 2.5', body_part: 'Lt. 족저근막염(M722)', visit_count: '8', history_group: 'shinjang', type: 'shinjang' },
      { id: 'h9', date: '2026-10-26', chart_number: '8364', patient_name: '최정원', prescription: '신장분사 2.5', body_part: 'Lt. 족저근막염(M722)', visit_count: '9', history_group: 'shinjang', type: 'shinjang' },
    ];
    const records = buildInsuranceRecords({ scheduleRows, historyLogs, settings });
    assert.equal(getInsuranceUsage(records, historyLogs[0], settings).count, 1);
    assert.equal(getInsuranceUsage(records, historyLogs[1], settings).count, 2); // 3회로 건너뛰지 않고 2회
    assert.equal(getInsuranceUsage(records, historyLogs[2], settings).count, 3);
    assert.equal(getInsuranceUsage(records, historyLogs[3], settings).count, 4); // 6회로 건너뛰지 않고 4회
    assert.equal(getInsuranceUsage(records, historyLogs[4], settings).count, 4); // 신장분사 2.5는 충격파 직전 4회 유지
    assert.equal(getInsuranceUsage(records, historyLogs[5], settings).count, 5);
    assert.equal(getInsuranceUsage(records, historyLogs[6], settings).count, 6); // 최종 충격파 6회
    assert.equal(getInsuranceUsage(records, historyLogs[7], settings).count, 6); // 신장분사 2.5는 6회 유지
    assert.equal(getInsuranceUsage(records, historyLogs[8], settings).count, 6); // 신장분사 2.5는 6회 유지
    assert.equal(getInsuranceUsage(records, historyLogs[8], settings).periodEnd, '2027-08-04');
  });

  it('renews manual therapy on January 1 and carries the new-year count to integer shinjang', () => {
    const rows = [row('2026-07-01', '30분'), row('2026-12-31', '30분')];
    assert.equal(usage(rows, rows[1]).count, 2);
    assert.equal(usage(rows, rows[1]).periodEnd, '2027-01-01');
    assert.equal(usage(rows, row('2027-01-01', '신장분사1')).count, 0);
    assert.equal(usage(rows, row('2027-01-01', '30분')).count, 1);
    assert.equal(usage(rows, row('2027-01-01', '30분')).periodEnd, '2028-01-01');
  });
});

describe('complete insurance history reads', () => {
  it('reads every page, including exact page boundaries', async () => {
    const ranges = [];
    const rows = await readAllInsuranceRows(() => ({ range: async (start, end) => {
      ranges.push([start, end]); return { data: start < 4 ? [start, start + 1] : [], error: null };
    } }), 2);
    assert.deepEqual(rows, [0, 1, 2, 3]);
    assert.deepEqual(ranges, [[0, 1], [2, 3], [4, 5]]);
  });
  it('throws on a later failed page instead of returning a partial count', async () => {
    await assert.rejects(readAllInsuranceRows(() => ({ range: async (start) => start ? { error: new Error('read failed') } : { data: [1, 2] } }), 2), /read failed/);
  });
  it('excludes orphaned scheduler logs when schedule cells are cancelled, deleted, or reassigned', async () => {
    const client = {
      from(table) {
        const query = {
          select: () => query,
          ilike: () => query,
          eq: () => query,
          gte: () => query,
          or: () => query,
          order: () => query,
          range: async () => {
            if (table === 'shockwave_schedules') {
              return {
                data: [
                  // 8/20 정상 스케줄
                  { id: 1, year: 2026, month: 8, week_index: 3, day_index: 3, row_index: 17, col_index: 0, content: '6509/이경희(*)', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', bg_color: '#fff' },
                  // 8/27 정상 스케줄
                  { id: 2, year: 2026, month: 8, week_index: 4, day_index: 3, row_index: 17, col_index: 0, content: '6509/이경희(2)', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', bg_color: '#fff' },
                ],
                error: null,
              };
            }
            if (table === 'shockwave_patient_logs') {
              return {
                data: [
                  // 8/13 스케줄러에서 삭제된 고아 로그 (이경희)
                  { id: 101, chart_number: '6509', patient_name: '이경희', date: '2026-08-13', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '6', source: 'scheduler', scheduler_cell_key: '2026:08:2:3:17:0' },
                  // 8/20 정상 로그
                  { id: 102, chart_number: '6509', patient_name: '이경희', date: '2026-08-20', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '*', source: 'scheduler', scheduler_cell_key: '2026:08:3:3:17:0' },
                  // 8/27 정상 로그
                  { id: 103, chart_number: '6509', patient_name: '이경희', date: '2026-08-27', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '2', source: 'scheduler', scheduler_cell_key: '2026:08:4:3:17:0' },
                  // 수동 입력 로그 (스케줄러와 무관하므로 유지되어야 함)
                  { id: 104, chart_number: '6509', patient_name: '이경희', date: '2026-08-01', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '1', source: 'manual' },
                ],
                error: null,
              };
            }
            return { data: [], error: null };
          },
        };
        return query;
      },
    };
    const result = await fetchInsurancePatientRecords(client, { chart: '6509', name: '이경희' });
    // 삭제된 8/13 고아 로그(101)는 제외되고, 정상 로그(102, 103)와 수동 로그(104)만 남아야 함
    const logIds = result.historyLogs.map((l) => l.id);
    assert.deepEqual(logIds, [102, 103, 104]);
    assert.equal(logIds.includes(101), false);
  });

  it('calculates Lee Kyung-hee insurance usage starting at 1/6 and incrementing sequentially', () => {
    // 8/13 및 9/17 고아 로그가 제외된 정상 치료 이력
    const modalLogs = [
      { id: '10', date: '2026-08-20', chart_number: '6509', patient_name: '이경희', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '*', type: 'shockwave', history_group: 'shockwave' },
      { id: '9', date: '2026-08-27', chart_number: '6509', patient_name: '이경희', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '2', type: 'shockwave', history_group: 'shockwave' },
      { id: '8', date: '2026-09-03', chart_number: '6509', patient_name: '이경희', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '3', type: 'shockwave', history_group: 'shockwave' },
      { id: '7', date: '2026-10-02', chart_number: '6509', patient_name: '이경희', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '4', type: 'shockwave', history_group: 'shockwave' },
      { id: '6', date: '2026-10-08', chart_number: '6509', patient_name: '이경희', prescription: '신장분사 2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '5', type: 'shinjang', history_group: 'shinjang' },
      { id: '5', date: '2026-10-15', chart_number: '6509', patient_name: '이경희', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '6', type: 'shockwave', history_group: 'shockwave' },
      { id: '4', date: '2026-10-21', chart_number: '6509', patient_name: '이경희', prescription: '신장분사 1', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '7', type: 'shinjang', history_group: 'shinjang' },
      { id: '3', date: '2026-10-23', chart_number: '6509', patient_name: '이경희', prescription: '신장분사 1', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '8', type: 'shinjang', history_group: 'shinjang' },
      { id: '2', date: '2026-10-27', chart_number: '6509', patient_name: '이경희', prescription: 'F2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '9', type: 'schedule', history_group: 'shockwave' },
      { id: '1', date: '2026-11-03', chart_number: '6509', patient_name: '이경희', prescription: '신장분사 2.5', body_part: 'Rt. 경추근막통증(M79180)', visit_count: '10', type: 'shinjang', history_group: 'shinjang' },
    ];
    const records = buildInsuranceRecords({ scheduleRows: [], historyLogs: modalLogs, settings });

    // 8/20 첫 진료: 2/6이 아닌 1/6으로 시작
    const u1 = getInsuranceUsage(records, modalLogs[0], settings);
    assert.equal(u1.count, 1);
    assert.equal(formatInsuranceUsage(u1), '1회(척추 1/6)');

    // 8/27: 2회(척추 2/6)
    assert.equal(getInsuranceUsage(records, modalLogs[1], settings).count, 2);
    // 9/03: 3회(척추 3/6)
    assert.equal(getInsuranceUsage(records, modalLogs[2], settings).count, 3);
    // 10/02: 4회(척추 4/6)
    assert.equal(getInsuranceUsage(records, modalLogs[3], settings).count, 4);

    // 10/08: 신장분사 2.5 (충격파 카운트 안 올리고 4회 유지)
    assert.equal(getInsuranceUsage(records, modalLogs[4], settings).count, 4);

    // 10/15: 충격파 5회 (6회로 건너뛰지 않고 5회!)
    const u5 = getInsuranceUsage(records, modalLogs[5], settings);
    assert.equal(u5.count, 5);
    assert.equal(formatInsuranceUsage(u5), '5회(척추 5/6)');

    // 10/21, 10/23: 신장분사 1 (도수치료 카테고리이나 도수 이력 없으므로 0회)
    assert.equal(getInsuranceUsage(records, modalLogs[6], settings).count, 0);
    assert.equal(getInsuranceUsage(records, modalLogs[7], settings).count, 0);

    // 10/27: 충격파 6회(척추 6/6)
    const u9 = getInsuranceUsage(records, modalLogs[8], settings);
    assert.equal(u9.count, 6);
    assert.equal(formatInsuranceUsage(u9), '6회(척추 6/6)');

    // 11/03: 신장분사 2.5 (충격파 6회 유지)
    const u10 = getInsuranceUsage(records, modalLogs[9], settings);
    assert.equal(u10.count, 6);
    assert.equal(formatInsuranceUsage(u10), '6회(척추 6/6)');
  });

  it('does not count hip for Jeong Soon-gil from 8/20 to 10/06 when only spine was treated', () => {
    // 8/18, 9/22 타환자 변경 고관절 고아 로그가 제외된 정상 치료 이력
    const modalLogs = [
      { id: '11', date: '2026-08-20', chart_number: '8487', patient_name: '정순길', prescription: 'F2.5', body_part: '요추/척추부근막통(M79180)', visit_count: '*', type: 'shockwave', history_group: 'shockwave' },
      { id: '10', date: '2026-08-28', chart_number: '8487', patient_name: '정순길', prescription: 'F2.5', body_part: '요추/척추부근막통(M79180)', visit_count: '2', type: 'shockwave', history_group: 'shockwave' },
      { id: '9', date: '2026-09-04', chart_number: '8487', patient_name: '정순길', prescription: 'F2.5', body_part: '요추/척추부근막통(M79180)', visit_count: '3', type: 'shockwave', history_group: 'shockwave' },
      { id: '8', date: '2026-09-11', chart_number: '8487', patient_name: '정순길', prescription: 'F2.5', body_part: '요추/척추부근막통(M79180)', visit_count: '4', type: 'shockwave', history_group: 'shockwave' },
      { id: '7', date: '2026-09-18', chart_number: '8487', patient_name: '정순길', prescription: 'F2.5', body_part: '요추/척추부근막통(M79180)', visit_count: '5', type: 'shockwave', history_group: 'shockwave' },
      { id: '6', date: '2026-09-21', chart_number: '8487', patient_name: '정순길', prescription: '신장분사 2.5', body_part: '요추/척추부근막통(M79180)', visit_count: '6', type: 'shinjang', history_group: 'shinjang' },
      { id: '5', date: '2026-09-28', chart_number: '8487', patient_name: '정순길', prescription: 'F2.5', body_part: '요추/척추부근막통(M79180)', visit_count: '7', type: 'shockwave', history_group: 'shockwave' },
      { id: '4', date: '2026-10-06', chart_number: '8487', patient_name: '정순길', prescription: '신장분사 2.5', body_part: '요추/척추부근막통(M79180)', visit_count: '8', type: 'shinjang', history_group: 'shinjang' },
      // 10/12 첫 고관절(둔부힘줄염) 치료 시작
      { id: '3', date: '2026-10-12', chart_number: '8487', patient_name: '정순길', prescription: 'F2.5', body_part: 'Lt. 둔부힘줄염(M760)', visit_count: '1', type: 'shockwave', history_group: 'shockwave' },
      { id: '2', date: '2026-10-20', chart_number: '8487', patient_name: '정순길', prescription: 'F2.5', body_part: 'Lt. 둔부힘줄염(M760)', visit_count: '2', type: 'shockwave', history_group: 'shockwave' },
      { id: '1', date: '2026-10-28', chart_number: '8487', patient_name: '정순길', prescription: 'F2.5', body_part: 'Lt. 둔부힘줄염(M760)', visit_count: '3', type: 'shockwave', history_group: 'shockwave' },
    ];
    const records = buildInsuranceRecords({ scheduleRows: [], historyLogs: modalLogs, settings });

    // 8/20 첫 진료: 고관절 카운트가 전혀 없어야 함!
    const u1 = getInsuranceUsage(records, modalLogs[0], settings);
    assert.equal(u1.count, 1);
    assert.equal(formatInsuranceUsage(u1), '1회(척추 1/6)');
    assert.equal(u1.bodyParts.some((p) => p.label === '고관절'), false);

    // 8/28 ~ 10/06 기간에도 고관절 카운트가 전혀 없어야 함!
    for (let i = 0; i < 8; i++) {
      const u = getInsuranceUsage(records, modalLogs[i], settings);
      assert.equal(u.bodyParts.some((p) => p.label === '고관절'), false, `Index ${i} (${modalLogs[i].date}) should not have hip count`);
    }

    // 9/28: 척추 6회차 충격파
    const u7 = getInsuranceUsage(records, modalLogs[6], settings);
    assert.equal(u7.count, 6);
    assert.equal(formatInsuranceUsage(u7), '6회(척추 6/6)');

    // 10/12: 실제 첫 고관절 치료 시작 -> 고관절 1회 시작!
    const uHip1 = getInsuranceUsage(records, modalLogs[8], settings);
    assert.equal(uHip1.count, 7);
    assert.equal(formatInsuranceUsage(uHip1), '7회(척추 6/6, 고관절 1/6)');

    // 10/20: 고관절 2회
    const uHip2 = getInsuranceUsage(records, modalLogs[9], settings);
    assert.equal(uHip2.count, 8);
    assert.equal(formatInsuranceUsage(uHip2), '8회(척추 6/6, 고관절 2/6)');

    // 10/28: 고관절 3회
    const uHip3 = getInsuranceUsage(records, modalLogs[10], settings);
    assert.equal(uHip3.count, 9);
    assert.equal(formatInsuranceUsage(uHip3), '9회(척추 6/6, 고관절 3/6)');
  });
});
