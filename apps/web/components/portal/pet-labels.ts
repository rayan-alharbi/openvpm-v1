/**
 * Pet-owner wording for patient enums shown in the client portal. The raw
 * values ("canine", "female_spayed") are clinic data, not owner-facing text.
 */

const SPECIES_LABELS: Record<string, { en: string; ar: string }> = {
  canine: { en: "Dog", ar: "كلب" },
  feline: { en: "Cat", ar: "قط" },
  avian: { en: "Bird", ar: "طائر" },
  rabbit: { en: "Rabbit", ar: "أرنب" },
  reptile: { en: "Reptile", ar: "زاحف" },
  equine: { en: "Horse", ar: "خيل" },
  bovine: { en: "Cattle", ar: "أبقار" },
  ovine: { en: "Sheep", ar: "ضأن" },
  caprine: { en: "Goat", ar: "ماعز" },
  porcine: { en: "Pig", ar: "خنزير" },
  poultry: { en: "Poultry", ar: "دواجن" },
  camelid: { en: "Camel", ar: "إبل" },
  other: { en: "Other", ar: "أخرى" },
};

const SEX_LABELS: Record<string, { en: string; ar: string }> = {
  male: { en: "Male", ar: "ذكر" },
  female: { en: "Female", ar: "أنثى" },
  male_neutered: { en: "Male (neutered)", ar: "ذكر مخصي" },
  female_spayed: { en: "Female (spayed)", ar: "أنثى معقّمة" },
};

const SEVERITY_LABELS: Record<string, { en: string; ar: string }> = {
  mild: { en: "Mild", ar: "خفيفة" },
  moderate: { en: "Moderate", ar: "متوسطة" },
  severe: { en: "Severe", ar: "شديدة" },
};

function pick(
  map: Record<string, { en: string; ar: string }>,
  value: string | null | undefined,
  isAr: boolean
): string {
  if (!value) return "";
  const label = map[value];
  if (label) return isAr ? label.ar : label.en;
  return value.replace(/_/g, " ");
}

export function portalSpeciesLabel(
  species: string | null | undefined,
  isAr: boolean
): string {
  return pick(SPECIES_LABELS, species, isAr);
}

export function portalSexLabel(
  sex: string | null | undefined,
  isAr: boolean
): string {
  return pick(SEX_LABELS, sex, isAr);
}

export function portalSeverityLabel(
  severity: string | null | undefined,
  isAr: boolean
): string {
  return pick(SEVERITY_LABELS, severity, isAr);
}
