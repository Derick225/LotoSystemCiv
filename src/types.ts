export * from "./shared/prediction.types";
import { AlgoKey, AlgoWeights, PredictionStrategy, ScoreBreakdown } from "./shared/prediction.types";

export interface GapEfficiency {
  number: number;
  currentGap: number;
  maxGap: number;
  avgGap: number;
  probabilityAtCurrentGap: number;
  maturityScore: number;
  zone: "COLD" | "WARMING" | "HOT" | "CRITICAL";
  // New Stochastic Metrics
  zScore: number; // Écart type par rapport à la moyenne
  fatigueIndex: number; // Résistance du numéro à sortir
  breakoutProb: number; // Probabilité gaussienne de rupture
  // Survival Analysis Metrics
  kaplanMeierProb?: number; // Probabilité de rupture avant l'écart actuel S(t)
  hazardRate?: number; // Probabilité de rupture immédiate h(t)
}

export interface DigitalRootMetric {
  root: number;
  count: number;
  lastSeen: number;
  trend: "UP" | "DOWN" | "FLAT";
}

export interface Draw {
  day: string;
  time: string;
  name: string;
}

export interface SubscriptionState {
  status: "active" | "trial" | "expired" | "paid" | "suspended";
  daysLeft: number;
  expiresAt: string;
  plan: "premium" | "basic" | "trial" | "free";
}

export interface DrawResult {
  id: string;
  drawName: string;
  draw_name?: string;
  date: string;
  gagnants: number[];
  machine?: number[];
  version?: number;
}

export interface ProjectionItem {
  number: number;
  probability: number;
}

export interface TopFollowerAnalysis {
  number: number;
  count: number;
  lastSeen?: string;
}

export interface PredictionHistoryItem {
  id: string;
  timestamp: number;
  drawName: string;
  prediction: Prediction;
  drawResultId: string | null;
  feedback?: PredictionFeedback;
  engineType?: "local" | "cloud";
  isSimulation?: boolean;
  isExploratory?: boolean;
  simulationCategory?: 'WHAT_IF' | 'SCENARIO' | 'EXPLORATORY' | 'BACKTEST' | 'BENCHMARK';
  scenarioName?: string;
}

export type MarginalRuptureDriver =
  | "RUPTURE_CYCLE"
  | "ORTHOGONAL_SHIFT"
  | "SYNERGY_BRIDGE"
  | "CONFORMAL_TAIL";

export interface MarginalRuptureVector {
  number: number;
  ruptureScore: number;
  conformalMassPct: number;
  orthogonalityPct: number;
  gapBreakoutPct: number;
  cooccurrenceLift: number;
  dominantDriver: MarginalRuptureDriver;
}

export interface ConformalRuptureMeta {
  coverageAlpha: number;
  conformalPoolSize: number;
  avgOrthogonalityPct: number;
  decadeCoverageCount: number;
}

export type PredictionSourceModule =
  | "nexus_auto"
  | "oracle_base"
  | "ia_hybride"
  | "meta_platinum"
  | "orchestration"
  | "combinations"
  | "clustering"
  | "decision_forest"
  | "pattern_discovery"
  | "neural"
  | "what_if"
  | "scenario_adopted"
  | "manual";

export interface AppliedInferenceConfig {
  temporalDepth: number;
  isForensicOptimized: boolean;
  useSpatioTemporalHawkes: boolean;
  adversarialMode: boolean;
  forcedOutsiderCount: number | null;
  useCloudEngine: boolean;
  skipTraining?: boolean;
  predictionStrategy?: PredictionStrategy;
}

export interface Prediction {
  drawName?: string;
  sourceModule?: PredictionSourceModule;
  sourceLabel?: string;
  appliedInferenceConfig?: AppliedInferenceConfig;
  suggestedNumbers: number[];
  candidates: number[];
  marginalRuptureVectors?: MarginalRuptureVector[];
  conformalMeta?: ConformalRuptureMeta;
  confidence: number;
  confidenceNote?: string;
  analysis: string;
  breakdown: Record<number, ScoreBreakdown>;
  timestamp: number;
  engineType?: "local" | "cloud";
  predictionStrategy?: PredictionStrategy;
  isSimulation?: boolean;
  isExploratory?: boolean;
  simulationCategory?: 'WHAT_IF' | 'SCENARIO' | 'EXPLORATORY' | 'BACKTEST' | 'BENCHMARK';
  scenarioName?: string;
  mathModelSummary?: string;
  symbiosisFactor?: number;
  realityAlignment?: number;
  realityAlignmentNote?: string;
  adversarialApplied?: boolean;
  challengedNumbers?: number[];
  stabilityScore?: number;
  diversityMetrics?: {
    meanSimilarity: number;
    diversityScore: number;
    penalty: number;
    isMonoculture: boolean;
    pairwiseSimilarities: number[];
    dominantAlgo: string | null;
  };
  xapExp?: import('./services/training/DNAOptimizer').XAPExplanation[];
  adversarialSurvivalScore?: number;
  adversarialRisks?: string[];
  explainabilityData?: Record<number, any>;
  shrinkageApplied?: boolean;
  shrinkageFactor?: number;
  shrinkageFactorMap?: Record<number, number>;
  shrinkageVerification?: any;
  hyperparameters?: any;
  hyperTuningLog?: string[];
  hyperAccuracyGain?: number;
  aiWeights?: Record<string, number>;
  aiRationale?: string;
  aiStrategicAdvice?: string;
  isLocalFallback?: boolean;
  cyclicPhaseProfile?: {
    phase: 'PERIODIC_ATTRACTOR' | 'STOCHASTIC_DISPERSION' | 'TRANSITIONAL_ORBIT';
    phaseLabel: string;
    lyapunovExponent: number;
    isChaotic: boolean;
    stochasticDispersionIndex: number;
    attractorTension: number;
    confidenceModulator: number;
    dominantMacroFamily: string;
    macroFamilyWeights: {
      attractorResonance: number;
      stochasticDiffusion: number;
      topologicalAffinity: number;
    };
    algoWeightModifiers: Partial<Record<string, number>>;
    narrativeInterpretation: string;
  };
  regimeContext?: {
    regime: string;
    hurst?: number;
    entropy?: number;
  };
  temporalDriftLearning?: {
    learningRate: number;
    klDivergence: number;
    entropyVariance: number;
    lambda: number;
    driftResistanceFactor: number;
  };
  uncertaintyQuantification?: {
    epistemicUncertainty: number;
    aleatoricUncertainty: number;
    confidenceInterval: { lower: number; upper: number };
    intervalKind?: 'epistemic_coherence_band';
    intervalNote?: string;
    entropyBits: number;
    credibleIntervalRange: number;
  };
  walkForwardCalibration?: {
    brierScore: number;
    brierSkillScore: number;
    plattAlpha: number;
    plattBeta: number;
    empiricalReliabilityScore: number;
    evaluatedWindows: number;
    calibrationQualityLabel: string;
    logLoss?: number;
    ece?: number;
    liftVsRandom?: number;
    meanHits?: number;
    holdoutBrierSkillScore?: number;
    holdoutDraws?: number;
    blockBootstrapBssMean?: number;
    blockBootstrapBssStd?: number;
    channelWeights?: Record<string, number>;
    oofMetaChannelWeights?: Record<string, number>;
    decileCalibration?: Array<{
      decile: number;
      meanPredicted: number;
      meanObserved: number;
      count: number;
    }>;
  };
  /**
   * Probabilités marginales par numéro (1..90), somme = 5.0, shrinkées vers l'équiprobabilité
   * selon le Brier Skill Score out-of-fold. λ = 0 ⇒ chaque numéro vaut exactement 5/90.
   * Ce sont des marginales de tirage, PAS une probabilité de remporter un rang de gain.
   */
  numberProbabilities?: Record<number, number>;
  empiricalSkill?: {
    /** Rétention du signal du modèle dans [0,1] (0 = équiprobable, 1 = modèle brut). */
    shrinkage: number;
    /** BSS out-of-fold retenu (peut être négatif). */
    brierSkillScore: number;
    positiveBrierSkillScore: number;
    /** Incertitude bootstrap ou borne d'échantillonnage ; null si aucune preuve. */
    uncertainty: number | null;
    evidenceDraws: number;
    source: 'holdout' | 'block_bootstrap' | 'walk_forward' | 'none';
    expectedHitsTopK: number;
    uniformExpectedHitsTopK: number;
    liftVsUniform: number;
    maxProbability: number;
    maxLiftVsUniform: number;
  };
  simulationScenarios?: SimulationScenarioItem[];
  pipeline?: 'full' | 'simplified' | 'degraded';
  expectedLift?: number;
  epigenomeSummary?: EpigenomePredictionSummary;
}

export interface EpigenomePredictionSummary {
  sequenceSignature: string;
  sequenceFingerprint: string;
  applyFactor: number;
  weightedMeanEbCredPct: number;
  epistaticCoherenceScore: number;
  effectiveActiveGenes: number;
  shannonDiversityPct: number;
  overallHealthScore: number;
  alertCount: number;
  highestSeverity: 'NOMINAL' | 'WATCH' | 'WARNING' | 'CRITICAL';
  geneProofOverview?: {
    validatedWyCount: number;
    emergingFdrCount: number;
    underperformingCount: number;
    meanProofStrengthScore: number;
    flaggedGenesCount: number;
    flaggedGeneKeys: string[];
  };
  topGenes: Array<{
    key: string;
    label: string;
    weightPct: number;
    expressionState: string;
    ebCredPct: number;
    proofStatus?: 'VALIDATED_WY' | 'EMERGING_FDR' | 'NEUTRAL_H0' | 'UNDERPERFORMING' | 'EXCLUDED_NO_DATA';
    proofStrengthScore?: number;
    aucMean?: number;
    integrityStatus?: 'NOMINAL' | 'WATCH' | 'WARNING' | 'CRITICAL';
    topAlertTitle?: string;
  }>;
  topCodons: Array<{
    id: string;
    labels: string[];
    cohesionScore: number;
    synergyLift: number;
  }>;
  detections: Array<{
    id: string;
    type: string;
    title: string;
    severity: 'NOMINAL' | 'WATCH' | 'WARNING' | 'CRITICAL';
    severityScore: number;
    detail: string;
  }>;
}

export interface SimulationScenarioItem {
  scenarioId: string;
  scenarioName: string;
  ticket: number[];
  /**
   * Indicateur interne de cohérence du moteur pour le ticket de CE scénario : moyenne des scores
   * de ses membres, passée dans la même sigmoïde de Platt que le vecteur primaire (cf.
   * predictionScenarios.plattCoherenceFromAverageScore). Ce n'est PAS une probabilité de gain :
   * un tirage équitable reste équiprobable quel que soit l'algorithme.
   * `null` = non mesurable (aucun score exploitable ou calibrage indisponible) — à afficher « n/d ».
   */
  coherenceScore: number | null;
  riskProfile: 'DEFENSIVE' | 'BALANCED' | 'AGGRESSIVE' | 'RECURRENT' | 'ADVERSARIAL';
  description: string;
  color?: string;
  genomicFocus?: string;
}

export interface PredictionFeedback {
  keyLearning: string;
  userRating: "Visionnaire" | "Standard" | "Incohérente";
  userComment: string;
}

/**
 * Interface générique unifiée pour les instantanés de prédictions et les logs d'apprentissage.
 * Garantit la cohérence des types et élimine la dette technique des casts untyped.
 */
export interface PredictionSnapshot<
  TWeightMap = Record<string, number>,
  TForensicData = Record<string, any>
> {
  id: string;
  userId?: string | null;
  drawName: string;
  targetDate?: string;
  suggestedNumbers: number[];
  candidates: number[];
  confidence: number;
  weights: TWeightMap;
  metrics?: TForensicData;
  createdAt?: string;
}

// --- NOUVEAUX TYPES FORENSIC ---

export interface CounterfactualResult {
  algo: string;
  originalWeight: number;
  optimalWeight: number;
  potentialHits: number;
  potentialNumbers: number[];
  missedNumbers?: number[];
  improvement: number; // % d'amélioration
  action?: "BOOST" | "REDUCE" | "ISOLATE" | "SYNERGY" | "SYNERGY (Orthogonal)" | "OPTIMAL_DNA" | "GRADIENT_STEP";
  description?: string;
  rankImprovement?: number;
  optimalWeightsDistribution?: Record<string, number>;
  originalWeightsDistribution?: Record<string, number>;
  proposedWeightChange?: number; // Delta exact dérivé de la descente de gradient continue
}

export type SeverityLevel = 'low' | 'medium' | 'high' | 'critical';
export type IndicatorType = 'BENFORD' | 'SIGMA' | 'ENTROPY' | 'HARMONY' | 'CYCLE' | 'CLUSTER' | 'KS_TEST' | 'LJUNG_BOX' | 'ECHO' | 'SURVIVAL' | 'SPECTRAL' | 'CORRELATION' | 'MARKOV_CHAIN' | 'RUNS_TEST' | 'HURST_EXPONENT' | 'CLIQUE_TRIPLET' | 'CATASTROPHE_RUPTURE';

export type ForensicFailureMode =
  | "normalnoise"
  | "overconfidence"
  | "recentoverfit"
  | "structuralmisalignment"
  | "regimebreak"
  | "anomalousdraw";

export interface ForensicActionableAdjustment {
  target: string;
  action: 'increase' | 'decrease' | 'stabilize';
  magnitude: number;
  reason?: string;
}

export interface ForensicLog {
    timestamp: string;
    level: 'info' | 'warn' | 'error' | 'critical';
    indicator: IndicatorType | 'SYSTEM';
    message: string;
    metadata?: Record<string, unknown>;
}

export interface ForensicIndicator {
    type: IndicatorType;
    label: string;
    value: string;
    severity: SeverityLevel;
    description: string;
    impact: number;
}

export interface SpectralDeviation {
  number: number;
  predictedEnergy: number;
  actualEnergy: number; // 100 si sorti, 0 sinon (ou une valeur dérivée des stats)
  delta: number;
}

export interface MissedOpportunity {
  number: number;
  reason: string;
  zScore?: number;
  continuousWeight?: number;
  bestAlgo?: string;
}

export interface ScoreDivergence {
  algo: string;
  impact: number;
}

export interface AlgorithmicDrift {
  algo: string;
  driftScore: number;
  direction: 'overestimating' | 'underestimating';
}

export interface NearMiss {
  predicted: number;
  actual: number;
  distance: number;
  algo?: string;
  errorType?: string;
}

export interface MissedSignal {
  pattern: string;
  type: string;
  significance: number;
}

export interface ZScoreItem {
  number: number;
  z: number;
}

export interface ForensicConfidence {
  level: 'low' | 'medium' | 'high';
  reasons: string[];
}

export interface CatastropheControlParams {
  a: number;
  b: number;
  discriminant: number;
  regime: string;
}

export interface ForensicMetrics {
  sum: number;
  amplitude: number;
  ac: number;
  consecutives: number;
  odds: number;
}

export interface StatisticalDeviations {
  sumZScore: number;
  amplitudeZScore: number;
  acZScore: number;
  consecutivesPValue: number;
  parityPValue: number;
}

export interface ForensicReport {
  id: string;
  drawName: string;
  date: string;
  predictionId?: string;
  drawResultId?: string;
  matches: ForensicEvidence[];
  missedOpportunities: MissedOpportunity[];
  scoreDivergence: ScoreDivergence[];
  suspicionScore?: number;
  indicators?: ForensicIndicator[];
  riggedProbability?: number;
  unifiedIntegrityIndex?: number;
  idealAlgorithmicDriftTolerance?: number;
  entropyCollapse?: boolean;
  benfordCompliance?: number;
  evidenceLogs?: ForensicLog[];
  // New Data
  counterfactuals?: CounterfactualResult[];
  spectralDeviations?: SpectralDeviation[];
  rmse?: number; // Root Mean Square Error du modèle
  continuousTopologicalLoss?: number; // Nouvelle perte continue topologique
  wassersteinLoss?: number; // Distance de Wasserstein (Earth Mover's Distance)
  kl_divergence?: number; // Kullback-Leibler Divergence
  brier_score?: number; // Probabilistic accuracy
  winningXAP?: import('./services/training/DNAOptimizer').XAPExplanation[];
  // Forensic exact calculations
  timestamp?: string;
  computedAt?: string;
  dataCutoff?: string;
  combo?: number[];
  forensicScore?: number;
  metrics?: ForensicMetrics;
  statisticalDeviations?: StatisticalDeviations;
  klDivergenceProxy?: number;
  // Injection Oraculaire (DNA)
  algorithmicDrift?: AlgorithmicDrift[];
  nearMisses?: NearMiss[];
  missedSignals?: MissedSignal[];
  shannon_entropy?: number; // Incertitude de la prédiction
  z_scores?: ZScoreItem[]; // Anomalie statistique des gagnants
  divergenceMetric?: number; // Divergence par rapport aux prévisions (0=parfait, 100=chaos total)
  // AI Analysis
  aiAnalysis?: string;
  recommendations?: string[];
  modelUsed?: string;
  isBlackSwan?: boolean; // Indicateur de tirage chaotique imprévisible
  proposedAdjustments?: AlgorithmicAdjustment[]; // New field for anomaly detection
  dnaOrbitingIndex?: number; // Taux de circularité / d'orbitage de l'ADN
  consensusStrength?: number; // Force du consensus des algorithmes
  antiConsensusActive?: boolean; // Si l'Oracle Adversarial était actif pour corriger ce tirage
  challengedTargets?: number[]; // Cibles restreintes par l'Oracle Adversarial avant le tirage
  topologicalTensionIndex?: number; // Tension topologique globale sur la grille de jeu
  catastropheControlParams?: CatastropheControlParams; // Paramètres d'écart catastrophe de René Thom
  gravitationalDriftVelocity?: number; // Vitesse de dérive gravitationnelle
  lyapunovChaosExponent?: number; // Exposant de Lyapunov maximal (HPC Rust WASM)
  isChaoticRegime?: boolean; // Indicateur de divergence de trajectoire sensible aux CI
  divergenceForce?: number; // Taux de divergence dans l'espace des phases
  topologicalEntropy?: number; // Entropie topologique du régime dynamique
  // New action-oriented forensic fields
  failureMode?: ForensicFailureMode;
  verdict?: ForensicFailureMode;
  severity?: SeverityLevel;
  forensicConfidence?: ForensicConfidence;
  drawAnomalyScore?: number;
  modelMissScore?: number;
  structuralQualityScore?: number;
  dominantCauses?: string[];
  recommendedAdjustments?: ForensicActionableAdjustment[];
  warnings?: string[];
  postMortemStabilityScore?: number;
  // Audit génique complet 90 boules & intégrité pré-tirage
  geneAutopsy?: import('./services/forensic/geneAttributionAnalyzer').Full90BallGeneAutopsy;
  frozenWeightsUsed?: Record<string, number>;
  snapshotHashVerified?: boolean | null;
  leakageFlags?: string[];
  drawResultVersion?: number;
  geneScoresSource?: 'FROZEN_PRE_DRAW_MATRIX' | 'PREDICTION_BREAKDOWN' | 'SERVER_RECONSTRUCTED';
}

export interface CondensedForensicReport {
  id: string;
  drawName: string;
  date: string;
  predictionId?: string;
  drawResultId?: string;
  timestamp?: string;
  matchesSummary: {
    predicted: number;
    actual: number | null;
    errorType: "Hit" | "Voisin" | "Miroir" | "Shadow" | "Machine" | "None";
    delta: string;
  }[];
  exactHitsCount: number;
  nearMissesCount: number;
  totalPredicted: number;
  unifiedIntegrityIndex?: number; // UFI (0-100)
  rmse?: number;
  brier_score?: number;
  kl_divergence?: number;
  shannon_entropy?: number;
  forensicScore?: number;
  suspicionScore?: number;
  failureMode?: ForensicFailureMode;
  verdict?: ForensicFailureMode;
  severity?: SeverityLevel;
  aiAnalysisSummary?: string;
  drawResultVersion?: number;
  snapshotHashVerified?: boolean | null;
  geneScoresSource?: 'FROZEN_PRE_DRAW_MATRIX' | 'PREDICTION_BREAKDOWN' | 'SERVER_RECONSTRUCTED';
  leakageFlags?: string[];
  isCondensed: boolean;
  hasFullPayload?: boolean;
}

export interface StorageAuditReport {
  drawName?: string;
  timestamp: number;
  totalPredictionsCount: number;
  realPredictionsCount: number;
  exploratorySimulationsCount: number;
  totalForensicReportsCount: number;
  compressedReportsCount: number;
  uncompressedReportsCount: number;
  orphanSnapshotsCount: number;
  orphanForensicCount: number;
  estimatedTotalSizeKb: number;
  estimatedSimulationsSizeKb: number;
  estimatedReclaimableKb: number;
  storageHealthScore: 'OPTIMAL' | 'MODERATE' | 'ATTENTION_REQUIRED';
  compressionRatioPct: number;
  exploratorySimulationIds: string[];
  orphanSnapshotKeys: string[];
  orphanForensicIds: string[];
}

export interface StorageOptimizationResult {
  purgedSimulationsCount: number;
  purgedSnapshotsCount: number;
  purgedOrphanForensicCount: number;
  compressedReportsCount: number;
  bytesFreedKb: number;
  auditBefore: StorageAuditReport;
  auditAfter: StorageAuditReport;
}

export interface AlgorithmicAdjustment {
  algo: string;
  proposedWeightChange: number;
  reason: string;
}

export interface ForensicEvidence {
  predicted: number;
  actual: number | null;
  errorType: "Hit" | "Voisin" | "Miroir" | "Shadow" | "Machine" | "None";
  delta: string;
  suggestedCorrection?: string;
}

export interface SpectralMetric {
  number: number;
  energy: number;
  resonance?: boolean;
  dominantPeriod?: number;
}

export interface LearningSession {
  id: string;
  drawName: string;
  timestamp: number;
  adjustments?: {
    algo: string;
    oldWeight: number;
    newWeight: number;
    reason: string;
  }[];
  missedNumber?: number;
}

export interface NeuralFeedbackLog {
  id: string;
  timestamp: number;
  drawName: string;
  algo: string;
  oldWeight: number;
  newWeight: number;
  direction: 'BOOST' | 'REDUCE' | 'STABILIZE';
  impactPercentage: number;
  reason: string;
}

export interface OrchestrationPattern {
  type: PatternType;
  count: number;
}

export type PatternType =
  | "Miroir"
  | "Voisin"
  | "Transfert Machine"
  | "Répétition"
  | "Leurre Machine"
  | "Suite"
  | "Finale"
  | "Dizaine";

export interface MathAnalysisReport {
  parity: { odd: number; even: number };
  lowHigh: { low: number; high: number };
  sumHistory: { date: string; sum: number; avg: number }[];
  finales: { digit: number; count: number }[];
  consecutiveStats: { count: number; percentage: number };
  runsTest: { zScore: number; isRandom: boolean };
}

export interface ShadowNumbers {
  sumModulo: number;
  goldenNumber: number;
  firstCompliment: number;
  gapLink: number;
}

export interface TrendOscillatorPoint {
  momentum: number;
}

export interface FractalMetric {
  number: number;
  hurst: number;
  gapEntropy?: number;
  regime?: "PERSISTANT" | "ANTI-PERSISTANT" | "RANDOM";
}

export interface NumberRegularity {
  number: number;
  currentGap: number;
  avgGap: number;
  stdDev: number;
  lastGaps: number[];
}

export interface ClusterPoint {
  number: number;
  x: number;
  y: number;
  cluster: string;
}

export interface ClusterSummary {
  type: string;
  count: number;
  description: string;
  color: string;
  icon: string;
}

export interface BarycenterPoint {
  x: number;
  y: number;
  drawIndex: number;
}

export interface DetailedNumberMetrics {
  temperature: number;
  hurst: number;
  lastGap: number;
  nextProb: number;
  historyGraph: number[];
  affinity: number[];
  nemesis: number[];
}

export interface ChiSquareMetric {
  score: number;
}

export * from "./shared/prediction.types";

export interface ScoreComposition {
  structural: number;
  markov: number;
  machine: number;
  trend: number;
}

export interface FeatureVector {
  repeatShort: number;      // 0..1
  machineTransfer: number;  // 0..1
  mirror: number;           // 0..1
  neighbor: number;         // 0..1
  markov: number;           // 0..1
  trend: number;            // 0..1
  seasonal: number;         // 0..1
  structuralCoherence: number; // 0..1
}

export interface SymbioticContext {
  spatialHotZones: number[];
  orchestrationBoosts: Record<number, number>;
  forestVotes: Record<number, number>;
  spatialDeadZones?: number[];
  spectralVeto?: number[];
  temporalTarget?: unknown;
}

export interface AdaptiveRules {
  criticalZoneMin: number;
  criticalZoneMax: number;
}

export interface TicketAnalysisResult {
  score: number;
  verdict: string;
  warnings: string[];
  ac: number;
  sum: number;
  parity: string;
  amplitude: number;
  consecutives: number;
  diversityMetrics?: {
    meanSimilarity: number;
    diversityScore: number;
    penalty: number;
    isMonoculture: boolean;
    pairwiseSimilarities: number[];
    dominantAlgo: string | null;
  };
}

export interface TrainingReport {
  totalTests: number;
  totalHits: number;
  averageHits: number;
  successRate: number;
  stabilityScore: number;
  stabilityLabel: string;
  winDistribution: {
    zero: number;
    one: number;
    two: number;
    three: number;
    four: number;
    five: number;
  };
  history: TrainingResult[];
  score: number;
  learnedPatternsSummary: unknown;
  regimeInfo: { regime: string; hurst: number };
  calibration_curve?: { expected: number; actual: number }[];
  brier_score?: number;
  calibration_flag?: boolean;
  confidence_intervals?: {
    avgHits: [number, number];
    successRate: [number, number];
    score: [number, number];
  };
  score_drift?: number;
  mrr?: number;
  ndcg?: number;
  topologicalLoss?: number;
}

export interface TrainingResult {
  date: string;
  drawName: string;
  predictedNumbers: number[];
  actualWinningNumbers: number[];
  hits: number[];
  hitCount: number;
  isJackpot: boolean;
  confidence: number;
  breakdown: Record<number, ScoreBreakdown>;
  topologicalLoss?: number;
}

export interface SavedTicket {
  id: string;
  createdAt: number;
  status: "active" | "archived";
  numbers: number[];
  drawName: string;
  strategy?: string;
}

export interface SpatialMetrics {
  gridDensity: number[];
  detectedPatterns: unknown[];
  barycenter: { x: number; y: number };
  advancedClusters: SpatialCluster[];
  gravityWells: unknown[];
}

export interface SpatialCluster {
  id: string;
  center: { x: number; y: number };
  numbers: number[];
  density: number;
  potential: number;
  color: string;
}

export interface ForestVote {
  candidate: number;
  score: number;
  rawScore?: number;
  modeAffinity?: number;
  mahalanobisDistance?: number;
  rank?: number;
  votes: { temporal: number; spatial: number; structural: number };
  decisionPath: DecisionNode;
  features: { isConsensusTrap: boolean; values?: number[] };
}

export interface DecisionNode {
  id: string;
  type: "condition" | "leaf" | "outcome";
  label: string;
  prob?: number;
  threshold?: number;
  featureValue?: number;
  branchDirection?: "right" | "left";
  children?: DecisionNode[];
}

// --- HYPER-CONVERGENCE TYPES ---

export interface ScenarioStructuralMetrics {
  sum: number;
  evenCount: number;
  oddCount: number;
  amplitude: number;
  consecutives: number;
  avgGap: number;
  top10OverlapCount: number;
}

export interface ScenarioOverlapMatrix {
  ids: string[];
  names: string[];
  colors: string[];
  /** Matrice K×K d'indice Jaccard en pourcentage [0..100] */
  jaccardPct: number[][];
  /** Matrice K×K du nombre exact de boules partagées [0..5] */
  sharedCounts: number[][];
}

export interface ConsensusTopBall {
  number: number;
  score: number;
  inScenarios: string[];
}

export interface PlatinumResult {
  id: string;
  drawName: string;
  timestamp: number;
  confidence: number;

  // Core Data
  consensusVector: number[]; // Tableau de 90 scores (0-100)
  scenarios: PlatinumScenario[];
  consensusTop10?: ConsensusTopBall[];
  scenarioOverlapMatrix?: ScenarioOverlapMatrix;

  // Metrics
  coherence: number; // 0-100 (Entropie inversée)
  regime: "STABLE" | "CHAOTIC" | "TRANSITION";
  entropy: number;
  regimeProbabilities?: {
    stable: number;
    transition: number;
    chaotic: number;
  };
  appliedOptions?: PlatinumUserOptions & {
    temporalDepth: number;
    useSpatioTemporalHawkes: boolean;
    isForensicOptimized: boolean;
    adversarialMode: boolean;
    forcedOutsiderCount: number | null;
  };
  /**
   * Scores mesurés par canal (sigmoïde du z-score, échelle 0-100) pour chaque numéro 1..90 ;
   * l'index 0 n'est pas utilisé. Ces valeurs sont les grandeurs réelles qui alimentent la
   * fusion : elles permettent de construire un breakdown d'audit authentique, sans aucune
   * valeur inventée, pour l'analyse post-prédiction.
   */
  channelScores?: Partial<Record<AlgoKey, number[]>>;
  markowitzPortfolio?: import("./services/prediction/markowitzKellyPortfolioService").MarkowitzPortfolioReport;
  kalmanRegimeState?: import("./services/prediction/stochasticKalmanRegimeService").KalmanRegimeState;
  spatioTemporalHawkes?: import("./services/prediction/spatioTemporalHawkes2DService").SpatioTemporalHawkesReport;
}

export interface PlatinumScenario {
  id: string;
  name: string;
  description: string;
  numbers: number[];
  /**
   * Indice de densité relative du scénario (0-100) : ratio entre l'énergie moyenne des
   * numéros sélectionnés et l'énergie moyenne des 90 numéros DANS LE PROFIL DE SCORES PROPRE
   * au scénario, projeté continûment par
   *   index = 100 · r² / (1 + r²)  ≡  50 · (1 + tanh(ln r)),  r = setMean / profileMean
   * Monotone, log-symétrique, borné dans ]0,100[ et neutre (50) quand la sélection est
   * exactement à la moyenne du profil. Mesure la concentration de la sélection, PAS la
   * probabilité de gain : un tirage équitable reste équiprobable quel que soit l'algorithme.
   */
  relativeIndex: number;
  /** Rang de risque RELATIF parmi les scénarios mesurés (terciles de relativeIndex), pas une probabilité. */
  risk: "LOW" | "MEDIUM" | "HIGH";
  color: string;
  regimeFit?: number;
  portfolioDiversityPct?: number;
  strategyLiftHint?: string;
  structuralMetrics?: ScenarioStructuralMetrics;
  genomicProfile?: {
    focus: string;
    mrrBoost?: number;
    entropyRegimeAdaptive?: boolean;
    macroFingerprint?: {
      familyKey: string;
      familyName: string;
      energyPct: number;
    }[];
  };
}

export interface PlatinumAudit {
  predictionId: string;
  date: string;
  actualDraw: number[];
  bestTimeline: string;
  bestScore: number;
  syncScore: number;
  timelinePerformance: {
    type: string;
    hits: number;
    numbers: number[];
    klDivergence?: number;
  }[];
  verdict: string;
}

export interface PlatinumUserOptions {
  regimePivot: number;     // Pivot of the regime transition (default: 0.80)
  forensicGain: number;    // Multiplier for the forensic adjustments (default: 1.0)
  phaseFrequency: number;  // Multiplier for the phase shifts (default: 1.0)
  shannonEntropyFilter: boolean; // Filter numbers below historical entropy average
}

export interface GeminiReasoning {
  logicalAnalysis: string;
  patternType: string;
  nextSequence: string;
  anomalies: string[];
  strategicAdvice: string;
  suggestedFocus: number[];
  intuitionScore: number;
  counterfactualExplanation?: string;
  bayesianRecurrenceScore?: number;
}

export interface NarrativeReport {
  summary: string;
  technicalVerdict: string;
  riskAssessment: string;
  confidence: number;
}

export interface DetectedPattern {
  type: PatternType;
  count: number;
  impact: number;
}

export interface OrchestrationMetrics {
  globalScore: number;
  activePatterns: DetectedPattern[];
  topCandidates: { number: number; score: number; reasons: string[] }[];
  backtestAccuracy: number;
  narrativeLesson: string;
  stabilityScore?: number;
  /**
   * Fraction de mélange vers la moyenne globale réellement appliquée par le moteur
   * (mesure interne : 0 = classement brut, valeur élevée = scores fortement lissés).
   */
  spreadFactor?: number;
  regimeDiagnostic?: {
    regime: "stable" | "volatile" | "chaotic" | "cryo";
    confidenceInRegime: number;
  };
}

export interface MimicryMetric {
  number: number;
  score: number;
  type: string;
  sourceDraw: string;
}

export interface OptimizationResult {
  bestWeights: AlgoWeights;
  improvement: number;
  report: TrainingReport;
  bestChromosome?: { weights: AlgoWeights; rules: AdaptiveRules };
  message?: string;
  weights?: AlgoWeights;
}

export interface GeneticConfig {
  populationSize: number;
  eliteSize: number;
  mutationRate: number;
  crossoverRate: number;
  maxGenerations: number;
  historyDepth: number;
  earlyStopGenerations: number;
  regimeMetrics?: { hurst: number; entropy: number };
}

export interface AntColonyPath {
  numbers: number[];
  pheromoneDensity: number;
  confidence: number;
  isOracleBiased?: boolean;
}

export interface OracleVocalContext {
  targets: number[];
  drawName?: string;
  lastDrawDate?: string;
  regime?: string;
  hurst?: number;
  spectralEntropy?: number;
  volatility?: number;
  affinityTop3?: { num1: number; num2: number; affinity: number }[];
  conceptDrift?: number;
  brierScore?: number;
  bayesianRecurrenceScore?: number;
}

export interface MonthStats {
  monthIndex: number;
  topNumbers: { number: number; count: number }[];
}

export interface GameRegime {
  regime: string;
  hurst: number;
  entropy: number;
  volatility: number;
  weylDiscrepancy?: number;
  chaosDimension?: number;
}

export interface VolatilityMetric {
  score: number;
  status: string;
}

export interface AnalyticsData {
  spectral: SpectralMetric[];
  wavelet: SpectralMetric[];
  fractal: FractalMetric[];
  volatility: VolatilityMetric | null;
  regime: GameRegime | null;
  correlationMatrix: Record<number, { affinities: Record<number, number> }>;
  regularity: NumberRegularity[];
  symbioticContext: SymbioticContext | null;
  forestRes?: { votes: { candidate: number; score: number }[]; dataset: { features: number[]; class: number; weight: number }[]; };
}

export interface CalibrationData extends BrierCalibration {
  baseline: number;
  variance: number;
  trend: number;
  confidence: number;
}

export interface SmartInsight {
  id: string;
  type: "opportunity" | "risk" | "info";
  title: string;
  description: string;
  score: number;
  icon: string;
}

export interface NumberGap {
  number: number;
  gap: number;
}

export interface EntropyMetric {
  normalized: number;
}

export interface BrierCalibration {
  overallScore: number;
  reliability: number;
  bias: "OPTIMIST" | "PESSIMIST" | "NEUTRAL";
  sampleSize: number;
}

export interface PythonAnalysisResult {
  id: string;
  timestamp: number;
  drawName: string;
  modelType: string;
  stdout: string[];
  script: string;
  findings: {
    result_vector: number[];
    confidence_score: number;
    p_value: number;
  };
  insight: string;
  cells: NotebookCell[];
  distribution?: Record<number, number>;
  featureImportances?: { feature: string; importance: number }[];
  featureInteractions?: { f1: string; f2: string; strength: number }[];
  kernelDiagnostics?: {
    rkhsEnergy: number;
    spectralRadius: number;
    rbfBandwidth: number;
    maternLength: number;
    hawkesBeta: number;
    kernelMatrixHeatmap?: number[][];
  };
}

export interface NotebookCell {
  id: string;
  type: "markdown" | "code" | "output";
  content: string;
}

export interface FusionResult {
  sources: {
    python: number[];
    quantum: number[];
    oracle: number[];
  };
  convergedNumbers: { number: number; score: number; sources: string[]; details?: unknown }[];
  finalTicket: number[];
  confidence: number;
  entropy: number;
  biasWeightsUsed: { logic: number; physics: number; intuition: number };
  kalmanGains: { logic: number; physics: number; intuition: number };
  variances: { logic: number; physics: number; intuition: number };
  crossCovariance: {
    covLP: number;
    covLI: number;
    covPI: number;
    fisherGain: number;
  };
  coherenceIndex: number;
  redundancyPenalty: { logicPhysics: number; logicIntuition: number; physicsIntuition: number };
  orthogonalizationApplied: boolean;
  method: string;
}

export interface NexusContextType {
  drawName: string;
  currentDrawName: string;
  history: DrawResult[];
  stats: { number: number; count: number }[];
  gaps: NumberGap[];
  spectral: SpectralMetric[];
  fractal: FractalMetric[];
  volatility: VolatilityMetric | null;
  regime: GameRegime | null;
  correlationMatrix: Record<number, { affinities: Record<number, number> }>;
  regularity: NumberRegularity[];
  symbioticContext: SymbioticContext | null;
  lastPrediction: Prediction | null;
  inspectingNumber: number | null;
  smartInsights: SmartInsight[];
  globalWeights: AlgoWeights;
  loading: boolean;
  calibration: unknown;
  hoveredNumber: number | null;
  vocalContext: OracleVocalContext | null;

  setDrawName: (name: string) => void;
  setLastPrediction: (p: Prediction | null) => void;
  setInspectingNumber: (n: number | null) => void;
  setHoveredNumber: (n: number | null) => void;
  updateGlobalWeights: (w: AlgoWeights) => void;
  refresh: () => Promise<void>;
  refreshData: (name: string, force?: boolean) => Promise<void>;

  // GOD MODE
  isGodMode: boolean;
  toggleGodMode: () => void;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
}
