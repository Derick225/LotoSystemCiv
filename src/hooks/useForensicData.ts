import { useState, useEffect, useCallback } from 'react';
import { useNexusStore } from '../store/useNexusStore';
import { getPredictionHistoryAsync, linkPredictionToResult, findMatchingResultForPrediction } from '../services/predictionHistoryService';
import { 
    getLocalForensicReports, 
    performForensicAnalysis, 
    saveForensicReport, 
    healForensicReport, 
    getDismissedAutopsyPredictionIds,
    deleteForensicReportLocal,
    deleteMultipleForensicReportsLocal
} from '../services/postPredictionAnalysisService';
import { getPlatinumHistory, performPlatinumAudit } from '../services/metaAnalystService';
import { PredictionHistoryItem, ForensicReport, PlatinumAudit } from '../types';
import { isSupabaseConfigured, supabase } from '../services/supabaseClient';
import { useToast } from '../components/ui/Toast';
import { syncForensicReports, deleteForensicReportCloud, deleteMultipleForensicReportsCloud } from '../services/syncService';
import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { reconcileDnaLogsWithDrawResult } from '../services/prediction/dnaAuditLogService';
import { parseDateSafely } from '../utils/dateUtils';
import { logger } from '../utils/logger';
import { normalizeDrawName } from '../config/networks';

export const resolveReportTime = (report?: ForensicReport | null): number => {
    if (!report) return 0;
    if (report.timestamp !== undefined && report.timestamp !== null) {
        const ts = typeof report.timestamp === 'number'
            ? report.timestamp
            : new Date(report.timestamp).getTime();
        if (Number.isFinite(ts) && ts > 0) return ts;
    }
    if (report.date) {
        const parsed = parseDateSafely(report.date).getTime();
        if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
};

export const isolateSortAndHealReports = (list: ForensicReport[], targetDrawName: string): ForensicReport[] => {
    const normalizedTarget = normalizeDrawName(targetDrawName);
    const filtered = (list || []).filter(
        (r) => r && normalizeDrawName(r.drawName) === normalizedTarget
    );
    const sorted = [...filtered].sort((a, b) => resolveReportTime(b) - resolveReportTime(a));
    // Safeguard against duplicate forensic report IDs in React render key
    const uniqueSortedMap = new Map<string, ForensicReport>();
    sorted.forEach((r) => {
        if (r && r.id) {
            uniqueSortedMap.set(r.id, r);
        }
    });
    return Array.from(uniqueSortedMap.values()).map(healForensicReport);
};

export const useForensicData = (drawName: string) => {
    const history = useNexusStore((state) => state.history);
    const { showToast } = useToast();
    const [reports, setReports] = useState<ForensicReport[]>([]);
    const [pendingPredictions, setPendingPredictions] = useState<PredictionHistoryItem[]>([]);
    const [platinumAudits, setPlatinumAudits] = useState<PlatinumAudit[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshKey, setRefreshKey] = useState(0);

    const loadData = useCallback(async () => {
        if (!drawName) {
            setLoading(false);
            return;
        }
        setLoading(true);
        const cleanHistory = purifyHistoryForDraw(drawName, history);
        try {
            // 1. Charger les rapports locaux
            let currentReports = await getLocalForensicReports();
            currentReports = currentReports.filter((r) => normalizeDrawName(r.drawName) === normalizeDrawName(drawName));

            // Charger depuis Cloud si possible
            if (isSupabaseConfigured() && navigator.onLine) {
                try {
                    const { data: { session } } = await supabase.auth.getSession();
                    if (session) {
                        const { data: cloudReports } = await supabase
                            .from('forensic_reports')
                            .select('*')
                            .eq('draw_name', drawName)
                            .order('created_at', { ascending: false });

                        if (cloudReports && cloudReports.length > 0) {
                            for (const cr of cloudReports as any[]) {
                                const existingIdx = currentReports.findIndex((r) => r.id === cr.id || r.predictionId === cr.prediction_id);
                                const mappedReport: ForensicReport = {
                                    ...cr.report_data,
                                    id: cr.id,
                                    date: cr.draw_date,
                                    drawName: cr.report_data?.drawName || cr.draw_name || drawName,
                                };
                                if (existingIdx >= 0) {
                                    currentReports[existingIdx] = { ...currentReports[existingIdx], ...mappedReport };
                                } else {
                                    currentReports.push(mappedReport);
                                    await saveForensicReport(mappedReport);
                                }
                            }
                        }
                    }
                } catch (e) {
                    logger.error({ error: e, drawName }, "Failed to fetch cloud forensic reports");
                }
            }

            const existingReportIds = new Set(currentReports.map((r) => r.predictionId));
            const dismissedPredictionIds = await getDismissedAutopsyPredictionIds();

            // 2. Identifier les prédictions sans rapport (et non expressément supprimées par l'utilisateur)
            const preds = await getPredictionHistoryAsync(drawName);
            const pending: PredictionHistoryItem[] = [];
            const analysisPromises: Promise<ForensicReport | null>[] = [];

            // O(1) Lookups
            const historyById = new Map();
            const historyByDate = new Map();
            (cleanHistory || []).forEach((h) => {
                if (h) {
                    historyById.set(h.id, h);
                    historyByDate.set(h.date, h);
                }
            });

            for (const pred of preds.slice(0, 30)) {
                if (existingReportIds.has(pred.id) || dismissedPredictionIds.has(pred.id)) continue;

                let actual = null;
                if (pred.drawResultId) {
                    actual = historyById.get(pred.drawResultId) || null;
                }
                if (!actual) {
                    actual = findMatchingResultForPrediction(pred, cleanHistory);
                }

                if (actual) {
                    analysisPromises.push(
                        performForensicAnalysis(
                            drawName,
                            actual.date,
                            pred.prediction.suggestedNumbers,
                            actual.gagnants,
                            pred.prediction.breakdown,
                            pred.id,
                            actual.id,
                            true, // Skip LLM for bulk syncs
                            cleanHistory,
                            {
                                frozenWeights: pred.prediction.walkForwardCalibration?.channelWeights,
                                drawResultVersion: actual.version,
                                candidateNumbers: pred.prediction.candidates,
                            }
                        ).then(async (rep) => {
                            await saveForensicReport(rep);
                            if (!pred.drawResultId) {
                                await linkPredictionToResult(pred.id, actual.id);
                            }
                            await reconcileDnaLogsWithDrawResult(drawName, actual, cleanHistory);
                            return rep;
                        }).catch((e) => {
                            logger.error({ error: e, predictionId: pred.id, drawName }, "Failed to perform forensic analysis");
                            return null;
                        })
                    );
                } else {
                    pending.push(pred);
                }
            }

            if (analysisPromises.length > 0) {
                const newReports = await Promise.all(analysisPromises);
                const validNewReports = newReports.filter((r): r is ForensicReport => r !== null);
                if (validNewReports.length > 0) {
                    currentReports = [...currentReports, ...validNewReports];
                }
            }

            // 3. Charger le Platinum Audit
            const platHistory = await getPlatinumHistory(drawName);
            const audits: PlatinumAudit[] = [];
            
            (platHistory || []).forEach(pred => {
                if (!pred) return;
                const actualResult = (cleanHistory || []).find(h => {
                    if (!h) return false;
                    if (h.id === pred.id) return true;
                    if (!h.date || !Number.isFinite(pred.timestamp)) return false;
                    const hTime = parseDateSafely(h.date).getTime();
                    if (!Number.isFinite(hTime)) return false;
                    return Math.abs(hTime - pred.timestamp) < 24 * 3600 * 1000 * 2;
                });
                
                if (actualResult) {
                    audits.push(performPlatinumAudit(pred, actualResult));
                }
            });

            const uniqueSortedList = isolateSortAndHealReports(currentReports, drawName);

            setReports(uniqueSortedList);
            setPendingPredictions(pending);
            setPlatinumAudits(audits);
        } catch (error) {
            logger.error({ error, drawName }, "Erreur chargement forensic");
            showToast("Erreur lors du chargement des données Forensic", "error");
        } finally {
            setLoading(false);
        }
    }, [drawName, history, showToast]);

    useEffect(() => {
        loadData();
    }, [loadData, refreshKey]);

    useEffect(() => {
        if (typeof window === 'undefined' || !drawName) return;
        const handleRealtimeAutopsyUpdate = (event: Event) => {
            const detail = (event as CustomEvent)?.detail as { drawName?: string } | undefined;
            if (!detail?.drawName || normalizeDrawName(detail.drawName) === normalizeDrawName(drawName)) {
                setRefreshKey((prev) => prev + 1);
            }
        };
        window.addEventListener('FORENSIC_AUTOPSY_UPDATED', handleRealtimeAutopsyUpdate);
        window.addEventListener('PREDICTION_SNAPSHOTS_UPDATED', handleRealtimeAutopsyUpdate);
        return () => {
            window.removeEventListener('FORENSIC_AUTOPSY_UPDATED', handleRealtimeAutopsyUpdate);
            window.removeEventListener('PREDICTION_SNAPSHOTS_UPDATED', handleRealtimeAutopsyUpdate);
        };
    }, [drawName]);

    const refreshData = useCallback(() => {
        setRefreshKey(prev => prev + 1);
    }, []);

    const syncReports = useCallback(async () => {
        if (!navigator.onLine) {
            showToast("Mode hors-ligne : Synchronisation suspendue.", "info");
            return;
        }
        const synced = await syncForensicReports(reports);
        const isolatedSynced = isolateSortAndHealReports(synced, drawName);
        setReports(isolatedSynced);
        return isolatedSynced;
    }, [reports, drawName, showToast]);

    const deleteReport = useCallback(async (id: string, predictionId?: string) => {
        // Optimistic UI update
        setReports(prev => prev.filter(r => r.id !== id));
        try {
            await deleteForensicReportLocal(id, predictionId);
            if (isSupabaseConfigured()) {
                await deleteForensicReportCloud(id);
            }
        } catch (e) {
            logger.error({ error: e, reportId: id, drawName }, "Erreur suppression rapport");
            showToast("Erreur lors de la suppression du rapport", "error");
            refreshData();
        }
    }, [drawName, refreshData, showToast]);

    const deleteReports = useCallback(async (items: { id: string; predictionId?: string }[]) => {
        if (!items || items.length === 0) return;
        const idSet = new Set(items.map(i => i.id));
        // Optimistic UI update
        setReports(prev => prev.filter(r => !idSet.has(r.id)));
        try {
            await deleteMultipleForensicReportsLocal(items);
            if (isSupabaseConfigured()) {
                await deleteMultipleForensicReportsCloud(items.map(i => i.id));
            }
        } catch (e) {
            logger.error({ error: e, drawName }, "Erreur suppression multiple rapports");
            showToast("Erreur lors de la suppression multiple", "error");
            refreshData();
        }
    }, [drawName, refreshData, showToast]);

    return {
        reports,
        pendingPredictions,
        setPendingPredictions,
        platinumAudits,
        loading,
        refreshData,
        refreshLocal: refreshData,
        setReports,
        syncReports,
        deleteReport,
        deleteReports
    };
};
