import { formatInsuranceUsage, INSURANCE_USAGE_COLORS, INSURANCE_USAGE_LABELS } from '../../lib/insuranceUsageUtils';

export default function InsuranceUsageBadge({ usage, status = '조회 중', showLabel = false }) {
  if (!usage) return <span style={{ color: '#64748b', fontSize: '0.8em' }}>{status}</span>;
  const period = usage.periodStart ? `${usage.periodStart} ~ ${usage.periodEnd} 전일` : '집계 시작 전';
  const outsideDetail = usage.outsideCount > 0 ? ` · 원내 ${usage.clinicCount}회 + 타병원 ${usage.outsideCount}회` : '';
  return <span title={`병원 내 관리용 · ${period}${outsideDetail}${usage.selfPay ? ' · (본인) 처방은 횟수 증가 제외' : ''}${usage.isShinjang ? ' · 신장분사는 횟수를 추가하지 않고 이전 치료 횟수를 표시합니다' : ''}`}
    style={{ color: INSURANCE_USAGE_COLORS[usage.category], fontWeight: 800, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
    {showLabel ? `${INSURANCE_USAGE_LABELS[usage.category]} ` : ''}{formatInsuranceUsage(usage, showLabel)}
  </span>;
}
