export type TenantOnboardingState = {
  completed: boolean;
  step: string;
};

export type TenantAdminSession = {
  account: { id: string; name: string; email: string; lastLoginAt?: string };
  tenant: { id: string; slug: string; name: string; timezone?: string; status?: string; isOpen?: boolean; onboarding?: TenantOnboardingState };
  membership: { role: string; acceptedAt?: string };
  permissions: string[];
};

export type Pagination = { page: number; limit: number; total: number; pages: number };
export type ListResponse<T> = { success: true; items: T[]; pagination: Pagination };
export type TenantEntity = { _id: string; [key: string]: unknown };

export type TenantDashboard = {
  metrics: {
    products: number;
    categories: number;
    orders: number;
    pendingOrders: number;
    ordersToday: number;
    revenueToday: number;
    averageOrderToday: number;
    revenueWeek: number;
  };
  weekly: Array<{ date: string; label: string; total: number }>;
  recentOrders: TenantEntity[];
  settings: TenantEntity | null;
  activeHomeBlocks: number;
  inventory?: { lowStockCount: number; lowStockProducts: TenantEntity[] };
  readiness?: {
    ready: boolean;
    checks: { identity: boolean; service: boolean; delivery: boolean; address: boolean; hours: boolean; product: boolean; payments: boolean; schedule?: boolean; profile?: boolean };
    salesMode?: 'immediate_only' | 'scheduled_only' | 'both';
    buyableProducts: number;
  };
};
