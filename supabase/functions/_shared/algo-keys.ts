/**
 * Source canonique partagée des 25 canaux algorithmiques actifs (alignée 1-pour-1
 * sur `AlgoKey` dans `src/shared/prediction.types.ts`).
 */
export const CANONICAL_ALGO_KEYS = [
  'frequency',
  'gap',
  'spectral',
  'markov',
  'bayes',
  'momentum',
  'affinity',
  'spatial',
  'temporal',
  'fractal',
  'shadow',
  'network',
  'echo_state',
  'gap_sequence',
  'derived_neighbor',
  'gap_pattern',
  'sequence_pattern',
  'gap_cadence',
  'gap_trend',
  'inter_monthly_resonance',
  'isolation_anomaly',
  'gap_band_sequence',
  'machine_transfer',
  'inter_draw_resonance',
  'jaccard',
] as const;

export type CanonicalAlgoKey = (typeof CANONICAL_ALGO_KEYS)[number];

export const CANONICAL_ALGO_SET: ReadonlySet<string> = new Set<string>(CANONICAL_ALGO_KEYS);

const LEGACY_ALGO_ALIASES: Record<string, CanonicalAlgoKey> = {
  machine_bias: 'machine_transfer',
  wavelet: 'inter_monthly_resonance',
};

export interface AlgoChannelMeta {
  key: CanonicalAlgoKey;
  description: string;
  axis:
    | 'repeatShort'
    | 'machineTransfer'
    | 'neighbor'
    | 'mirror'
    | 'markov'
    | 'trend'
    | 'seasonal'
    | 'structuralCoherence';
}

export const CANONICAL_ALGO_METADATA: readonly AlgoChannelMeta[] = [
  { key: 'frequency', description: 'analyse classique de fréquence de sortie', axis: 'trend' },
  { key: 'gap', description: "analyse d'écarts de sortie", axis: 'trend' },
  { key: 'spectral', description: 'transformation de Fourier spectrale', axis: 'seasonal' },
  { key: 'markov', description: 'chaînes de transition markoviennes de premier ordre', axis: 'markov' },
  { key: 'bayes', description: 'loi bayésienne de probabilités a posteriori', axis: 'repeatShort' },
  { key: 'momentum', description: 'vitesse locale de sortie et accélération récente', axis: 'repeatShort' },
  { key: 'affinity', description: "indices d'affinités de co-occurrence de paires", axis: 'neighbor' },
  { key: 'spatial', description: 'topologie et géométrie des numéros sur la grille', axis: 'structuralCoherence' },
  { key: 'temporal', description: 'processus de Hawkes spatio-temporel', axis: 'seasonal' },
  { key: 'fractal', description: 'analyse multi-fractale et exposant de Hurst', axis: 'structuralCoherence' },
  { key: 'shadow', description: 'lissage topologique gaussien du spillover des derniers gagnants', axis: 'mirror' },
  { key: 'network', description: "lift continu de co-occurrence sur le graphe d'affinités réelles", axis: 'structuralCoherence' },
  { key: 'echo_state', description: "réseau à état d'écho de réservoir", axis: 'seasonal' },
  { key: 'gap_sequence', description: "champ moyen d'Ising et potentiel d'aimantation topologique", axis: 'structuralCoherence' },
  { key: 'derived_neighbor', description: 'corrélation par voisinage dérivé', axis: 'neighbor' },
  { key: 'gap_pattern', description: 'processus de Hawkes discret multivarié auto-excitant', axis: 'repeatShort' },
  { key: 'sequence_pattern', description: 'entropie de permutation locale et compressibilité', axis: 'seasonal' },
  { key: 'gap_cadence', description: 'rythme et cadence harmonique des écarts', axis: 'trend' },
  { key: 'gap_trend', description: 'tendance de dérive locale par lissage de Holt', axis: 'trend' },
  { key: 'inter_monthly_resonance', description: 'ondelettes continues multi-échelles de Ricker (T0 = 18 tirages)', axis: 'seasonal' },
  { key: 'isolation_anomaly', description: "fusion à variance inverse des scores d'anomalie et d'écart", axis: 'mirror' },
  { key: 'gap_band_sequence', description: "chaînes de Markov sur les tranches d'écarts", axis: 'markov' },
  { key: 'machine_transfer', description: 'carry-over cinématique du plateau Machine vers les Gagnants', axis: 'machineTransfer' },
  { key: 'inter_draw_resonance', description: 'flux inter-tirages à réseaux fermés et résonance miroir', axis: 'mirror' },
  { key: 'jaccard', description: 'similarité ensembliste de Jaccard pondérée par récence', axis: 'neighbor' },
] as const;

export function buildDefaultCanonicalWeights(includeMachine = true): Record<CanonicalAlgoKey, number> {
  const activeCount = includeMachine ? CANONICAL_ALGO_KEYS.length : CANONICAL_ALGO_KEYS.length - 1;
  const uniform = 1.0 / Math.max(1, activeCount);
  const weights = {} as Record<CanonicalAlgoKey, number>;
  for (const key of CANONICAL_ALGO_KEYS) {
    weights[key] = !includeMachine && key === 'machine_transfer' ? 0 : uniform;
  }
  return weights;
}

export function normalizeCanonicalWeights(
  rawWeights: Record<string, unknown> | undefined | null,
  options: { includeMachine?: boolean; minFloor?: number } = {}
): Record<CanonicalAlgoKey, number> {
  const includeMachine = options.includeMachine ?? true;
  const minFloor = options.minFloor ?? 1e-4;
  const mapped: Record<string, number> = {};

  if (rawWeights && typeof rawWeights === 'object') {
    for (const [rawKey, rawVal] of Object.entries(rawWeights)) {
      const targetKey = LEGACY_ALGO_ALIASES[rawKey] || rawKey;
      if (!CANONICAL_ALGO_SET.has(targetKey)) continue;
      const numeric = Number(rawVal);
      if (Number.isFinite(numeric) && numeric >= 0) {
        mapped[targetKey] = (mapped[targetKey] ?? 0) + numeric;
      }
    }
  }

  const activeCount = includeMachine ? CANONICAL_ALGO_KEYS.length : CANONICAL_ALGO_KEYS.length - 1;
  const fallbackWeight = 1.0 / Math.max(1, activeCount);
  const out = {} as Record<CanonicalAlgoKey, number>;
  let sum = 0;

  for (const key of CANONICAL_ALGO_KEYS) {
    if (!includeMachine && key === 'machine_transfer') {
      out[key] = 0;
      continue;
    }
    const candidate = mapped[key];
    const clean =
      typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0
        ? Math.max(minFloor, candidate)
        : Math.max(minFloor, fallbackWeight);
    out[key] = clean;
    sum += clean;
  }

  if (sum > 0) {
    for (const key of CANONICAL_ALGO_KEYS) {
      out[key] = out[key] > 0 ? out[key] / sum : 0;
    }
  }

  return out;
}
