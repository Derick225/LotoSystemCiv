import type { AlgoKey } from './prediction.types';

export type GeneCategoryName =
  | 'Fréquentiel & Transition'
  | 'Mathématique & Structural'
  | 'Dynamiques Avancées';

export interface CanonicalGeneDefinition {
  key: AlgoKey;
  label: string;
  category: GeneCategoryName;
  description: string;
}

export const CANONICAL_GENE_REGISTRY: readonly CanonicalGeneDefinition[] = [
  {
    key: 'frequency' as AlgoKey,
    label: 'Fréquence',
    category: 'Fréquentiel & Transition',
    description: 'analyse classique de fréquence de sortie',
  },
  {
    key: 'gap' as AlgoKey,
    label: 'Écart',
    category: 'Fréquentiel & Transition',
    description: "analyse d'écarts de sortie",
  },
  {
    key: 'spectral' as AlgoKey,
    label: 'Spectral',
    category: 'Mathématique & Structural',
    description: 'transformation de Fourier spectrale DFT',
  },
  {
    key: 'markov' as AlgoKey,
    label: 'Markov',
    category: 'Fréquentiel & Transition',
    description: 'chaînes de transition markoviennes de premier ordre',
  },
  {
    key: 'bayes' as AlgoKey,
    label: 'Bayes',
    category: 'Fréquentiel & Transition',
    description: 'loi bayésienne de probabilités a posteriori',
  },
  {
    key: 'momentum' as AlgoKey,
    label: 'Momentum',
    category: 'Fréquentiel & Transition',
    description: 'vitesse locale de sortie',
  },
  {
    key: 'affinity' as AlgoKey,
    label: 'Affinité',
    category: 'Dynamiques Avancées',
    description: "indices d'affinités de co-occurrence de paires",
  },
  {
    key: 'spatial' as AlgoKey,
    label: 'Spatial',
    category: 'Dynamiques Avancées',
    description: 'topologie et géométrie des numéros sur la grille 9x10',
  },
  {
    key: 'temporal' as AlgoKey,
    label: 'Temporel',
    category: 'Mathématique & Structural',
    description: 'processus de Hawkes spatio-temporel',
  },
  {
    key: 'fractal' as AlgoKey,
    label: 'Fractal',
    category: 'Mathématique & Structural',
    description: 'analyse multi-fractale des séries de tirages',
  },
  {
    key: 'shadow' as AlgoKey,
    label: 'Probabilité Ombre',
    category: 'Mathématique & Structural',
    description: 'lissage topologique gaussien du spillover des derniers gagnants',
  },
  {
    key: 'network' as AlgoKey,
    label: 'Corrélation Réseau',
    category: 'Dynamiques Avancées',
    description: "lift moyen continu de co-occurrence sur le graphe d'affinités réelles",
  },
  {
    key: 'echo_state' as AlgoKey,
    label: 'Echo State (ESN)',
    category: 'Dynamiques Avancées',
    description: "réseau à état d'écho de réservoir",
  },
  {
    key: 'gap_sequence' as AlgoKey,
    label: "Champ Moyen d'Ising (Spin Network)",
    category: 'Dynamiques Avancées',
    description: "champ moyen d'Ising & potentiel topologique d'aimantation de réseau",
  },
  {
    key: 'derived_neighbor' as AlgoKey,
    label: 'Voisin/Miroir/Ombre',
    category: 'Dynamiques Avancées',
    description: 'corrélation par voisinage dérivé',
  },
  {
    key: 'gap_pattern' as AlgoKey,
    label: 'Processus de Hawkes (Excitation Mutuelle)',
    category: 'Dynamiques Avancées',
    description: 'processus de Hawkes discret multivarié sur les écarts',
  },
  {
    key: 'sequence_pattern' as AlgoKey,
    label: 'Entropie de Permutation Locale',
    category: 'Mathématique & Structural',
    description: 'entropie de permutation locale & compressibilité informationnelle',
  },
  {
    key: 'gap_cadence' as AlgoKey,
    label: "Cadence d'Écarts",
    category: 'Fréquentiel & Transition',
    description: 'rythme et cadence harmonique des écarts',
  },
  {
    key: 'gap_trend' as AlgoKey,
    label: 'Tendance des Écarts',
    category: 'Fréquentiel & Transition',
    description: 'tendance de dérive locale, lissage de Holt niveau + tendance',
  },
  {
    key: 'inter_monthly_resonance' as AlgoKey,
    label: 'Ondelettes Multi-Échelles (Cycle 18)',
    category: 'Mathématique & Structural',
    description: 'transformée en ondelettes continues Ricker sur la période physique T0=18',
  },
  {
    key: 'isolation_anomaly' as AlgoKey,
    label: "Anomalie d'Isolation (Inverse-Variance)",
    category: 'Mathématique & Structural',
    description: "fusion à variance inverse des scores d'anomalie et d'écart",
  },
  {
    key: 'gap_band_sequence' as AlgoKey,
    label: "Transition de Bandes d'Écart",
    category: 'Fréquentiel & Transition',
    description: "chaînes de Markov sur les tranches d'écarts",
  },
  {
    key: 'machine_transfer' as AlgoKey,
    label: 'Transfert Machine',
    category: 'Fréquentiel & Transition',
    description: 'carry-over cinématique du plateau Machine vers les Gagnants ; forcé à 0 sur les tirages sans machine',
  },
  {
    key: 'inter_draw_resonance' as AlgoKey,
    label: 'Résonance Inter-Tirages',
    category: 'Fréquentiel & Transition',
    description: 'flux inter-tirages à réseaux étanches hebdomadaire/quotidien',
  },
  {
    key: 'jaccard' as AlgoKey,
    label: 'Similitude de Jaccard',
    category: 'Mathématique & Structural',
    description: 'similitude de Jaccard ensembliste des tirages précédents',
  },
] as const;

export const CANONICAL_GENE_KEY_LIST = [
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

export type CanonicalGeneKey = typeof CANONICAL_GENE_KEY_LIST[number];

export const LEGACY_GENE_KEY_ALIASES: Record<string, CanonicalGeneKey> = {
  machine_bias: 'machine_transfer',
  wavelet: 'inter_monthly_resonance',
  gaps: 'gap',
};

export const CANONICAL_GENE_LABELS: Record<AlgoKey, string> = CANONICAL_GENE_REGISTRY.reduce(
  (acc, item) => {
    acc[item.key] = item.label;
    return acc;
  },
  {} as Record<AlgoKey, string>
);

export const CANONICAL_GENE_CATEGORIES: Array<{ name: GeneCategoryName; keys: AlgoKey[] }> = [
  {
    name: 'Fréquentiel & Transition',
    keys: CANONICAL_GENE_REGISTRY.filter((g) => g.category === 'Fréquentiel & Transition').map((g) => g.key),
  },
  {
    name: 'Mathématique & Structural',
    keys: CANONICAL_GENE_REGISTRY.filter((g) => g.category === 'Mathématique & Structural').map((g) => g.key),
  },
  {
    name: 'Dynamiques Avancées',
    keys: CANONICAL_GENE_REGISTRY.filter((g) => g.category === 'Dynamiques Avancées').map((g) => g.key),
  },
];
