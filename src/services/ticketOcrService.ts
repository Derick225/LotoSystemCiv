import { apiClient } from '../core/api/apiClient';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import type { DrawResult } from '../types';

export interface ScannedTicketData {
  date: string;
  gagnants: number[];
  machine: number[];
}

export interface TicketMatchComparison {
  exactHits: number[];
  machineHits: number[];
  nearMisses: number[];
}

export const ALLOWED_OCR_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export const MAX_OCR_RAW_BYTES = 10 * 1024 * 1024;
const MAX_OCR_DIMENSION = 1600;

export function normalizeLotoNumbers(values: unknown, maxCount = 5): number[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of values) {
    const n = typeof item === 'number' ? item : Number(item);
    if (Number.isInteger(n) && n >= 1 && n <= 90 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
      if (out.length >= maxCount) break;
    }
  }
  return out;
}

export function validateOcrImageFile(file: Pick<File, 'type' | 'size'>): { valid: boolean; error?: string } {
  const normalizedType = (file.type || '').toLowerCase();
  if (!ALLOWED_OCR_MIME_TYPES.has(normalizedType)) {
    return {
      valid: false,
      error: 'Format non supporté. Utilisez une image JPEG, PNG ou WebP.',
    };
  }
  if (file.size <= 0) {
    return {
      valid: false,
      error: 'Le fichier image sélectionné est vide.',
    };
  }
  if (file.size > MAX_OCR_RAW_BYTES) {
    return {
      valid: false,
      error: 'Image trop volumineuse (maximum 10 Mo).',
    };
  }
  return { valid: true };
}

export async function encodeImageFileForOcr(file: File): Promise<string> {
  const validation = validateOcrImageFile(file);
  if (!validation.valid) {
    throw new Error(validation.error || 'Fichier image invalide.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error("Impossible de lire le fichier image."));
    };
    reader.onerror = () => reject(new Error("Erreur de lecture du fichier image."));
    reader.readAsDataURL(file);
  });

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return rawDataUrl;
  }

  return await new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, MAX_OCR_DIMENSION / Math.max(img.width || 1, img.height || 1));
      const targetWidth = Math.max(1, Math.round(img.width * scale));
      const targetHeight = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(rawDataUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
      const compressed = canvas.toDataURL('image/jpeg', 0.86);
      resolve(compressed.length < rawDataUrl.length ? compressed : rawDataUrl);
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

export async function scanTicketViaEdge(imageBase64: string): Promise<ScannedTicketData> {
  if (!isSupabaseConfigured()) {
    throw new Error("OCR Cloud indisponible en mode hors-ligne ou sans backend Supabase configuré.");
  }

  const sessionRes = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  const session = sessionRes?.data?.session;
  if (!session || session.user?.is_anonymous) {
    throw new Error("Connexion requise : l'analyse OCR du ticket nécessite un compte authentifié.");
  }

  if (typeof imageBase64 !== 'string' || imageBase64.trim().length < 16) {
    throw new Error('Image encodée invalide.');
  }

  const response = await apiClient.post<{
    success?: boolean;
    error?: string;
    result?: {
      date?: unknown;
      gagnants?: unknown;
      machine?: unknown;
    };
  }>('ask-oracle', {
    task: 'scanTicket',
    payload: { imageBase64 },
  });

  if (response?.success === false) {
    throw new Error(response.error || "Échec de l'analyse OCR côté serveur.");
  }

  const rawResult = response?.result;
  if (!rawResult || typeof rawResult !== 'object') {
    throw new Error('Réponse OCR invalide reçue du serveur.');
  }

  const rawDate = typeof rawResult.date === 'string' ? rawResult.date.trim() : '';
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : '';

  return {
    date: safeDate,
    gagnants: normalizeLotoNumbers(rawResult.gagnants, 5),
    machine: normalizeLotoNumbers(rawResult.machine, 5),
  };
}

export function compareScannedTicketWithDraw(
  scannedGagnants: number[],
  officialDraw: Pick<DrawResult, 'gagnants' | 'machine'>
): TicketMatchComparison {
  const winSet = new Set(officialDraw.gagnants || []);
  const machineSet = new Set(officialDraw.machine || []);
  const exactHits: number[] = [];
  const machineHits: number[] = [];
  const nearMisses: number[] = [];

  for (const num of scannedGagnants) {
    if (winSet.has(num)) {
      exactHits.push(num);
      continue;
    }
    if (machineSet.has(num)) {
      machineHits.push(num);
    }
    const prev = num === 1 ? 90 : num - 1;
    const next = num === 90 ? 1 : num + 1;
    if (winSet.has(prev) || winSet.has(next)) {
      nearMisses.push(num);
    }
  }

  return { exactHits, machineHits, nearMisses };
}
