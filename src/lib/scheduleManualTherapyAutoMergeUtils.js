import { buildManualTherapyMergePayload, getManualTherapyRowSpan } from './manualTherapyMergeUtils.js';
import { get4060PrescriptionFromContent, getConfiguredDoseTagFromContent, normalizeDoseTagInput } from './schedulerContentFormat.js';
import { splitSchedulerInlineNote } from './schedulerCellTextUtils.js';

function getDoseTagFromContent(content = '', doseTags = {}) {
  const configuredTag = getConfiguredDoseTagFromContent(content, doseTags);
  if (configuredTag) return configuredTag;
  const detectedPrescription = get4060PrescriptionFromContent(content);
  return String(detectedPrescription || '').replace(/[^\d]/g, '');
}

function getMatchingDoseTagPrescriptions(content, doseTags = {}) {
  const contentDoseTag = getDoseTagFromContent(content, doseTags);
  if (!contentDoseTag || !doseTags || typeof doseTags !== 'object') return [];
  const normalizedTarget = contentDoseTag.toUpperCase();
  return Object.entries(doseTags)
    .filter(([, tag]) => normalizeDoseTagInput(tag).toUpperCase() === normalizedTarget)
    .map(([candidate]) => candidate);
}

function findPrescriptionByDoseTag(
  content,
  doseTags = {},
  durationMinutesMap = {},
  slotMinutes,
  preferredPrescription = ''
) {
  const matchingCandidates = getMatchingDoseTagPrescriptions(content, doseTags);
  if (matchingCandidates.length === 0) return '';

  const preferred = String(preferredPrescription || '').trim();
  if (preferred && matchingCandidates.includes(preferred)) {
    return getManualTherapyRowSpan(preferred, { durationMinutesMap, slotMinutes }) > 1
      ? preferred
      : '';
  }

  return matchingCandidates.find((candidate) => (
    getManualTherapyRowSpan(candidate, { durationMinutesMap, slotMinutes }) > 1
  )) || '';
}

function hasActivePrescriptionConfig(durationMinutesMap = {}, doseTags = {}) {
  return (
    (durationMinutesMap && typeof durationMinutesMap === 'object' && Object.keys(durationMinutesMap).length > 0) ||
    (doseTags && typeof doseTags === 'object' && Object.keys(doseTags).length > 0)
  );
}

function isConfiguredAutoPrescription(prescription, durationMinutesMap = {}, doseTags = {}) {
  const value = String(prescription || '').trim();
  if (!value) return false;
  if (!hasActivePrescriptionConfig(durationMinutesMap, doseTags)) return true;
  return (
    Object.prototype.hasOwnProperty.call(durationMinutesMap || {}, value) ||
    Object.prototype.hasOwnProperty.call(doseTags || {}, value)
  );
}

export function hasTrailingTextAfterVisitSuffix(content = '') {
  return splitSchedulerInlineNote(content).hasInlineNote;
}

export function resolveManualTherapyAutoPrescription({
  content = '',
  prescription = '',
  durationMinutesMap = {},
  doseTags = {},
  slotMinutes,
} = {}) {
  const explicitPrescription = String(prescription || '').trim();
  const matchingDoseTagPrescriptions = getMatchingDoseTagPrescriptions(content, doseTags);
  if (explicitPrescription && matchingDoseTagPrescriptions.includes(explicitPrescription)) {
    return getManualTherapyRowSpan(explicitPrescription, { durationMinutesMap, slotMinutes }) > 1
      ? explicitPrescription
      : '';
  }

  const doseTagPrescription = findPrescriptionByDoseTag(
    content,
    doseTags,
    durationMinutesMap,
    slotMinutes,
    explicitPrescription
  );
  if (doseTagPrescription) return doseTagPrescription;

  const contentPrescription = get4060PrescriptionFromContent(content);
  if (
    isConfiguredAutoPrescription(contentPrescription, durationMinutesMap, doseTags) &&
    getManualTherapyRowSpan(contentPrescription, { durationMinutesMap, slotMinutes }) > 1
  ) {
    return contentPrescription;
  }

  if (
    isConfiguredAutoPrescription(explicitPrescription, durationMinutesMap, doseTags) &&
    getManualTherapyRowSpan(explicitPrescription, { durationMinutesMap, slotMinutes }) > 1
  ) {
    return explicitPrescription;
  }

  return '';
}

export function buildManualTherapyAutoMergePayload({
  content = '',
  prescription = '',
  durationMinutesMap = {},
  doseTags = {},
  slotMinutes,
  preservePrescription = false,
  oldContent: _oldContent = '',
  oldPrescription: _oldPrescription = '',
  ...rest
}) {
  const finalSlotMinutes = Number(slotMinutes) || 20;

  const resolvedPrescription = preservePrescription ? String(prescription || '').trim() : resolveManualTherapyAutoPrescription({
    content,
    prescription,
    durationMinutesMap,
    doseTags,
    slotMinutes: finalSlotMinutes,
  });

  const explicitPrescription = String(prescription || '').trim();
  const finalPrescription = preservePrescription ? explicitPrescription : resolvedPrescription ||
    (isConfiguredAutoPrescription(explicitPrescription, durationMinutesMap, doseTags) ? explicitPrescription : '');
  const rowSpan = getManualTherapyRowSpan(finalPrescription, { durationMinutesMap, slotMinutes: finalSlotMinutes });

  // 10분 단위일 때 내용이 존재하면 무조건 최소 2칸 강제 병합 보장
  let targetRowSpan = rowSpan;
  const hasTextContent = String(content || '').trim() && String(content || '').trim() !== '\u200B';
  const hasVisitTrailingText = hasTrailingTextAfterVisitSuffix(content);
  const hasSingleSlotPrescription = Boolean(finalPrescription) && rowSpan <= 1;

  if ((finalSlotMinutes === 10 && hasTextContent && !hasSingleSlotPrescription) || hasVisitTrailingText) {
    targetRowSpan = Math.max(2, rowSpan);
  }

  if (targetRowSpan <= 1) {
    return {
      ok: false,
      reason: 'not-merged',
      payload: [],
      affectedKeys: [],
      resolvedPrescription: finalPrescription,
    };
  }

  // targetRowSpan을 buildManualTherapyMergePayload가 정상 파싱하도록 durationMinutesMap에 임시 맵핑
  const tempDurationMap = {
    ...durationMinutesMap,
  };
  if (finalPrescription) {
    tempDurationMap[finalPrescription] = targetRowSpan * finalSlotMinutes;
  } else {
    tempDurationMap[''] = targetRowSpan * finalSlotMinutes;
  }

  const result = buildManualTherapyMergePayload({
    ...rest,
    content,
    prescription: finalPrescription,
    durationMinutesMap: tempDurationMap,
    slotMinutes: finalSlotMinutes,
  });

  return {
    ...result,
    resolvedPrescription: finalPrescription,
  };
}
