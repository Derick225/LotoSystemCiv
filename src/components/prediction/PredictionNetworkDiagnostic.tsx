import React from "react";
import { Wifi, WifiOff, RefreshCw, Lock } from "lucide-react";

interface PredictionNetworkDiagnosticProps {
  networkState: {
    isOffline: boolean;
    checkingConnection: boolean;
    authStatus: string;
    userEmail: string | null;
    networkDiagnosticMessage: string;
  };
  checkNetworkAndAuth: () => void;
}

export const PredictionNetworkDiagnostic: React.FC<
  PredictionNetworkDiagnosticProps
> = ({ networkState, checkNetworkAndAuth }) => {
  return (
    <div
      className={`w-full max-w-2xl mx-auto p-4 rounded-xl border text-left ${
        networkState.isOffline
          ? "bg-rose-950/20 border-rose-500/30 text-rose-300"
          : "bg-slate-900/80 border-slate-800 text-emerald-300"
      }`}
    >
      <div className="flex items-start gap-3.5 flex-col sm:flex-row">
        <div
          className={`p-2 rounded-lg border flex items-center justify-center shrink-0 ${
            networkState.isOffline
              ? "bg-rose-950/40 border-rose-500/30 text-rose-400"
              : "bg-emerald-950/40 border-emerald-500/30 text-emerald-400"
          }`}
        >
          {networkState.isOffline ? <WifiOff size={18} /> : <Wifi size={18} />}
        </div>
        <div className="flex-1 w-full min-w-0">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 sm:gap-4">
            <span className="text-[11px] font-mono font-bold uppercase tracking-wider">
              {networkState.isOffline
                ? "Réseau : Mode Hors-Ligne Autonome"
                : "Liaison de Données Établie"}
            </span>
            <button
              type="button"
              onClick={checkNetworkAndAuth}
              disabled={networkState.checkingConnection}
              className="text-[10px] font-mono font-bold uppercase tracking-wider bg-slate-950 text-slate-300 hover:bg-slate-800 hover:text-white px-3 py-1.5 rounded-lg border border-slate-700 inline-flex items-center justify-center gap-1.5 transition-colors shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                size={11}
                className={networkState.checkingConnection ? "animate-spin" : ""}
              />
              <span>
                {networkState.checkingConnection ? "Analyse..." : "Vérifier"}
              </span>
            </button>
          </div>
          <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
            {networkState.networkDiagnosticMessage}
          </p>
          {networkState.authStatus === "authenticated" && networkState.userEmail && (
            <div className="flex items-center gap-1.5 mt-2 text-[10px] font-mono text-indigo-300">
              <Lock size={11} />
              <span>SESSION PROTÉGÉE · {networkState.userEmail}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
