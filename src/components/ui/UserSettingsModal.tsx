import React, { useEffect, useState } from "react";
import { X, Volume2, Vibrate, Cpu, Moon, Sun, Shield } from "lucide-react";
import { getSettings, saveSettings, type UserSettings } from "../../services/userPreferencesService";
import { useToast } from "./Toast";
import { audioEngine } from "../../utils/audioEngine";

interface UserSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  theme: string;
  setTheme: (theme: "light" | "dark") => void;
  isAdmin: boolean;
  onOpenAdmin: () => void;
}

export const UserSettingsModal: React.FC<UserSettingsModalProps> = ({
  isOpen,
  onClose,
  theme,
  setTheme,
  isAdmin,
  onOpenAdmin,
}) => {
  const { showToast } = useToast();
  const [settings, setSettings] = useState<UserSettings>(() => getSettings());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      const current = getSettings();
      setSettings({
        ...current,
        theme: theme === "light" ? "light" : "dark",
      });
    }
  }, [isOpen, theme]);

  if (!isOpen) return null;

  const updateField = async <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => {
    const next: UserSettings = { ...settings, [key]: value };
    setSettings(next);
    if (key === "theme") {
      setTheme(value === "light" ? "light" : "dark");
    }
    setSaving(true);
    try {
      await saveSettings(next);
      audioEngine.play("click");
    } catch {
      showToast("Impossible de sauvegarder les préférences.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[150] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-settings-title"
    >
      <div className="bg-slate-900 border border-slate-700/70 rounded-3xl p-6 md:p-7 max-w-md w-full shadow-2xl relative space-y-5">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-5 top-5 p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          aria-label="Fermer les paramètres"
        >
          <X size={18} />
        </button>

        <div>
          <h3 id="user-settings-title" className="text-lg font-black text-white uppercase tracking-tight">
            Paramètres Station
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Préférences locales et synchronisation profil
          </p>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-center gap-3">
              {settings.theme === "dark" ? (
                <Moon size={18} className="text-indigo-400" />
              ) : (
                <Sun size={18} className="text-amber-400" />
              )}
              <div>
                <div className="text-xs font-bold text-white">Apparence</div>
                <div className="text-[11px] text-slate-400">
                  Mode {settings.theme === "dark" ? "Sombre" : "Clair"}
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => updateField("theme", settings.theme === "dark" ? "light" : "dark")}
              className="px-3 py-1.5 rounded-xl text-xs font-black uppercase bg-indigo-600/20 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-600/30 transition-colors"
            >
              {settings.theme === "dark" ? "Passer Clair" : "Passer Sombre"}
            </button>
          </div>

          <label className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800 cursor-pointer">
            <div className="flex items-center gap-3">
              <Volume2 size={18} className="text-emerald-400" />
              <div>
                <div className="text-xs font-bold text-white">Effets Sonores</div>
                <div className="text-[11px] text-slate-400">Retours acoustiques d'interface</div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.sound}
              disabled={saving}
              onChange={(e) => updateField("sound", e.target.checked)}
              className="w-4 h-4 accent-indigo-500"
            />
          </label>

          <label className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800 cursor-pointer">
            <div className="flex items-center gap-3">
              <Vibrate size={18} className="text-cyan-400" />
              <div>
                <div className="text-xs font-bold text-white">Retours Haptiques</div>
                <div className="text-[11px] text-slate-400">Vibrations tactiles sur mobile</div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.haptics}
              disabled={saving}
              onChange={(e) => updateField("haptics", e.target.checked)}
              className="w-4 h-4 accent-indigo-500"
            />
          </label>

          <label className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800 cursor-pointer">
            <div className="flex items-center gap-3">
              <Cpu size={18} className="text-amber-400" />
              <div>
                <div className="text-xs font-bold text-white">Mode Haute Performance</div>
                <div className="text-[11px] text-slate-400">Accélération Web Worker &amp; WASM</div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.highPerf}
              disabled={saving}
              onChange={(e) => updateField("highPerf", e.target.checked)}
              className="w-4 h-4 accent-indigo-500"
            />
          </label>
        </div>

        <div className="flex gap-3 pt-2">
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenAdmin();
              }}
              className="flex-1 py-2.5 px-4 rounded-xl bg-amber-500/15 text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-colors"
            >
              <Shield size={14} /> Console Admin
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              showToast("Préférences enregistrées.", "success");
              onClose();
            }}
            className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black uppercase tracking-wider transition-colors"
          >
            Fermer
          </button>
        </div>
      </div>
    </div>
  );
};
