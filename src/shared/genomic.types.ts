import type { AlgoKey, AlgoWeights } from './prediction.types';
import type { ChromosomalArm } from './algorithmRegistry';
import type {
  DnaGeneCodon,
  EpistaticCoupling,
  GeneExpressionState,
} from '../services/prediction/dnaGeneSequenceService';

export type GenomicInoculationMode =
  | 'AUTO_PROOF_GUARD'
  | 'GENE_BOOST'
  | 'CODON_LOCK'
  | 'CUSTOM_CALIBRATED';

export type GenomicPresetId =
  | 'AUTO_OOS'
  | 'CYCLIC_HAWKES'
  | 'FRACTAL_CADENCE'
  | 'MARKOV_SYNERGY'
  | 'SPATIAL_TRANSFER';

export type ProofGuardVerdictStatus =
  | 'VALIDATED_OOS'
  | 'KALMAN_DAMPED'
  | 'BASELINE_HELD'
  | 'MANUAL_INOCULATION';

export interface MultiLayerGeneDetection {
  key: AlgoKey;
  label: string;
  shortLabel: string;
  chromosomalArm: ChromosomalArm;
  rank: number;
  previousRank: number;
  rankShift: number;
  expressionState: GeneExpressionState;
  provenWeightPct: number;
  appliedWeightPct: number;
  baselineWeightPct: number;
  deltaVsBaselinePct: number;
  preDrawMeanWinRank: number;
  preDrawTop10Hits: number;
  preDrawAttributionLift: number;
  epistasisStrength: number;
  kalmanDriftDelta: number;
  ebCredibility: number;
  oosProofZ: number;
  qValue: number;
  hasEmpiricalProof: boolean;
  isSilenced: boolean;
  rationale: string;
}

export interface ProofGuardStatusSummary {
  verdict: ProofGuardVerdictStatus;
  verdictLabel: string;
  retentionLambda: number;
  oosMeanHits: number;
  oosBrierSkillScore: number;
  pValue: number;
  qValueMin: number;
  wasDamped: boolean;
  dampingFactor: number;
  kalmanDriftIndexPct: number;
  reason: string;
}

export interface ActiveGenomicProfile {
  drawName: string;
  networkId: 'hebdomadaire' | 'quotidien';
  hasMachine: boolean;
  sequenceSignature: string;
  fingerprint: string;
  computedAt: string;
  inoculationMode: GenomicInoculationMode;
  activePresetId: GenomicPresetId;
  selectedGeneKeys: AlgoKey[];
  selectedCodonIds: string[];
  provenWeights: AlgoWeights;
  appliedWeights: AlgoWeights;
  baselineWeights: AlgoWeights;
  geneNodes: MultiLayerGeneDetection[];
  epistaticCouplings: EpistaticCoupling[];
  codons: DnaGeneCodon[];
  proofGuard: ProofGuardStatusSummary;
  driftSummary: {
    overallDriftPct: number;
    klDivergence: number;
    evaluatedDraws: number;
    meanPreDrawWinnerRank: number;
    top18CaptureRatePct: number;
  };
  armDistribution: Record<
    ChromosomalArm,
    { weightShare: number; geneCount: number; meanSignal: number }
  >;
  historicalDrawsAnalyzed: number;
  isFallbackBaseline: boolean;
}

export interface PromoterGeneContribution {
  algoKey: AlgoKey;
  label: string;
  shortLabel: string;
  chromosomalArm: ChromosomalArm;
  armLabel: string;
  activeWeightPct: number;
  shapSharePct: number;
  channelScore: number;
  channelZ: number;
  deltaVsNeutralPct: number;
  ebCredibility: number;
  expressionState: GeneExpressionState;
}

export interface BallGeneTraceability {
  number: number;
  preDrawRank: number;
  compositeScore: number;
  calibratedProbability: number;
  uniformBaselineProb: number;
  liftVsUniform: number;
  logitScore: number;
  isSelected: boolean;
  promotingGenes: PromoterGeneContribution[];
  repressingGenes: PromoterGeneContribution[];
  epistaticCodonMatches: string[];
  armContributions: Record<ChromosomalArm, number>;
  fromMachineTransfer: boolean;
  historicalWinCount: number;
  historicalMeanWinRank: number | null;
  causalSummary: string;
}
