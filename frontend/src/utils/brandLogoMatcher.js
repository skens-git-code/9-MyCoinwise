import { BRAND_LOGO_BY_ID, BRAND_LOGO_REGISTRY } from '../data/brandLogoRegistry';

/**
 * Normalize a brand, subscription, merchant, or account string for
 * deterministic, conservative matching without altering original financial records.
 */
export function normalizeBrandText(value) {
  if (!value || typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .replace(/['’"`]/g, '')
    .replace(/[_\-/.|,:;()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Precompute sorted alias entries (longest first) once at module load
const ALIAS_ENTRIES = [];
for (const entry of BRAND_LOGO_REGISTRY) {
  const seen = new Set();
  for (const raw of [entry.name, entry.id, ...(entry.aliases || [])]) {
    const norm = normalizeBrandText(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    ALIAS_ENTRIES.push({ norm, entry });
  }
}
ALIAS_ENTRIES.sort((a, b) => b.norm.length - a.norm.length);

// Exact lookup map for O(1) resolution
const EXACT_MAP = new Map();
for (const { norm, entry } of ALIAS_ENTRIES) {
  if (!EXACT_MAP.has(norm)) EXACT_MAP.set(norm, entry);
}

// Common plan/tier suffixes to strip for exact matching
const PLAN_SUFFIX_RE = /\s+(?:plus|pro|max|premium|family|duo|student|basic|standard|lite|individual|personal|business|enterprise|team|teams|essential|essentials|annual|monthly|yearly|membership|subscription|plan|recharge|bill|autopay|auto\s*pay|order|india|online|app|verified|meta\s*verified|nitro|game\s*pass|fiber|black|one|ai\s*premium|ai)$/;

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Resolve a brand entry from an explicit brandId or a merchant/service name.
 * Returns null if no confident match exists (caller should render fallback).
 */
export function resolveBrandLogo(input, explicitBrandId = null) {
  if (explicitBrandId && BRAND_LOGO_BY_ID[explicitBrandId]) {
    return BRAND_LOGO_BY_ID[explicitBrandId];
  }
  const norm = normalizeBrandText(input);
  if (!norm) return null;

  // 1. Direct ID lookup
  if (BRAND_LOGO_BY_ID[norm]) return BRAND_LOGO_BY_ID[norm];

  // 2. Exact name/alias match
  const exact = EXACT_MAP.get(norm);
  if (exact) return exact;

  // 3. Strip trailing plan/tier suffixes iteratively (e.g. "YouTube Premium" -> "youtube")
  let stripped = norm;
  for (let i = 0; i < 3; i++) {
    const next = stripped.replace(PLAN_SUFFIX_RE, '').trim();
    if (next === stripped || !next) break;
    stripped = next;
    const match = EXACT_MAP.get(stripped);
    if (match) return match;
  }

  // 4. Conservative word-boundary match for longer multi-char aliases (>= 3 chars)
  //    Prevents "super" matching "uber" or "max" matching "x".
  for (const { norm: alias, entry } of ALIAS_ENTRIES) {
    if (alias.length < 3) continue;
    const re = new RegExp(`(^|\\s)${escapeRegExp(alias)}(\\s|$)`);
    if (re.test(norm)) return entry;
  }

  return null;
}

/**
 * Return the theme-appropriate local SVG path for a resolved brand entry.
 */
export function getBrandAssetPath(entry, theme = 'dark') {
  if (!entry) return null;
  const isDark = theme === 'dark' || theme === 'amoled';
  return isDark && entry.darkPath ? entry.darkPath : entry.path;
}

/**
 * Return the theme-appropriate neutral backing color for the logo container.
 */
export function getBrandContainerBg(entry, theme = 'dark') {
  if (!entry) return null;
  const isDark = theme === 'dark' || theme === 'amoled';
  return isDark && entry.darkContainerBg ? entry.darkContainerBg : (entry.containerBg || '#ffffff');
}
