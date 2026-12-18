import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  mockGetUser,
  mockCreateUser,
  mockInviteUserByEmail,
  mockUpdateUserById,
  mockFrom,
  mockInvoke,
  mockGetSession,
  mockIsSupabaseConfigured,
  mockGenerateContent,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockCreateUser: vi.fn(),
  mockInviteUserByEmail: vi.fn(),
  mockUpdateUserById: vi.fn(),
  mockFrom: vi.fn(),
  mockInvoke: vi.fn(),
  mockGetSession: vi.fn(),
  mockIsSupabaseConfigured: vi.fn(() => true),
  mockGenerateContent: vi.fn(),
}));

vi.mock('../src/services/supabaseClient', () => ({
  SUPABASE_URL: 'https://example.supabase.co',
  supabase: {
    auth: {
      getSession: mockGetSession,
    },
    functions: {
      invoke: mockInvoke,
    },
  },
  isSupabaseConfigured: mockIsSupabaseConfigured,
}));

vi.mock('supabase', () => ({
  createClient: vi.fn(() => ({
    auth: {
      getUser: mockGetUser,
      admin: {
        listUsers: vi.fn(async () => ({ data: { users: [], total: 0 }, error: null })),
        createUser: mockCreateUser,
        inviteUserByEmail: mockInviteUserByEmail,
        updateUserById: mockUpdateUserById,
        deleteUser: vi.fn(async () => ({ error: null })),
      },
    },
    from: mockFrom,
  })),
}));

vi.mock('genai', () => ({
  GoogleGenAI: vi.fn(function MockGenAI() {
    return {
      models: {
        generateContent: mockGenerateContent,
      },
    };
  }),
  Type: {
    OBJECT: 'OBJECT',
    ARRAY: 'ARRAY',
    STRING: 'STRING',
    NUMBER: 'NUMBER',
    INTEGER: 'INTEGER',
    BOOLEAN: 'BOOLEAN',
  },
}));

import {
  validateOcrImageFile,
  normalizeLotoNumbers,
  compareScannedTicketWithDraw,
  scanTicketViaEdge,
  MAX_OCR_RAW_BYTES,
} from '../src/services/ticketOcrService';

describe('Admin Email Invite Onboarding & Ticket OCR Scanner', () => {
  const origDeno = (globalThis as any).Deno;

  beforeEach(() => {
    vi.clearAllMocks();
    mockIsSupabaseConfigured.mockReturnValue(true);
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: 'valid-jwt', user: { id: 'u1', is_anonymous: false } } },
    });
    mockUpdateUserById.mockResolvedValue({ error: null });
    (globalThis as any).Deno = {
      env: {
        get: (key: string) => {
          const map: Record<string, string> = {
            SUPABASE_URL: 'https://example.supabase.co',
            SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret-key',
            GEMINI_API_KEY: 'gemini-secret-key',
          };
          return map[key];
        },
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (origDeno === undefined) {
      delete (globalThis as any).Deno;
    } else {
      (globalThis as any).Deno = origDeno;
    }
  });

  it('admin-users create avec sendInvite=true envoie une invitation e-mail et applique le rôle demandé', async () => {
    const { handleAdminUsers } = await import('../supabase/functions/nexus-api/handlers/admin-users.ts');
    const subUpsertMock = vi.fn(async () => ({ error: null }));

    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: 'admin-1', is_anonymous: false, app_metadata: { role: 'admin' } } },
      error: null,
    });
    mockInviteUserByEmail.mockResolvedValueOnce({
      data: {
        user: {
          id: '55555555-5555-4555-8555-555555555555',
          email: 'invitee@example.com',
          created_at: '2026-12-18T00:00:00.000Z',
          last_sign_in_at: null,
          app_metadata: { role: 'user' },
        },
      },
      error: null,
    });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'subscriptions') return { upsert: subUpsertMock };
      return {};
    });

    const req = new Request('https://example.supabase.co/functions/v1/nexus-api', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-jwt' },
    });

    const res = await handleAdminUsers(req, {
      action: 'admin-users',
      subAction: 'create',
      email: 'Invitee@example.com',
      role: 'admin',
      sendInvite: true,
      redirectTo: 'https://lotopro.example.com/?reset=true',
      subscription: {
        status: 'active',
        plan: 'premium',
        expires_at: '2027-01-18T00:00:00.000Z',
      },
    });

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.inviteSent).toBe(true);
    expect(json.user.email).toBe('invitee@example.com');
    expect(mockInviteUserByEmail).toHaveBeenCalledWith('invitee@example.com', {
      redirectTo: 'https://lotopro.example.com/?reset=true',
      data: { invited_role: 'admin' },
    });
    expect(mockUpdateUserById).toHaveBeenCalledWith('55555555-5555-4555-8555-555555555555', {
      app_metadata: { role: 'admin' },
    });
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(subUpsertMock).toHaveBeenCalledTimes(1);
  });

  it('admin-users create bascule proprement sur createUser si le mailer SMTP échoue hors conflit', async () => {
    const { handleAdminUsers } = await import('../supabase/functions/nexus-api/handlers/admin-users.ts');
    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: 'admin-1', is_anonymous: false, app_metadata: { role: 'admin' } } },
      error: null,
    });
    mockInviteUserByEmail.mockResolvedValueOnce({
      data: { user: null },
      error: { message: 'SMTP relay disabled' },
    });
    mockCreateUser.mockResolvedValueOnce({
      data: {
        user: {
          id: '66666666-6666-4666-8666-666666666666',
          email: 'fallback@example.com',
          created_at: '2026-12-18T00:00:00.000Z',
          last_sign_in_at: null,
          app_metadata: { role: 'user' },
        },
      },
      error: null,
    });

    const req = new Request('https://example.supabase.co/functions/v1/nexus-api', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-jwt' },
    });

    const res = await handleAdminUsers(req, {
      action: 'admin-users',
      subAction: 'create',
      email: 'fallback@example.com',
      role: 'user',
      sendInvite: true,
      redirectTo: 'http://evil-external.example.com/phish',
    });

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.inviteSent).toBe(false);
    expect(json.inviteError).toBe('SMTP relay disabled');
    expect(mockInviteUserByEmail).toHaveBeenCalledWith('fallback@example.com', {
      data: { invited_role: 'user' },
    });
    expect(mockCreateUser).toHaveBeenCalledTimes(1);
  });

  it('ask-oracle scanTicket valide imageBase64 et normalise les numéros 1..90 sans doublons', async () => {
    const { handleAskOracle } = await import('../supabase/functions/nexus-api/handlers/ask-oracle.ts');
    mockGetUser.mockResolvedValue({
      data: { user: { id: 'user-1', is_anonymous: false } },
      error: null,
    });

    const invalidReq = new Request('https://example.supabase.co/functions/v1/nexus-api', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-jwt' },
    });
    const invalidRes = await handleAskOracle(invalidReq, {
      task: 'scanTicket',
      payload: { imageBase64: 'bad' },
    });
    expect(invalidRes.status).toBe(400);

    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        date: '2026-12-18',
        gagnants: [7, 7, 14, 95, 23, 45, 89, 12],
        machine: ['3', 18, 0, 55],
      }),
    });

    const validReq = new Request('https://example.supabase.co/functions/v1/nexus-api', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-jwt' },
    });
    const validRes = await handleAskOracle(validReq, {
      task: 'scanTicket',
      payload: { imageBase64: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ' },
    });

    expect(validRes.status).toBe(200);
    const json = await validRes.json();
    expect(json.success).toBe(true);
    expect(json.result).toEqual({
      date: '2026-12-18',
      gagnants: [7, 14, 23, 45, 89],
      machine: [3, 18, 55],
    });
  });

  it('ticketOcrService valide les fichiers, compare les tirages et exige une session en ligne', async () => {
    expect(validateOcrImageFile({ type: 'application/pdf', size: 1024 }).valid).toBe(false);
    expect(validateOcrImageFile({ type: 'image/jpeg', size: 0 }).valid).toBe(false);
    expect(validateOcrImageFile({ type: 'image/webp', size: MAX_OCR_RAW_BYTES + 1 }).valid).toBe(false);
    expect(validateOcrImageFile({ type: 'image/png', size: 4096 }).valid).toBe(true);

    expect(normalizeLotoNumbers([1, 1, 90, 91, 0, 15, 22, 33, 44])).toEqual([1, 90, 15, 22, 33]);

    const cmp = compareScannedTicketWithDraw([1, 14, 40, 77, 89], {
      gagnants: [1, 15, 30, 50, 90],
      machine: [10, 40, 60, 70, 80],
    });
    expect(cmp).toEqual({
      exactHits: [1],
      machineHits: [40],
      nearMisses: [14, 89],
    });

    mockIsSupabaseConfigured.mockReturnValueOnce(false);
    await expect(scanTicketViaEdge('data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA')).rejects.toThrow(/hors-ligne/i);

    mockGetSession.mockResolvedValueOnce({
      data: { session: { access_token: 'anon', user: { id: 'anon', is_anonymous: true } } },
    });
    await expect(scanTicketViaEdge('data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA')).rejects.toThrow(/Connexion requise/i);

    mockInvoke.mockResolvedValueOnce({
      data: {
        success: true,
        result: { date: '2026-12-18', gagnants: [5, 19, 34, 62, 88], machine: [2, 11, 41, 73, 85] },
      },
      error: null,
    });
    const ocr = await scanTicketViaEdge('data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA');
    expect(ocr).toEqual({
      date: '2026-12-18',
      gagnants: [5, 19, 34, 62, 88],
      machine: [2, 11, 41, 73, 85],
    });
  });
});
