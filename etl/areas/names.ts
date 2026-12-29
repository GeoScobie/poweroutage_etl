/** Name normalization shared by the areas join. */

export function foldAccents(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

/** Same key as pipeline normalizeCountyKey, but accent-folded so "Bécancour" -> "becancour". */
export function areaKey(name: string): string {
  return foldAccents(name)
    .toLowerCase()
    .replace(/\b(county|parish|borough|municipality|city of)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const GENERIC = new Set([
  'county', 'parish', 'borough', 'municipality', 'city', 'town', 'township', 'village', 'of', 'the', 'district',
  'shire', 'council', 'regional', 'rural', 'municipal', 'region', 'area', 'and', 'de', 'du', 'la', 'le', 'les',
  'des', 'of', 'st', 'saint', 'sainte', 'ste', 'mt', 'mount', 'greater', 'corporation', 'comté', 'comté',
]);

/** Looser key: drops generic admin words and "city of"/"town of" prefixes, expands saint. */
export function looseKey(name: string): string {
  let s = foldAccents(name).toLowerCase();
  s = s.replace(/\bste\.?\b/g, 'sainte').replace(/\bst\.?\b/g, 'saint').replace(/\bmt\.?\b/g, 'mount');
  s = s.replace(/\b(regional municipality|rural municipality|municipal district|city|town|township|village|district|county|parish|borough|municipality|shire|council)\s+of\s+/g, '');
  s = s.replace(/^(ville|cite|municipalite|canton|paroisse|village|comté|comte)\s+(de\s+|du\s+|des\s+|d')/g, '');
  const words = s.replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const kept = words.filter((w) => !GENERIC.has(w));
  return (kept.length ? kept : words).join(' ');
}

/** Extra variants for utility-provided names. */
const ABBR: [RegExp, string][] = [
  [/\bplt\.?$/i, 'Plantation'],
  [/\btwp\.?$/i, 'Township'],
  [/\bhts\.?$/i, 'Heights'],
  [/\bspgs\.?$/i, 'Springs'],
];

export function nameVariants(name: string): string[] {
  const out = new Set<string>();
  const base = name.trim();
  if (!base) return [];
  out.add(base);
  for (const [re, rep] of ABBR) if (re.test(base)) out.add(base.replace(re, rep));
  // "Sindìa/Sindia" -> both halves
  if (base.includes('/')) for (const p of base.split('/')) out.add(p.trim());
  // "能代市, Akita" -> Japanese part and latin part
  if (base.includes(',')) for (const p of base.split(',')) out.add(p.trim());
  // "The Council of the Municipality of Hunters Hill" -> "Hunters Hill"
  const m = base.match(/(?:council of the|council of)\s+(?:(?:municipality|city|shire|town)\s+of\s+)?(.+)$/i);
  if (m) out.add(m[1]);
  // "Caba (Capital Federal)" -> "Caba"
  out.add(base.replace(/\s*\([^)]*\)\s*/g, ' ').trim());
  return Array.from(out).filter(Boolean);
}
