import type { DecisionForestMode } from "../../../services/decisionTreeService";
import type { ForestVote } from "../../../types";

export interface FeatureDescriptor {
  key: string;
  shortLabel: string;
  axis: "Structurel" | "Spatial" | "Consensus" | "Machine";
  highReading: string;
  lowReading: string;
}

export const FEATURE_DESCRIPTORS: Record<string, FeatureDescriptor> = {
  "Critical Gap": {
    key: "Critical Gap",
    shortLabel: "Écart Critique",
    axis: "Structurel",
    highReading: "Tension d'écart proche du point de retour médian (Z-gap ≈ 0).",
    lowReading: "Écart éloigné de la médiane de retour empirique.",
  },
  Frequency: {
    key: "Frequency",
    shortLabel: "Fréquence & Divergence",
    axis: "Structurel",
    highReading: "Dynamique de fréquence récente et divergence long terme actives.",
    lowReading: "Inertie de fréquence basse sur la fenêtre de Breiman.",
  },
  Shadow: {
    key: "Shadow",
    shortLabel: "Densité d'Ombre",
    axis: "Consensus",
    highReading: "Équilibre actif entre pression latente et consensus modéré.",
    lowReading: "Densité d'ombre résiduelle faible.",
  },
  "Consensus Trap": {
    key: "Consensus Trap",
    shortLabel: "Piège Consensus",
    axis: "Consensus",
    highReading: "Sur-saturation de consensus détectée (risque de sur-cotation).",
    lowReading: "Absence de sur-saturation de consensus.",
  },
  Neighbor: {
    key: "Neighbor",
    shortLabel: "Voisinage Gaussien",
    axis: "Spatial",
    highReading: "Proximité topologique forte avec les derniers vainqueurs.",
    lowReading: "Isolement spatial relatif vis-à-vis du dernier tirage.",
  },
  "Machine Leak": {
    key: "Machine Leak",
    shortLabel: "Signature Machine",
    axis: "Machine",
    highReading: "Résonance continue avec les boules Machine précédentes.",
    lowReading: "Couplage Machine neutre.",
  },
  "Norm Gap": {
    key: "Norm Gap",
    shortLabel: "Pression de Retard",
    axis: "Structurel",
    highReading: "Probabilité logistique cumulée de retour à la moyenne élevée.",
    lowReading: "Retard inférieur à la médiane robuste (IQR).",
  },
  "Harmonic Resonance": {
    key: "Harmonic Resonance",
    shortLabel: "Résonance Miroir/90",
    axis: "Spatial",
    highReading: "Couplage involutif miroir ou complément à 90 actif.",
    lowReading: "Symétrie harmonique modérée.",
  },
  "Inter-Draw Flux": {
    key: "Inter-Draw Flux",
    shortLabel: "Advection Carry-Over",
    axis: "Spatial",
    highReading: "Report direct ou advection de voisinage du tirage précédent.",
    lowReading: "Flux de report immédiat faible.",
  },
  "Spectral Memory": {
    key: "Spectral Memory",
    shortLabel: "Mémoire Spectrale (18t)",
    axis: "Structurel",
    highReading: "Phase cosinus alignée sur la période moyenne 90/5 = 18 tirages.",
    lowReading: "Déphasage par rapport au cycle fondamental 18 tirages.",
  },
};

export interface ModeMeta {
  id: DecisionForestMode;
  label: string;
  shortLabel: string;
  formulaNote: string;
  description: string;
  accentText: string;
  accentBg: string;
  accentBorder: string;
  accentBar: string;
}

export const FOREST_MODES: Record<DecisionForestMode, ModeMeta> = {
  consensus: {
    id: "consensus",
    label: "Consensus (>60%)",
    shortLabel: "Top Consensus",
    formulaNote: "σ(z) · majorité pondérée par récence",
    description:
      "Priorise les candidats à forte convergence d'arbres et score forêt élevé.",
    accentText: "text-emerald-400",
    accentBg: "bg-emerald-500/15",
    accentBorder: "border-emerald-500/40",
    accentBar: "bg-emerald-500",
  },
  average: {
    id: "average",
    label: "Zone Médiane (40-60%)",
    shortLabel: "Moyen",
    formulaNote: "exp(-0.5·z²) · noyau gaussien central",
    description:
      "Cible la bande d'équilibre statistique en évitant les extrêmes sur-joués.",
    accentText: "text-sky-400",
    accentBg: "bg-sky-500/15",
    accentBorder: "border-sky-500/40",
    accentBar: "bg-sky-500",
  },
  quantum_pruning: {
    id: "quantum_pruning",
    label: "Élagage Quantique",
    shortLabel: "Quantique",
    formulaNote: "σ(1.2z)·(1+e^-0.15|z|)/(1+0.1·ln(1+D_M))",
    description:
      "Amortit les bifurcations instables par décroissance spectrale et cohérence D_M.",
    accentText: "text-violet-400",
    accentBg: "bg-violet-500/15",
    accentBorder: "border-violet-500/40",
    accentBar: "bg-violet-500",
  },
  shadow: {
    id: "shadow",
    label: "Ombre Mahalanobis D_M(x)",
    shortLabel: "Ombre D_M",
    formulaNote: "σ(0.5z)·(1 + ln(1 + D_M(x)))",
    description:
      "Détecte les outsiders distants du centroïde positif via la métrique de Mahalanobis.",
    accentText: "text-rose-400",
    accentBg: "bg-rose-500/15",
    accentBorder: "border-rose-500/40",
    accentBar: "bg-rose-500",
  },
};

export function buildCandidateQuantitativeSummary(
  vote: ForestVote,
  activeFeatureLabels: string[],
  mode: DecisionForestMode
): string {
  const vals = vote.features?.values || [];
  const paired = activeFeatureLabels
    .map((label, idx) => ({ label, val: vals[idx] ?? 0 }))
    .sort((a, b) => b.val - a.val);

  const top1 = paired[0];
  const top2 = paired[1];
  const low1 = paired[paired.length - 1];
  const mDist = vote.mahalanobisDistance ?? (vote.votes?.temporal ?? 0) / 10;
  const rawScore = vote.rawScore ?? vote.score;
  const modeAffinity = vote.modeAffinity ?? vote.score;

  const topStr =
    top1 && top2
      ? `${top1.label} (${Math.round(top1.val * 100)}%) et ${top2.label} (${Math.round(top2.val * 100)}%)`
      : top1
        ? `${top1.label} (${Math.round(top1.val * 100)}%)`
        : "signaux actifs";

  const lowStr = low1 ? `${low1.label} (${Math.round(low1.val * 100)}%)` : "aucun";

  const modeComment =
    mode === "shadow"
      ? `En mode Ombre, sa distance de Mahalanobis D_M(x) = ${mDist.toFixed(2)} amplifie son profil atypique.`
      : mode === "average"
        ? `En mode Médian, son score brut (${rawScore}%) reste proche du centre gaussien (affinité ${modeAffinity}%).`
        : mode === "quantum_pruning"
          ? `L'élagage quantique stabilise son affinité (${modeAffinity}%) avec D_M(x) = ${mDist.toFixed(2)}.`
          : `Le consensus de la forêt converge à ${rawScore}% brut (affinité ${modeAffinity}%).`;

  const trapNote = vote.features?.isConsensusTrap
    ? " Attention : signal Piège Consensus actif (risque de sur-représentation)."
    : " Aucun piège de consensus détecté.";

  return `Le n°${vote.candidate} est porté par ${topStr}, tandis que le signal le plus bas reste ${lowStr}. ${modeComment}${trapNote}`;
}
