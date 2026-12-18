import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  mockIsSupabaseConfigured,
  mockApiPost,
  mockGetUser,
  mockFrom,
  mockIdbStore,
} = vi.hoisted(() => ({
  mockIsSupabaseConfigured: vi.fn(() => true),
  mockApiPost: vi.fn(),
  mockGetUser: vi.fn(),
  mockFrom: vi.fn(),
  mockIdbStore: new Map<string, unknown>(),
}));

vi.mock('../src/services/supabaseClient', () => ({
  isSupabaseConfigured: mockIsSupabaseConfigured,
  supabase: {
    auth: { getSession: vi.fn() },
    functions: { invoke: vi.fn() },
  },
}));

vi.mock('../src/core/api/apiClient', () => ({
  apiClient: {
    post: mockApiPost,
  },
}));

vi.mock('idb-keyval', () => ({
  get: vi.fn(async (k: string) => mockIdbStore.get(k)),
  set: vi.fn(async (k: string, v: unknown) => {
    mockIdbStore.set(k, v);
  }),
}));

vi.mock('supabase', () => ({
  createClient: vi.fn(() => ({
    auth: {
      getUser: mockGetUser,
      admin: {},
    },
    from: mockFrom,
  })),
}));

import { adminService, type AdminUser } from '../src/services/adminService';

describe('Admin service degraded-mode & subscription metrics hardening', () => {
  const origDeno = (globalThis as any).Deno;

  beforeEach(() => {
    vi.clearAllMocks();
    mockIdbStore.clear();
    mockIsSupabaseConfigured.mockReturnValue(true);
    (globalThis as any).Deno = {
      env: {
        get: (key: string) => {
          const map: Record<string, string> = {
            SUPABASE_URL: 'https://example.supabase.co',
            SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret',
          };
          return map[key];
        },
      },
    };
  });

  afterEach(() => {
    if (origDeno === undefined) {
      delete (globalThis as any).Deno;
    } else {
      (globalThis as any).Deno = origDeno;
    }
  });

  it('propage les erreurs serveur sans basculer sur les comptes démo quand Supabase est configuré', async () => {
    mockApiPost.mockRejectedValue(new Error('Accès refusé par le serveur'));

    await expect(adminService.fetchUsers()).rejects.toThrow('Accès refusé par le serveur');
    await expect(adminService.updateUserRole('u-1', 'admin')).rejects.toThrow('Accès refusé par le serveur');
    await expect(
      adminService.updateUserSubscription('u-1', {
        status: 'suspended',
        plan: 'premium',
        expires_at: '2027-01-01T00:00:00.000Z',
      }),
    ).rejects.toThrow('Accès refusé par le serveur');
    await expect(adminService.deleteUser('u-1')).rejects.toThrow('Accès refusé par le serveur');
  });

  it('autorise le mode local explicite uniquement quand Supabase n est pas configuré', async () => {
    mockIsSupabaseConfigured.mockReturnValue(false);

    const localUsers = await adminService.fetchUsers();
    expect(localUsers.length).toBeGreaterThan(0);
    expect(mockApiPost).not.toHaveBeenCalled();
  });

  it('comptabilise correctement paid, active, trial et suspended dans getUserMetrics', () => {
    const future = new Date(Date.now() + 20 * 86400000).toISOString();
    const past = new Date(Date.now() - 5 * 86400000).toISOString();

    const sample: AdminUser[] = [
      {
        id: '1',
        email: 'paid@example.com',
        last_sign_in: future,
        created_at: past,
        role: 'user',
        subscription: { status: 'paid', plan: 'premium', expires_at: future },
      },
      {
        id: '2',
        email: 'active@example.com',
        last_sign_in: future,
        created_at: past,
        role: 'admin',
        subscription: { status: 'active', plan: 'premium', expires_at: future },
      },
      {
        id: '3',
        email: 'trial@example.com',
        last_sign_in: future,
        created_at: past,
        role: 'user',
        subscription: { status: 'trial', plan: 'trial', expires_at: future },
      },
      {
        id: '4',
        email: 'suspended@example.com',
        last_sign_in: past,
        created_at: past,
        role: 'user',
        subscription: { status: 'suspended', plan: 'premium', expires_at: future },
      },
    ];

    const metrics = adminService.getUserMetrics(sample);
    expect(metrics.totalUsers).toBe(4);
    expect(metrics.adminCount).toBe(1);
    expect(metrics.activeSubscribers).toBe(2);
    expect(metrics.trialUsers).toBe(1);
    expect(metrics.expiredSubscribers).toBe(1);
    expect(metrics.activeRate).toBe(75);
  });

  it('admin-users accepte le statut suspended sur updateSubscription', async () => {
    const { handleAdminUsers } = await import('../supabase/functions/nexus-api/handlers/admin-users.ts');
    const upsertMock = vi.fn(async () => ({ error: null }));

    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: 'admin-1', is_anonymous: false, app_metadata: { role: 'admin' } } },
      error: null,
    });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'subscriptions') return { upsert: upsertMock };
      return {};
    });

    const req = new Request('https://example.supabase.co/functions/v1/nexus-api', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-jwt' },
    });

    const res = await handleAdminUsers(req, {
      action: 'admin-users',
      subAction: 'updateSubscription',
      userId: '55555555-5555-4555-8555-555555555555',
      subscription: {
        status: 'suspended',
        plan: 'premium',
        expires_at: '2027-01-01T00:00:00.000Z',
      },
    });

    expect(res.status).toBe(200);
    expect(upsertMock).toHaveBeenCalledTimes(1);
  });
});
