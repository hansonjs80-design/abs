import {
  getEffectiveSettlementSettings,
  getEffectiveShinjangSpraySettings,
} from './settlementSettings.js';
import {
  get4060PrescriptionFromContent,
  getConfiguredDoseTagFromContent,
  normalizeDoseTagInput,
} from './schedulerContentFormat.js';

function uniquePrescriptionList(...sources) {
  const seen = new Set();
  const result = [];
  sources.forEach((source) => {
    if (!source) return;
    const values = Array.isArray(source) ? source : Object.keys(source);
    values.forEach((item) => {
      const value = String(item || '').trim();
      if (!value || seen.has(value)) return;
      seen.add(value);
      result.push(value);
    });
  });
  return result;
}

function buildSchedulerPrescriptionList(settings, year, month, type) {
  const effective = getEffectiveSettlementSettings(settings, year, month, type);

  return uniquePrescriptionList(effective?.prescriptions);
}

function filterPrescriptionMap(source, activePrescriptions) {
  const activeSet = new Set(
    (Array.isArray(activePrescriptions) ? activePrescriptions : [])
      .map((prescription) => String(prescription || '').trim())
      .filter(Boolean)
  );
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
  return Object.fromEntries(
    Object.entries(source).filter(([prescription]) => activeSet.has(String(prescription || '').trim()))
  );
}

function filterPrescriptionList(source, activePrescriptions) {
  const activeSet = new Set(
    (Array.isArray(activePrescriptions) ? activePrescriptions : [])
      .map((prescription) => String(prescription || '').trim())
      .filter(Boolean)
  );
  if (!Array.isArray(source)) return [];
  return source.filter((prescription) => activeSet.has(String(prescription || '').trim()));
}

export function getPrescriptionScheduleSettings(settings, year, month) {
  const shockwave = getEffectiveSettlementSettings(settings, year, month, 'shockwave');
  const manualTherapy = getEffectiveSettlementSettings(settings, year, month, 'manual_therapy');
  const shinjangSpray = getEffectiveShinjangSpraySettings(settings, year, month);
  const isShinjangSpray = (prescription) => String(prescription || '').includes('신장분사');
  const schedulerShinjangSprayPrescriptions = uniquePrescriptionList(shinjangSpray.prescriptions)
    .filter((prescription) => !shinjangSpray.hidden_prescriptions.includes(prescription));
  const shinjangPrescriptionKeys = new Set(
    schedulerShinjangSprayPrescriptions.map(normalizePrescriptionGroupKey)
  );
  const schedulerShockwavePrescriptions = buildSchedulerPrescriptionList(settings, year, month, 'shockwave')
    .filter((prescription) => (
      !isShinjangSpray(prescription)
      && !shinjangPrescriptionKeys.has(normalizePrescriptionGroupKey(prescription))
    ));
  const schedulerManualTherapyPrescriptions = buildSchedulerPrescriptionList(settings, year, month, 'manual_therapy')
    .filter((prescription) => (
      !isShinjangSpray(prescription)
      && !shinjangPrescriptionKeys.has(normalizePrescriptionGroupKey(prescription))
    ));

  return {
    shockwave,
    manualTherapy,
    shinjangSpray,
    schedulerPrescriptions: {
      shockwave: schedulerShockwavePrescriptions,
      manualTherapy: schedulerManualTherapyPrescriptions,
      shinjangSpray: schedulerShinjangSprayPrescriptions,
      all: uniquePrescriptionList(
        schedulerShockwavePrescriptions,
        schedulerManualTherapyPrescriptions,
        schedulerShinjangSprayPrescriptions
      ),
    },
    durationMinutesMap: {
      ...filterPrescriptionMap(shockwave?.duration_minutes, schedulerShockwavePrescriptions),
      ...filterPrescriptionMap(manualTherapy?.duration_minutes, schedulerManualTherapyPrescriptions),
      ...filterPrescriptionMap(shinjangSpray?.duration_minutes, schedulerShinjangSprayPrescriptions),
    },
    doseTags: {
      ...filterPrescriptionMap(shockwave?.dose_tags, schedulerShockwavePrescriptions),
      ...filterPrescriptionMap(manualTherapy?.dose_tags, schedulerManualTherapyPrescriptions),
      ...filterPrescriptionMap(shinjangSpray?.dose_tags, schedulerShinjangSprayPrescriptions),
    },
    visitLineBreakPrescriptions: [
      ...filterPrescriptionList(shockwave?.visit_line_break_prescriptions, schedulerShockwavePrescriptions),
      ...filterPrescriptionList(manualTherapy?.visit_line_break_prescriptions, schedulerManualTherapyPrescriptions),
      ...filterPrescriptionList(shinjangSpray?.visit_line_break_prescriptions, schedulerShinjangSprayPrescriptions),
    ],
    hiddenPrescriptions: [
      ...(shockwave?.hidden_prescriptions || []),
      ...(manualTherapy?.hidden_prescriptions || []),
      ...(shinjangSpray?.hidden_prescriptions || []),
    ],
  };
}

export function normalizePrescriptionGroupKey(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function buildPrescriptionGroupKeySet(prescriptions) {
  return new Set(
    (Array.isArray(prescriptions) ? prescriptions : [])
      .map(normalizePrescriptionGroupKey)
      .filter(Boolean)
  );
}

function classifyExplicitPrescriptionGroup(
  rawPrescription,
  { shinjangSprayKeys, manualKeys, shockwaveKeys }
) {
  const prescription = String(rawPrescription || '').trim();
  const prescriptionKey = normalizePrescriptionGroupKey(prescription);
  if (!prescriptionKey) return '';

  if (
    shinjangSprayKeys.has(prescriptionKey)
    || prescription.includes('신장분사')
  ) return 'shinjang_spray';
  if (
    manualKeys.has(prescriptionKey)
    || prescription.includes('도수')
    || /^\d{2,3}\s*분$/u.test(prescription)
  ) return 'manual_therapy';
  if (
    shockwaveKeys.has(prescriptionKey)
    || prescription.includes('충격파')
  ) return 'shockwave';

  return '';
}

function mapSupportsDoseTag(doseTagMap, targetTag) {
  if (!targetTag || !doseTagMap || typeof doseTagMap !== 'object') return false;
  return Object.values(doseTagMap).some(
    (tag) => normalizeDoseTagInput(tag).toUpperCase() === targetTag
  );
}

function getMatchingPrescriptionsInMap(doseTagMap, targetTag) {
  if (!targetTag || !doseTagMap || typeof doseTagMap !== 'object') return [];
  return Object.entries(doseTagMap)
    .filter(([, tag]) => normalizeDoseTagInput(tag).toUpperCase() === targetTag)
    .map(([prescription]) => prescription);
}

function computeExpectedScheduleRowSpan(prescription, durationMinutesMap = {}, settings = {}) {
  const slotMinutes = Math.max(1, Number(settings?.interval_minutes) || 10);
  const labelInterval = Math.max(slotMinutes, Number(settings?.time_label_interval_minutes) || 20);
  const plainRowSpan = slotMinutes < labelInterval
    ? Math.max(1, Math.round(labelInterval / slotMinutes))
    : 1;
  const duration = Number(durationMinutesMap?.[prescription]) || 0;
  if (duration > 0) {
    return Math.max(plainRowSpan, Math.ceil(duration / slotMinutes));
  }
  return plainRowSpan;
}

export function getScheduleItemTreatmentGroup(item, settings, year, month, options = {}) {
  const config = getPrescriptionScheduleSettings(settings, year, month);
  const shinjangSprayPrescriptions = config.schedulerPrescriptions?.shinjangSpray || [];
  const manualPrescriptions = config.schedulerPrescriptions?.manualTherapy || [];
  const shockwavePrescriptions = config.schedulerPrescriptions?.shockwave || [];
  const groupKeySets = {
    shinjangSprayKeys: buildPrescriptionGroupKeySet(shinjangSprayPrescriptions),
    manualKeys: buildPrescriptionGroupKeySet(manualPrescriptions),
    shockwaveKeys: buildPrescriptionGroupKeySet(shockwavePrescriptions),
  };

  const explicitGroup = classifyExplicitPrescriptionGroup(item?.prescription, groupKeySets);
  if (explicitGroup) return explicitGroup;

  const content = String(item?.content || '').trim();
  const detectedTag = normalizeDoseTagInput(
    getConfiguredDoseTagFromContent(content, config.doseTags)
  ).toUpperCase();

  const shinjangSprayDoseTags = filterPrescriptionMap(
    config.shinjangSpray?.dose_tags,
    shinjangSprayPrescriptions
  );
  const manualDoseTags = filterPrescriptionMap(config.manualTherapy?.dose_tags, manualPrescriptions);
  const shockwaveDoseTags = filterPrescriptionMap(config.shockwave?.dose_tags, shockwavePrescriptions);

  if (detectedTag) {
    const groupCandidates = [];
    if (mapSupportsDoseTag(shinjangSprayDoseTags, detectedTag)) {
      groupCandidates.push({
        group: 'shinjang_spray',
        prescriptions: getMatchingPrescriptionsInMap(shinjangSprayDoseTags, detectedTag),
      });
    }
    if (mapSupportsDoseTag(manualDoseTags, detectedTag)) {
      groupCandidates.push({
        group: 'manual_therapy',
        prescriptions: getMatchingPrescriptionsInMap(manualDoseTags, detectedTag),
      });
    }
    if (mapSupportsDoseTag(shockwaveDoseTags, detectedTag)) {
      groupCandidates.push({
        group: 'shockwave',
        prescriptions: getMatchingPrescriptionsInMap(shockwaveDoseTags, detectedTag),
      });
    }

    if (groupCandidates.length === 1) {
      return groupCandidates[0].group;
    }

    if (groupCandidates.length > 1) {
      const allMatchingPrescriptions = groupCandidates.flatMap((entry) => entry.prescriptions);
      if (options?.preferredPrescriptions) {
        const preferredResolved = resolveSharedDoseTagPrescription(
          allMatchingPrescriptions,
          options.preferredPrescriptions,
          { allowAmbiguousFallback: false }
        );
        const preferredGroup = classifyExplicitPrescriptionGroup(preferredResolved, groupKeySets);
        if (preferredGroup) return preferredGroup;
      }

      const mergeSpan = item?.merge_span;
      const actualRowSpan = !mergeSpan?.mergedInto ? Number(mergeSpan?.rowSpan) || 0 : 0;
      if (actualRowSpan >= 1) {
        const spanMatchingGroups = groupCandidates.filter((entry) => (
          entry.prescriptions.some(
            (prescription) => computeExpectedScheduleRowSpan(
              prescription,
              config.durationMinutesMap,
              settings
            ) === actualRowSpan
          )
        ));
        if (spanMatchingGroups.length === 1) {
          return spanMatchingGroups[0].group;
        }
      }

      if (
        get4060PrescriptionFromContent(content)
        && groupCandidates.some((entry) => entry.group === 'manual_therapy')
      ) {
        return 'manual_therapy';
      }

      return groupCandidates[0].group;
    }
  }

  const legacyManualPrescription = get4060PrescriptionFromContent(content);
  if (legacyManualPrescription) {
    const legacyDigits = legacyManualPrescription.match(/(\d{2,3})/)?.[1] || '';
    const hasMatchingManual = groupKeySets.manualKeys.has(
      normalizePrescriptionGroupKey(legacyManualPrescription)
    ) || (legacyDigits && manualPrescriptions.some(
      (prescription) => prescription.includes('도수') && prescription.includes(legacyDigits)
    ));
    if (hasMatchingManual) {
      return 'manual_therapy';
    }
  }

  return '';
}

function getActiveSchedulerPrescriptionSet(config = {}) {
  const source = Array.isArray(config?.schedulerPrescriptions?.all)
    ? config.schedulerPrescriptions.all
    : [
        ...(Array.isArray(config?.shockwave?.prescriptions) ? config.shockwave.prescriptions : []),
        ...(Array.isArray(config?.manualTherapy?.prescriptions) ? config.manualTherapy.prescriptions : []),
      ];
  return new Set(
    source
      .map((prescription) => String(prescription || '').trim())
      .filter(Boolean)
  );
}

export function isInactiveLegacyManualDoseScheduleItem(item, config = {}) {
  const activePrescriptionSet = getActiveSchedulerPrescriptionSet(config);
  if (activePrescriptionSet.size === 0) return false;

  const prescription = String(item?.prescription || '').trim();
  if (prescription && activePrescriptionSet.has(prescription)) {
    return false;
  }

  const content = String(item?.content || '').trim();
  const configuredDoseTag = getConfiguredDoseTagFromContent(content, config?.doseTags || {});
  if (configuredDoseTag) return false;

  const legacyContentPrescription = get4060PrescriptionFromContent(content);
  if (legacyContentPrescription && !activePrescriptionSet.has(legacyContentPrescription)) {
    const legacyDigits = legacyContentPrescription.match(/(\d{2,3})/)?.[1] || '';
    const hasCustomNamedManualMatch = legacyDigits && [...activePrescriptionSet].some(
      (candidate) => candidate.includes('도수') && candidate.includes(legacyDigits)
    );
    if (!hasCustomNamedManualMatch) return true;
  }

  if (/^(?:40|60)분$/u.test(prescription) && !activePrescriptionSet.has(prescription)) {
    return true;
  }

  return false;
}

export function getConfiguredDoseTag(settings, year, month, prescription) {
  const config = getPrescriptionScheduleSettings(settings, year, month);
  return config.doseTags?.[prescription] || '';
}

export function getMatchingPrescriptionsForConfiguredDoseTag(settings, year, month, content) {
  const config = getPrescriptionScheduleSettings(settings, year, month);
  const contentTag = getConfiguredDoseTagFromContent(content, config.doseTags);
  if (!contentTag) return [];

  const targetTag = normalizeDoseTagInput(contentTag).toUpperCase();
  const orderedPrescriptions = Array.isArray(config?.schedulerPrescriptions?.all) && config.schedulerPrescriptions.all.length > 0
    ? config.schedulerPrescriptions.all
    : Object.keys(config.doseTags || {});

  const matches = [];
  const seen = new Set();
  orderedPrescriptions.forEach((prescription) => {
    const tag = config.doseTags?.[prescription];
    if (!tag) return;
    if (normalizeDoseTagInput(tag).toUpperCase() !== targetTag) return;
    if (seen.has(prescription)) return;
    seen.add(prescription);
    matches.push(prescription);
  });

  Object.entries(config.doseTags || {}).forEach(([prescription, tag]) => {
    if (!tag || seen.has(prescription)) return;
    if (normalizeDoseTagInput(tag).toUpperCase() !== targetTag) return;
    seen.add(prescription);
    matches.push(prescription);
  });

  return matches;
}

export function resolveSharedDoseTagPrescription(
  matchingPrescriptions = [],
  preferredPrescriptions = [],
  options = {}
) {
  const matches = (Array.isArray(matchingPrescriptions) ? matchingPrescriptions : [])
    .map((item) => String(item || '').trim())
    .filter(Boolean);
  if (matches.length === 0) return '';
  if (matches.length === 1) return matches[0];

  const matchByGroupKey = new Map();
  matches.forEach((prescription) => {
    const key = normalizePrescriptionGroupKey(prescription);
    if (key && !matchByGroupKey.has(key)) {
      matchByGroupKey.set(key, prescription);
    }
  });

  const preferredList = Array.isArray(preferredPrescriptions)
    ? preferredPrescriptions
    : [preferredPrescriptions];

  for (const rawPreferred of preferredList) {
    const preferred = String(rawPreferred || '').trim();
    if (!preferred) continue;
    if (matches.includes(preferred)) return preferred;

    const preferredKey = normalizePrescriptionGroupKey(preferred);
    if (preferredKey && matchByGroupKey.has(preferredKey)) {
      return matchByGroupKey.get(preferredKey);
    }

    if (preferred.includes('도수') || /^\d{2,3}\s*분$/u.test(preferred)) {
      const preferredDigits = preferred.match(/(\d{2,3})/)?.[1];
      if (preferredDigits) {
        const digitMatch = matches.find((candidate) => (
          (candidate.includes('도수') && candidate.includes(preferredDigits))
          || candidate === `${preferredDigits}분`
        ));
        if (digitMatch) return digitMatch;
      }
    }
  }

  return options?.allowAmbiguousFallback === false ? '' : matches[0];
}

export function getPrescriptionFromConfiguredDoseTag(settings, year, month, content, options = {}) {
  const matches = getMatchingPrescriptionsForConfiguredDoseTag(settings, year, month, content);
  if (matches.length === 0) return '';

  let filteredMatches = matches;
  if (options?.preferredGroup) {
    const config = getPrescriptionScheduleSettings(settings, year, month);
    const groupKeySets = {
      shinjangSprayKeys: buildPrescriptionGroupKeySet(config.schedulerPrescriptions?.shinjangSpray || []),
      manualKeys: buildPrescriptionGroupKeySet(config.schedulerPrescriptions?.manualTherapy || []),
      shockwaveKeys: buildPrescriptionGroupKeySet(config.schedulerPrescriptions?.shockwave || []),
    };
    const groupMatches = matches.filter(
      (candidate) => classifyExplicitPrescriptionGroup(candidate, groupKeySets) === options.preferredGroup
    );
    if (groupMatches.length > 0) {
      filteredMatches = groupMatches;
    }
  }

  return resolveSharedDoseTagPrescription(
    filteredMatches,
    options?.preferredPrescriptions,
    options
  );
}

export function shouldBreakVisitSuffixLine(settings, year, month, prescription) {
  if (!prescription) return false;
  const config = getPrescriptionScheduleSettings(settings, year, month);
  return config.visitLineBreakPrescriptions.includes(prescription);
}
