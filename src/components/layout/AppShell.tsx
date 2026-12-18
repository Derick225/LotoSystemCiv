import React, { ReactNode, useState, useEffect, lazy, Suspense } from "react";
import {
  Home,
  Settings,
  Activity,
  LogOut,
  WifiOff,
  Maximize,
  Minimize,
  Cpu,
  ScanLine,
} from "lucide-react";
import { MarqueeTicker } from "../ui/MarqueeTicker";
import { useNexusStore } from "../../store/useNexusStore";
import { useSyncStatus } from "../../hooks/useSyncStatus";
import { useHpcEngineStatus } from "../../hooks/useHpcEngineStatus";
import { motion, AnimatePresence } from "framer-motion";
import { audioEngine } from "../../utils/audioEngine";
import { InstallButton } from "../ui/InstallButton";
import { SharedStateBadge } from "../ui/SharedStateBadge";
import { useToast } from "../ui/Toast";
import { MobileBottomNav } from "./MobileBottomNav";
import { ConfirmModal } from "../ui/ConfirmModal";

const CommandPalette = lazy(() =>
  import("../ui/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);
const QuantumInspector = lazy(() =>
  import("../QuantumInspector").then((m) => ({ default: m.QuantumInspector })),
);
const TicketScannerModal = lazy(() =>
  import("../TicketScannerModal").then((m) => ({ default: m.TicketScannerModal })),
);

export type ViewMode = "home" | "admin";

interface AppShellProps {
  children: ReactNode;
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;
  theme: string;
  setTheme: (theme: "light" | "dark") => void;
  onReset: () => void;
  isDrawSelected: boolean;
  isAdmin: boolean;
  onLogout: () => void;
}

export const AppShell: React.FC<AppShellProps> = ({
  children,
  viewMode,
  setViewMode,
  theme,
  setTheme,
  onReset,
  isDrawSelected,
  isAdmin,
  onLogout,
}) => {
  const [showPalette, setShowPalette] = useState(false);
  const [showTicketScanner, setShowTicketScanner] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [confirmDialog, setConfirmDialog] = useState<null | "reset_infra" | "sw_update">(null);

  const isFocusMode = useNexusStore((state) => state.isFocusMode);
  const setFocusMode = useNexusStore((state) => state.setFocusMode);
  const { dbConnection, isSyncing } = useSyncStatus();
  const hpcStatus = useHpcEngineStatus();
  const { showToast } = useToast();

  useEffect(() => {
    const handleSwUpdate = () => setConfirmDialog("sw_update");
    const handleOpenScanner = () => setShowTicketScanner(true);
    window.addEventListener("pwa-update-available", handleSwUpdate);
    window.addEventListener("OPEN_TICKET_SCANNER", handleOpenScanner);
    return () => {
      window.removeEventListener("pwa-update-available", handleSwUpdate);
      window.removeEventListener("OPEN_TICKET_SCANNER", handleOpenScanner);
    };
  }, []);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener("scroll", handleScroll);

    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowPalette((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const navItems = [
    { id: "home", icon: Home, label: "Station" },
    ...(isAdmin ? [{ id: "admin", icon: Settings, label: "Admin" }] : []),
  ];

  return (
    <div
      className={`min-h-screen text-slate-200 selection:bg-indigo-500/30 transition-colors duration-500 font-sans flex flex-col relative overflow-x-hidden w-full ${isFocusMode ? "bg-black" : ""}`}
    >
      {/* Sleek Floating Sidebar for Desktop (STATION, ADMIN, WALLET) */}
      <div
        className={`fixed left-4 top-4 bottom-4 w-16 bg-nexus-950/60 backdrop-blur-2xl border border-white/10 rounded-3xl py-6 hidden md:flex flex-col justify-between items-center z-[100] transition-all duration-700 shadow-2xl ${
          isFocusMode ? "-translate-x-full opacity-0 pointer-events-none" : "translate-x-0 opacity-100"
        }`}
      >
        {/* Top brand icon */}
        <div 
          onClick={onReset}
          className="cursor-pointer hover:scale-105 transition-transform"
        >
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-indigo-600 to-indigo-400 flex items-center justify-center border border-indigo-400/20 shadow-md">
            <span className="text-white text-xs font-black font-mono tracking-tighter">LP</span>
          </div>
        </div>

        {/* Navigation Section */}
        <div className="flex flex-col gap-4">
          {/* Station Button */}
          <button
            onClick={() => {
              setViewMode("home");
              audioEngine.play("click");
            }}
            className={`relative w-12 h-12 rounded-2xl flex items-center justify-center transition-all duration-300 group ${
              viewMode === "home" ? "text-white" : "text-slate-400 hover:text-slate-200 hover:bg-white/5"
            }`}
          >
            {viewMode === "home" && (
              <motion.div
                layoutId="sidebar-active-pill"
                className="absolute inset-0 bg-indigo-600 rounded-2xl shadow-lg shadow-indigo-600/30 border border-indigo-500/30 -z-10"
                transition={{ type: "spring", stiffness: 380, damping: 30 }}
              />
            )}
            <Home size={20} className={viewMode === "home" ? "scale-110" : "group-hover:scale-105 transition-transform"} />
            <span className="absolute left-16 bg-slate-950 border border-white/10 text-white text-[10px] uppercase font-black tracking-widest px-2.5 py-1.5 rounded-xl opacity-0 pointer-events-none group-hover:opacity-100 transition-all duration-300 translate-x-2 group-hover:translate-x-0 shadow-2xl whitespace-nowrap z-50">
              Station
            </span>
          </button>

          {/* Ticket OCR Scanner Button */}
          <button
            type="button"
            aria-label="Scanner un ticket OCR"
            onClick={() => {
              setShowTicketScanner(true);
              audioEngine.play("click");
            }}
            className="relative w-12 h-12 rounded-2xl flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5 transition-all duration-300 group"
          >
            <ScanLine size={20} className="group-hover:scale-105 transition-transform" />
            <span className="absolute left-16 bg-slate-950 border border-white/10 text-white text-[10px] uppercase font-black tracking-widest px-2.5 py-1.5 rounded-xl opacity-0 pointer-events-none group-hover:opacity-100 transition-all duration-300 translate-x-2 group-hover:translate-x-0 shadow-2xl whitespace-nowrap z-50">
              Scan Ticket
            </span>
          </button>

          {/* Admin Button */}
          {isAdmin && (
            <button
              onClick={() => {
                setViewMode("admin");
                audioEngine.play("click");
              }}
              className={`relative w-12 h-12 rounded-2xl flex items-center justify-center transition-all duration-300 group ${
                viewMode === "admin" ? "text-white" : "text-slate-400 hover:text-slate-200 hover:bg-white/5"
              }`}
            >
              {viewMode === "admin" && (
                <motion.div
                  layoutId="sidebar-active-pill"
                  className="absolute inset-0 bg-indigo-600 rounded-2xl shadow-lg shadow-indigo-600/30 border border-indigo-500/30 -z-10"
                  transition={{ type: "spring", stiffness: 380, damping: 30 }}
                />
              )}
              <Settings size={20} className={viewMode === "admin" ? "scale-110" : "group-hover:scale-105 transition-transform"} />
              <span className="absolute left-16 bg-slate-950 border border-white/10 text-white text-[10px] uppercase font-black tracking-widest px-2.5 py-1.5 rounded-xl opacity-0 pointer-events-none group-hover:opacity-100 transition-all duration-300 translate-x-2 group-hover:translate-x-0 shadow-2xl whitespace-nowrap z-50">
                Admin
              </span>
            </button>
          )}
        </div>

        {/* Bottom Actions Section */}
        <div className="flex flex-col gap-3">
          {/* Theme Toggle */}
          <button
            onClick={() => {
              audioEngine.play("click");
              setTheme(theme === "dark" ? "light" : "dark");
            }}
            className="relative w-12 h-12 rounded-2xl flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5 transition-all duration-300 group"
          >
            {theme === "dark" ? "☀️" : "🌙"}
            <span className="absolute left-16 bg-slate-950 border border-white/10 text-white text-[10px] uppercase font-black tracking-widest px-2.5 py-1.5 rounded-xl opacity-0 pointer-events-none group-hover:opacity-100 transition-all duration-300 translate-x-2 group-hover:translate-x-0 shadow-2xl whitespace-nowrap z-50">
              Thème {theme === "dark" ? "Clair" : "Sombre"}
            </span>
          </button>

          {/* Focus Mode Button */}
          <button
            onClick={() => {
              audioEngine.play("click");
              setFocusMode(true);
            }}
            className="relative w-12 h-12 rounded-2xl flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5 transition-all duration-300 group"
          >
            <Maximize size={18} />
            <span className="absolute left-16 bg-slate-950 border border-white/10 text-white text-[10px] uppercase font-black tracking-widest px-2.5 py-1.5 rounded-xl opacity-0 pointer-events-none group-hover:opacity-100 transition-all duration-300 translate-x-2 group-hover:translate-x-0 shadow-2xl whitespace-nowrap z-50">
              Mode Focus
            </span>
          </button>

          {/* Reset Infra Button */}
          <button
            onClick={() => {
              audioEngine.play("click");
              setConfirmDialog("reset_infra");
            }}
            className="relative w-12 h-12 rounded-2xl flex items-center justify-center text-amber-400 bg-amber-500/5 border border-amber-500/20 hover:bg-amber-500/10 transition-all duration-300 group"
          >
            <Activity size={16} />
            <span className="absolute left-16 bg-slate-950 border border-white/10 text-white text-[10px] uppercase font-black tracking-widest px-2.5 py-1.5 rounded-xl opacity-0 pointer-events-none group-hover:opacity-100 transition-all duration-300 translate-x-2 group-hover:translate-x-0 shadow-2xl whitespace-nowrap z-50">
              Reset Infra
            </span>
          </button>

          {/* Logout Button */}
          <button
            onClick={() => {
              audioEngine.play("click");
              onLogout();
            }}
            className="relative w-12 h-12 rounded-2xl flex items-center justify-center text-rose-400 bg-rose-500/5 border border-rose-500/20 hover:bg-rose-500/10 transition-all duration-300 group"
          >
            <LogOut size={16} />
            <span className="absolute left-16 bg-slate-950 border border-white/10 text-white text-[10px] uppercase font-black tracking-widest px-2.5 py-1.5 rounded-xl opacity-0 pointer-events-none group-hover:opacity-100 transition-all duration-300 translate-x-2 group-hover:translate-x-0 shadow-2xl whitespace-nowrap z-50">
              Déconnexion
            </span>
          </button>
        </div>
      </div>

      <header
        className={`fixed top-0 left-0 right-0 z-50 w-full overflow-hidden transition-all duration-700 md:pl-24 ${isFocusMode ? "-translate-y-full opacity-0" : "translate-y-0 opacity-100"}`}
      >
        <MarqueeTicker />
        <div
          className={`mx-2 md:mx-4 mt-2 transition-all duration-500 ${scrolled ? "scale-[0.98]" : "scale-100"}`}
        >
          <div
            className={`container mx-auto px-4 md:px-6 min-h-[4rem] md:min-h-[5rem] py-2 md:py-0 rounded-3xl md:rounded-2xl border shadow-2xl transition-all duration-500 flex justify-between items-center safe-top
                ${scrolled ? "bg-nexus-950/90 backdrop-blur-2xl border-white/10" : "bg-nexus-900/40 backdrop-blur-xl border-white/5"}
            `}
          >
            <div
              onClick={onReset}
              className="flex items-center gap-1.5 md:gap-4 cursor-pointer group select-none shrink-0"
            >
              <img
                src="/logo-full.svg"
                alt="LotoPro Platinum Elite"
                className="h-6 xs:h-8 md:h-11 w-auto drop-shadow-xl group-hover:drop-shadow-2xl transition-all"
              />
              {isOffline && (
                <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 bg-rose-500/10 border border-rose-500/30 rounded-full text-rose-400 ml-2 animate-pulse">
                  <WifiOff size={12} />
                  <span className="text-[10px] font-black tracking-widest">
                    HORS LIGNE
                  </span>
                </div>
              )}
              {!isOffline && (
                <div className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full ml-2 border transition-colors ${
                  dbConnection === 'connected' 
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400" 
                    : dbConnection === 'checking' || isSyncing
                      ? "bg-amber-500/10 border-amber-500/30 text-amber-400"
                      : "bg-rose-500/10 border-rose-500/30 text-rose-400"
                }`}>
                  <Activity size={12} className={dbConnection === 'checking' || isSyncing ? "animate-pulse" : ""} />
                  <span className="text-[10px] font-black tracking-widest uppercase">
                    {dbConnection === 'connected' 
                      ? (isSyncing ? "SYNC..." : "DB LINKED") 
                      : dbConnection === 'checking' 
                        ? "CHECK..." 
                        : "DB UNLINKED"}
                  </span>
                </div>
              )}

              {/* HPC Engine Indicator */}
              <button
                type="button"
                onClick={() => {
                  audioEngine.play("click");
                  showToast(
                    hpcStatus.isReady
                      ? "Noyau Rust WebAssembly v1.0.0 actif : Recuit Simulé, Lyapunov topologique, Hawkes multi-lags & Tenseurs en mémoire partagée (0 GC)."
                      : "Moteur HPC vectoriel SIMD actif : Fallback déterministe haute performance.",
                    hpcStatus.isReady ? "success" : "info"
                  );
                }}
                title={hpcStatus.isReady ? "Noyau de calcul Rust WebAssembly actif (Cliquer pour diagnostic)" : "Moteur HPC vectoriel SIMD déterministe actif"}
                className={`flex items-center gap-1.5 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full ml-1 sm:ml-2 border transition-all duration-300 cursor-pointer active:scale-95 ${
                  hpcStatus.isReady
                    ? "bg-cyan-500/15 border-cyan-500/40 text-cyan-300 shadow-[0_0_12px_rgba(6,182,212,0.25)] hover:bg-cyan-500/25"
                    : "bg-amber-500/10 border-amber-500/30 text-amber-400 hover:bg-amber-500/20"
                }`}
              >
                <Cpu size={12} className={hpcStatus.isReady ? "text-cyan-400 animate-pulse" : "text-amber-400"} />
                <span className="text-[9px] sm:text-[10px] font-black tracking-widest uppercase font-mono">
                  <span className="inline sm:hidden">{hpcStatus.isReady ? "WASM" : "SIMD"}</span>
                  <span className="hidden sm:inline">{hpcStatus.isReady ? "HPC RUST WASM" : "HPC SIMD"}</span>
                </span>
              </button>

              {/* Shared State WASM Synchronization Badge */}
              <SharedStateBadge />
            </div>

            {/* Desktop and Mobile aligned right panel elements */}
            <div className="flex items-center gap-2">
              <InstallButton />
              
              {/* Mobile-only menu items */}
              <div className="flex items-center gap-1.5 md:hidden">
                <button
                  onClick={() => {
                    audioEngine.play("click");
                    setTheme(theme === "dark" ? "light" : "dark");
                  }}
                  className="p-2 bg-white/5 border border-white/10 text-slate-400 rounded-xl flex items-center justify-center h-10 w-10"
                >
                  {theme === "dark" ? "☀️" : "🌙"}
                </button>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Focus Mode Exit Button */}
      <AnimatePresence>
        {isFocusMode && (
          <motion.button
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            onClick={() => {
              audioEngine.play("click");
              setFocusMode(false);
            }}
            className="fixed top-4 right-4 z-[100] p-3 md:p-4 bg-slate-900/80 backdrop-blur-md rounded-full border border-white/20 text-white shadow-2xl hover:bg-white/10 transition-all"
            title="Quitter le Mode Focus"
          >
            <Minimize size={20} />
          </motion.button>
        )}
      </AnimatePresence>

      {/* Main Content Area - Padding left on desktop to prevent overlap with floating sidebar */}
      {/* Main Content Area - Padding left on desktop to prevent overlap with floating sidebar */}
      <main
        className={`container mx-auto px-2.5 sm:px-4 md:pl-28 max-w-7xl flex-1 relative z-0 w-full overflow-x-hidden transition-all duration-700 ${
          isFocusMode ? "pt-6 pb-8" : "pt-24 sm:pt-32 md:pt-44 pb-28 sm:pb-36 md:pb-40"
        }`}
      >
        {children}
      </main>

      {/* Mobile Bottom Navigation - Tactile & Android Safe-Area Inset Optimized */}
      <MobileBottomNav
        viewMode={viewMode}
        setViewMode={setViewMode}
        isDrawSelected={isDrawSelected}
        isAdmin={isAdmin}
        onReset={onReset}
        onOpenPalette={() => setShowPalette(true)}
      />

      <Suspense fallback={null}>
        <QuantumInspector />
        <TicketScannerModal
          isOpen={showTicketScanner}
          onClose={() => setShowTicketScanner(false)}
        />
        <CommandPalette
          isOpen={showPalette}
          onClose={() => setShowPalette(false)}
          onNavigate={(v) => {
            if (v === "home" || v === "admin") {
              setViewMode(v as ViewMode);
            } else {
              window.dispatchEvent(
                new CustomEvent("CROSS_MODULE_NAVIGATE", {
                  detail: { view: "home", mainTab: v },
                }),
              );
            }
          }}
          onAction={(action) => {
            if (action === "scan_ticket") {
              setShowTicketScanner(true);
            } else if (action === "settings") {
              if (isAdmin) {
                setViewMode("admin");
              } else {
                window.dispatchEvent(
                  new CustomEvent("CROSS_MODULE_NAVIGATE", {
                    detail: { view: "home", mainTab: "intelligence" },
                  }),
                );
              }
            }
          }}
        />
      </Suspense>

      <ConfirmModal
        isOpen={confirmDialog !== null}
        variant={confirmDialog === "sw_update" ? "info" : "warning"}
        title={
          confirmDialog === "sw_update"
            ? "Mise à jour disponible"
            : "Réinitialiser l'Infrastructure"
        }
        message={
          confirmDialog === "sw_update"
            ? "Une nouvelle version de l'application est prête. Recharger maintenant pour l'appliquer ?"
            : "Réinitialiser l'Infrastructure ? Cela videra le cache local et rechargera Nexus."
        }
        confirmLabel={confirmDialog === "sw_update" ? "Recharger" : "Réinitialiser"}
        onConfirm={() => {
          const action = confirmDialog;
          setConfirmDialog(null);
          if (action === "sw_update") {
            window.__applySwUpdate?.();
          } else if (action === "reset_infra") {
            useNexusStore.getState().resetInfrastructure();
          }
        }}
        onCancel={() => setConfirmDialog(null)}
      />
    </div>
  );
};
