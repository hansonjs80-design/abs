import { getMonthKey } from './settlementSettings.js';

export const ION_TREATMENT_UNIT_PRICE = 8720;

export function calculateIonTreatmentAmount(count, unitPrice = ION_TREATMENT_UNIT_PRICE) {
  const digits = String(count ?? '').replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');
  if (!digits) return '';
  const numericCount = Number.parseInt(digits, 10);
  if (!Number.isFinite(numericCount) || numericCount < 0) return '';
  return String(numericCount * (Number(unitPrice) || ION_TREATMENT_UNIT_PRICE));
}

export function normalizeManualTherapyIonTreatment(value) {
  const count = String(value?.count ?? '').trim();
  const amount = String(value?.amount ?? '').trim();

  return { count, amount };
}

export function getManualTherapyIonTreatment(settings, year, month) {
  const monthKey = getMonthKey(year, month);
  return normalizeManualTherapyIonTreatment(
    settings?.monthly_settlement_settings?.[monthKey]?.manual_therapy_ion_treatment
  );
}

export function setManualTherapyIonTreatment(settings, year, month, value) {
  const monthKey = getMonthKey(year, month);
  const monthlySettings = settings?.monthly_settlement_settings
    && typeof settings.monthly_settlement_settings === 'object'
    && !Array.isArray(settings.monthly_settlement_settings)
    ? settings.monthly_settlement_settings
    : {};

  return {
    ...monthlySettings,
    [monthKey]: {
      ...(monthlySettings[monthKey] || {}),
      manual_therapy_ion_treatment: normalizeManualTherapyIonTreatment(value),
    },
  };
}

export function getRecentManualTherapyIonTreatmentMonths(settings, year, month, count = 6) {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(year, month - 1 - index, 1);
    const rowYear = date.getFullYear();
    const rowMonth = date.getMonth() + 1;

    return {
      year: rowYear,
      month: rowMonth,
      key: getMonthKey(rowYear, rowMonth),
      value: getManualTherapyIonTreatment(settings, rowYear, rowMonth),
    };
  });
}
