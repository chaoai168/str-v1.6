const UNIT_SHORT_SUFFIX: Record<string, string> = {
  'PIER6-101': 'P101',
  'PIER6-103': 'P103',
  'PIER6-202': 'P202',
  'PIER6-203': 'P203',
  LARC201: 'L201',
  LARC202: 'L202',
  LARC203: 'L203',
  LARC303: 'L303',
  ODORI501: 'O501',
  ODORI601: 'O601',
  TOKINOMA: 'TOK',
  SHIRAKABA: 'SHIRA',
  LILAC: 'LILAC',
  LAVENDER: 'LAV',
};

export function unitShortSuffix(propertyCode: string | null | undefined): string {
  const key = String(propertyCode || '').trim().toUpperCase();
  if (!key) return '';
  if (UNIT_SHORT_SUFFIX[key]) return UNIT_SHORT_SUFFIX[key];
  return key.replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

export function formatTemplateDisplayName(
  templateKey: string,
  propertyCode?: string | null,
  isBranched?: boolean
): string {
  if (!isBranched || !propertyCode) return templateKey;
  const suffix = unitShortSuffix(propertyCode);
  return suffix ? `${templateKey}_${suffix}` : templateKey;
}
