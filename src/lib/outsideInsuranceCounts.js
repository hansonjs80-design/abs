const TABLE = 'outside_insurance_counts';
const CHART_BATCH_SIZE = 100;
export const MAX_OUTSIDE_INSURANCE_COUNT = 2_147_483_647;
export const OUTSIDE_INSURANCE_TREATMENTS = [
  { key: 'shockwave', label: '충격파', inputLabel: '타병원 충격파 시행' },
  { key: 'manual', label: '도수치료', inputLabel: '타병원 도수 시행' },
];

export function isOutsideInsuranceTableMissing(error) {
  return error?.code === 'PGRST205' || error?.code === '42P01';
}

export function parseOutsideInsuranceCount(input) {
  const value = String(input ?? '').trim();
  if (value === '') return null;
  if (!/^\d+$/.test(value) || Number(value) > MAX_OUTSIDE_INSURANCE_COUNT) {
    throw new Error('회차는 0 이상의 정수로 입력해 주세요.');
  }
  return Number(value);
}

export function formatOutsideInsuranceCounts(counts = {}, { hideZero = false } = {}) {
  return OUTSIDE_INSURANCE_TREATMENTS.flatMap(({ key, label }) => {
    const count = counts[key];
    return count == null || (hideZero && count === 0) ? [] : [`${label} ${count}회`];
  });
}

export async function readOutsideInsuranceCounts(client, chartNumbers) {
  const charts = [...new Set(chartNumbers.map((chart) => String(chart ?? '').trim()).filter(Boolean))];
  const result = new Map(charts.map((chart) => [chart, {}]));
  const batches = [];
  for (let start = 0; start < charts.length; start += CHART_BATCH_SIZE) {
    batches.push(charts.slice(start, start + CHART_BATCH_SIZE));
  }
  await Promise.all(batches.map(async (batch) => {
    const { data, error } = await client.from(TABLE)
      .select('chart_number,treatment,visit_count')
      .in('chart_number', batch);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('타병원 회차 조회에 실패했습니다.');
    for (const row of data) {
      const counts = result.get(row.chart_number);
      if (counts && row.visit_count != null) counts[row.treatment] = row.visit_count;
    }
  }));
  return result;
}

export async function saveOutsideInsuranceCounts(client, chartNumber, draft, saved) {
  const chart = String(chartNumber ?? '').trim();
  if (!chart) throw new Error('차트번호가 있는 환자 셀을 선택해 주세요.');
  const rows = OUTSIDE_INSURANCE_TREATMENTS.flatMap(({ key }) => {
    const count = parseOutsideInsuranceCount(draft[key]);
    return count === (saved[key] ?? null)
      ? []
      : [{ chart_number: chart, treatment: key, visit_count: count }];
  });
  if (!rows.length) return saved;

  const { data, error } = await client.from(TABLE)
    .upsert(rows, { onConflict: 'chart_number,treatment' })
    .select('treatment,visit_count');
  if (error) throw error;
  if (!Array.isArray(data) || data.length !== rows.length) {
    throw new Error('타병원 회차 저장을 확인하지 못했습니다.');
  }
  return { ...saved, ...Object.fromEntries(data.map((row) => [row.treatment, row.visit_count])) };
}
