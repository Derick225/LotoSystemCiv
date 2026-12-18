import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  Camera,
  Upload,
  X,
  ScanLine,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Calendar,
  WifiOff,
  Trash2,
} from "lucide-react";
import {
  encodeImageFileForOcr,
  scanTicketViaEdge,
  compareScannedTicketWithDraw,
  validateOcrImageFile,
  normalizeLotoNumbers,
} from "../services/ticketOcrService";
import { isSupabaseConfigured } from "../services/supabaseClient";
import { useNexusStore } from "../store/useNexusStore";
import { useToast } from "./ui/Toast";
import { TicketXRay } from "./TicketXRay";
import { audioEngine } from "../utils/audioEngine";

interface TicketScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const TicketScannerModal: React.FC<TicketScannerModalProps> = ({
  isOpen,
  onClose,
}) => {
  const { showToast } = useToast();
  const drawName = useNexusStore((state) => state.drawName);
  const history = useNexusStore((state) => state.history);
  const setInspectingNumber = useNexusStore((state) => state.setInspectingNumber);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);

  const [scannedDate, setScannedDate] = useState("");
  const [gagnantsInputs, setGagnantsInputs] = useState<string[]>(["", "", "", "", ""]);
  const [machineInputs, setMachineInputs] = useState<string[]>(["", "", "", "", ""]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  const parsedGagnants = useMemo(
    () =>
      normalizeLotoNumbers(
        gagnantsInputs.map((v) => (v.trim() === "" ? NaN : Number(v))),
        5,
      ),
    [gagnantsInputs],
  );

  const parsedMachine = useMemo(
    () =>
      normalizeLotoNumbers(
        machineInputs.map((v) => (v.trim() === "" ? NaN : Number(v))),
        5,
      ),
    [machineInputs],
  );

  const referenceDraw = useMemo(() => {
    if (!history || history.length === 0) return null;
    if (scannedDate) {
      const exactDateMatch = history.find((d) => d.date === scannedDate);
      if (exactDateMatch) return exactDateMatch;
    }
    return history[0] || null;
  }, [history, scannedDate]);

  const comparison = useMemo(() => {
    if (!referenceDraw || parsedGagnants.length === 0) return null;
    return compareScannedTicketWithDraw(parsedGagnants, referenceDraw);
  }, [referenceDraw, parsedGagnants]);

  const handleSelectFile = (file: File | null | undefined) => {
    if (!file) return;
    const check = validateOcrImageFile(file);
    if (!check.valid) {
      audioEngine.play("error");
      setErrorMsg(check.error || "Image invalide.");
      return;
    }

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    const objectUrl = URL.createObjectURL(file);
    setSelectedFile(file);
    setPreviewUrl(objectUrl);
    setErrorMsg(null);
    setHasScanned(false);
    audioEngine.play("click");
  };

  const handleClearImage = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(null);
    setPreviewUrl(null);
    setErrorMsg(null);
    setHasScanned(false);
    setScannedDate("");
    setGagnantsInputs(["", "", "", "", ""]);
    setMachineInputs(["", "", "", "", ""]);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleScanTicket = async () => {
    if (!selectedFile) {
      setErrorMsg("Sélectionnez d'abord une photo de ticket ou bordereau.");
      return;
    }

    setIsScanning(true);
    setErrorMsg(null);
    audioEngine.play("scan");

    try {
      const base64 = await encodeImageFileForOcr(selectedFile);
      const data = await scanTicketViaEdge(base64);

      const paddedGagnants = Array.from({ length: 5 }, (_, i) =>
        data.gagnants[i] !== undefined ? String(data.gagnants[i]) : "",
      );
      const paddedMachine = Array.from({ length: 5 }, (_, i) =>
        data.machine[i] !== undefined ? String(data.machine[i]) : "",
      );

      setScannedDate(data.date || "");
      setGagnantsInputs(paddedGagnants);
      setMachineInputs(paddedMachine);
      setHasScanned(true);

      if (data.gagnants.length === 0 && data.machine.length === 0) {
        audioEngine.play("error");
        showToast("Aucun numéro lisible détecté. Vous pouvez saisir ou ajuster manuellement.", "info");
      } else {
        audioEngine.play("success");
        showToast(`OCR terminé : ${data.gagnants.length} numéro(s) gagnant(s) extrait(s).`, "success");
      }
    } catch (err: unknown) {
      audioEngine.play("error");
      const msg = err instanceof Error ? err.message : "Erreur lors de l'analyse OCR.";
      setErrorMsg(msg);
      showToast(msg, "error");
    } finally {
      setIsScanning(false);
    }
  };

  const updateSlot = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    index: number,
    value: string,
  ) => {
    const cleaned = value.replace(/[^\d]/g, "").slice(0, 2);
    setter((prev) => prev.map((item, idx) => (idx === index ? cleaned : item)));
  };

  if (!isOpen) return null;

  const isBackendReady = isSupabaseConfigured() && (typeof navigator === "undefined" || navigator.onLine);

  return (
    <div
      className="fixed inset-0 z-[110] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ticket-ocr-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl bg-slate-950 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 bg-slate-900/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 shrink-0">
              <ScanLine size={18} />
            </div>
            <div className="min-w-0">
              <h2
                id="ticket-ocr-title"
                className="text-sm sm:text-base font-black text-white uppercase tracking-wide truncate"
              >
                Scanner OCR de Ticket Loto
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                Extraction optique multimodale & vérification sur {drawName || "la session active"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le scanner OCR"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-6 max-h-[82vh] overflow-y-auto custom-scrollbar">
          {!isBackendReady && (
            <div className="flex items-start gap-3 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs">
              <WifiOff size={16} className="shrink-0 mt-0.5 text-amber-400" />
              <div>
                <p className="font-bold">OCR Cloud hors-ligne</p>
                <p className="text-amber-300/80 mt-0.5">
                  L'extraction automatique nécessite une connexion et une session authentifiée. Vous pouvez néanmoins saisir vos numéros ci-dessous pour exécuter le contrôle qualité local et la comparaison.
                </p>
              </div>
            </div>
          )}

          {/* Upload + Preview grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                handleSelectFile(e.dataTransfer.files?.[0]);
              }}
              className={`border border-dashed rounded-xl p-5 flex flex-col items-center justify-center text-center min-h-[210px] transition-colors ${
                isDragging
                  ? "border-indigo-400 bg-indigo-500/10"
                  : "border-slate-700 bg-slate-900/50 hover:border-slate-600"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                className="hidden"
                onChange={(e) => handleSelectFile(e.target.files?.[0])}
              />

              {previewUrl ? (
                <div className="w-full space-y-3">
                  <img
                    src={previewUrl}
                    alt="Aperçu du ticket sélectionné"
                    className="w-full max-h-44 object-contain rounded-lg border border-slate-800 bg-black/50"
                  />
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span className="truncate font-mono">{selectedFile?.name}</span>
                    <button
                      type="button"
                      onClick={handleClearImage}
                      className="inline-flex items-center gap-1 text-rose-400 hover:text-rose-300 font-bold whitespace-nowrap shrink-0"
                    >
                      <Trash2 size={12} />
                      Retirer
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="p-3 rounded-xl bg-slate-800 text-slate-300 mb-3">
                    <Camera size={22} />
                  </div>
                  <p className="text-xs font-bold text-slate-200">
                    Déposez une photo de ticket ici
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1 mb-4">
                    JPEG, PNG ou WebP · max 10 Mo
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold border border-slate-700 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Upload size={14} />
                    Choisir / Photographier
                  </button>
                </>
              )}
            </div>

            {/* Extraction Controls & Summary */}
            <div className="border border-slate-800 rounded-xl p-4 bg-slate-900/40 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Extraction & Validation
                  </span>
                  {hasScanned && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-400">
                      <CheckCircle2 size={13} />
                      Analysé
                    </span>
                  )}
                </div>

                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
                    <Calendar size={12} />
                    Date du Ticket (YYYY-MM-DD)
                  </label>
                  <input
                    type="date"
                    value={scannedDate}
                    onChange={(e) => setScannedDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono tabular-nums text-white outline-none focus:border-indigo-500"
                  />
                </div>

                {errorMsg && (
                  <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5 text-rose-400" />
                    <span>{errorMsg}</span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isScanning}
                  className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 transition-colors whitespace-nowrap shrink-0"
                >
                  Importer
                </button>
                <button
                  type="button"
                  onClick={handleScanTicket}
                  disabled={!selectedFile || isScanning || !isBackendReady}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0"
                >
                  {isScanning ? (
                    <>
                      <RefreshCw size={14} className="animate-spin" />
                      Extraction OCR...
                    </>
                  ) : (
                    <>
                      <ScanLine size={14} />
                      Analyser le Ticket
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Extracted / Editable Number Slots */}
          <div className="border border-slate-800 rounded-xl p-4 bg-slate-900/40 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                    Numéros Gagnants / Joués (1–90)
                  </label>
                  <span className="text-[11px] font-mono tabular-nums text-slate-400">
                    {parsedGagnants.length}/5 valides
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-2">
                  {gagnantsInputs.map((val, idx) => (
                    <input
                      key={`g-${idx}`}
                      type="text"
                      inputMode="numeric"
                      aria-label={`Numéro gagnant ${idx + 1}`}
                      placeholder={`#${idx + 1}`}
                      value={val}
                      onChange={(e) => updateSlot(setGagnantsInputs, idx, e.target.value)}
                      className="w-full py-2.5 text-center bg-slate-950 border border-slate-800 rounded-xl text-sm font-mono font-bold tabular-nums text-white focus:border-indigo-500 outline-none"
                    />
                  ))}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Numéros Machine (Optionnel)
                  </label>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    {parsedMachine.length}/5
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-2">
                  {machineInputs.map((val, idx) => (
                    <input
                      key={`m-${idx}`}
                      type="text"
                      inputMode="numeric"
                      aria-label={`Numéro machine ${idx + 1}`}
                      placeholder={`M${idx + 1}`}
                      value={val}
                      onChange={(e) => updateSlot(setMachineInputs, idx, e.target.value)}
                      className="w-full py-2.5 text-center bg-slate-950 border border-slate-800 rounded-xl text-sm font-mono font-bold tabular-nums text-slate-300 focus:border-indigo-500 outline-none"
                    />
                  ))}
                </div>
              </div>
            </div>

            {parsedGagnants.length > 0 && (
              <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                    Inspecter :
                  </span>
                  {parsedGagnants.map((num) => (
                    <button
                      key={`inspect-${num}`}
                      type="button"
                      onClick={() => {
                        audioEngine.play("click");
                        setInspectingNumber(num);
                      }}
                      className="w-9 h-9 rounded-lg bg-slate-800 hover:bg-indigo-600 text-white border border-slate-700 font-mono font-bold tabular-nums text-xs transition-colors"
                      title={`Ouvrir l'inspecteur ADN du N°${num}`}
                    >
                      {num}
                    </button>
                  ))}
                </div>

                {referenceDraw && comparison && (
                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                    <span className="text-slate-400">
                      Réf. {referenceDraw.drawName} ({referenceDraw.date}) :
                    </span>
                    <span className="text-emerald-400 font-bold">
                      {comparison.exactHits.length} exact(s)
                    </span>
                    <span className="text-amber-400 font-bold">
                      {comparison.nearMisses.length} voisin(s) ±1
                    </span>
                    <span className="text-slate-300">
                      {comparison.machineHits.length} machine
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {parsedGagnants.length >= 2 && (
            <TicketXRay numbers={parsedGagnants} showTitle={true} />
          )}
        </div>
      </div>
    </div>
  );
};
