import { AsyncLocalStorage } from 'node:async_hooks';

const tenantStorage = new AsyncLocalStorage<string>();

export const ADMIN_TENANT_ID = 'admin';

export function currentTenantId(): string {
  return tenantStorage.getStore() ?? ADMIN_TENANT_ID;
}

export function runWithTenant<T>(tenantId: string, callback: () => T): T {
  return tenantStorage.run(tenantId, callback);
}
