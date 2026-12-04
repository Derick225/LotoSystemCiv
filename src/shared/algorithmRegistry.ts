import {
  AlgoKey,
  MACRO_FAMILY_DEFINITIONS,
  type MacroFamilyDefinition,
} from './prediction.types';

export type ChromosomalArm =
  | 'STOCHASTIC_INFERENCE'
  | 'TEMPORAL_CADENCE'
  | 'SPECTRAL_FRACTAL'
  | 'TOPOLOGICAL_TRANSFER';

export type AuditLayerCategory =
  | 'temp_freq'
  | 'gaps_cadence'
  | 'markov_point'
  | 'chaos_bayes'
  | 'transient_machine';

export interface CanonicalAlgorithmDefinition {
  key: AlgoKey;
  label: string;
  shortLabel: string;
  chromosomalArm: ChromosomalArm;
  macroFamilyKey: MacroFamilyDefinition['key'];
  auditLayer: AuditLayerCategory;
  auditLayerLabel: string;
  description: string;
  formula: string;
  requiresMachine: boolean;
}

export const CHROMOSOMAL_ARM_LABELS: Record<ChromosomalArm, string> = {
  STOCHASTIC_INFERENCE: 'Inférence Stochastique & Graphes',
  TEMPORAL_CADENCE: 'Dynamique des Écarts & Cadences',
  SPECTRAL_FRACTAL: 'Spectre Fourier, Fractales & Ondes',
  TOPOLOGICAL_TRANSFER: 'Topologie Spatiale & Transferts',
};

export const CHROMOSOMAL_ARM_SHORT_LABELS: Record<ChromosomalArm, string> = {
  STOCHASTIC_INFERENCE: 'Stochastique & Graphes',
  TEMPORAL_CADENCE: 'Écarts & Cadences',
  SPECTRAL_FRACTAL: 'Spectral & Fractal',
  TOPOLOGICAL_TRANSFER: 'Topologie & Transferts',
};

const MACRO_FAMILY_BY_KEY = new Map<AlgoKey, MacroFamilyDefinition['key']>();
for (const fam of MACRO_FAMILY_DEFINITIONS) {
  for (const key of fam.algos) {
    MACRO_FAMILY_BY_KEY.set(key, fam.key);
  }
}

export const CANONICAL_ALGO_DEFINITIONS: readonly CanonicalAlgorithmDefinition[] = [
  // Couche 1 : Temporelle & Fréquentielle
  {
    key: AlgoKey.FREQUENCY,
    label: 'Fréquence',
    shortLabel: 'Fréq.',
    chromosomalArm: 'TOPOLOGICAL_TRANSFER',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.FREQUENCY) ?? 'FREQ_MARKOV',
    auditLayer: 'temp_freq',
    auditLayerLabel: 'Couche 1 : Temporelle & Fréquentielle',
    description:
      'Distribution de fréquence historique régularisée par lissage bayésien de Laplace (a priori 5/90).',
    formula: 'P(n) = (Count(n) + 1) / (N + 90)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.TEMPORAL,
    label: 'Temporel',
    shortLabel: 'Temp.',
    chromosomalArm: 'TEMPORAL_CADENCE',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.TEMPORAL) ?? 'TEMPORAL_HAWKES',
    auditLayer: 'temp_freq',
    auditLayerLabel: 'Couche 1 : Temporelle & Fréquentielle',
    description:
      'Dynamique court/moyen terme par décroissance exponentielle calibrée sur la demi-vie empirique.',
    formula: 'M_t = λ · M_{t-1} + (1 - λ) · X_t',
    requiresMachine: false,
  },
  {
    key: AlgoKey.SPECTRAL,
    label: 'Spectral',
    shortLabel: 'Spec.',
    chromosomalArm: 'SPECTRAL_FRACTAL',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.SPECTRAL) ?? 'SPECTRAL_FOURIER',
    auditLayer: 'temp_freq',
    auditLayerLabel: 'Couche 1 : Temporelle & Fréquentielle',
    description:
      'Détection des périodicités latentes et résonances cycliques via transformée de Fourier discrète (FFT).',
    formula: 'X(k) = Σ x_n · exp(-i 2π k n / N)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.INTER_MONTHLY_RESONANCE,
    label: 'Ondelettes Multi-Échelles (Cycle 18)',
    shortLabel: 'Ondel.18',
    chromosomalArm: 'SPECTRAL_FRACTAL',
    macroFamilyKey:
      MACRO_FAMILY_BY_KEY.get(AlgoKey.INTER_MONTHLY_RESONANCE) ?? 'TEMPORAL_HAWKES',
    auditLayer: 'temp_freq',
    auditLayerLabel: 'Couche 1 : Temporelle & Fréquentielle',
    description:
      'Transformée en ondelettes continues de Ricker calée sur les harmoniques physiques du boulier 5/90 (T₀ = 90/5 = 18 tirages).',
    formula: 'W_i(s) = Σ_t x_i(t) · ψ_Ricker(t / s), s ∈ {9, 18, 36, 54, 72}',
    requiresMachine: false,
  },

  // Couche 2 : Dynamique d'Écarts & Cadences
  {
    key: AlgoKey.GAPS,
    label: 'Écart',
    shortLabel: 'Écart',
    chromosomalArm: 'TEMPORAL_CADENCE',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.GAPS) ?? 'GAPS_CADENCE',
    auditLayer: 'gaps_cadence',
    auditLayerLabel: "Couche 2 : Dynamique d'Écarts & Cadences",
    description:
      "Tension stochastique accumulée par l'absence temporelle et réversion continue vers l'écart attendu.",
    formula: 'Gap_t(n) = t - last_seen(n)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.GAP_CADENCE,
    label: "Cadence d'Écarts",
    shortLabel: 'Cadence',
    chromosomalArm: 'TEMPORAL_CADENCE',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.GAP_CADENCE) ?? 'GAPS_CADENCE',
    auditLayer: 'gaps_cadence',
    auditLayerLabel: "Couche 2 : Dynamique d'Écarts & Cadences",
    description:
      'Régularité de cadence cyclique mesurée par le rapport moyenne / dispersion des écarts observés.',
    formula: 'Cadence(n) = mean(ΔGap_n) / std(ΔGap_n)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.GAP_BAND_SEQUENCE,
    label: "Transition de Bandes d'Écart",
    shortLabel: 'Bandes',
    chromosomalArm: 'TEMPORAL_CADENCE',
    macroFamilyKey:
      MACRO_FAMILY_BY_KEY.get(AlgoKey.GAP_BAND_SEQUENCE) ?? 'GAPS_CADENCE',
    auditLayer: 'gaps_cadence',
    auditLayerLabel: "Couche 2 : Dynamique d'Écarts & Cadences",
    description:
      "Transitions markoviennes entre bandes quantiles d'écarts (court, médian, étendu).",
    formula: "P(Bande_t = b | Bande_{t-1} = b')",
    requiresMachine: false,
  },
  {
    key: AlgoKey.GAP_TREND,
    label: 'Tendance des Écarts',
    shortLabel: 'Tend.Éc.',
    chromosomalArm: 'TEMPORAL_CADENCE',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.GAP_TREND) ?? 'GAPS_CADENCE',
    auditLayer: 'gaps_cadence',
    auditLayerLabel: "Couche 2 : Dynamique d'Écarts & Cadences",
    description:
      "Lissage exponentiel double (Holt) mesurant la dérive et l'accélération de la série d'écarts.",
    formula: 'Grad(Gap) = α · ΔGap_t + (1 - α) · b_{t-1}',
    requiresMachine: false,
  },

  // Couche 3 : Transitions, Hawkes & Interactions
  {
    key: AlgoKey.GAP_PATTERN,
    label: 'Processus de Hawkes (Excitation Mutuelle)',
    shortLabel: 'Hawkes',
    chromosomalArm: 'TEMPORAL_CADENCE',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.GAP_PATTERN) ?? 'GAPS_CADENCE',
    auditLayer: 'markov_point',
    auditLayerLabel: 'Couche 3 : Transitions & Processus de Hawkes',
    description:
      "Processus ponctuel discret multivarié : auto-excitation α_ii et contagion croisée α_ij avec décroissance calibrée sur la médiane d'écart.",
    formula: 'λ_i(t) = 5/90 + Σ_{j,s<t} α_ij · exp(-β (t - s))',
    requiresMachine: false,
  },
  {
    key: AlgoKey.MARKOV,
    label: 'Markov',
    shortLabel: 'Markov',
    chromosomalArm: 'STOCHASTIC_INFERENCE',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.MARKOV) ?? 'FREQ_MARKOV',
    auditLayer: 'markov_point',
    auditLayerLabel: 'Couche 3 : Transitions & Processus de Hawkes',
    description:
      'Matrices de transition stochastique conditionnelle lissées par Laplace entre tirages successifs.',
    formula: 'P(X_t = j | X_{t-1} = i) = (N_ij + α) / Σ_k (N_ik + α)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.MOMENTUM,
    label: 'Momentum',
    shortLabel: 'Mom.',
    chromosomalArm: 'TOPOLOGICAL_TRANSFER',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.MOMENTUM) ?? 'TEMPORAL_HAWKES',
    auditLayer: 'markov_point',
    auditLayerLabel: 'Couche 3 : Transitions & Processus de Hawkes',
    description:
      "Différentiel continu de vélocité d'apparition entre fenêtres courte et longue.",
    formula: 'Mom(n) = Freq_courte(n) - Freq_longue(n)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.AFFINITY,
    label: 'Affinité',
    shortLabel: 'Affin.',
    chromosomalArm: 'TOPOLOGICAL_TRANSFER',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.AFFINITY) ?? 'FREQ_MARKOV',
    auditLayer: 'markov_point',
    auditLayerLabel: 'Couche 3 : Transitions & Processus de Hawkes',
    description:
      "Taux d'apparition conjointe et élévation mutuelle (Lift bivarié normalisé).",
    formula: 'Aff(i, j) = P(i ∩ j) / (P(i) · P(j))',
    requiresMachine: false,
  },
  {
    key: AlgoKey.INTER_DRAW_RESONANCE,
    label: 'Résonance Inter-Tirages',
    shortLabel: 'Inter-T.',
    chromosomalArm: 'TOPOLOGICAL_TRANSFER',
    macroFamilyKey:
      MACRO_FAMILY_BY_KEY.get(AlgoKey.INTER_DRAW_RESONANCE) ?? 'TEMPORAL_HAWKES',
    auditLayer: 'markov_point',
    auditLayerLabel: 'Couche 3 : Transitions & Processus de Hawkes',
    description:
      'Transitions de Markov et corrélations continues intra-réseau (strictement cloisonnées entre Hebdomadaire 6T et Quotidien 22T).',
    formula: 'Res(A, B) = Cov(D_A, D_B) / (σ_A · σ_B)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.JACCARD,
    label: 'Similitude de Jaccard',
    shortLabel: 'Jaccard',
    chromosomalArm: 'STOCHASTIC_INFERENCE',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.JACCARD) ?? 'FREQ_MARKOV',
    auditLayer: 'markov_point',
    auditLayerLabel: 'Couche 3 : Transitions & Processus de Hawkes',
    description:
      'Chevauchement ensembliste normé entre fenêtres co-occurrentes historiques.',
    formula: 'J(A, B) = |A ∩ B| / |A ∪ B|',
    requiresMachine: false,
  },

  // Couche 4 : Réseaux, Chaos, Ising & Inférence Bayésienne
  {
    key: AlgoKey.BAYES,
    label: 'Bayes',
    shortLabel: 'Bayes',
    chromosomalArm: 'STOCHASTIC_INFERENCE',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.BAYES) ?? 'MACHINE_BAYES',
    auditLayer: 'chaos_bayes',
    auditLayerLabel: 'Couche 4 : Réseaux, Chaos & Inférence Bayésienne',
    description:
      'Inférence bayésienne séquentielle Beta-Binomiale actualisée avec la vraisemblance récente.',
    formula: 'P(H|E) ∝ P(E|H) · Beta(α_0, β_0)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.FRACTAL,
    label: 'Fractal',
    shortLabel: 'Fractal',
    chromosomalArm: 'SPECTRAL_FRACTAL',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.FRACTAL) ?? 'SPATIAL_FRACTAL',
    auditLayer: 'chaos_bayes',
    auditLayerLabel: 'Couche 4 : Réseaux, Chaos & Inférence Bayésienne',
    description:
      'Analyse R/S mesurant la persistance mémoire longue via l’exposant de Hurst H.',
    formula: '(R/S)_n = C · n^H  (H = 0.50 ⇒ marche aléatoire)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.ECHO_STATE,
    label: 'Echo State (ESN)',
    shortLabel: 'ESN',
    chromosomalArm: 'SPECTRAL_FRACTAL',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.ECHO_STATE) ?? 'SPECTRAL_FOURIER',
    auditLayer: 'chaos_bayes',
    auditLayerLabel: 'Couche 4 : Réseaux, Chaos & Inférence Bayésienne',
    description:
      'Réservoir récurrent à projection déterministe non-linéaire tanh et rayon spectral borné.',
    formula: 'x(t) = tanh(W_in · u(t) + W · x(t - 1))',
    requiresMachine: false,
  },
  {
    key: AlgoKey.NETWORK_CORRELATION,
    label: 'Corrélation Réseau',
    shortLabel: 'Réseau',
    chromosomalArm: 'STOCHASTIC_INFERENCE',
    macroFamilyKey:
      MACRO_FAMILY_BY_KEY.get(AlgoKey.NETWORK_CORRELATION) ?? 'SPATIAL_FRACTAL',
    auditLayer: 'chaos_bayes',
    auditLayerLabel: 'Couche 4 : Réseaux, Chaos & Inférence Bayésienne',
    description:
      'Centralité de vecteur propre sur la matrice de corrélation stochastique du graphe des 90 boules.',
    formula: 'C_v = λ^{-1} Σ_{u ∈ N(v)} A_{vu} C_u',
    requiresMachine: false,
  },
  {
    key: AlgoKey.SPATIAL,
    label: 'Spatial',
    shortLabel: 'Spatial',
    chromosomalArm: 'TOPOLOGICAL_TRANSFER',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.SPATIAL) ?? 'SPATIAL_FRACTAL',
    auditLayer: 'chaos_bayes',
    auditLayerLabel: 'Couche 4 : Réseaux, Chaos & Inférence Bayésienne',
    description:
      'Densité géodésique et gradient de barycentre sur la matrice topologique 9×10 du boulier.',
    formula: 'Φ(p) = Σ_i w_i · exp(-||p - p_i||² / 2σ²)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.ISOLATION_ANOMALY,
    label: "Anomalie d'Isolation (Inverse-Variance)",
    shortLabel: 'Isol.Anom',
    chromosomalArm: 'TOPOLOGICAL_TRANSFER',
    macroFamilyKey:
      MACRO_FAMILY_BY_KEY.get(AlgoKey.ISOLATION_ANOMALY) ?? 'TEMPORAL_HAWKES',
    auditLayer: 'chaos_bayes',
    auditLayerLabel: 'Couche 4 : Réseaux, Chaos & Inférence Bayésienne',
    description:
      "Fusion optimale de Gauss-Markov par pondération inverse-variance détectant les ruptures de régime sur la rareté locale.",
    formula: 'S(x) = Σ_d |x_d - μ_d| / √(σ_d² + ε)',
    requiresMachine: false,
  },
  {
    key: AlgoKey.GAP_SEQUENCE,
    label: "Champ Moyen d'Ising (Spin Network)",
    shortLabel: 'Ising',
    chromosomalArm: 'TEMPORAL_CADENCE',
    macroFamilyKey: MACRO_FAMILY_BY_KEY.get(AlgoKey.GAP_SEQUENCE) ?? 'GAPS_CADENCE',
    auditLayer: 'chaos_bayes',
    auditLayerLabel: 'Couche 4 : Réseaux, Chaos & Inférence Bayésienne',
    description:
      'Hamiltonien de spin sur graphe de corrélation : aimantation locale des 90 boules sous couplage de Pearson J_ij et température effective d’entropie.',
    formula: 'm_i = tanh(β (h_i + Σ_{j≠i} J_ij · s_j))',
    requiresMachine: false,
  },
  {
    key: AlgoKey.SEQUENCE_PATTERN,
    label: 'Entropie de Permutation Locale',
    shortLabel: 'Entrop.Perm',
    chromosomalArm: 'SPECTRAL_FRACTAL',
    macroFamilyKey:
      MACRO_FAMILY_BY_KEY.get(AlgoKey.SEQUENCE_PATTERN) ?? 'TEMPORAL_HAWKES',
    auditLayer: 'chaos_bayes',
    auditLayerLabel: 'Couche 4 : Réseaux, Chaos & Inférence Bayésienne',
    description:
      'Entropie de Bandt-Pompe d’ordre 3 sur les triplets d’écarts successifs mesurant l’ordre caché vs aléa pur.',
    formula: 'H_perm = -Σ_{π ∈ S_3} p(π) log_2 p(π) / log_2(6)',
    requiresMachine: false,
  },

  // Couche 5 : Transfert Machine, Ombres & Voisinage
  {
    key: AlgoKey.MACHINE_TRANSFER,
    label: 'Transfert Machine',
    shortLabel: 'Machine',
    chromosomalArm: 'TOPOLOGICAL_TRANSFER',
    macroFamilyKey:
      MACRO_FAMILY_BY_KEY.get(AlgoKey.MACHINE_TRANSFER) ?? 'MACHINE_BAYES',
    auditLayer: 'transient_machine',
    auditLayerLabel: 'Couche 5 : Transferts Machine & Symétries',
    description:
      'Persistance et rémanence entre les boules du tirage Machine et les gagnants suivants (strictement masqué à 0 sans plateau Machine).',
    formula: 'P(Gagnant_t = n | Machine_{t-1} = n) · 1_{hasMachine}',
    requiresMachine: true,
  },
  {
    key: AlgoKey.SHADOW_PROBABILITY,
    label: 'Probabilité Ombre',
    shortLabel: 'Ombre',
    chromosomalArm: 'TOPOLOGICAL_TRANSFER',
    macroFamilyKey:
      MACRO_FAMILY_BY_KEY.get(AlgoKey.SHADOW_PROBABILITY) ?? 'MACHINE_BAYES',
    auditLayer: 'transient_machine',
    auditLayerLabel: 'Couche 5 : Transferts Machine & Symétries',
    description:
      'Resynthèse d’ombre combinatoire et compléments arithmétiques mod 90.',
    formula: 'O(n) = Complément_90(n) + Résidu_Somme',
    requiresMachine: false,
  },
  {
    key: AlgoKey.DERIVED_NEIGHBOR,
    label: 'Voisin/Miroir/Ombre',
    shortLabel: 'Vois./Mir.',
    chromosomalArm: 'TOPOLOGICAL_TRANSFER',
    macroFamilyKey:
      MACRO_FAMILY_BY_KEY.get(AlgoKey.DERIVED_NEIGHBOR) ?? 'FREQ_MARKOV',
    auditLayer: 'transient_machine',
    auditLayerLabel: 'Couche 5 : Transferts Machine & Symétries',
    description:
      'Symétrie décimale (ab ↔ ba) et voisinage immédiat circulaire (n ± 1 mod 90).',
    formula: 'Mir(n) = (n % 10) · 10 + ⌊n / 10⌋',
    requiresMachine: false,
  },
] as const;

export const CANONICAL_ALGO_MAP: Readonly<Record<AlgoKey, CanonicalAlgorithmDefinition>> =
  CANONICAL_ALGO_DEFINITIONS.reduce(
    (acc, def) => {
      acc[def.key] = def;
      return acc;
    },
    {} as Record<AlgoKey, CanonicalAlgorithmDefinition>
  );

export const CANONICAL_LABELS_MAP: Record<AlgoKey, string> =
  CANONICAL_ALGO_DEFINITIONS.reduce(
    (acc, def) => {
      acc[def.key] = def.label;
      return acc;
    },
    {} as Record<AlgoKey, string>
  );

export const CANONICAL_ALGO_CATEGORIES = [
  {
    name: 'Fréquentiel & Transition',
    keys: [
      AlgoKey.FREQUENCY,
      AlgoKey.MARKOV,
      AlgoKey.BAYES,
      AlgoKey.GAPS,
      AlgoKey.MOMENTUM,
      AlgoKey.GAP_CADENCE,
      AlgoKey.GAP_TREND,
      AlgoKey.GAP_BAND_SEQUENCE,
      AlgoKey.MACHINE_TRANSFER,
      AlgoKey.INTER_DRAW_RESONANCE,
    ],
  },
  {
    name: 'Mathématique & Structural',
    keys: [
      AlgoKey.SPECTRAL,
      AlgoKey.FRACTAL,
      AlgoKey.TEMPORAL,
      AlgoKey.SHADOW_PROBABILITY,
      AlgoKey.ISOLATION_ANOMALY,
      AlgoKey.SEQUENCE_PATTERN,
      AlgoKey.INTER_MONTHLY_RESONANCE,
      AlgoKey.JACCARD,
    ],
  },
  {
    name: 'Dynamiques Avancées',
    keys: [
      AlgoKey.SPATIAL,
      AlgoKey.AFFINITY,
      AlgoKey.NETWORK_CORRELATION,
      AlgoKey.ECHO_STATE,
      AlgoKey.DERIVED_NEIGHBOR,
      AlgoKey.GAP_PATTERN,
      AlgoKey.GAP_SEQUENCE,
    ],
  },
];

export function getChromosomalArm(key: AlgoKey): ChromosomalArm {
  return CANONICAL_ALGO_MAP[key]?.chromosomalArm ?? 'STOCHASTIC_INFERENCE';
}

export function getAlgoDefinition(key: AlgoKey): CanonicalAlgorithmDefinition | undefined {
  return CANONICAL_ALGO_MAP[key];
}
