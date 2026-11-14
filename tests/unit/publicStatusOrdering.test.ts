import express from 'express';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import router from '../../server/routes/public';
import { errorHandler } from '../../server/middleware/errors';
import { resetMemoryRateLimitsForTests } from '../../server/middleware/rateLimit';

const fixture = vi.hoisted(() => ({
  settings: { nome_loja: 'Loja teste', is_open: true, abertura_automatica: false, pausado_manualmente: false },
  catalog: Promise.resolve<unknown[]>([]),
  onSettingsRead: () => {},
  tenant: { _id: '507f1f77bcf86cd799439011', slug: 'demo', displayName: 'Loja teste', status: 'active', timezone: 'America/Manaus' },
  emptyQuery: () => ({ select() { return this; }, sort() { return this; }, lean: () => Promise.resolve([]) }),
}));

vi.mock('../../src/models/StoreSettings', () => ({ default: {
  findOne: () => ({
    select() { return this; },
    lean() {
      const snapshot = { ...fixture.settings };
      fixture.onSettingsRead();
      return Promise.resolve(snapshot);
    },
  }),
} }));
vi.mock('../../src/models/Product', () => ({ default: {
  find: () => ({ select() { return this; }, sort() { return this; }, lean: () => fixture.catalog }),
} }));
vi.mock('../../src/models/Category', () => ({ default: { find: fixture.emptyQuery } }));
vi.mock('../../src/models/HomeBlock', () => ({ default: { find: fixture.emptyQuery } }));
vi.mock('../../server/models/Tenant', () => ({ default: {
  findOne: () => ({ select() { return this; }, lean: () => Promise.resolve({ ...fixture.tenant }) }),
} }));

const app = express();
app.use('/api/public/stores/:slug', router);
app.use(errorHandler);

afterEach(() => {
  vi.useRealTimers();
  resetMemoryRateLimitsForTests();
  fixture.settings.pausado_manualmente = false;
  fixture.onSettingsRead = () => {};
  fixture.catalog = Promise.resolve([]);
});

it('carimba a leitura de settings antes do catalogo para nao reabrir loja pausada no bootstrap atrasado', async () => {
  const capturedAt = new Date('2026-11-14T12:00:00Z');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(capturedAt);
  let settingsRead = () => {};
  const captured = new Promise<void>(resolve => { settingsRead = resolve; });
  fixture.onSettingsRead = settingsRead;
  let releaseCatalog = (_products: unknown[]) => {};
  fixture.catalog = new Promise(resolve => { releaseCatalog = resolve; });

  const pendingStore = request(app).get('/api/public/stores/demo/store').then(response => response);
  await captured;
  // Let the settings read callback stamp the snapshot before simulating the next operation.
  await Promise.resolve();
  fixture.settings.pausado_manualmente = true;
  vi.setSystemTime(new Date('2026-11-14T12:00:01Z'));
  const status = await request(app).get('/api/public/stores/demo/status').expect(200);
  expect(status.body.is_open).toBe(false);

  vi.setSystemTime(new Date('2026-11-14T12:00:02Z'));
  releaseCatalog([]);
  const store = await pendingStore;
  expect(store.status).toBe(200);
  expect(store.body.settings.is_open).toBe(true);
  expect(store.body.settings.serverTime).toBe(capturedAt.toISOString());
  expect(status.body.serverTime > store.body.settings.serverTime).toBe(true);
});
