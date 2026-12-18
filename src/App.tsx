
import React, { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { NexusProvider } from './components/NexusProvider';
import { useNexusStore } from './store/useNexusStore';
import { useAuth } from './hooks/useAuth';
import { useRealtimeSync } from './hooks/useRealtimeSync';
import { useNeuralWarmup } from './hooks/useNeuralWarmup';
import { AppShell, ViewMode } from './components/layout/AppShell';
import { GlobalErrorBoundary } from './components/ui/GlobalErrorBoundary';
import { LocalErrorBoundary } from './components/ui/LocalErrorBoundary';
import { GlobalErrorListener } from './components/GlobalErrorListener';
import { ToastProvider, useToast } from './components/ui/Toast';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { queryClient, idbPersister } from './services/queryClient';
import { audioEngine } from './utils/audioEngine';
import { authService } from './services/authService';
import { verifyTransaction } from './services/paymentService';
import { clearPendingTransactionId, getPendingTransactionId } from './services/subscriptionService';
import { getSettings, saveSettings } from './services/userPreferencesService';
import { ShieldAlert, Lock, ArrowLeft, Loader2 } from 'lucide-react';
import type { Draw } from './types';
import { ALL_DRAWS } from './constants';
import { motion, AnimatePresence } from 'framer-motion';
import { lazyWithRetry } from './utils/lazyWithRetry';

const BootSequence = lazyWithRetry(() => import('./components/intro/BootSequence'), 'BootSequence');
const TutorialOverlay = lazyWithRetry(() => import('./components/ui/TutorialOverlay'), 'TutorialOverlay');
const InstallPrompt = lazyWithRetry(() => import('./components/InstallPrompt'), 'InstallPrompt');
const AuthScreen = lazyWithRetry(() => import('./components/auth/AuthScreen'), 'AuthScreen');
const ResetPasswordScreen = lazyWithRetry(() => import('./components/auth/ResetPasswordScreen'), 'ResetPasswordScreen');
const SubscriptionWall = lazyWithRetry(() => import('./components/auth/SubscriptionWall'), 'SubscriptionWall');
const GlobalNumberHUD = lazyWithRetry(() => import('./components/ui/GlobalNumberHUD'), 'GlobalNumberHUD');
const CriticalDnaDriftNotification = lazyWithRetry(() => import('./components/ui/CriticalDnaDriftNotification').then(m => ({ default: m.CriticalDnaDriftNotification })), 'CriticalDnaDriftNotification');

const GlobalDashboard = lazyWithRetry(() => import('./components/GlobalDashboard'), 'GlobalDashboard');
const DrawDetails = lazyWithRetry(() => import('./components/DrawDetails'), 'DrawDetails');
const AdminPanel = lazyWithRetry(() => import('./components/admin/AdminPanel'), 'AdminPanel');

// Composant de sécurité pour les accès non autorisés
const AccessDenied: React.FC<{ onBack: () => void }> = ({ onBack }) => (
  <div className="flex flex-col items-center justify-center min-h-[60vh] p-8 text-center animate-scale-in">
    <div className="w-24 h-24 bg-rose-500/10 rounded-full flex items-center justify-center mb-6 border border-rose-500/20 shadow-[0_0_30px_rgba(244,63,94,0.2)]">
      <ShieldAlert size={48} className="text-rose-500 animate-pulse" />
    </div>
    <h2 className="text-3xl font-black text-white uppercase tracking-tighter mb-2">Accès Restreint</h2>
    <p className="text-slate-400 max-w-md mb-8 font-medium">
      Votre signature neurale ne dispose pas des privilèges d'administration requis (Niveau 5). 
      Cette tentative a été journalisée.
    </p>
    
    <div className="flex flex-col gap-4 w-full max-w-xs">
      <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800 flex items-center gap-4 opacity-70">
        <Lock size={20} className="text-slate-500" />
        <div className="text-left">
          <div className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Protocole Sécurité</div>
          <div className="text-xs text-slate-300 font-mono">LOCKDOWN_MODE_ACTIVE</div>
        </div>
      </div>
      
      <button 
        onClick={() => { audioEngine.play('click'); onBack(); }}
        className="w-full py-4 bg-white text-slate-900 hover:bg-indigo-50 rounded-2xl font-black text-xs uppercase tracking-widest flex items-center justify-center gap-2 transition-all active:scale-95 shadow-lg hover:animate-pulse"
      >
        <ArrowLeft size={16} /> Retour Station
      </button>
    </div>
  </div>
);

// Composant Interne qui a accès au contexte Nexus et Auth
const AppContent: React.FC = () => {
  const setDrawName = useNexusStore(state => state.setDrawName);
  const refreshData = useNexusStore(state => state.refreshData);
  const initializeStore = useNexusStore(state => state.initialize);
  const { showToast } = useToast();
  
  const { session, isAdmin, loading: authLoading, subscription, refreshSubscription } = useAuth();
  
  const [isBooted, setIsBooted] = useState(() => {
    return sessionStorage.getItem('nexus_booted') === 'true';
  });
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [pendingPaymentCheck, setPendingPaymentCheck] = useState(false);
  const paymentReturnHandledRef = useRef(false);

  // Initialisation et pré-chauffage automatique du Neural Engine dès la fin de la BootSequence
  useNeuralWarmup(isBooted);

  useEffect(() => {
    initializeStore();
    let cancelled = false;
    Promise.all([
      import('./services/lotteryService'),
      import('./services/prediction/backgroundCalibrationService'),
    ])
      .then(([{ registerBackgroundAutoCalibrationHandler }, { scheduleBackgroundAutoCalibration }]) => {
        if (!cancelled) {
          registerBackgroundAutoCalibrationHandler(scheduleBackgroundAutoCalibration);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initializeStore]);

  const [viewMode, setViewMode] = useState<ViewMode>('home');
  const [selectedDraw, setSelectedDraw] = useState<Draw | null>(null);

  // Global Cross-Navigation Hub
  useEffect(() => {
    const handleGlobalNavigation = (e: Event) => {
      const customEvent = e as CustomEvent;
      const { view, mainTab, subTab, drawName } = customEvent.detail || {};
      
      if (view === 'admin') {
        setViewMode('admin');
        setSelectedDraw(null);
      } else if (view === 'home') {
        if (drawName) {
          const foundDraw = ALL_DRAWS.find(d => d.name.toLowerCase() === drawName.toLowerCase());
          if (foundDraw) {
            setSelectedDraw(foundDraw);
            setDrawName(foundDraw.name);
            refreshData(foundDraw.name, false);
          }
        } else {
          setSelectedDraw(null);
        }
        setViewMode('home');
      }

      if (mainTab) {
        // Enregistrer la navigation de sous-module dans le store
        useNexusStore.getState().navigateToModule(mainTab, subTab);
      }
    };

    window.addEventListener("CROSS_MODULE_NAVIGATE", handleGlobalNavigation);
    return () => window.removeEventListener("CROSS_MODULE_NAVIGATE", handleGlobalNavigation);
  }, [setDrawName, refreshData]);
  
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
      const s = getSettings();
      return s.theme !== 'system' ? s.theme : 'dark';
  });

  useEffect(() => {
    const savedSettings = getSettings();
    audioEngine.setEnabled(savedSettings.sound);
    if (savedSettings.theme !== 'system') setTheme(savedSettings.theme);

    const params = new URLSearchParams(window.location.search);
    const paymentParam = params.get('payment');
    if (paymentParam === 'success') {
        setPendingPaymentCheck(true);
        window.history.replaceState({}, document.title, window.location.pathname);
    } else if (paymentParam === 'cancel') {
        clearPendingTransactionId();
        showToast("Paiement annulé.", "info");
        window.history.replaceState({}, document.title, window.location.pathname);
    }

    // Check for password reset or email invite onboarding hash
    const hashParams = new URLSearchParams(window.location.hash.substring(1));
    const hashType = hashParams.get('type');
    if (hashType === 'recovery' || hashType === 'invite' || params.get('reset') === 'true') {
        setIsResettingPassword(true);
        window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, [showToast]);

  useEffect(() => {
    if (!pendingPaymentCheck || !session?.user?.id || paymentReturnHandledRef.current) return;
    paymentReturnHandledRef.current = true;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const verifyReturnPayment = async () => {
      const pendingTxId = getPendingTransactionId();
      const [txVerified, refreshedSub] = await Promise.all([
        pendingTxId ? verifyTransaction(pendingTxId).catch(() => false) : Promise.resolve(false),
        refreshSubscription().catch(() => null),
      ]);
      if (cancelled) return;

      if (txVerified || refreshedSub?.status === 'active') {
        clearPendingTransactionId();
        showToast("Paiement confirmé ! Abonnement activé.", "success");
        audioEngine.play('success');
        return;
      }

      showToast("Retour de paiement détecté : confirmation serveur en cours...", "info");
      retryTimer = setTimeout(async () => {
        if (cancelled) return;
        const [recheckTx, recheckSub] = await Promise.all([
          pendingTxId ? verifyTransaction(pendingTxId).catch(() => false) : Promise.resolve(false),
          refreshSubscription().catch(() => null),
        ]);
        if (cancelled) return;
        if (recheckTx || recheckSub?.status === 'active') {
          clearPendingTransactionId();
          showToast("Paiement confirmé ! Abonnement activé.", "success");
          audioEngine.play('success');
        }
      }, 3000);
    };

    verifyReturnPayment();
    return () => {
      cancelled = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [pendingPaymentCheck, session?.user?.id, refreshSubscription, showToast]);

  useRealtimeSync();

  useEffect(() => {
    const root = window.document.documentElement;
    root.classList.remove('light', 'dark');
    root.classList.add(theme);
    const current = getSettings();
    if (current.theme !== theme) {
        saveSettings({ ...current, theme });
    }
  }, [theme]);

  const handleSelectDraw = useCallback((draw: Draw) => {
    audioEngine.play('click');
    setDrawName(draw.name);
    refreshData(draw.name, false);
    setSelectedDraw(draw);
    setViewMode('home');
    window.scrollTo({ top: 0, behavior: 'smooth' });

    try {
      const url = new URL(window.location.href);
      url.searchParams.set('draw', draw.name);
      window.history.pushState({ drawName: draw.name }, '', url.toString());
    } catch {
      // Ignoré en iframe restreint
    }
  }, [setDrawName, refreshData]);

  const handleReset = useCallback(() => {
    audioEngine.play('click');
    setSelectedDraw(null);
    setViewMode('home');
    window.scrollTo({ top: 0, behavior: 'smooth' });

    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('draw')) {
        url.searchParams.delete('draw');
        window.history.pushState({}, '', url.toString());
      }
    } catch {
      // Ignoré en iframe restreint
    }
  }, []);

  // Synchronisation avec l'historique du navigateur (support du bouton Retour physique / mobile)
  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      const drawParam = params.get('draw');
      if (drawParam) {
        const foundDraw = ALL_DRAWS.find(d => d.name.toLowerCase() === drawParam.toLowerCase());
        if (foundDraw) {
          setSelectedDraw(foundDraw);
          setDrawName(foundDraw.name);
          refreshData(foundDraw.name, false);
          setViewMode('home');
          return;
        }
      }
      setSelectedDraw(null);
      setViewMode('home');
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [setDrawName, refreshData]);

  const handleLogout = async () => {
    await authService.logout();
    showToast("Déconnexion réussie", "info");
  };

  const handlePaymentSuccess = async () => {
      const pendingTxId = getPendingTransactionId();
      const [txVerified, subState] = await Promise.all([
        pendingTxId ? verifyTransaction(pendingTxId).catch(() => false) : Promise.resolve(false),
        refreshSubscription(),
      ]);
      if (txVerified || subState?.status === 'active') {
        clearPendingTransactionId();
        showToast("Accès activé !", "success");
        audioEngine.play('success');
      } else {
        showToast("Aucun paiement validé détecté pour le moment.", "info");
      }
  };

  if (authLoading) return <div className="min-h-screen bg-nexus-950 flex items-center justify-center text-indigo-500 animate-pulse font-black tracking-widest">INITIALISATION SECURE...</div>;
  
  if (isResettingPassword) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-nexus-950 flex items-center justify-center"><Loader2 className="w-8 h-8 text-indigo-500 animate-spin" /></div>}>
        <ResetPasswordScreen onSuccess={() => setIsResettingPassword(false)} />
      </Suspense>
    );
  }

  if (!session) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-nexus-950 flex items-center justify-center"><Loader2 className="w-8 h-8 text-indigo-500 animate-spin" /></div>}>
        <AuthScreen onSuccess={() => {}} />
      </Suspense>
    );
  }

  if (!isAdmin && (subscription?.status === 'expired' || subscription?.status === 'suspended')) {
      return (
        <Suspense fallback={<div className="min-h-screen bg-nexus-950 flex items-center justify-center"><Loader2 className="w-8 h-8 text-indigo-500 animate-spin" /></div>}>
          <SubscriptionWall userId={session.user.id} status={subscription.status} onPaymentSuccess={handlePaymentSuccess} onLogout={handleLogout} />
        </Suspense>
      );
  }

  if (!isBooted) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-nexus-950 flex items-center justify-center"><Loader2 className="w-8 h-8 text-indigo-500 animate-spin" /></div>}>
        <BootSequence onComplete={() => setIsBooted(true)} />
      </Suspense>
    );
  }

    const renderContent = () => {
    let content;
    let key;
    if (selectedDraw) { content = <DrawDetails onBack={handleReset} />; key = 'draw'; }
    else {
        switch (viewMode) {
          case 'home': content = <GlobalDashboard onSelectDraw={handleSelectDraw} />; key = 'home'; break;
          case 'admin': content = isAdmin ? <AdminPanel /> : <AccessDenied onBack={() => setViewMode('home')} />; key = 'admin'; break;
          default: content = <GlobalDashboard onSelectDraw={handleSelectDraw} />; key = 'home'; break;
        }
    }
    
    return (
        <AnimatePresence mode="wait">
            <motion.div
                key={key}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.12, ease: 'easeOut' }}
            >
                <LocalErrorBoundary key={key}>
                    <Suspense fallback={<div className="flex items-center justify-center min-h-[50vh]"><Loader2 className="w-8 h-8 text-indigo-500 animate-spin" /></div>}>
                        {content}
                    </Suspense>
                </LocalErrorBoundary>
            </motion.div>
        </AnimatePresence>
    );
  };

  return (
    <>
      <GlobalErrorListener />
      <AppShell 
        viewMode={viewMode} 
        setViewMode={(mode) => { 
            audioEngine.play('click');
            if (mode === 'admin' && !isAdmin) {
                showToast("Accès refusé : Privilèges Admin requis.", "error");
                audioEngine.play('error');
                return;
            }
            setViewMode(mode); 
            setSelectedDraw(null); 
        }}
        theme={theme}
        setTheme={setTheme} 
        onReset={handleReset}
        isDrawSelected={!!selectedDraw}
        isAdmin={isAdmin}
        onLogout={handleLogout}
      >
        {renderContent()}
      </AppShell>
      <Suspense fallback={null}>
        <CriticalDnaDriftNotification />
        <GlobalNumberHUD />
        <TutorialOverlay />
        <InstallPrompt />
      </Suspense>
    </>
  );
};

export default function App() {
  return (
    <PersistQueryClientProvider 
      client={queryClient} 
      persistOptions={{ persister: idbPersister, maxAge: 1000 * 60 * 60 * 24 * 7 }}
    >
      <GlobalErrorBoundary>
        <ToastProvider>
          <NexusProvider>
            <AppContent />
          </NexusProvider>
        </ToastProvider>
      </GlobalErrorBoundary>
    </PersistQueryClientProvider>
  );
}
