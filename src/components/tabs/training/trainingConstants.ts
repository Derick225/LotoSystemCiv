import { Activity, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { AlgoKey } from "../../../shared/prediction.types";
import { LABELS_MAP } from "../../../hooks/useAlgorithmSync";
import type { OptimizerKind } from "../../../services/trainingService";

export const formatAlgoLabel = (key: string): string =>
  LABELS_MAP[key as AlgoKey] || key;

export type OptimizerType = OptimizerKind;
export type PresetStrategy =
  | "BALANCED"
  | "CONSERVATIVE"
  | "DEEP_EXPLORATION"
  | "RAPID_ADAPTATION"
  | "CUSTOM";
export type SubTabType = "training" | "feedback";

export const CALIBRATION_PRESETS: Array<{
  id: Exclude<PresetStrategy, "CUSTOM">;
  label: string;
  scopeLabel: string;
  generations: number;
  historyFraction: number;
  defaultOptimizer: OptimizerType;
  icon: typeof Sparkles;
}> = [
  {
    id: "BALANCED",
    label: "Équilibré",
    scopeLabel: "60 gén. · 2/3 hist.",
    generations: 60,
    historyFraction: 2 / 3,
    defaultOptimizer: "meta",
    icon: Sparkles,
  },
  {
    id: "CONSERVATIVE",
    label: "Anti-Surapprentissage",
    scopeLabel: "40 gén. · Max hist.",
    generations: 40,
    historyFraction: 1,
    defaultOptimizer: "bayesian",
    icon: ShieldCheck,
  },
  {
    id: "DEEP_EXPLORATION",
    label: "Exploration Profonde",
    scopeLabel: "120 gén. · 1/2 hist.",
    generations: 120,
    historyFraction: 0.5,
    defaultOptimizer: "genetic",
    icon: Activity,
  },
  {
    id: "RAPID_ADAPTATION",
    label: "Capture Récente",
    scopeLabel: "80 gén. · 1/3 hist.",
    generations: 80,
    historyFraction: 1 / 3,
    defaultOptimizer: "gradient",
    icon: Zap,
  },
];

export const SOLVER_OPTIONS: Array<{
  id: OptimizerType;
  label: string;
  detail: string;
}> = [
  {
    id: "meta",
    label: "Omni",
    detail: "Fusion Softargmax des 4 solveurs mathématiques",
  },
  {
    id: "gradient",
    label: "Descente",
    detail: "Descente continue sur le simplexe avec régularisation",
  },
  {
    id: "pso",
    label: "Essaim PSO",
    detail: "Essaim particulaire à inertie pilotée par Hurst",
  },
  {
    id: "genetic",
    label: "Génétique",
    detail: "Évolution élitiste par croisement arithmétique",
  },
  {
    id: "bayesian",
    label: "Kriging",
    detail: "Processus Gaussien RBF & acquisition UCB",
  },
];

export const BENCHMARK_WINDOW_OPTIONS = [20, 50, 100] as const;
