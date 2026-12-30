const MISSING_COMPLEXITY_MARKERS = new Set([
  'not set',
  'unknown',
  'unknown-db',
  'check main view'
]);

export function isComplexityMissing(value?: string | null): boolean {
  if (value === undefined || value === null) return true;
  const trimmed = String(value).trim();
  if (!trimmed) return true;
  return MISSING_COMPLEXITY_MARKERS.has(trimmed.toLowerCase());
}

export function formatComplexity(value?: string | null): string {
  if (isComplexityMissing(value)) return 'Not Set';
  return String(value).trim();
}

export function getComplexityBadgeClass(value?: string | null): string {
  if (isComplexityMissing(value)) {
    return 'text-zinc-400 border-zinc-500/30 bg-zinc-500/10';
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized.includes('hard') || normalized === 'high' || normalized === 'critical') {
    return 'text-red-400 border-red-400/30 bg-red-400/10';
  }
  if (normalized.includes('medium') || normalized.includes('mid')) {
    return 'text-yellow-400 border-yellow-400/30 bg-yellow-400/10';
  }
  if (normalized.includes('easy') || normalized === 'low') {
    return 'text-green-400 border-green-400/30 bg-green-400/10';
  }
  return 'text-blue-400 border-blue-400/30 bg-blue-400/10';
}

export function getComplexityIconTextClass(value?: string | null): string {
  if (isComplexityMissing(value)) return 'text-zinc-400';
  const normalized = String(value).trim().toLowerCase();
  if (normalized.includes('hard') || normalized === 'high' || normalized === 'critical') {
    return 'text-red-400';
  }
  if (normalized.includes('medium') || normalized.includes('mid')) {
    return 'text-yellow-400';
  }
  if (normalized.includes('easy') || normalized === 'low') {
    return 'text-green-400';
  }
  return 'text-blue-400';
}
