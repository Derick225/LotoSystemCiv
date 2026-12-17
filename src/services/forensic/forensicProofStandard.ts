import { AlgoWeights, DrawResult } from '../../types';
import { AlgoKey } from '../../shared/prediction.types';
import { calculateShannonEntropy, computeRobustHurst } from '../mathCore';
import { calculateWeylDiscrepancy, calculateGrassbergerProcaccia } from '../mathService';
import { calculateHawkesIntensity } from '../temporalAnalysisService';
import { computeModelDnaFingerprint } from '../prediction/modelDnaKnowledgeBase';
import { normalizeWeights, getDefaultWeights } from '../prediction/weightsManager';
import { applyOptimizedWeights } from '../prediction/optimizationController';
import { logger } from '../../utils/logger';

export interface MathematicalProofMetadata {
  shannonEntropy: number; // Entropie de Shannon [0..1 normalisée ou en bits]
  hurstExponent: number; // Exposant de Hurst [0..1]
  shapDecomposition: Record<string, number>; // Décomposition SHAP / Attribution marginale par algo (%)
  hawkesIntensity: number; // Intensité moyenne du processus ponctuel auto-excitatif de Hawkes
  weylDiscrepancy: number; // Discrépance quasi-Monte Carlo
  chaosDimension: number; // Dimension fractale / de corrélation
  brierScore: number; // Score de Brier probabiliste
  topologicalLoss: number; // Perte géodésique / distance topologique moyenne
}

export type ForensicScenarioType =
  | 'CLOSED_LOOP_AUTOPSY'
  | 'DETERMINISTIC_REPLAY'
  | 'BACKTEST_REPORT'
  | 'FORENSIC_HUB'
  | 'FORENSIC_HUB_AUDIT';

export interface UnifiedForensicScenario {
  schemaVersion: '12.0.0-UNIFIED-FORENSIC';
  id: string;
  scenarioType: ForensicScenarioType;
  exportTimestamp: string;
  drawName: string;
  drawFamily: string;
  mathMetadata: MathematicalProofMetadata;
  appliedWeights: AlgoWeights;
  fingerprint: string;
  summary: {
    hitRate: number; // Taux de succès (0 - 100%)
    accuracyScore: number; // Score synthétique (0 - 100)
    sampleCount: number; // Nombre de tirages analysés
    regime: string; // Régime stochastique détecté
    causalAuditTrail: string[];
  };
  payload: any; // Détails bruts du module
}

/**
 * Calcul déterministe et extraction continue des métadonnées mathématiques de preuve
 * (Entropie de Shannon, Exposant de Hurst, Décomposition SHAP, Intensité de Hawkes)
 */
export function extractMathProofMetadata(params: {
  history: DrawResult[];
  weights?: Partial<AlgoWeights> | AlgoWeights;
  algoGradients?: Array<{ key: string; attributionToWinners?: number; gradient?: number; label?: string }>;
  suggestedNumbers?: number[];
  actualWinners?: number[];
  brierScore?: number;
  topologicalLoss?: number;
}): MathematicalProofMetadata {
  const {
    history = [],
    weights,
    algoGradients,
    suggestedNumbers = [],
    actualWinners = [],
    brierScore: customBrier,
    topologicalLoss: customTopo,
  } = params;

  // 1. Entropie de Shannon — MESURÉE sur l'historique réel. NaN si données insuffisantes
  // ou inexploitables : le rendu affiche alors "n/d" plutôt qu'une précision inventée
  // (doctrine d'honnêteté, AGENTS.md #1 zéro nombre magique).
  let shannonEntropy = NaN;
  if (history.length > 0) {
    try {
      const entropyRes = calculateShannonEntropy(history);
      shannonEntropy = entropyRes?.normalized ?? NaN;
    } catch {
      shannonEntropy = NaN;
    }
  }

  // 2. Exposant de Hurst — MESURÉ sur le flux réel des numéros. En l'absence de données,
  // on conserve 0.50 : c'est la valeur NULLE théorique d'une marche aléatoire brownienne
  // (aucune persistance ni anti-persistance) — une référence statistique documentée, pas
  // une mesure inventée.
  let hurstExponent = 0.50;
  if (history.length > 0) {
    try {
      const numbersStream = history.flatMap((d) => (d.gagnants || []));
      hurstExponent = computeRobustHurst(numbersStream);
    } catch {
      hurstExponent = 0.50;
    }
  }

  // 3. Décomposition SHAP (Attribution marginale & importance relative normalisée)
  const shapDecomposition: Record<string, number> = {};
  if (algoGradients && algoGradients.length > 0) {
    const totalAttr = algoGradients.reduce((sum, g) => sum + Math.abs(g.attributionToWinners ?? g.gradient ?? 0.01), 0) || 1.0;
    for (const g of algoGradients) {
      const rawVal = Math.abs(g.attributionToWinners ?? g.gradient ?? 0.01);
      shapDecomposition[g.key || g.label || 'unknown'] = parseFloat(((rawVal / totalAttr) * 100).toFixed(2));
    }
  } else {
    // Calcul par contribution proportionnelle des poids normalisés
    const safeWeights: AlgoWeights = (weights && Object.keys(weights).length > 0)
      ? ({ ...getDefaultWeights(), ...weights } as AlgoWeights)
      : getDefaultWeights();
    const normalizedW = normalizeWeights(safeWeights);
    const keys = Object.keys(normalizedW);
    for (const k of keys) {
      shapDecomposition[k] = parseFloat(((normalizedW[k as AlgoKey] || 0) * 100).toFixed(2));
    }
  }

  // 4. Intensité de Hawkes Auto-Excitatrice — MOYENNE MESURÉE sur l'historique réel.
  // NaN si données insuffisantes/inexploitables (rendu "n/d"), jamais 0.12 inventé.
  let hawkesIntensity = NaN;
  if (history.length > 0) {
    try {
      const hawkesArray = calculateHawkesIntensity(history);
      let sum = 0;
      let count = 0;
      for (let i = 1; i <= 90; i++) {
        if (hawkesArray[i] !== undefined) {
          sum += hawkesArray[i];
          count++;
        }
      }
      hawkesIntensity = count > 0 ? parseFloat((sum / count).toFixed(4)) : NaN;
    } catch {
      hawkesIntensity = NaN;
    }
  }

  // 5. Métriques stochastiques complémentaires — MESURÉES sur l'historique réel.
  // Discrépance de Weyl (équirépartition quasi-Monte-Carlo de la suite de Kronecker au
  // nombre d'or) et dimension de corrélation de Grassberger-Procaccia (reconstruction
  // d'espace des phases, emb=3) : les mêmes estimateurs rigoureux que detectGameRegime.
  // Jamais déduites d'un mapping linéaire arbitraire d'une autre métrique (AGENTS.md #1,
  // doctrine d'honnêteté). En dessous du seuil d'échantillonnage des estimateurs, on
  // conserve leurs neutres documentés (0.5 = équirépartition maximale, 1.5 = dimension
  // médiane), qui sont des valeurs "données insuffisantes" et non une précision inventée.
  let weylDiscrepancy = 0.5;
  let chaosDimension = 1.5;
  if (history.length > 0) {
    try {
      weylDiscrepancy = parseFloat(calculateWeylDiscrepancy(history).toFixed(4));
      chaosDimension = parseFloat(calculateGrassbergerProcaccia(history).toFixed(3));
    } catch {
      // historique inexploitable ⇒ neutres documentés conservés
    }
  }

  // Score de Brier — fourni par l'appelant (customBrier) ou CALCULÉ à partir des coups
  // réels (suggested vs actual). Sinon NaN : aucun 0.15 inventé (doctrine d'honnêteté).
  let brierScore = customBrier ?? NaN;
  if (customBrier === undefined && suggestedNumbers.length > 0 && actualWinners.length > 0) {
    const hits = suggestedNumbers.filter((n) => actualWinners.includes(n)).length;
    const hitProb = hits / Math.max(1, suggestedNumbers.length);
    brierScore = parseFloat((Math.pow(1 - hitProb, 2)).toFixed(4));
  }

  // Perte topologique géodésique
  let topologicalLoss = customTopo ?? 0;
  if (customTopo === undefined && suggestedNumbers.length > 0 && actualWinners.length > 0) {
    let distSum = 0;
    for (const p of suggestedNumbers) {
      let minDist = 90;
      for (const a of actualWinners) {
        const d = Math.min(Math.abs(p - a), 90 - Math.abs(p - a));
        if (d < minDist) minDist = d;
      }
      distSum += minDist;
    }
    topologicalLoss = parseFloat((distSum / suggestedNumbers.length).toFixed(2));
  }

  return {
    shannonEntropy,
    hurstExponent,
    shapDecomposition,
    hawkesIntensity,
    weylDiscrepancy,
    chaosDimension,
    brierScore,
    topologicalLoss,
  };
}

/**
 * Constructeur de scénario forensique universel
 */
export function buildUnifiedForensicScenario(params: {
  scenarioType: ForensicScenarioType;
  drawName: string;
  appliedWeights: AlgoWeights;
  mathMetadata: MathematicalProofMetadata;
  summary: {
    hitRate: number;
    accuracyScore: number;
    sampleCount: number;
    regime: string;
    causalAuditTrail: string[];
  };
  payload: any;
}): UnifiedForensicScenario {
  const { scenarioType, drawName, appliedWeights, mathMetadata, summary, payload } = params;
  const normalized = normalizeWeights(appliedWeights);
  const now = new Date().toISOString();
  const fingerprint = computeModelDnaFingerprint(drawName, normalized);
  const family = 'ISOLATED';
  const deterministicPayload = JSON.stringify({
    scenarioType,
    drawName,
    fingerprint,
    summary,
    payload,
  });
  let hash = 2166136261;
  for (let i = 0; i < deterministicPayload.length; i++) {
    hash ^= deterministicPayload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const stableSuffix = (hash >>> 0).toString(36).padStart(7, '0').toUpperCase();
  const id = `SCENARIO_${scenarioType}_${drawName}_${stableSuffix}`;

  return {
    schemaVersion: '12.0.0-UNIFIED-FORENSIC',
    id,
    scenarioType,
    exportTimestamp: now,
    drawName,
    drawFamily: family,
    mathMetadata,
    appliedWeights: normalized,
    fingerprint,
    summary,
    payload,
  };
}

/**
 * Exportation universelle en JSON
 */
export function exportUnifiedScenarioToJSON(scenario: UnifiedForensicScenario): void {
  const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(scenario, null, 2));
  const filename = `FORENSIC_SCENARIO_${scenario.scenarioType}_${scenario.drawName}_${new Date().toISOString().slice(0, 10)}.json`;
  const downloadAnchor = document.createElement('a');
  downloadAnchor.setAttribute('href', dataStr);
  downloadAnchor.setAttribute('download', filename);
  document.body.appendChild(downloadAnchor);
  downloadAnchor.click();
  downloadAnchor.remove();
}

/**
 * Importation et validation universelle d'un fichier de scénario JSON
 */
export function importUnifiedScenarioFromJSON(file: File): Promise<UnifiedForensicScenario> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const content = ev.target?.result as string;
        const data = JSON.parse(content) as UnifiedForensicScenario;

        if (
          !data ||
          data.schemaVersion !== '12.0.0-UNIFIED-FORENSIC' ||
          !data.scenarioType ||
          !data.drawName ||
          !data.mathMetadata ||
          !data.appliedWeights
        ) {
          return reject(
            new Error(
              'Format de scénario forensique invalide ou incompatible (schemaVersion attendue: 12.0.0-UNIFIED-FORENSIC).'
            )
          );
        }

        resolve(data);
      } catch (err: any) {
        reject(new Error(`Erreur lors du parsing JSON : ${err.message}`));
      }
    };
    reader.onerror = () => reject(new Error('Erreur de lecture du fichier.'));
    reader.readAsText(file);
  });
}

/**
 * Réinjection directe d'un scénario forensique dans le système
 */
export async function reinjectScenarioIntoState(
  scenario: UnifiedForensicScenario,
  history: DrawResult[] = []
): Promise<{ applied: boolean; drawName: string; weights: AlgoWeights; message: string }> {
  try {
    const optResult = await applyOptimizedWeights({
      drawName: scenario.drawName,
      weights: scenario.appliedWeights,
      origin: 'FORENSIC_AUTOPSY',
      performance: {
        // Métriques réellement mesurées et archivées avec le scénario exporté.
        // Le taux de succès n'est pas un gain relatif : ce champ reste vide (n/d).
        score: scenario.summary.accuracyScore,
        brierScore: scenario.mathMetadata.brierScore,
        topologicalLoss: scenario.mathMetadata.topologicalLoss,
        hitRate: scenario.summary.hitRate / 100,
      },
      regimeContext: {
        regime: scenario.summary.regime,
        hurst: scenario.mathMetadata.hurstExponent,
        entropy: scenario.mathMetadata.shannonEntropy,
      },
      causalAuditTrail: [
        `Réinjection de Scénario Forensique Universel [${scenario.scenarioType}] (ID: ${scenario.id})`,
        ...scenario.summary.causalAuditTrail,
      ],
      reason: `Réinjection Scénario ${scenario.scenarioType}`,
      allowCriticalDrift: false,
      history,
    });

    return {
      applied: true,
      drawName: scenario.drawName,
      weights: optResult.appliedWeights,
      message: `Scénario [${scenario.scenarioType}] réinjecté avec succès (Empreinte: ${optResult.fingerprint})`,
    };
  } catch (err: any) {
    logger.error({ err }, '[reinjectScenarioIntoState] Échec de la réinjection');
    throw new Error(`Échec de la réinjection : ${err.message}`);
  }
}
