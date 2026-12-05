import {
  Activity,
  CheckCircle2,
  Cpu,
  Network,
  TrendingUp,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { LABELS_MAP } from '../../../hooks/useAlgorithmSync';
import { AlgoKey, classifyAlgoChannelType } from '../../../shared/prediction.types';
import type { DrawResult } from '../../../types';
import type {
  CausalDnaCategory,
  MultiDrawDnaSummary,
  NumberDnaAttribution,
  PredictionDnaAuditLog,
} from '../../../services/prediction/dnaAuditLogService';

export interface CategoryMeta {
  label: string;
  shortLabel: string;
  accent: string;
  chipClass: string;
  icon: LucideIcon;
}

export const CATEGORY_META: Record<CausalDnaCategory, CategoryMeta> = {
  DIRECT_HIT: {
    label: 'Impact Direct (Hit)',
    shortLabel: 'Hit Direct',
    accent: 'text-emerald-400',
    chipClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    icon: CheckCircle2,
  },
  RESONANT_HARMONIC: {
    label: 'Résonance Harmonique & Rupture',
    shortLabel: 'Harmonique',
    accent: 'text-purple-400',
    chipClass: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
    icon: Zap,
  },
  GAP_RECOVERY: {
    label: 'Équilibre & Écarts',
    shortLabel: 'Écarts',
    accent: 'text-sky-400',
    chipClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    icon: TrendingUp,
  },
  MARKOV_TRANSITION: {
    label: 'Transition Conditionnelle',
    shortLabel: 'Markov',
    accent: 'text-amber-400',
    chipClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    icon: Cpu,
  },
  TOPOLOGICAL_SPATIAL: {
    label: 'Structure Topologique & Réseau',
    shortLabel: 'Topologie',
    accent: 'text-cyan-400',
    chipClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    icon: Network,
  },
  NOISE_ATTRIBUTED: {
    label: 'Distribution Neutre',
    shortLabel: 'Neutre',
    accent: 'text-slate-400',
    chipClass: 'bg-slate-800 text-slate-300 border-slate-700',
    icon: Activity,
  },
};

export type DriftStatusKey = 'OPTIMAL' | 'OVER_WEIGHTED' | 'UNDER_WEIGHTED' | 'DIVERGENT';

export const DRIFT_STATUS_META: Record<
  DriftStatusKey,
  { label: string; badgeClass: string; textClass: string }
> = {
  OPTIMAL: {
    label: 'Équilibré',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    textClass: 'text-emerald-400',
  },
  OVER_WEIGHTED: {
    label: 'Surpondéré',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    textClass: 'text-amber-400',
  },
  UNDER_WEIGHTED: {
    label: 'Sous-pondéré',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    textClass: 'text-sky-400',
  },
  DIVERGENT: {
    label: 'Divergent',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    textClass: 'text-rose-400',
  },
};

export interface DriftRegimeMeta {
  label: string;
  textClass: string;
  badgeClass: string;
  barClass: string;
}

export const getDriftRegimeMeta = (driftPct: number): DriftRegimeMeta => {
  if (!Number.isFinite(driftPct) || driftPct < 20) {
    return {
      label: 'Tenseur Aligné',
      textClass: 'text-emerald-400',
      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      barClass: 'bg-emerald-500',
    };
  }
  if (driftPct < 40) {
    return {
      label: 'Dérive Modérée',
      textClass: 'text-amber-400',
      badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      barClass: 'bg-amber-500',
    };
  }
  return {
    label: 'Dérive Critique',
    textClass: 'text-rose-400',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    barClass: 'bg-rose-500',
  };
};

export interface DynamicFamilyOption {
  id: 'ALL' | 0 | 1 | 2 | 3;
  label: string;
  shortLabel: string;
}

export const DYNAMIC_FAMILIES: DynamicFamilyOption[] = [
  { id: 'ALL', label: 'Toutes les familles', shortLabel: 'Toutes' },
  { id: 0, label: 'Persistance & Tendance', shortLabel: 'Tendance' },
  { id: 1, label: 'Équilibre & Écarts', shortLabel: 'Écarts' },
  { id: 2, label: 'Spectral & Chaos', shortLabel: 'Spectral' },
  { id: 3, label: 'Topologie & Réseau', shortLabel: 'Topologie' },
];

export const getAlgoLabel = (algoKey: string): string => {
  return LABELS_MAP[algoKey as AlgoKey] || algoKey;
};

export const getAlgoFamilyId = (algoKey: string): number => {
  return classifyAlgoChannelType(algoKey);
};

export const getAlgoFamilyShortLabel = (familyId: number): string => {
  const found = DYNAMIC_FAMILIES.find((f) => f.id === familyId);
  return found ? found.shortLabel : 'Structure';
};

const sanitizeSlug = (val: string): string =>
  (val || 'tirage')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

const csvCell = (val: unknown): string => {
  const str = String(val ?? '');
  if (/[",\n\r;]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

const triggerDownload = (filename: string, content: string, mimeType: string) => {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const exportDrawDnaJson = (
  drawName: string,
  draw: DrawResult,
  attributions: Record<number, NumberDnaAttribution>,
  matchedAuditLog: PredictionDnaAuditLog | null
) => {
  const payload = {
    drawName,
    drawId: draw.id,
    date: draw.date,
    gagnants: draw.gagnants,
    machine: draw.machine || [],
    traceabilityMode: matchedAuditLog ? 'LOG_PRE_TIRAGE_EXACT' : 'RECONSTITUTION_CAUSALE_ANTE_TIRAGE',
    auditLog: matchedAuditLog
      ? {
          id: matchedAuditLog.id,
          predictionId: matchedAuditLog.predictionId,
          dnaFingerprint: matchedAuditLog.dnaFingerprint,
          suggestedNumbers: matchedAuditLog.suggestedNumbers,
          driftScore: matchedAuditLog.driftScore,
          status: matchedAuditLog.status,
        }
      : null,
    winningNumbersAttribution: attributions,
  };

  const filename = `adn_tirage_${sanitizeSlug(drawName)}_${sanitizeSlug(draw.date)}.json`;
  triggerDownload(filename, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
};

export const exportDrawDnaCsv = (
  drawName: string,
  draw: DrawResult,
  attributions: Record<number, NumberDnaAttribution>
) => {
  const headers = [
    'Tirage',
    'Date',
    'Numero',
    'RangPreTirage',
    'ScoreComposite',
    'PuissanceSpectrale',
    'HitPredit',
    'CategorieCausale',
    'AlgoDominant',
    'PartDominantePct',
    'DeltaDominantPct',
    'DansMachine',
    'ReportMachinePrecedente',
    'Explication',
  ];

  const rows = draw.gagnants.map((num) => {
    const attr = attributions[num];
    if (!attr) return [drawName, draw.date, num];
    const domDelta = attr.algoDeltas?.[attr.dominantAlgo] ?? 0;
    return [
      drawName,
      draw.date,
      num,
      attr.preDrawRank ?? '',
      attr.compositeScore ?? '',
      attr.spectralPower.toFixed(2),
      attr.isHit ? 'OUI' : 'NON',
      CATEGORY_META[attr.causalCategory]?.label || attr.causalCategory,
      attr.dominantAlgoLabel,
      attr.dominantWeight.toFixed(2),
      domDelta.toFixed(2),
      attr.inMachineTray ? 'OUI' : 'NON',
      attr.fromPrevMachine ? 'OUI' : 'NON',
      attr.explanation,
    ];
  });

  const csvContent =
    '\uFEFF' +
    [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n');
  const filename = `adn_tirage_${sanitizeSlug(drawName)}_${sanitizeSlug(draw.date)}.csv`;
  triggerDownload(filename, csvContent, 'text/csv;charset=utf-8');
};

export const exportMultiDrawRetroAuditJson = (summary: MultiDrawDnaSummary) => {
  const filename = `retro_audit_adn_${sanitizeSlug(summary.drawName)}_${summary.evaluatedDrawsCount}t.json`;
  triggerDownload(filename, JSON.stringify(summary, null, 2), 'application/json;charset=utf-8');
};

export const exportMultiDrawRetroAuditCsv = (summary: MultiDrawDnaSummary) => {
  const headers = [
    'Algorithme',
    'Cle',
    'Famille',
    'PoidsActifPct',
    'ActivationMoyenneGagnantsPct',
    'DeltaPct',
    'RatioLift',
    'Dominances',
    'PartDominancePct',
  ];

  const rows = summary.algoStats.map((s) => [
    s.label,
    s.algoKey,
    getAlgoFamilyShortLabel(s.familyId),
    s.activeWeightPct.toFixed(2),
    s.meanWinningActivationPct.toFixed(2),
    s.deltaPct.toFixed(2),
    s.liftRatio.toFixed(3),
    s.dominanceCount,
    s.dominanceSharePct.toFixed(1),
  ]);

  const csvContent =
    '\uFEFF' +
    [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n');
  const filename = `retro_audit_adn_${sanitizeSlug(summary.drawName)}_${summary.evaluatedDrawsCount}t.csv`;
  triggerDownload(filename, csvContent, 'text/csv;charset=utf-8');
};
