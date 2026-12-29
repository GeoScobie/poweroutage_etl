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
  'des', 'partido', 'departemento', 'departamento', 'of', 'st', 'saint', 'sainte', 'ste', 'mt', 'mount', 'greater', 'corporation', 'comté', 'comté',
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

/**
 * Spacing-insensitive key that keeps particles such as du/la/de (looseKey drops them, which turns
 * "DU Page" into "page"). "DU Page County" and "DuPage County" both become "dupage".
 */
export function spacingKey(name: string): string {
  let s = foldAccents(name).toLowerCase();
  s = s.replace(/\bste\.?\b/g, 'sainte').replace(/\bst\.?\b/g, 'saint').replace(/\bmt\.?\b/g, 'mount');
  s = s.replace(/\b(county|parish|borough|municipality)\b/g, '');
  return s.replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/g, '');
}

/**
 * Utility area names that refer to an OSM polygon under a different name.
 * Key: country + '|' + spacingKey(utility name); value: OSM polygon name.
 */
export const NAME_ALIASES: Record<string, string> = {
  'US|saintthomas': 'Saint Thomas - Saint John District',
  'US|saintjohn': 'Saint Thomas - Saint John District',
  'US|saintcroix': 'Saint Croix District',
  'AR|caba': 'Ciudad Autónoma de Buenos Aires',
  'AR|cabacapitalfederal': 'Ciudad Autónoma de Buenos Aires',
  'AR|capitalfederal': 'Ciudad Autónoma de Buenos Aires',
  'AR|capitalgp': 'Ciudad Autónoma de Buenos Aires',
  'AR|capitalrp': 'Ciudad Autónoma de Buenos Aires',
};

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
  // Japanese romanized suffixes: "Toyooka-shi" -> "Toyooka", "Shin-onsen-cho Mikata-gun" -> "Shin-onsen"
  for (const v of [...out]) {
    const j = v.replace(/-(shi|cho|chō|machi|mura|son|ku)\b/gi, '').replace(/\s+[A-Z][a-z]+-gun\b/g, '').trim();
    if (j && j !== v) out.add(j);
  }
  out.add(base.replace(/\s*\([^)]*\)\s*/g, ' ').trim());
  return Array.from(out).filter(Boolean);
}
