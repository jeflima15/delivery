import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import publicRouter from '../../server/routes/public';
import tenantRouter from '../../server/routes/tenant';
import customerRouter from '../../server/routes/customer';
import customerAuthRouter from '../../server/routes/customerAuth';
import authRouter from '../../server/routes/auth';
import masterRouter from '../../server/routes/master';
import { errorHandler, notFound } from '../../server/middleware/errors';
import { requestContext } from '../../server/middleware/requestContext';
import { resetMemoryRateLimitsForTests } from '../../server/middleware/rateLimit';
import Tenant from '../../server/models/Tenant';
import AdminAccount from '../../server/models/AdminAccount';
import TenantMembership from '../../server/models/TenantMembership';
import AuthSession from '../../server/models/AuthSession';
import Category from '../../src/models/Category';
import Product from '../../src/models/Product';
import StoreSettings from '../../src/models/StoreSettings';
import DeliveryRegion from '../../src/models/DeliveryRegion';
import Order from '../../src/models/Order';
import User from '../../src/models/User';
import Coupon from '../../src/models/Coupon';
import HomeBlock from '../../src/models/HomeBlock';
import { encryptMfaSecret } from '../../server/security/mfa';
import Subscription from '../../server/models/Subscription';
import Plan from '../../server/models/Plan';
import { manualBilling } from '../../server/services/billingService';
import AuditLog from '../../src/models/AuditLog';
import ComplementGroup from '../../src/models/ComplementGroup';
import { createAuthoritativeOrder, type CreateOrderInput } from '../../server/services/orderService';
import { initialOnboardingDraft, onboardingSettings } from '../../src/lib/onboardingSetup';
import nodeCrypto from 'node:crypto';
import webpush from 'web-push';
import PushDevice from '../../server/models/PushDevice';
import PushJob from '../../server/models/PushJob';
import { processPushJobs } from '../../server/services/pushService';
import CatalogImport from '../../server/models/CatalogImport';
import StockMovement from '../../server/models/StockMovement';

vi.mock('web-push', () => ({ default: { sendNotification: vi.fn() } }));

let mongo: MongoMemoryReplSet | undefined;
const objectId = (value: unknown) => value as mongoose.Types.ObjectId;
const app = express();
app.use(requestContext, cookieParser(), express.json());
app.use('/api/public/stores/:slug', publicRouter);
app.use('/api/tenant/stores/:slug', tenantRouter);
app.use('/api/customer/stores/:slug/auth', customerAuthRouter);
app.use('/api/customer/stores/:slug', customerRouter);
app.use('/api/platform/auth', authRouter);
app.use('/api/master', masterRouter);
app.use('/api', notFound);
app.use(errorHandler);

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.MONGO_URI = mongo.getUri();
  await mongoose.connect(mongo.getUri());
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetMemoryRateLimitsForTests();
  await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

function responseCookies(response: request.Response): string[] {
  const header = response.headers['set-cookie'];
  return (Array.isArray(header) ? header : [header]).filter(Boolean);
}

function csrfFrom(cookies: string[]): string {
  return cookies.map((value) => value.split(';')[0]).find((value) => value.startsWith('delivery_csrf_customer='))!.split('=')[1];
}

async function registerCustomer(slug: string, phone: string, name = 'Cliente Teste') {
  const response = await request(app).post(`/api/customer/stores/${slug}/auth/register`).send({ name, phone, password: 'SenhaForte123', confirmPassword: 'SenhaForte123' }).expect(201);
  const cookies = responseCookies(response);
  expect(response.body.csrfToken).toBe(csrfFrom(cookies));
  return { response, cookies, csrf: csrfFrom(cookies) };
}

async function seed() {
  const tenantA = await Tenant.create({ legalName: 'A', displayName: 'Loja A', slug: 'loja-a', status: 'active', owner: { name: 'A', email: 'a@example.com' } });
  const tenantB = await Tenant.create({ legalName: 'B', displayName: 'Loja B', slug: 'loja-b', status: 'active', owner: { name: 'B', email: 'b@example.com' } });
  const categoryA = await Category.create({ tenantId: tenantA._id, nome: 'Categoria A', ordem: 1 });
  const categoryB = await Category.create({ tenantId: tenantB._id, nome: 'Categoria B', ordem: 1 });
  const productA = await Product.create({ tenantId: objectId(tenantA._id), categoriaId: objectId(categoryA._id), nome: 'Produto A', preco: 10, preco_centavos: 1000, ativo: true, controlar_estoque: true, estoque: 2 });
  await Product.create({ tenantId: objectId(tenantB._id), categoriaId: objectId(categoryB._id), nome: 'Produto B', preco: 90, preco_centavos: 9000, ativo: true });
  await StoreSettings.create({ tenantId: tenantA._id, nome_loja: 'Loja A', is_open: true, pedido_minimo: 0, pagamento_pix: true, logisticsOptions: { allowPickup: true } });
  await StoreSettings.create({ tenantId: tenantB._id, nome_loja: 'Loja B', is_open: true });
  return { tenantA, tenantB, productA };
}

async function tenantAdminCookie(tenantId: mongoose.Types.ObjectId) {
  const account = await AdminAccount.create({ name: 'Owner Teste', email: `owner-${tenantId}@example.com`, passwordHash: await bcrypt.hash('StrongPassword123', 12), active: true });
  await TenantMembership.create({ tenantId, accountId: account._id, role: 'tenant_owner', active: true });
  const session = await AuthSession.create({ accountType: 'admin', accountId: account._id, tenantId, refreshTokenHash: 'hash', tokenVersion: 0, expiresAt: new Date(Date.now() + 60_000) });
  const token = jwt.sign({ sid: session._id.toString(), sub: account._id.toString(), kind: 'admin', v: 0 }, process.env.JWT_SECRET!, { expiresIn: 60 });
  return [`delivery_session=${token}`, 'delivery_csrf=tenant-test-csrf'];
}

const mapAddress = { cep_loja: '27580-000', rua_loja: 'Rua Um', numero_loja: '1', bairro_loja: 'Centro', cidade_loja: 'Itatiaia', estado_loja: 'RJ' };

it('expõe somente identidade pública por loja antes do login e revalida após trocar o logo', async () => {
  const { tenantA, tenantB } = await seed();
  vi.stubEnv('APP_ORIGIN', 'https://podevir.test');
  const logo = (tenant: unknown, file: string) => `/brand/${tenant}-${file}`;
  await StoreSettings.updateOne({ tenantId: tenantA._id }, { logo_url: logo(tenantA._id, 'a.webp') });
  await StoreSettings.updateOne({ tenantId: tenantB._id }, { logo_url: logo(tenantB._id, 'b.jpg') });
  for (const [slug, name, tenant, file] of [['loja-a', 'Loja A', tenantA, 'a.webp'], ['loja-b', 'Loja B', tenantB, 'b.jpg']] as const) {
    const response = await request(app).get(`/api/public/stores/${slug}/identity`).expect(200);
    expect(Object.keys(response.body)).toEqual(['success', 'identity']);
    expect(Object.keys(response.body.identity)).toEqual(['name', 'iconUrl']);
    expect(response.body.identity.name).toBe(name);
    expect(response.body.identity.iconUrl).toContain(logo(tenant._id, file));
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(JSON.stringify(response.body)).not.toMatch(/owner|email|permissions|password|onboarding|tenantId/);
  }
  const before = await request(app).get('/api/public/stores/loja-a/identity').expect(200);
  await StoreSettings.updateOne({ tenantId: tenantA._id }, { logo_url: logo(tenantA._id, 'new.webp') });
  const after = await request(app).get('/api/public/stores/loja-a/identity').expect(200);
  expect(after.body.identity.iconUrl).not.toBe(before.body.identity.iconUrl);
  for (const logo_url of ['', 'https://evil.test/logo.webp']) {
    await StoreSettings.updateOne({ tenantId: tenantA._id }, { logo_url });
    const fallback = await request(app).get('/api/public/stores/loja-a/identity').expect(200);
    expect(fallback.body.identity.iconUrl).toBe('/brand/pode-vir-mark-small.png');
  }
  await request(app).get('/api/public/stores/nao-existe/identity').expect(404);
  await Tenant.updateOne({ _id: tenantB._id }, { status: 'suspended' });
  await request(app).get('/api/public/stores/loja-b/identity').expect(423);
  await request(app).get('/api/tenant/stores/loja-a/settings').expect(401);
});

function pushFixture() {
  const key = nodeCrypto.createECDH('prime256v1'); key.generateKeys();
  vi.stubEnv('PUSH_VAPID_PUBLIC_KEY', key.getPublicKey().toString('base64url'));
  vi.stubEnv('PUSH_VAPID_PRIVATE_KEY', key.getPrivateKey().toString('base64url'));
  vi.stubEnv('PUSH_VAPID_SUBJECT', 'mailto:push@example.com');
  vi.mocked(webpush.sendNotification).mockReset().mockResolvedValue({ statusCode: 201 });
  return { endpoint: 'https://fcm.googleapis.com/fcm/send/test', keys: { p256dh: key.getPublicKey().toString('base64url'), auth: nodeCrypto.randomBytes(16).toString('base64url') } };
}

it('limpa somente o histórico finalizado da própria loja e preserva importações ativas', async () => {
  const { tenantA, tenantB } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const actorId = new mongoose.Types.ObjectId();
  const base = { createdBy: actorId, updatedBy: actorId, expiresAt: new Date(Date.now() + 60_000) };
  const [completed, cancelled, active, otherTenant] = await Promise.all([
    CatalogImport.create({ ...base, tenantId: tenantA._id, status: 'completed' }),
    CatalogImport.create({ ...base, tenantId: tenantA._id, status: 'cancelled' }),
    CatalogImport.create({ ...base, tenantId: tenantA._id, status: 'reviewing' }),
    CatalogImport.create({ ...base, tenantId: tenantB._id, status: 'completed' }),
  ]);

  await request(app).delete('/api/tenant/stores/loja-a/catalog-imports/history').set('Cookie', cookie).expect(403);
  await request(app).delete('/api/tenant/stores/loja-b/catalog-imports/history').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').expect(403);
  const cleared = await request(app).delete('/api/tenant/stores/loja-a/catalog-imports/history').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').expect(200);
  expect(cleared.body).toMatchObject({ success: true, cleared: 2 });

  const listed = await request(app).get('/api/tenant/stores/loja-a/catalog-imports').set('Cookie', cookie).expect(200);
  expect(listed.body.items.map((item: any) => item.id)).toEqual([String(active._id)]);
  expect((await CatalogImport.findById(completed._id).lean())?.hiddenAt).toBeInstanceOf(Date);
  expect((await CatalogImport.findById(cancelled._id).lean())?.hiddenAt).toBeInstanceOf(Date);
  expect((await CatalogImport.findById(active._id).lean())?.hiddenAt).toBeUndefined();
  expect((await CatalogImport.findById(otherTenant._id).lean())?.hiddenAt).toBeUndefined();
});

it('protects push subscriptions with tenant membership and CSRF without exposing endpoints or keys', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const subscription = pushFixture();
  const save = (slug = 'loja-a', body = subscription) => request(app).post(`/api/tenant/stores/${slug}/push`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ name: 'Celular', subscription: body });
  await request(app).post('/api/tenant/stores/loja-a/push').set('Cookie', cookie).send({ name: 'Celular', subscription }).expect(403);
  await save('loja-b').expect(403);
  await save('loja-a', { ...subscription, endpoint: 'https://127.0.0.1/private' }).expect(400);
  const created = await save().expect(200);
  await save().expect(200);
  expect(await PushDevice.countDocuments({ tenantId: tenantA._id })).toBe(1);
  const listed = await request(app).get('/api/tenant/stores/loja-a/push').set('Cookie', cookie).expect(200);
  expect(listed.body.devices[0]).not.toHaveProperty('keys');
  expect(listed.body.devices[0]).not.toHaveProperty('endpoint');
  await request(app).post(`/api/tenant/stores/loja-a/push/${created.body.id}/test`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').expect(200);
  expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  await request(app).delete(`/api/tenant/stores/loja-a/push/${created.body.id}`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').expect(200);
  expect(await PushDevice.countDocuments()).toBe(0);
});

it('enqueues a scheduled order only once and sends a private notification after checkout commits', async () => {
  const f = await preorderFixture();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  const subscription = pushFixture();
  await request(app).post('/api/tenant/stores/loja-a/push').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ name: 'Celular', subscription }).expect(200);
  const key = crypto.randomUUID();
  const first = await f.book(key);
  await f.book(key);
  expect(await PushJob.countDocuments()).toBe(1);
  expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(vi.mocked(webpush.sendNotification).mock.calls[0][1]);
  expect(payload.url).toBe(`/loja-a/admin/pedidos?order=${first.orderId}`);
  expect(JSON.stringify(payload)).not.toContain('Cliente Agenda');
  expect(await PushJob.findOne().lean()).toMatchObject({ state: 'accepted' });
  const detail = await request(app).get(`/api/tenant/stores/loja-a/orders/${first.orderId}`).set('Cookie', cookie).expect(200);
  expect(detail.body.order).not.toHaveProperty('trackingToken');
  const otherCookie = await tenantAdminCookie(objectId(f.tenantB._id));
  await request(app).get(`/api/tenant/stores/loja-b/orders/${first.orderId}`).set('Cookie', otherCookie).expect(404);
});

it('preserves orders when push fails and retries without duplicate concurrent delivery', async () => {
  const f = await preorderFixture();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  const subscription = pushFixture();
  await request(app).post('/api/tenant/stores/loja-a/push').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ name: 'Celular', subscription }).expect(200);
  vi.mocked(webpush.sendNotification).mockRejectedValue({ statusCode: 503 });
  const booked = await f.book();
  expect(await Order.findById(booked.orderId)).toBeTruthy();
  expect(await PushJob.findOne().lean()).toMatchObject({ state: 'pending' });
  vi.mocked(webpush.sendNotification).mockReset().mockResolvedValue({ statusCode: 201 });
  await PushJob.updateMany({}, { $set: { nextAttemptAt: new Date(0) } });
  await Promise.all([processPushJobs(), processPushJobs()]);
  expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  expect(await PushJob.findOne().lean()).toMatchObject({ state: 'accepted' });
});

it('disables expired subscriptions and never sends to revoked team members', async () => {
  const f = await preorderFixture();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  const subscription = pushFixture();
  await request(app).post('/api/tenant/stores/loja-a/push').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ name: 'Celular', subscription }).expect(200);
  vi.mocked(webpush.sendNotification).mockRejectedValue({ statusCode: 410 });
  await f.book();
  expect(await PushDevice.findOne().lean()).toMatchObject({ enabled: false });
  expect(await PushJob.findOne().lean()).toMatchObject({ state: 'failed' });
  await PushDevice.updateMany({}, { $set: { enabled: true } });
  await PushJob.updateMany({}, { $set: { state: 'pending', nextAttemptAt: new Date(0) } });
  await TenantMembership.updateMany({ tenantId: f.tenantA._id }, { $set: { active: false } });
  vi.mocked(webpush.sendNotification).mockClear();
  await processPushJobs();
  expect(webpush.sendNotification).not.toHaveBeenCalled();
  expect(await PushJob.findOne().lean()).toMatchObject({ state: 'skipped' });
});
it('saves onboarding drafts without publishing, rejects stale saves and protects tenant access', async () => {
  const { tenantA, tenantB } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const draft = { ...initialOnboardingDraft(), mode: 'scheduled_only' };
  const save = (revision: number) => request(app).put('/api/tenant/stores/loja-a/onboarding/draft').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ draft, step: 2, revision });
  const saved = await save(0).expect(200);
  expect(saved.body.revision).toBe(1);
  await save(0).expect(409);
  await save(1).expect(200);
  const status = await request(app).get('/api/tenant/stores/loja-a/onboarding/status').set('Cookie', cookie).expect(200);
  expect(status.body.onboarding).toMatchObject({ step: 'setup-2', draft: { mode: 'scheduled_only' }, revision: 2 });
  expect(status.body.settings.preorderEnabled).toBe(false);
  expect(status.body.readiness.checks.profile).toBe(false);
  await request(app).post('/api/tenant/stores/loja-a/onboarding/complete').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').expect(409);
  await request(app).put('/api/tenant/stores/loja-a/onboarding/draft').set('Cookie', cookie).send({ draft, step: 0, revision: 2 }).expect(403);
  await request(app).put('/api/tenant/stores/loja-b/onboarding/draft').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ draft, step: 0, revision: 0 }).expect(403);
  expect((await Tenant.findById(tenantB._id).lean())?.onboarding.draft).toBeUndefined();
  await Tenant.updateOne({ _id: tenantA._id }, { $set: { 'onboarding.completed': true } });
  await save(2).expect(409);
});

it('reports only the published operation of the current store and rejects invalid automatic hours', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const base = '/api/tenant/stores/loja-a';
  const read = () => request(app).get(`${base}/settings/operational-status`).set('Cookie', cookie);
  const initial = await read().expect(200);
  expect(initial.body).toMatchObject({ is_open: true, statusText: 'Aberto', preorders: { enabled: false, salesMode: 'immediate_only' } });
  await request(app).get('/api/tenant/stores/loja-b/settings/operational-status').set('Cookie', cookie).expect(403);

  const before = await StoreSettings.findOne({ tenantId: tenantA._id }).lean();
  const closed = { aberto: false, inicio: '09:00', fim: '18:00' };
  const hours = { domingo: closed, segunda: closed, terca: closed, quarta: closed, quinta: closed, sexta: closed, sabado: closed };
  const save = (schedule: typeof hours) => request(app).patch(`${base}/settings`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf')
    .send({ expectedSettingsUpdatedAt: before!.updatedAt!.toISOString(), abertura_automatica: true, horarios_funcionamento: schedule });
  const invalid = await save(hours).expect(400);
  expect(invalid.body.error.code).toBe('INVALID_OPENING_HOURS');
  expect((await StoreSettings.findOne({ tenantId: tenantA._id }).lean())?.abertura_automatica).toBe(false);

  await save({ ...hours, segunda: { aberto: true, inicio: '09:00', fim: '18:00' } }).expect(200);
  expect((await read().expect(200)).body.abertura_automatica).toBe(true);
  const paused = await request(app).patch(`${base}/settings/pause`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ minutes: 15 }).expect(200);
  expect(paused.body.updatedAt).toBeTruthy();
  expect((await read().expect(200)).body).toMatchObject({ is_open: false, preorders: { enabled: false } });
});

it.each(['immediate_only', 'scheduled_only', 'both'] as const)('applies and completes onboarding for %s using actual settings validation', async (mode) => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const draft = { ...initialOnboardingDraft(), mode, name: 'Atelie Teste', phone: '24999999999', service: 'pickup' as const, street: 'Rua Um', number: '1', city: 'Itatiaia', days: [1, 2], start: '09:00', end: '18:00', estimate: '40-60 min', leadDays: '2', scheduleDays: [1, 2], scheduleStart: '09:00', scheduleEnd: '18:00', pix: true, pixKey: 'pix@teste.com', deposit: '50' as const };
  await request(app).put('/api/tenant/stores/loja-a/onboarding/draft').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ draft, step: 5, revision: 0 }).expect(200);
  const before = await StoreSettings.findOne({ tenantId: tenantA._id }).lean();
  const saved = await request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf')
    .send(onboardingSettings(draft, { ...before, updatedAt: before!.updatedAt!.toISOString() })).expect(200);
  expect(saved.body.settings.preorderEnabled).toBe(mode !== 'immediate_only');
  const status = await request(app).get('/api/tenant/stores/loja-a/onboarding/status').set('Cookie', cookie).expect(200);
  expect(status.body.readiness.ready).toBe(true);
  await request(app).post('/api/tenant/stores/loja-a/onboarding/complete').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').expect(200);
  expect(await Tenant.findById(tenantA._id).lean()).toMatchObject({ displayName: 'Atelie Teste', onboarding: { completed: true } });
});

async function preorderFixture() {
  const base = await seed();
  await Product.updateOne({ _id: base.productA._id }, { $set: { controlar_estoque: false, preorderDraft: { availability: 'scheduled_only', minLeadMinutes: null } } });
  const customer = await User.create({ tenantId: base.tenantA._id, nome: 'Cliente Agenda', telefone: '24999990001', normalizedPhone: '+5524999990001' });
  const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  await StoreSettings.updateOne({ tenantId: base.tenantA._id }, { $set: {
    is_open: false, preorderEnabled: true, chave_pix: 'pix@loja.com',
    preorderDraft: { salesMode: 'scheduled_only', depositPercent: 50, minLeadMinutes: 60, maxAdvanceDays: 30, allowSameDay: false, slotMinutes: 60, maxOrdersPerSlot: 1, maxOrdersPerDay: 2,
      weeklySchedule: Array.from({ length: 7 }, (_, weekday) => ({ weekday, intervals: [{ start: '09:00', end: '12:00' }] })), dateOverrides: [] },
  } });
  const input: CreateOrderInput = { items: [{ productId: String(base.productA._id), quantity: 1, options: [], notes: 'Nome Ana no bolo' }], deliveryType: 'pickup', paymentMethod: 'pix', notes: 'Cobertura azul, aniversario', preorder: { date, startsAt: `${date}T12:00:00.000Z` } };
  const book = (key = crypto.randomUUID(), body = input) => createAuthoritativeOrder(objectId(base.tenantA._id), objectId(customer._id), key, body);
  return { ...base, customer, date, input, book };
}

it('rejects implicit scheduling of ordinary products while the store is closed', async () => {
  const f = await preorderFixture();
  await StoreSettings.updateOne({ tenantId: f.tenantA._id }, { $set: { 'preorderDraft.salesMode': 'both' } });
  for (const availability of ['inherit', 'immediate_only']) {
    await Product.updateOne({ _id: f.productA._id }, { $set: { 'preorderDraft.availability': availability } });
    await expect(f.book()).rejects.toMatchObject({ code: 'PREORDER_DISABLED' });
  }
  expect(await Order.countDocuments({ tenantId: f.tenantA._id })).toBe(0);
});

it('lists only bookable dates after respecting closures and occupied capacity', async () => {
  const f = await preorderFixture();
  const following = new Date(Date.parse(`${f.date}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  await StoreSettings.updateOne({ tenantId: f.tenantA._id }, { $set: {
    'preorderDraft.weeklySchedule': [],
    'preorderDraft.dateOverrides': [f.date, following].map((date) => ({ date, intervals: [{ start: '09:00', end: '10:00' }] })),
  } });
  const availability = () => request(app).post('/api/customer/stores/loja-a/preorders/availability')
    .send({ date: f.date, items: [{ productId: String(f.productA._id) }] }).expect(200);
  expect((await availability()).body.availableDates).toEqual([f.date, following]);
  await f.book();
  const result = await availability();
  expect(result.body.slots).toEqual([]);
  expect(result.body.availableDates).toEqual([following]);
});

it('creates a manual custom preorder without a catalog product and reserves the shared calendar', async () => {
  const f = await preorderFixture();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  const setup = await request(app).get(`/api/tenant/stores/loja-a/orders/manual/setup?date=${f.date}`).set('Cookie', cookie).expect(200);
  expect(setup.body.depositPercent).toBe(50);
  expect(setup.body.slots).not.toHaveLength(0);
  const operationId = crypto.randomUUID();
  const payload = {
    operationId, customerName: 'Maria Personalizado', customerPhone: '24999991111',
    itemName: 'Bolo Frozen de dois andares', description: 'Massa branca, recheio de ninho e nome Ana', referenceImages: [],
    preorder: { date: f.date, startsAt: setup.body.slots[0].startsAt }, deliveryType: 'delivery',
    deliveryAddress: 'Rua das Flores, 10 - Centro', itemPriceCents: 29000, shippingCents: 1000,
    paymentMethod: 'pix', receivedCents: 15000, receivedMethod: 'pix',
  };
  const create = () => request(app).post('/api/tenant/stores/loja-a/orders/manual').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(payload);
  const first = await create().expect(201);
  const replay = await create().expect(201);
  expect(replay.body.order._id).toBe(first.body.order._id);
  expect(await Order.countDocuments({ tenantId: f.tenantA._id })).toBe(1);
  const order = await Order.findById(first.body.order._id).lean();
  expect(order).toMatchObject({ origem: 'admin_manual', total_centavos: 30000, frete_centavos: 1000, paid_amount_cents: 15000, payment_status: 'partial' });
  expect(order?.usuarioId).toBeUndefined();
  expect(order?.preorder).toMatchObject({ depositPercent: 50, depositCents: 15000 });
  expect(order?.itens[0]).toMatchObject({ tipo_item: 'personalizado', nome: 'Bolo Frozen de dois andares', subtotal_centavos: 29000 });
  expect(order?.itens[0].produtoId).toBeUndefined();
  expect(order?.itens[0].personalizacao.descricao).toContain('Massa branca');
  await expect(f.book()).rejects.toMatchObject({ code: 'PREORDER_SLOT_UNAVAILABLE' });
  const otherCookie = await tenantAdminCookie(objectId(f.tenantB._id));
  await request(app).get(`/api/tenant/stores/loja-b/orders/${order?._id}`).set('Cookie', otherCookie).expect(404);
});

it('explains an unavailable manual preorder date and returns the next real opening', async () => {
  const f = await preorderFixture();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  await StoreSettings.updateOne({ tenantId: f.tenantA._id }, { $set: { 'preorderDraft.dateOverrides': [{ date: f.date, intervals: [] }] } });
  const setup = await request(app).get(`/api/tenant/stores/loja-a/orders/manual/setup?date=${f.date}`).set('Cookie', cookie).expect(200);
  expect(setup.body.slots).toHaveLength(0);
  expect(setup.body.availabilityMessage).toBe('A loja não recebe encomendas nesta data.');
  expect(setup.body.nextAvailable).toMatchObject({ date: new Date(Date.parse(`${f.date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10), startTime: '09:00' });
});

it('publishes the optional custom-order WhatsApp CTA and rejects unsafe image references', async () => {
  const f = await preorderFixture();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  const settings = await StoreSettings.findOne({ tenantId: f.tenantA._id }).lean();
  await request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({
    expectedSettingsUpdatedAt: settings!.updatedAt!.toISOString(), whatsapp: '24999990000',
    encomendas_personalizadas: { ativo: true, texto_botao: 'Quero meu bolo personalizado', whatsapp: '' },
  }).expect(200);
  const store = await request(app).get('/api/public/stores/loja-a/store').expect(200);
  expect(store.body.settings.encomendas_personalizadas).toEqual({ ativo: true, titulo: 'Quer algo feito especialmente para você?', texto_botao: 'Quero meu bolo personalizado', whatsapp: '24999990000' });
  const setup = await request(app).get(`/api/tenant/stores/loja-a/orders/manual/setup?date=${f.date}`).set('Cookie', cookie).expect(200);
  await request(app).post('/api/tenant/stores/loja-a/orders/manual').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({
    operationId: crypto.randomUUID(), customerName: 'Cliente', customerPhone: '24999992222', itemName: 'Personalizado', description: 'Detalhes combinados',
    referenceImages: [{ bucket: 'order-references', path: `tenants/${f.tenantB._id}/order-references/invasao.webp` }],
    preorder: { date: f.date, startsAt: setup.body.slots[0].startsAt }, deliveryType: 'pickup', itemPriceCents: 10000, shippingCents: 0,
    paymentMethod: 'pix', receivedCents: 0,
  }).expect(400);
  expect(await Order.countDocuments({ tenantId: f.tenantA._id })).toBe(0);
});

it('publishes active product scheduling rules in catalog, detail and related combo products', async () => {
  const f = await preorderFixture();
  await Product.updateOne({ _id: f.productA._id }, { $set: { preorderDraft: { availability: 'scheduled_only', minLeadMinutes: 4320 } } });
  for (const endpoint of ['store', 'catalog', `products/${f.productA._id}`]) {
    const response = await request(app).get(`/api/public/stores/loja-a/${endpoint}`).expect(200);
    const product = response.body.product || response.body.products.find((entry: any) => entry._id === String(f.productA._id));
    expect(product.preorder).toMatchObject({ immediateAllowed: false, scheduledAllowed: true, minLeadMinutes: 4320 });
    expect(product).not.toHaveProperty('preorderDraft');
  }
  await StoreSettings.updateOne({ tenantId: f.tenantA._id }, { $set: { preorderEnabled: false } });
  const disabled = await request(app).get(`/api/public/stores/loja-a/products/${f.productA._id}`).expect(200);
  expect(disabled.body.product.preorder).toBeNull();
});

it('validates activation and pauses new reservations without losing existing orders', async () => {
  const f = await preorderFixture();
  const booked = await f.book();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  const settings = await StoreSettings.findOne({ tenantId: f.tenantA._id }).lean();
  const save = (body: Record<string, unknown>) => request(app).patch('/api/tenant/stores/loja-a/settings')
    .set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf')
    .send({ expectedSettingsUpdatedAt: settings!.updatedAt!.toISOString(), ...body });
  await save({ preorderEnabled: true, preorderDraft: { salesMode: 'scheduled_only' } }).expect(400);
  await save({ pagamento_pix: false }).expect(400);
  const paused = await save({ preorderDraft: { ...settings!.preorderDraft, acceptingPreorders: false } }).expect(200);
  const availability = await request(app).post('/api/customer/stores/loja-a/preorders/availability')
    .send({ date: f.date, items: [{ productId: String(f.productA._id) }] }).expect(200);
  expect(availability.body.policy.scheduledAllowed).toBe(false);
  expect(availability.body.slots).toEqual([]);
  await expect(f.book(crypto.randomUUID(), { ...f.input, preorder: { date: f.date, startsAt: `${f.date}T13:00:00.000Z` } })).rejects.toMatchObject({ code: 'PREORDER_DISABLED' });
  expect((await Order.findById(booked.orderId).lean())?.preorder.date).toBe(f.date);
  const status = await request(app).get('/api/public/stores/loja-a/status').expect(200);
  expect(status.body.preorders.acceptingPreorders).toBe(false);
  await request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf')
    .send({ expectedSettingsUpdatedAt: paused.body.settings.updatedAt, preorderEnabled: false }).expect(200);
  expect((await Order.findById(booked.orderId).lean())?.preorder.depositCents).toBe(500);
});

it('deduplicates simultaneous retries of the same scheduled order', async () => {
  const f = await preorderFixture();
  const key = crypto.randomUUID();
  const results = await Promise.all([f.book(key), f.book(key)]);
  expect(String(results[0].orderId)).toBe(String(results[1].orderId));
  expect(await Order.countDocuments({ tenantId: f.tenantA._id })).toBe(1);
});

it('books outside opening hours with an immutable date and deposit snapshot and replays safely', async () => {
  const f = await preorderFixture();
  const key = crypto.randomUUID();
  const booked = await f.book(key);
  expect(await f.book(key)).toMatchObject({ orderId: booked.orderId, totalCents: 1000 });
  expect(await Order.countDocuments({ tenantId: f.tenantA._id })).toBe(1);
  const order = await Order.findById(booked.orderId).lean();
  expect(order?.preorder).toMatchObject({ date: f.date, depositCents: 500, depositPercent: 50, pixKey: 'pix@loja.com', startTime: '09:00' });
  expect(order?.itens[0].observacao).toBe('Nome Ana no bolo');
  await StoreSettings.updateOne({ tenantId: f.tenantA._id }, { $set: { 'preorderDraft.depositPercent': 100, chave_pix: 'outra-chave' } });
  expect((await Order.findById(booked.orderId).lean())?.preorder.depositCents).toBe(500);
  const tracking = await request(app).get(`/api/customer/stores/loja-a/tracking/${booked.trackingToken}`).expect(200);
  expect(tracking.body.tracking.preorder.pixKey).toBe('pix@loja.com');
  expect(tracking.body.tracking.notes).toBe('Cobertura azul, aniversario');
  const store = await request(app).get('/api/public/stores/loja-a/store').expect(200);
  expect(store.body.settings.preorders.enabled).toBe(true);
  expect(store.body.settings.preorders.salesMode).toBe('scheduled_only');
});

it('serializes two customers competing for the last slot and releases it on cancellation', async () => {
  const f = await preorderFixture();
  const results = await Promise.allSettled([f.book(), f.book()]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  expect(await Order.countDocuments({ tenantId: f.tenantA._id })).toBe(1);
  const order = await Order.findOne({ tenantId: f.tenantA._id }).lean();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  await request(app).patch(`/api/tenant/stores/loja-a/orders/${order!._id}/status`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ status: 'Cancelado', reason: 'Cliente desistiu' }).expect(200);
  await expect(f.book()).resolves.toHaveProperty('orderId');
  expect(await Order.countDocuments({ tenantId: f.tenantA._id, status: { $ne: 'Cancelado' } })).toBe(1);
});

it('enforces daily capacity, product lead time, sale modes and overlapping reservations', async () => {
  const f = await preorderFixture();
  await f.book();
  await f.book(crypto.randomUUID(), { ...f.input, preorder: { date: f.date, startsAt: `${f.date}T13:00:00.000Z` } });
  await expect(f.book(crypto.randomUUID(), { ...f.input, preorder: { date: f.date, startsAt: `${f.date}T14:00:00.000Z` } })).rejects.toMatchObject({ code: 'PREORDER_SLOT_UNAVAILABLE' });
  await StoreSettings.updateOne({ tenantId: f.tenantA._id }, { $set: { 'preorderDraft.slotMinutes': 30, 'preorderDraft.maxOrdersPerDay': 10, is_open: true } });
  await expect(f.book(crypto.randomUUID(), { ...f.input, preorder: { date: f.date, startsAt: `${f.date}T12:30:00.000Z` } })).rejects.toMatchObject({ code: 'PREORDER_SLOT_UNAVAILABLE' });
  await expect(f.book(crypto.randomUUID(), { ...f.input, preorder: undefined })).rejects.toMatchObject({ code: 'PREORDER_REQUIRED' });
  await Product.updateOne({ _id: f.productA._id }, { $set: { preorderDraft: { availability: 'scheduled_only', minLeadMinutes: 10 * 1440 } } });
  await expect(f.book(crypto.randomUUID(), { ...f.input, preorder: { date: f.date, startsAt: `${f.date}T14:30:00.000Z` } })).rejects.toMatchObject({ code: 'PREORDER_SLOT_UNAVAILABLE' });
});

it('records deposits without an open cash drawer, deduplicates payments and protects production and settlement', async () => {
  const f = await preorderFixture();
  const booked = await f.book();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  const status = (value: string) => request(app).patch(`/api/tenant/stores/loja-a/orders/${booked.orderId}/status`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ status: value });
  const payment = (body: object) => request(app).post(`/api/tenant/stores/loja-a/orders/${booked.orderId}/payments`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  await status('Preparando').expect(409);
  const deposit = { operationId: crypto.randomUUID(), type: 'payment', method: 'pix', amountCents: 500 };
  await payment(deposit).expect(201);
  await payment(deposit).expect(201);
  await payment({ ...deposit, amountCents: 600 }).expect(409);
  expect((await Order.findById(booked.orderId).lean())?.payments).toHaveLength(1);
  await status('Preparando').expect(200);
  await status('Pronto').expect(200);
  await status('Entregue').expect(409);
  await payment({ ...deposit, operationId: crypto.randomUUID(), amountCents: 501 }).expect(409);
  await payment({ ...deposit, operationId: crypto.randomUUID(), amountCents: 500, method: 'cash' }).expect(201);
  await status('Entregue').expect(200);
});

it('keeps cancellation refunds visible and releases capacity before refund is completed', async () => {
  const f = await preorderFixture();
  const booked = await f.book();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  const payment = (type: string, amountCents: number) => request(app).post(`/api/tenant/stores/loja-a/orders/${booked.orderId}/payments`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ operationId: crypto.randomUUID(), type, amountCents, method: 'pix' });
  await payment('payment', 500).expect(201);
  await request(app).patch(`/api/tenant/stores/loja-a/orders/${booked.orderId}/status`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ status: 'Cancelado', reason: 'Cancelado a pedido do cliente' }).expect(200);
  await payment('refund', 200).expect(201);
  expect((await Order.findById(booked.orderId).lean())?.payment_status).toBe('refund_pending');
  const active = await request(app).get('/api/tenant/stores/loja-a/orders/active').set('Cookie', cookie).expect(200);
  expect(active.body.items.some((item: any) => item._id === String(booked.orderId))).toBe(true);
  await expect(f.book()).resolves.toHaveProperty('orderId');
  await payment('refund', 301).expect(409);
  await payment('refund', 300).expect(201);
  expect((await Order.findById(booked.orderId).lean())?.payment_status).toBe('refunded');
});

it('reschedules atomically with a reason and rejects stale updates and moves after production starts', async () => {
  const f = await preorderFixture();
  const booked = await f.book();
  const original = await Order.findById(booked.orderId).lean();
  const cookie = await tenantAdminCookie(objectId(f.tenantA._id));
  const body = { date: f.date, startsAt: `${f.date}T13:00:00.000Z`, expectedUpdatedAt: original!.updatedAt.toISOString(), reason: 'Novo horario combinado com o cliente' };
  const move = () => request(app).post(`/api/tenant/stores/loja-a/orders/${booked.orderId}/reschedule`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  await move().expect(200);
  await move().expect(409);
  await expect(f.book()).resolves.toHaveProperty('orderId');
  const changed = await Order.findById(booked.orderId).lean();
  expect(changed?.preorder.depositCents).toBe(500);
  expect(changed?.historico_status.at(-1).reason).toContain('Reagendado');
  await Order.updateOne({ _id: booked.orderId }, { $set: { status: 'Preparando' } });
  await move().expect(409);
});
it('persists a private preorder draft without changing public store operation or another tenant', async () => {
  const { tenantA, tenantB } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const before = await request(app).get('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).expect(200);
  expect(before.body.settings).not.toHaveProperty('preorderDraft');
  const saved = await request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({
    expectedSettingsUpdatedAt: before.body.settings.updatedAt,
    preorderDraft: { salesMode: 'scheduled_only', weeklySchedule: [{ weekday: 1, intervals: [{ start: '09:00', end: '12:00' }] }], dateOverrides: [{ date: '2026-12-25', intervals: [] }], maxOrdersPerDay: 5 },
  }).expect(200);
  expect(saved.body.settings.preorderDraft).toMatchObject({ salesMode: 'scheduled_only', minLeadMinutes: 2880, maxOrdersPerDay: 5 });
  expect(saved.body.settings.is_open).toBe(true);
  const reloaded = await request(app).get('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).expect(200);
  expect(reloaded.body.settings.preorderDraft).toEqual(saved.body.settings.preorderDraft);
  expect((await StoreSettings.findOne({ tenantId: tenantB._id }).lean())?.preorderDraft).toBeUndefined();
  const publicStore = await request(app).get('/api/public/stores/loja-a/store').expect(200);
  expect(JSON.stringify(publicStore.body)).not.toContain('preorderDraft');
  await request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ nome_loja: 'Novo nome' }).expect(200);
  expect((await StoreSettings.findOne({ tenantId: tenantA._id }).lean())?.preorderDraft).toEqual(saved.body.settings.preorderDraft);
});

it('rejects invalid and stale preorder drafts, including missing version tokens', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const before = await request(app).get('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).expect(200);
  const save = (body: object) => request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  await save({ preorderDraft: {} }).expect(400);
  await save({ expectedSettingsUpdatedAt: before.body.settings.updatedAt, preorderDraft: { maxOrdersPerDay: 0 } }).expect(400);
  await save({ expectedSettingsUpdatedAt: before.body.settings.updatedAt, preorderDraft: { dateOverrides: [{ date: '2026-02-30', intervals: [] }] } }).expect(400);
  await save({ expectedSettingsUpdatedAt: before.body.settings.updatedAt, preorderDraft: { salesMode: 'scheduled_only' } }).expect(200);
  await save({ expectedSettingsUpdatedAt: before.body.settings.updatedAt, preorderDraft: { salesMode: 'both' } }).expect(409);
  expect((await StoreSettings.findOne({ tenantId: tenantA._id }).lean())?.preorderDraft.salesMode).toBe('scheduled_only');
});

it('protects preorder drafts with tenant authorization, write permissions and CSRF', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  await request(app).get('/api/tenant/stores/loja-b/settings').set('Cookie', cookie).expect(403);
  await request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).send({ preorderDraft: {} }).expect(403);
  await TenantMembership.updateOne({ tenantId: tenantA._id }, { $set: { role: 'tenant_operator' } });
  await request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ preorderDraft: {}, expectedSettingsUpdatedAt: null }).expect(403);
  expect((await StoreSettings.findOne({ tenantId: tenantA._id }).lean())?.preorderDraft).toBeUndefined();
});

const mapDraft = () => ({
  storeLocation: { latitude: -22.47, longitude: -44.45, confirmed: true, addressKey: '27580000|rua um|1|centro|itatiaia|rj' },
  regions: [{ name: 'Area', sourceType: 'polygon', geometry: { type: 'Polygon', coordinates: [[[-44.46, -22.48], [-44.44, -22.48], [-44.44, -22.46], [-44.46, -22.46], [-44.46, -22.48]]] }, feeCents: 700, priority: 0 }],
});

it('saves product preorder rules privately, preserves omitted rules and restores inheritance', async () => {
  const { tenantA, tenantB, productA } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const save = (body: object) => request(app).put(`/api/tenant/stores/loja-a/products/${productA._id}`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  const saved = await save({ expectedUpdatedAt: productA.updatedAt?.toISOString(), preorderDraft: { availability: 'scheduled_only', minLeadMinutes: 4320 } }).expect(200);
  expect(saved.body.product.preorderDraft).toEqual({ availability: 'scheduled_only', minLeadMinutes: 4320 });
  expect(saved.body.product.controlar_estoque).toBe(true);
  expect(saved.body.product.estoque).toBe(2);
  const admin = await request(app).get('/api/tenant/stores/loja-a/products').set('Cookie', cookie).expect(200);
  expect(admin.body.items.find((item: { _id: string }) => item._id === productA._id.toString()).preorderDraft).toEqual(saved.body.product.preorderDraft);
  for (const endpoint of ['store', 'catalog', `products/${productA._id}`]) {
    const result = await request(app).get(`/api/public/stores/loja-a/${endpoint}`).expect(200);
    expect(JSON.stringify(result.body)).not.toContain('preorderDraft');
    expect(JSON.stringify(result.body)).toContain(productA._id.toString());
  }
  expect((await Product.findOne({ tenantId: tenantB._id }).lean())?.preorderDraft).toBeUndefined();
  const renamed = await save({ nome: 'Bolo artesanal' }).expect(200);
  expect(renamed.body.product.preorderDraft).toEqual(saved.body.product.preorderDraft);
  const restored = await save({ expectedUpdatedAt: renamed.body.product.updatedAt, preorderDraft: {} }).expect(200);
  expect(restored.body.product.preorderDraft).toEqual({ availability: 'inherit', minLeadMinutes: null });
});

it('validates product preorder drafts and prevents stale or unauthorized updates', async () => {
  const { tenantA, productA } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const save = (body: object) => request(app).put(`/api/tenant/stores/loja-a/products/${productA._id}`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  const expectedUpdatedAt = productA.updatedAt?.toISOString();
  await save({ preorderDraft: {} }).expect(400);
  for (const preorderDraft of [{ minLeadMinutes: -1 }, { minLeadMinutes: 0.5 }, { minLeadMinutes: 525601 }, { availability: 'invalid' }, { injected: true }]) {
    await save({ expectedUpdatedAt, preorderDraft }).expect(400);
  }
  await save({ expectedUpdatedAt, preorderDraft: { minLeadMinutes: 0 } }).expect(200);
  await save({ expectedUpdatedAt, preorderDraft: { minLeadMinutes: 10 } }).expect(409);
  await request(app).put(`/api/tenant/stores/loja-a/products/${productA._id}`).set('Cookie', cookie).send({ preorderDraft: {} }).expect(403);
  await request(app).put(`/api/tenant/stores/loja-b/products/${productA._id}`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ preorderDraft: {} }).expect(403);
  await TenantMembership.updateOne({ tenantId: tenantA._id }, { $set: { role: 'tenant_operator' } });
  await save({ expectedUpdatedAt, preorderDraft: {} }).expect(403);
  expect((await Product.findById(productA._id).lean())?.preorderDraft).toEqual({ availability: 'inherit', minLeadMinutes: 0 });
});

it('creates product and combo preorder drafts without requiring inventory or changing legacy defaults', async () => {
  const { tenantA, productA } = await seed();
  const cookie = await tenantAdminCookie(objectId(tenantA._id));
  const create = (body: object) => request(app).post('/api/tenant/stores/loja-a/products').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  const legacy = await create({ nome: 'Brownie', preco: 12 }).expect(201);
  expect(legacy.body.product.preorderDraft).toMatchObject({ availability: 'immediate_only' });
  const custom = await create({ nome: 'Bolo personalizado', preco: 120, preorderDraft: { availability: 'scheduled_only' } }).expect(201);
  expect(custom.body.product.controlar_estoque).toBe(false);
  expect(custom.body.product.preorderDraft).toEqual({ availability: 'scheduled_only', minLeadMinutes: null });
  const combo = await create({ nome: 'Kit festa', tipo: 'combo', combo_mode: 'fixed', combo_preco_base_centavos: 12000, combo_itens_fixos: [{ produtoId: productA._id.toString(), quantidade: 2 }], preorderDraft: { availability: 'both', minLeadMinutes: 2880 } }).expect(201);
  expect(combo.body.product.preorderDraft).toEqual({ availability: 'both', minLeadMinutes: 2880 });
  expect(combo.body.product.controlar_estoque).toBe(false);
  const updated = await request(app).put(`/api/tenant/stores/loja-a/products/${combo.body.product._id}`).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf')
    .send({ expectedUpdatedAt: combo.body.product.updatedAt, preorderDraft: { availability: 'scheduled_only', minLeadMinutes: 4320 } }).expect(200);
  expect(updated.body.product.preorderDraft.minLeadMinutes).toBe(4320);
  await expect(Product.updateOne({ _id: custom.body.product._id }, { $set: { preorderDraft: { minLeadMinutes: -1 } } }, { runValidators: true })).rejects.toThrow();
});

it('credits only the loyalty points promised when each order was created', async () => {
  const { tenantA, productA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const customer = await User.create({
    tenantId: tenantA._id,
    nome: 'Cliente Fidelidade',
    telefone: '24999997777',
    normalizedPhone: '+5524999997777',
    pontos: 0,
  });
  const commonOrder = {
    tenantId: tenantA._id,
    usuarioId: customer._id,
    cliente: { nome: customer.nome, telefone: customer.telefone, endereco: 'Retirada' },
    itens: [{ produtoId: productA._id, nome: productA.nome, quantidade: 1, preco_unitario: 10, subtotal: 10 }],
    total: 10,
    total_centavos: 1000,
    metodo_pagamento: 'pix',
    tipo_entrega: 'pickup',
    status: 'Pendente',
    historico_status: [{ status: 'Pendente' }],
  };
  const disabledOrder = await Order.create({
    ...commonOrder,
    orderNumber: 701,
    loyalty_enabled_at_checkout: false,
    loyalty_points_per_real_snapshot: 0,
    loyalty_points_expected: 0,
  });

  await StoreSettings.updateOne({ tenantId: tenantA._id }, { $set: { fidelidade_ativa: true, pontos_por_real: 2 } });
  await request(app)
    .patch(`/api/tenant/stores/loja-a/orders/${disabledOrder._id}/status`)
    .set('Cookie', cookie)
    .set('x-csrf-token', 'tenant-test-csrf')
    .send({ status: 'Entregue' })
    .expect(200);
  expect((await User.findById(customer._id).lean())?.pontos).toBe(0);

  const enabledOrder = await Order.create({
    ...commonOrder,
    orderNumber: 702,
    loyalty_enabled_at_checkout: true,
    loyalty_points_per_real_snapshot: 2,
    loyalty_points_expected: 20,
  });
  await StoreSettings.updateOne({ tenantId: tenantA._id }, { $set: { fidelidade_ativa: false } });
  await request(app)
    .patch(`/api/tenant/stores/loja-a/orders/${enabledOrder._id}/status`)
    .set('Cookie', cookie)
    .set('x-csrf-token', 'tenant-test-csrf')
    .send({ status: 'Entregue' })
    .expect(200);

  expect((await User.findById(customer._id).lean())?.pontos).toBe(20);
  expect(await Order.findById(disabledOrder._id).lean()).toMatchObject({ pontos_creditados: 0, loyaltyCreditApplied: true });
  expect(await Order.findById(enabledOrder._id).lean()).toMatchObject({ pontos_creditados: 20, loyaltyCreditApplied: true });
});

it('unifies settings/map publication, retains prior readers for 24h, and clears empty maps', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const save = (body: object) => request(app).put('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  const first = await save({ ...mapAddress, tipo_taxa_entrega: 'bairro_regiao', deliveryRegions: mapDraft() }).expect(200);
  const firstId = first.body.settings.delivery_regions_publication;
  expect(firstId).toBeTruthy();
  expect(await DeliveryRegion.findOne({ publicationId: firstId }).lean()).not.toHaveProperty('expiresAt');
  const second = await save({ nome_loja: 'Nova Loja', deliveryRegions: mapDraft() }).expect(200);
  expect(second.body.settings.nome_loja).toBe('Nova Loja');
  expect(second.body.settings.delivery_regions_publication).not.toBe(firstId);
  const previous = await DeliveryRegion.findOne({ publicationId: firstId }).lean();
  expect(previous?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 23 * 60 * 60_000);
  expect(await DeliveryRegion.findOne({ publicationId: second.body.settings.delivery_regions_publication }).lean()).not.toHaveProperty('expiresAt');
  const cleared = await save({ deliveryRegions: { storeLocation: null, regions: [] } }).expect(200);
  expect(cleared.body.settings.delivery_regions_publication).toBe('');
  expect(cleared.body.settings.localizacao_loja).toBeNull();
  const get = await request(app).get('/api/tenant/stores/loja-a/delivery-regions').set('Cookie', cookie).expect(200);
  expect(get.body).toMatchObject({ publicationId: null, regions: [], storeLocation: null });
  await request(app).put('/api/tenant/stores/loja-a/delivery-regions').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(mapDraft()).expect(404);
});

it('rejects stale map addresses and invalid submitted estimates without touching settings/publication', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const save = (body: object) => request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  await save({ ...mapAddress, deliveryRegions: mapDraft() }).expect(200);
  const before = await StoreSettings.findOne({ tenantId: tenantA._id }).lean();
  for (const field of ['cep_loja', 'rua_loja', 'numero_loja', 'bairro_loja', 'cidade_loja', 'estado_loja']) {
    const result = await save({ [field]: field === 'estado_loja' ? 'SP' : 'Outro', deliveryRegions: mapDraft() }).expect(400);
    expect(result.body.error.code).toBe('DELIVERY_LOCATION_ADDRESS_MISMATCH');
  }
  const invalid = await save({ prazo_entrega_modo: 'preparo_deslocamento', tempo_preparo_min: 100, tempo_preparo_max: 200, tempo_deslocamento_min: 5, tempo_deslocamento_max: 10,
    deliveryRegions: { ...mapDraft(), regions: mapDraft().regions.map((region) => ({ ...region, deliveryTimeMin: 1200, deliveryTimeMax: 1300 })) } }).expect(400);
  expect(invalid.body.error.code).toBe('INVALID_DELIVERY_ESTIMATE');
  expect(await StoreSettings.findOne({ tenantId: tenantA._id }).lean()).toEqual(before);
  expect(await DeliveryRegion.countDocuments({ tenantId: tenantA._id })).toBe(1);
  // The new estimate is checked against the submitted replacement, not the old map.
  await save({ prazo_entrega_modo: 'preparo_deslocamento', tempo_preparo_min: 100, tempo_preparo_max: 200, tempo_deslocamento_min: 5, tempo_deslocamento_max: 10,
    deliveryRegions: { ...mapDraft(), regions: mapDraft().regions.map((region) => ({ ...region, deliveryTimeMin: 10, deliveryTimeMax: 20 })) } }).expect(200);
});

it('rejects stale settings versions before staging a map while allowing legacy clients', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const save = (body: object) => request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  const first = await save({ ...mapAddress, deliveryRegions: mapDraft() }).expect(200);
  const version = first.body.settings.updatedAt;
  const current = await save({ nome_loja: 'Current', expectedSettingsUpdatedAt: version }).expect(200);
  expect(current.body.settings).not.toHaveProperty('expectedSettingsUpdatedAt');
  const before = await StoreSettings.findOne({ tenantId: tenantA._id }).lean();
  const regionsBefore = await DeliveryRegion.find({ tenantId: tenantA._id }).lean();
  for (const expectedSettingsUpdatedAt of [version, null]) {
    const stale = await save({ nome_loja: 'Stale', deliveryRegions: mapDraft(), expectedSettingsUpdatedAt }).expect(409);
    expect(stale.body.error.code).toBe('SETTINGS_CONFLICT');
    expect(await StoreSettings.findOne({ tenantId: tenantA._id }).lean()).toEqual(before);
    expect(await DeliveryRegion.find({ tenantId: tenantA._id }).lean()).toEqual(regionsBefore);
  }
  await save({ nome_loja: 'Fresh', expectedSettingsUpdatedAt: current.body.settings.updatedAt }).expect(200);
  await save({ nome_loja: 'Legacy client' }).expect(200);
});

it('requires reconfirmation only for actual address changes with preserved active regions', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const save = (body: object) => request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  await save({ ...mapAddress, tipo_taxa_entrega: 'bairro_regiao', deliveryRegions: mapDraft() }).expect(200);
  const before = await StoreSettings.findOne({ tenantId: tenantA._id }).lean();
  const regionsBefore = await DeliveryRegion.find({ tenantId: tenantA._id }).lean();
  for (const field of Object.keys(mapAddress)) {
    const result = await save({ nome_loja: 'Must not save', [field]: field === 'estado_loja' ? 'SP' : 'Outro' }).expect(400);
    expect(result.body.error.code).toBe('DELIVERY_LOCATION_ADDRESS_MISMATCH');
    expect(await StoreSettings.findOne({ tenantId: tenantA._id }).lean()).toEqual(before);
    expect(await DeliveryRegion.find({ tenantId: tenantA._id }).lean()).toEqual(regionsBefore);
  }
  await save({ nome_loja: 'Unrelated' }).expect(200);
  const unchanged = await save({ ...mapAddress, cep_loja: '27580000', rua_loja: '  RUA   UM  ' }).expect(200);
  expect(unchanged.body.settings.delivery_regions_publication).toBe(before?.delivery_regions_publication);
  const reconfirmed = mapDraft();
  reconfirmed.storeLocation.addressKey = '27580000|rua um|2|centro|itatiaia|rj';
  await save({ ...mapAddress, numero_loja: '2', deliveryRegions: reconfirmed }).expect(200);
  await save({ deliveryRegions: { ...reconfirmed, regions: reconfirmed.regions.map((region) => ({ ...region, active: false })) } }).expect(200);
  await save({ numero_loja: '3' }).expect(200);
  await save({ deliveryRegions: { storeLocation: null, regions: [] } }).expect(200);
  await save({ numero_loja: '4' }).expect(200);
});

it('preserves inactive map drafts without a confirmed location but validates reactivation', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const save = (body: object) => request(app).put('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  const inactive = { storeLocation: null, regions: mapDraft().regions.map((region) => ({ ...region, active: false })) };
  const result = await save({ ...mapAddress, tipo_taxa_entrega: 'bairro_regiao', deliveryRegions: inactive }).expect(200);
  expect(result.body.settings.delivery_regions_active_count).toBe(0);
  const stored = await DeliveryRegion.find({ tenantId: tenantA._id, publicationId: result.body.settings.delivery_regions_publication }).lean();
  expect(stored).toHaveLength(1);
  expect(stored[0].active).toBe(false);
  await save({ deliveryRegions: { ...inactive, regions: inactive.regions.map((region) => ({ ...region, active: true })) } }).expect(400);
});

it('rolls back activation and settings on a database write failure while staged docs expire', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const save = (body: object) => request(app).put('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  await save({ ...mapAddress, deliveryRegions: mapDraft() }).expect(200);
  const before = await StoreSettings.findOne({ tenantId: tenantA._id }).lean();
  vi.spyOn(StoreSettings, 'findOneAndUpdate').mockImplementationOnce(() => { throw new Error('injected write failure'); });
  await save({ nome_loja: 'Must not save', deliveryRegions: mapDraft() }).expect(500);
  expect(await StoreSettings.findOne({ tenantId: tenantA._id }).lean()).toEqual(before);
  const docs = await DeliveryRegion.find({ tenantId: tenantA._id }).lean();
  expect(docs).toHaveLength(2);
  expect(docs.find((doc) => doc.publicationId === before?.delivery_regions_publication)).not.toHaveProperty('expiresAt');
  expect(docs.find((doc) => doc.publicationId !== before?.delivery_regions_publication)?.expiresAt).toBeInstanceOf(Date);
});

it.each(['bairro', 'regiao'])('keeps raw legacy %s on unrelated saves but rejects it as a submitted mode', async (mode) => {
  const { tenantA } = await seed();
  await StoreSettings.collection.updateOne({ tenantId: tenantA._id }, { $set: { tipo_taxa_entrega: mode } });
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const raw = await request(app).get('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).expect(200);
  expect(raw.body.settings.tipo_taxa_entrega).toBe(mode);
  const saved = await request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ nome_loja: 'Unrelated' }).expect(200);
  expect(saved.body.settings.tipo_taxa_entrega).toBe(mode);
  await request(app).put('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send({ tipo_taxa_entrega: mode }).expect(400);
  const publicStore = await request(app).get('/api/public/stores/loja-a/store').expect(200);
  expect(publicStore.body.settings.tipo_taxa_entrega).toBe('bairro_regiao');
});

it.each(['bairro', 'regiao'])('does not activate dormant rules when converting legacy %s via PATCH', async (mode) => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const save = (body: object) => request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  await save({ ...mapAddress, deliveryRegions: mapDraft(), taxas_bairros: [{ nome: 'Centro', valor: 1 }], taxa_bairro_padrao: 2, bloquear_bairros_nao_atendidos: false }).expect(200);
  await StoreSettings.collection.updateOne({ tenantId: tenantA._id }, { $set: { tipo_taxa_entrega: mode } });
  if (mode === 'regiao') {
    const publicStore = await request(app).get('/api/public/stores/loja-a/store').expect(200);
    expect(publicStore.body.settings).toMatchObject({ tipo_taxa_entrega: 'bairro_regiao', taxas_bairros: [], taxa_bairro_padrao: null, bloquear_bairros_nao_atendidos: true });
    expect(await StoreSettings.findOne({ tenantId: tenantA._id }).lean()).toMatchObject({ tipo_taxa_entrega: 'regiao', taxa_bairro_padrao: 2, bloquear_bairros_nao_atendidos: false });
  }
  const converted = await save({ tipo_taxa_entrega: 'bairro_regiao' }).expect(200);
  const settings = converted.body.settings;
  if (mode === 'bairro') {
    expect(settings.delivery_regions_publication).toBeTruthy();
    expect(settings.delivery_regions_active_count).toBe(0);
    expect(settings.taxas_bairros).toHaveLength(1);
    const preserved = await DeliveryRegion.find({ tenantId: tenantA._id, publicationId: settings.delivery_regions_publication }).lean();
    expect(preserved).toHaveLength(1);
    expect(preserved[0].active).toBe(false);
    expect(preserved[0]).not.toHaveProperty('expiresAt');
  } else {
    expect(settings.taxas_bairros).toEqual([]);
    expect(settings.taxa_bairro_padrao).toBeNull();
    expect(settings.bloquear_bairros_nao_atendidos).toBe(true);
    expect(settings.delivery_regions_publication).toBeTruthy();
  }
});

it('counts only active map rules and exposes inactive drafts without making them available publicly', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const saved = await request(app).put('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf')
    .send({ ...mapAddress, delivery_regions_active_count: 42, deliveryRegions: { ...mapDraft(), regions: mapDraft().regions.map((region) => ({ ...region, active: false })) } }).expect(200);
  expect(saved.body.settings.delivery_regions_active_count).toBe(0);
  expect(saved.body.settings.delivery_regions_publication).toBeTruthy();
  const publicStore = await request(app).get('/api/public/stores/loja-a/store').expect(200);
  expect(publicStore.body.settings).toMatchObject({ delivery_regions_active_count: 0 });
  expect(await DeliveryRegion.countDocuments({ tenantId: tenantA._id })).toBe(1);
  await request(app).patch('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf')
    .send({ taxa_bairro_padrao: '', bloquear_bairros_nao_atendidos: false }).expect(400);
});

it('rejects a stale save rather than overwriting a concurrently published settings generation', async () => {
  const { tenantA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const save = (body: object) => request(app).put('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf').send(body);
  await save({ ...mapAddress, deliveryRegions: mapDraft() }).expect(200);
  const before = await StoreSettings.findOne({ tenantId: tenantA._id }).lean();
  const insert = DeliveryRegion.insertMany.bind(DeliveryRegion);
  let winningPublication = '';
  vi.spyOn(DeliveryRegion, 'insertMany').mockImplementationOnce((async (...args: Parameters<typeof DeliveryRegion.insertMany>) => {
    const winner = await save({ nome_loja: 'Concurrent winner', deliveryRegions: mapDraft() }).expect(200);
    winningPublication = winner.body.settings.delivery_regions_publication;
    return insert(...args);
  }) as typeof DeliveryRegion.insertMany);
  const rejected = await save({ nome_loja: 'Stale loser', deliveryRegions: mapDraft() }).expect(409);
  expect(rejected.body.error.code).toBe('SETTINGS_CONFLICT');
  expect(await StoreSettings.findOne({ tenantId: tenantA._id }).lean()).toMatchObject({ nome_loja: 'Concurrent winner', delivery_regions_publication: winningPublication });
  expect(await DeliveryRegion.findOne({ publicationId: winningPublication }).lean()).not.toHaveProperty('expiresAt');
  expect(await DeliveryRegion.findOne({ publicationId: before?.delivery_regions_publication }).lean()).toHaveProperty('expiresAt');
});

it.each([
  '/api/admin/produtos',
  '/api/produtos',
  '/api/categorias',
  '/api/pedidos',
  '/api/configuracoes/publica',
  '/api/blocos_home',
  '/api/geolocalizacao',
])('nao expoe o endpoint global legado %s', async (path) => {
  const response = await request(app).get(path).expect(404);
  expect(response.body.error.code).toBe('NOT_FOUND');
});

it('historico, relatorios e alertas de estoque respeitam o tenant e os snapshots do pedido', async () => {
  const { tenantA, tenantB, productA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  await Product.findByIdAndUpdate(productA._id, { estoque: 1, estoque_minimo: 2 });
  const createdAt = new Date('2026-08-10T15:00:00.000Z');
  const deliveredAt = new Date('2026-08-10T15:30:00.000Z');
  const baseOrder = {
    cliente: { nome: 'Cliente Relatorio', telefone: '24999990000', endereco: 'Retirada' },
    itens: [{ produtoId: productA._id, nome: 'Produto Historico', categoria_nome: 'Categoria Historica', quantidade: 2, preco_unitario: 10, preco_unitario_centavos: 1000, subtotal: 20, subtotal_centavos: 2000 }],
    total: 20,
    total_centavos: 2000,
    frete: 0,
    frete_centavos: 0,
    metodo_pagamento: 'pix',
    tipo_entrega: 'pickup',
    createdAt,
  };
  await Order.create({ ...baseOrder, tenantId: tenantA._id, orderNumber: 101, status: 'Entregue', historico_status: [{ status: 'Pendente', data: createdAt }, { status: 'Preparando', data: new Date('2026-08-10T15:05:00.000Z') }, { status: 'Entregue', data: deliveredAt }] });
  await Order.create({ ...baseOrder, tenantId: tenantA._id, orderNumber: 102, status: 'Cancelado', metodo_pagamento: 'meal_voucher', cliente: { ...baseOrder.cliente, nome: 'Cliente Cancelado' } });
  await Order.create({ ...baseOrder, tenantId: tenantB._id, orderNumber: 101, status: 'Entregue', cliente: { ...baseOrder.cliente, nome: 'Outro Tenant' } });

  const history = await request(app).get('/api/tenant/stores/loja-a/orders/history?from=2026-08-10&to=2026-08-10&limit=1').set('Cookie', cookie).expect(200);
  expect(history.body.pagination).toMatchObject({ page: 1, limit: 1, total: 2, pages: 2 });
  const csv = await request(app).get('/api/tenant/stores/loja-a/orders/history/export.csv?from=2026-08-10&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(csv.text).toContain('Cliente Relatorio');
  expect(csv.text).toContain('Cliente Cancelado');
  expect(csv.text).toContain('Vale-refeição');
  expect(csv.text).not.toContain('meal_voucher');
  expect(csv.text).not.toContain('Outro Tenant');

  const summary = await request(app).get('/api/tenant/stores/loja-a/reports/summary?from=2026-08-10&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(summary.body.metrics).toMatchObject({ orders: 2, validOrders: 1, cancelled: 1, revenue: 20, averageOrder: 20 });
  expect(summary.body.payments).toEqual([expect.objectContaining({ method: 'pix', orders: 1, total: 20 })]);

  const products = await request(app).get('/api/tenant/stores/loja-a/reports/products?from=2026-08-10&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(products.body.products).toEqual([expect.objectContaining({ name: 'Produto Historico', category: 'Categoria Historica', units: 2, revenue: 20 })]);

  const operation = await request(app).get('/api/tenant/stores/loja-a/reports/operation?from=2026-08-10&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(operation.body.metrics).toMatchObject({ averageToPrepareMinutes: 5, averagePreparationMinutes: 25, averageTotalMinutes: 30, cancellationRate: 50 });

  const dashboard = await request(app).get('/api/tenant/stores/loja-a/dashboard').set('Cookie', cookie).expect(200);
  expect(dashboard.body.inventory.lowStockCount).toBe(1);
  expect(dashboard.body.inventory.lowStockProducts[0].nome).toBe('Produto A');
});

it('inteligencia comercial, comparativos e exportacoes permanecem isolados por tenant', async () => {
  const { tenantA, tenantB, productA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const customerA = await User.create({ tenantId: tenantA._id, nome: 'Cliente Valioso', telefone: '24999991111', normalizedPhone: '5524999991111', email: 'cliente@a.test', senha: 'hash', pontos: 80 });
  const customerB = await User.create({ tenantId: tenantB._id, nome: 'Cliente Outro Tenant', telefone: '24999992222', normalizedPhone: '5524999992222', senha: 'hash', pontos: 999 });
  await Coupon.create({ tenantId: tenantA._id, codigo: 'A10', normalizedCode: 'A10', tipo: 'porcentagem', valor: 10, usos_restantes: -1 });
  const item = { produtoId: productA._id, nome: 'Produto A', categoria_nome: 'Categoria A', quantidade: 1, preco_unitario: 18, preco_unitario_centavos: 1800, subtotal: 18, subtotal_centavos: 1800, resgatado: true, pontos_resgate: 100, valor_resgate_centavos: 1000 };
  const common = { cliente: { nome: 'Cliente Valioso', telefone: '24999991111', endereco: 'Retirada' }, itens: [item], total: 18, total_centavos: 1800, frete: 0, frete_centavos: 0, metodo_pagamento: 'pix', tipo_entrega: 'pickup', status: 'Entregue' };
  await Order.create({ ...common, tenantId: tenantA._id, usuarioId: customerA._id, orderNumber: 201, createdAt: new Date('2026-08-10T14:00:00Z'), cupom_codigo: 'A10', desconto_cupom: 2, pontos_creditados: 18, pontos_utilizados: 100 });
  await Order.create({ ...common, tenantId: tenantA._id, usuarioId: customerA._id, orderNumber: 200, createdAt: new Date('2026-08-09T14:00:00Z'), total: 10, total_centavos: 1000, itens: [{ ...item, subtotal: 10, subtotal_centavos: 1000, resgatado: false }] });
  await Order.create({ ...common, tenantId: tenantB._id, usuarioId: customerB._id, orderNumber: 201, createdAt: new Date('2026-08-10T14:00:00Z'), total: 999, total_centavos: 99900 });

  const customers = await request(app).get('/api/tenant/stores/loja-a/customers?from=2026-08-01&to=2026-08-10&segment=valuable').set('Cookie', cookie).expect(200);
  expect(customers.body.items).toHaveLength(1);
  expect(customers.body.items[0]).toMatchObject({ nome: 'Cliente Valioso', total_pedidos: 2, total_gasto: 28 });
  expect(customers.body.items[0]).not.toHaveProperty('senha');
  expect(customers.body.summary).toMatchObject({ buyers: 1, recurring: 1, newCustomers: 1 });

  const customerCsv = await request(app).get('/api/tenant/stores/loja-a/customers/export.csv?from=2026-08-01&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(customerCsv.text).toContain('Cliente Valioso');
  expect(customerCsv.text).not.toContain('Cliente Outro Tenant');
  expect(customerCsv.text).not.toContain('hash');

  const marketing = await request(app).get('/api/tenant/stores/loja-a/reports/marketing?from=2026-08-10&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(marketing.body.coupons[0].analytics).toMatchObject({ uses: 1, customers: 1, revenue: 18, discounts: 2 });
  expect(marketing.body.loyalty).toMatchObject({ pointsGenerated: 18, pointsRedeemed: 100, redemptions: 1, customersWithBalance: 1, customersWhoRedeemed: 1 });
  expect(marketing.body.loyalty.topRedeemedProducts[0]).toMatchObject({ name: 'Produto A', units: 1, points: 100, equivalentValue: 10 });

  const summary = await request(app).get('/api/tenant/stores/loja-a/reports/summary?from=2026-08-10&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(summary.body.previous).toMatchObject({ revenue: 10, validOrders: 1 });
  expect(summary.body.comparisons.revenue).toMatchObject({ state: 'available', favorable: true });

  const closingCsv = await request(app).get('/api/tenant/stores/loja-a/reports/summary/export.csv?from=2026-08-10&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(closingCsv.text).toContain('Faturamento');
  expect(closingCsv.text).not.toContain('999,00');
  const productsCsv = await request(app).get('/api/tenant/stores/loja-a/reports/products/export.csv?from=2026-08-10&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(productsCsv.text).toContain('Produto A');
  const couponCsv = await request(app).get('/api/tenant/stores/loja-a/reports/marketing/export.csv?from=2026-08-10&to=2026-08-10').set('Cookie', cookie).expect(200);
  expect(couponCsv.text).toContain('A10');
});

it('operacoes administrativas permanecem isoladas em todos os dominios tenant', async () => {
  const { tenantA, tenantB, productA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const mutate = (method: 'post' | 'put' | 'patch' | 'delete', path: string) => request(app)[method](path).set('Cookie', cookie).set('x-csrf-token', 'tenant-test-csrf');

  const products = await request(app).get('/api/tenant/stores/loja-a/products').set('Cookie', cookie).expect(200);
  expect(products.body.items.map((item: any) => item.nome)).toEqual(['Produto A']);
  const createdProduct = await mutate('post', '/api/tenant/stores/loja-a/products').send({ nome: 'Produto Novo', descricao: 'Somente A', preco: 12, categoriaId: null }).expect(201);
  expect(await Product.exists({ _id: createdProduct.body.product._id, tenantId: tenantB._id })).toBeNull();
  await mutate('put', `/api/tenant/stores/loja-a/products/${createdProduct.body.product._id}`).send({ descricao: 'Editado pela loja A', preco: 13 }).expect(200);
  await mutate('patch', `/api/tenant/stores/loja-a/products/${createdProduct.body.product._id}/toggle-active`).expect(200);
  await mutate('patch', `/api/tenant/stores/loja-a/products/${createdProduct.body.product._id}/toggle-sold-out`).expect(200);

  const category = await mutate('post', '/api/tenant/stores/loja-a/categories').send({ nome: 'Nova categoria', descricao: 'Tenant A' }).expect(201);
  const temporaryCategory = await mutate('post', '/api/tenant/stores/loja-a/categories').send({ nome: 'Categoria temporaria' }).expect(201);
  await mutate('put', `/api/tenant/stores/loja-a/categories/${temporaryCategory.body.category._id}`).send({ descricao: 'Atualizada' }).expect(200);
  await mutate('delete', `/api/tenant/stores/loja-a/categories/${temporaryCategory.body.category._id}`).expect(200);
  const structure = await request(app).get('/api/tenant/stores/loja-a/catalog/structure').set('Cookie', cookie).expect(200);
  await mutate('put', '/api/tenant/stores/loja-a/catalog/structure').send({
    categories: structure.body.categories.map((item: any, index: number) => ({ id: item._id, ordem: index })),
    productOrders: [...structure.body.categories.flatMap((item: any) => item.produtos), ...structure.body.uncategorized].map((item: any, index: number) => ({ id: item._id, ordem_categoria: index, destaque: false, categoriaId: category.body.category._id })),
  }).expect(200);
  expect(String((await Product.findById(productA._id).lean())?.categoriaId)).toBe(category.body.category._id);
  await mutate('delete', `/api/tenant/stores/loja-a/products/${createdProduct.body.product._id}`).send({ email: `owner-${tenantA._id}@example.com`, senha: 'StrongPassword123' }).expect(200);

  await mutate('put', '/api/tenant/stores/loja-a/settings').send({ nome_loja: 'Loja A Atualizada', is_open: false, pagamento_pix: true, chave_pix: 'pix@loja-a.test', cupom_global_ativo: true, theme: { primaryColor: '#2563EB' } }).expect(200);
  expect((await StoreSettings.findOne({ tenantId: tenantA._id }).lean())?.nome_loja).toBe('Loja A Atualizada');
  expect((await StoreSettings.findOne({ tenantId: tenantB._id }).lean())?.nome_loja).toBe('Loja B');
  const settings = await request(app).get('/api/tenant/stores/loja-a/settings').set('Cookie', cookie).expect(200);
  expect(settings.body.settings.chave_pix).toBe('pix@loja-a.test');
  const publicStore = await request(app).get('/api/public/stores/loja-a/store').expect(200);
  expect(publicStore.body.settings.chave_pix).toBe('pix@loja-a.test');
  expect(publicStore.body.settings.theme).toMatchObject({ primaryColor: '#2563EB', primaryTextColor: '#ffffff' });
  expect(publicStore.body.settings.theme.primaryHoverColor).not.toBe('#047857');

  const homeBlock = await mutate('post', '/api/tenant/stores/loja-a/home-blocks').send({ titulo: 'Bloco A', descricao: 'Somente A', tipo_bloco: 'texto' }).expect(201);
  await mutate('put', `/api/tenant/stores/loja-a/home-blocks/${homeBlock.body.block._id}`).send({ titulo: 'Bloco A atualizado' }).expect(200);
  await mutate('put', '/api/tenant/stores/loja-a/home-blocks/reorder').send({ updates: [{ id: homeBlock.body.block._id, ordem: 3, ativo: true }] }).expect(200);
  expect(await HomeBlock.countDocuments({ tenantId: tenantA._id })).toBe(1);
  expect(await HomeBlock.countDocuments({ tenantId: tenantB._id })).toBe(0);
  await mutate('delete', `/api/tenant/stores/loja-a/home-blocks/${homeBlock.body.block._id}`).expect(200);

  const customerA = await User.create({ tenantId: tenantA._id, nome: 'Cliente A', telefone: '24999990001', normalizedPhone: '5524999990001', senha: 'hash', pontos: 2 });
  const customerB = await User.create({ tenantId: tenantB._id, nome: 'Cliente B', telefone: '24999990002', normalizedPhone: '5524999990002', senha: 'hash', pontos: 9 });
  await mutate('patch', `/api/tenant/stores/loja-a/customers/${customerA._id}/points`).send({ pontos: 25, reason: 'Ajuste de teste auditado' }).expect(200);
  await mutate('patch', `/api/tenant/stores/loja-a/customers/${customerB._id}/points`).send({ pontos: 30, reason: 'Tentativa entre lojas' }).expect(404);
  expect((await User.findById(customerB._id).lean())?.pontos).toBe(9);
  const customers = await request(app).get('/api/tenant/stores/loja-a/customers').set('Cookie', cookie).expect(200);
  expect(customers.body.items.map((item: any) => item.nome)).toEqual(['Cliente A']);

  const coupon = await mutate('post', '/api/tenant/stores/loja-a/coupons').send({ codigo: 'A10', tipo: 'porcentagem', valor: 10, minimo_pedido: 0, usos_restantes: -1 }).expect(201);
  expect(await Coupon.countDocuments({ tenantId: tenantA._id })).toBe(1);
  expect(await Coupon.countDocuments({ tenantId: tenantB._id })).toBe(0);
  const coupons = await request(app).get('/api/tenant/stores/loja-a/coupons').set('Cookie', cookie).expect(200);
  expect(coupons.body.items).toHaveLength(1);
  await mutate('delete', `/api/tenant/stores/loja-a/coupons/${coupon.body.coupon._id}`).expect(200);

  const orderA = await Order.create({ tenantId: tenantA._id, cliente: { nome: 'Cliente A', telefone: '24999990001', endereco: 'Retirada' }, itens: [{ produtoId: productA._id, nome: 'Produto A', quantidade: 1, preco_unitario: 10, subtotal: 10 }], total: 10, metodo_pagamento: 'pix', tipo_entrega: 'pickup' });
  const productB = await Product.findOne({ tenantId: tenantB._id });
  const orderB = await Order.create({ tenantId: tenantB._id, cliente: { nome: 'Cliente B', telefone: '24999990002', endereco: 'Retirada' }, itens: [{ produtoId: productB!._id, nome: 'Produto B', quantidade: 1, preco_unitario: 90, subtotal: 90 }], total: 90, metodo_pagamento: 'pix', tipo_entrega: 'pickup' });
  const orders = await request(app).get('/api/tenant/stores/loja-a/orders').set('Cookie', cookie).expect(200);
  expect(orders.body.items.map((item: any) => item._id)).toEqual([orderA._id.toString()]);
  await mutate('patch', `/api/tenant/stores/loja-a/orders/${orderA._id}/status`).send({ status: 'Preparando' }).expect(200);
  await mutate('patch', `/api/tenant/stores/loja-a/orders/${orderB._id}/status`).send({ status: 'Preparando' }).expect(404);
  const dashboard = await request(app).get('/api/tenant/stores/loja-a/dashboard').set('Cookie', cookie).expect(200);
  expect(dashboard.body.metrics.orders).toBe(1);
  const session = await request(app).get('/api/tenant/stores/loja-a/me').set('Cookie', cookie).expect(200);
  expect(session.body.tenant.slug).toBe('loja-a');

  const audit = await request(app).get('/api/tenant/stores/loja-a/audit').set('Cookie', cookie).expect(200);
  expect(audit.body.items.length).toBeGreaterThan(0);
  expect(await AuditLog.countDocuments({ tenantId: tenantB._id })).toBe(0);
});

it('catalogo publico nunca mistura tenants', async () => {
  await seed();
  const responseA = await request(app).get('/api/public/stores/loja-a/catalog').expect(200);
  const responseB = await request(app).get('/api/public/stores/loja-b/catalog').expect(200);
  expect(responseA.body.products.map((item: any) => item.nome)).toEqual(['Produto A']);
  expect(responseB.body.products.map((item: any) => item.nome)).toEqual(['Produto B']);
});

it('permite que o mesmo telefone tenha uma conta independente em cada loja', async () => {
  const { tenantA, tenantB } = await seed();
  await registerCustomer('loja-a', '24999997604', 'Cliente da Loja A');
  await registerCustomer('loja-b', '24999997604', 'Cliente da Loja B');

  const accounts = await User.find({ normalizedPhone: '+5524999997604' }).sort({ nome: 1 }).lean();
  expect(accounts).toHaveLength(2);
  expect(accounts.map((account) => String(account.tenantId)).sort()).toEqual([String(tenantA._id), String(tenantB._id)].sort());
});

it('admin da loja A recebe 403 ao consultar loja B', async () => {
  const { tenantA } = await seed();
  const account = await AdminAccount.create({ name: 'Admin A', email: 'admin-a@example.com', passwordHash: 'hash', active: true });
  await TenantMembership.create({ tenantId: tenantA._id, accountId: account._id, role: 'tenant_owner', active: true });
  const session = await AuthSession.create({ accountType: 'admin', accountId: account._id, tenantId: tenantA._id, refreshTokenHash: 'hash', expiresAt: new Date(Date.now() + 60_000) });
  const token = jwt.sign({ sid: session._id.toString(), sub: account._id.toString(), kind: 'admin', v: 0 }, process.env.JWT_SECRET!, { expiresIn: 60 });
  await request(app).get('/api/tenant/stores/loja-b/catalog').set('Cookie', `delivery_session=${token}`).expect(403);
});

it('recalcula preco, protege estoque, idempotencia e rastreio sem PII', async () => {
  const { productA } = await seed();
  const registration = await request(app).post('/api/customer/stores/loja-a/auth/register').send({ name: 'Cliente', phone: '24999999999', password: 'abc123', confirmPassword: 'abc123' }).expect(201);
  const cookies = Array.isArray(registration.headers['set-cookie']) ? registration.headers['set-cookie'] : [registration.headers['set-cookie']];
  const csrf = cookies.map((value: string) => value.split(';')[0]).find((value: string) => value.startsWith('delivery_csrf_customer='))!.split('=')[1];
  const payload = { items: [{ productId: productA._id.toString(), quantity: 1, options: [], price: 1 }], deliveryType: 'pickup', paymentMethod: 'pix' };
  const key = '1234567890abcdef';
  const create = () => request(app).post('/api/customer/stores/loja-a/orders').set('Cookie', cookies).set('x-csrf-token', csrf).set('Idempotency-Key', key).send(payload);
  const first = await create().expect(201);
  expect(first.body.totalCents).toBe(1000);
  const repeated = await create().expect(201);
  expect(repeated.body.orderId).toBe(first.body.orderId);
  const tracking = await request(app).get(`/api/customer/stores/loja-a/tracking/${first.body.trackingToken}`).expect(200);
  expect(JSON.stringify(tracking.body)).not.toContain('24999999999');
  expect(JSON.stringify(tracking.body)).not.toContain('Cliente');
  const product = await Product.findById(productA._id).lean();
  expect(product?.estoque).toBe(1);
  expect((await Order.findById(first.body.orderId).lean())?.usuarioId).toBeTruthy();
});

it('identifica cadastro ou login sem expor PII e mantem contas isoladas por tenant', async () => {
  await seed();
  const missing = await request(app).post('/api/customer/stores/loja-a/auth/identify').send({ phone: '24999991111' }).expect(200);
  expect(missing.body.needsRegistration).toBe(true);
  expect(missing.body.phone).toBe('24999991111');

  // Registrar cliente via registerFast
  const registered = await request(app).post('/api/customer/stores/loja-a/auth/register-fast').send({ name: 'Jeferson Lima', phone: '24999991111', nascimento: '24/02/1994' }).expect(201);
  expect(registered.body.authenticated).toBe(true);
  expect(registered.body.user.nome).toBe('Jeferson Lima');
  expect(registered.body.user.hasPassword).toBe(false);

  // Agora identify deve reconhecer o usuario cadastrado
  const existing = await request(app).post('/api/customer/stores/loja-a/auth/identify').send({ phone: '24999991111' }).expect(200);
  expect(existing.body.authenticated).toBe(true);
  expect(existing.body.user).toHaveProperty('telefone');
  expect(existing.body.user).not.toHaveProperty('senha');
  expect(existing.body.user.canCreatePassword).toBe(false);
  const firstPassword = (response: typeof registered, slug = 'loja-a') => {
    const cookies = responseCookies(response);
    return request(app).post(`/api/customer/stores/${slug}/auth/password/first`).set('Cookie', cookies).set('x-csrf-token', csrfFrom(cookies)).send({ password: 'NovaSenha123' });
  };
  await request(app).post('/api/customer/stores/loja-a/auth/login').send({ phone: '24999991111', password: 'NovaSenha123' }).expect(403);
  await firstPassword(existing).expect(403);
  await firstPassword(registered, 'loja-b').expect(403);
  await firstPassword(registered).expect(200);
  await firstPassword(registered).expect(409);
});

it('altera somente o status do complemento e preserva vinculos e minimo obrigatorio', async () => {
  const { tenantA, productA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const group = await ComplementGroup.create({
    tenantId: objectId(tenantA._id),
    nome: 'Escolha obrigatoria',
    obrigatorio: true,
    minimo: 1,
    maximo: 2,
    itens: [
      { nome: 'Opcao A', ativo: true },
      { nome: 'Opcao B', ativo: true },
    ],
    produtos_vinculados: [productA._id],
  });
  const [firstItem, secondItem] = group.itens;
  const patchStatus = (itemId: string, ativo: boolean) => request(app)
    .patch(`/api/tenant/stores/loja-a/complement-groups/${group._id}/items/${itemId}/status`)
    .set('Cookie', cookie)
    .set('x-csrf-token', 'tenant-test-csrf')
    .send({ ativo });

  await patchStatus(firstItem._id.toString(), false).expect(200);
  const preserved = await ComplementGroup.findById(group._id).lean();
  expect(preserved?.produtos_vinculados.map(String)).toEqual([productA._id.toString()]);
  expect(preserved?.itens.find((item: any) => String(item._id) === String(firstItem._id))?.ativo).toBe(false);

  const rejected = await patchStatus(secondItem._id.toString(), false).expect(409);
  expect(rejected.body.error).toMatchObject({ code: 'MINIMUM_ACTIVE_OPTIONS' });
  expect((await ComplementGroup.findById(group._id).lean())?.itens.find((item: any) => String(item._id) === String(secondItem._id))?.ativo).toBe(true);
});

it('carrega catalogo leve e busca personalizacao somente ao abrir o produto', async () => {
  const { productA } = await seed();
  await Product.findByIdAndUpdate(productA._id, {
    grupos_adicionais: [{
      nome: 'Molhos',
      obrigatorio: false,
      minimo: 0,
      maximo: 2,
      itens: [{ nome: 'Barbecue', preco: 2, preco_centavos: 200, ativo: true }],
    }],
  });

  const store = await request(app).get('/api/public/stores/loja-a/store').expect(200);
  expect(store.body.products[0]).not.toHaveProperty('grupos_adicionais');
  expect(store.body.products[0]).not.toHaveProperty('opcoes_disponiveis');
  expect(store.body.products[0]).not.toHaveProperty('permite_talheres');

  const details = await request(app).get(`/api/public/stores/loja-a/products/${productA._id}`).expect(200);
  expect(details.body.product.grupos_adicionais).toHaveLength(1);
  expect(details.body.product.grupos_adicionais[0].itens[0]).toMatchObject({ nome: 'Barbecue', preco_centavos: 200 });
  expect(details.body.relatedProducts).toEqual([]);
  expect(details.headers['cache-control']).toContain('no-store');

  await request(app).get(`/api/public/stores/loja-b/products/${productA._id}`).expect(404);
});

it('detalhe do combo inclui os produtos necessarios para montar suas etapas', async () => {
  const { tenantA, productA } = await seed();
  const combo = await Product.create({
    tenantId: objectId(tenantA._id),
    tipo: 'combo',
    nome: 'Combo completo',
    preco: 20,
    preco_centavos: 2000,
    ativo: true,
    combo_etapas: [{
      nome: 'Principal',
      ordem: 0,
      valor_etapa_centavos: 1000,
      opcoes: [{ produtoId: productA._id, acrescimo_centavos: 0, ordem: 0 }],
    }],
  });

  const catalog = await request(app).get('/api/public/stores/loja-a/catalog').expect(200);
  const catalogCombo = catalog.body.products.find((product: any) => product._id === String(combo._id));
  expect(catalogCombo.combo_etapas[0].opcoes[0].produtoId).toBe(String(productA._id));
  expect(catalogCombo).not.toHaveProperty('grupos_adicionais');

  const details = await request(app).get(`/api/public/stores/loja-a/products/${combo._id}`).expect(200);
  expect(details.body.relatedProducts.map((product: any) => product._id)).toContain(String(productA._id));
});

it('bloqueia a exclusao de produto utilizado por combo do mesmo tenant', async () => {
  const { tenantA, productA } = await seed();
  const cookie = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const alternative = await Product.create({
    tenantId: objectId(tenantA._id),
    nome: 'Alternativa normal',
    preco: 12,
    preco_centavos: 1200,
    ativo: true,
  });
  await Product.create({
    tenantId: objectId(tenantA._id),
    tipo: 'combo',
    nome: 'Combo protegido',
    preco: 10,
    preco_centavos: 1000,
    ativo: true,
    combo_etapas: [{
      nome: 'Escolha principal',
      ordem: 0,
      valor_etapa_centavos: 1000,
      opcoes: [{ produtoId: productA._id, acrescimo_centavos: 0, ordem: 0 }],
    }],
  });

  const conversion = await request(app)
    .put(`/api/tenant/stores/loja-a/products/${productA._id}`)
    .set('Cookie', cookie)
    .set('x-csrf-token', 'tenant-test-csrf')
    .send({
      tipo: 'combo',
      combo_etapas: [{
        nome: 'Nova etapa',
        ordem: 0,
        valor_etapa_centavos: 1200,
        cobrar_complementos: true,
        opcoes: [{ produtoId: alternative._id.toString(), acrescimo_centavos: 0, ordem: 0 }],
      }],
    })
    .expect(409);

  expect(conversion.body.error).toMatchObject({ code: 'PRODUCT_USED_BY_COMBO' });

  const response = await request(app)
    .delete(`/api/tenant/stores/loja-a/products/${productA._id}`)
    .set('Cookie', cookie)
    .set('x-csrf-token', 'tenant-test-csrf')
    .expect(409);

  expect(response.body.error).toMatchObject({ code: 'PRODUCT_USED_BY_COMBO' });
  expect(response.body.error.message).toContain('utilizado por 1 combo');
  expect(await Product.exists({ _id: productA._id, tenantId: tenantA._id })).not.toBeNull();
});

it('limita a sessao identificada e conclui recuperacao manual com link de uso unico', async () => {
  const { tenantA } = await seed();
  await registerCustomer('loja-a', '24999991112', 'Cliente Recuperacao');
  await User.updateOne(
    { tenantId: tenantA._id, normalizedPhone: '+5524999991112' },
    { $set: { email: 'privado@example.com', pontos: 80, enderecos: [{ titulo: 'Casa', logradouro: 'Rua Privada', numero: '12', bairro: 'Centro', cidade: 'Resende', estado: 'RJ', cep: '27500000', padrao: true }] } },
  );

  const identified = await request(app).post('/api/customer/stores/loja-a/auth/identify').send({ phone: '24999991112' }).expect(200);
  const customerCookies = responseCookies(identified);
  const customerCsrf = csrfFrom(customerCookies);
  expect(identified.body).toMatchObject({ authenticated: true, passwordVerified: false });
  expect(identified.body.user).toMatchObject({ nome: '', pontos: 0, enderecos: [] });
  expect(identified.body.user.email).toBe('');
  await request(app).get('/api/customer/stores/loja-a/me/orders').set('Cookie', customerCookies).expect(403)
    .expect((response) => expect(response.body.error.code).toBe('PASSWORD_VERIFICATION_REQUIRED'));

  const requested = await request(app).post('/api/customer/stores/loja-a/auth/password/manual/request')
    .set('Cookie', customerCookies).set('x-csrf-token', customerCsrf).send({}).expect(202);
  expect(requested.body.request.reference).toMatch(/^REC-[A-F0-9]{8}$/);

  const adminCookies = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const pending = await request(app).get('/api/tenant/stores/loja-a/customers/password-recoveries').set('Cookie', adminCookies).expect(200);
  expect(pending.body.items).toHaveLength(1);
  expect(pending.body.items[0].reference).toBe(requested.body.request.reference);

  const approved = await request(app).post(`/api/tenant/stores/loja-a/customers/password-recoveries/${pending.body.items[0].id}/approve`)
    .set('Cookie', adminCookies).set('x-csrf-token', 'tenant-test-csrf').send({}).expect(200);
  const resetUrl = new URL(approved.body.recovery.resetUrl);
  const resetToken = resetUrl.pathname.split('/').at(-1)!;
  expect(resetUrl.pathname).toContain('/loja-a/recuperar-senha/');

  await request(app).get(`/api/customer/stores/loja-a/auth/password/manual/${resetToken}`).expect(200)
    .expect((response) => expect(response.body.request.reference).toBe(requested.body.request.reference));
  await request(app).post(`/api/customer/stores/loja-a/auth/password/manual/${resetToken}`)
    .send({ newPassword: '12345', confirmPassword: '12345' }).expect(400);
  await request(app).post(`/api/customer/stores/loja-a/auth/password/manual/${resetToken}`)
    .send({ newPassword: 'abcdef', confirmPassword: 'abcdef' }).expect(200);
  await request(app).post(`/api/customer/stores/loja-a/auth/password/manual/${resetToken}`)
    .send({ newPassword: 'OutraSenhaForte789', confirmPassword: 'OutraSenhaForte789' }).expect(400);
  await request(app).post('/api/customer/stores/loja-a/auth/login').send({ phone: '24999991112', password: 'SenhaForte123' }).expect(401);
  await request(app).post('/api/customer/stores/loja-a/auth/login').send({ phone: '24999991112', password: 'abcdef' }).expect(200);
});

it('sessao anonima e contrato de autenticacao nao devolvem erro nem senha', async () => {
  await seed();
  const anonymous = await request(app).get('/api/customer/stores/loja-a/auth/session').expect(200);
  expect(anonymous.body).toMatchObject({ authenticated: false, user: null });
  expect(JSON.stringify(anonymous.body)).not.toContain('senha');
});

it('valida telefone, duplicidade e permite a mesma identidade em tenants distintos', async () => {
  await seed();
  const invalid = await request(app).post('/api/customer/stores/loja-a/auth/identify').send({ phone: '123' }).expect(400);
  expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
  await registerCustomer('loja-a', '24999992222');
  const duplicate = await request(app).post('/api/customer/stores/loja-a/auth/register').send({ name: 'Duplicado', phone: '24999992222', password: 'SenhaForte123', confirmPassword: 'SenhaForte123' }).expect(409);
  expect(duplicate.body.error.code).toBe('ACCOUNT_EXISTS');
  await registerCustomer('loja-b', '24999992222');
  expect(await User.countDocuments({ telefone: '24999992222' })).toBe(2);
});

it('login e sessao sao tenant-scoped e nunca retornam o hash', async () => {
  const { tenantA } = await seed();
  await registerCustomer('loja-a', '24999993333', 'Pessoa Completa');
  await User.create({ tenantId: tenantA._id, nome: 'Conta Legada', telefone: '24999993334', normalizedPhone: '+5524999993334', senha: await bcrypt.hash('senha-antiga', 12) });
  await request(app).post('/api/customer/stores/loja-a/auth/login').send({ phone: '24999993334', password: 'senha-antiga' }).expect(200);
  await request(app).post('/api/customer/stores/loja-a/auth/login').send({ phone: '24999993333', password: 'SenhaErrada123' }).expect(401);
  const login = await request(app).post('/api/customer/stores/loja-a/auth/login').send({ phone: '24999993333', password: 'SenhaForte123' }).expect(200);
  const cookies = responseCookies(login);
  const own = await request(app).get('/api/customer/stores/loja-a/auth/session').set('Cookie', cookies).expect(200);
  expect(own.body.authenticated).toBe(true);
  expect(own.body.csrfToken).toBe(csrfFrom(cookies));
  expect(own.body.user).toMatchObject({ nome: 'Pessoa Completa', email: '', pontos: 0 });
  expect(JSON.stringify(own.body)).not.toContain('senha');
  const foreign = await request(app).get('/api/customer/stores/loja-b/auth/session').set('Cookie', cookies).expect(200);
  expect(foreign.body).toMatchObject({ authenticated: false, user: null });
});

it('sessoes de administrador e cliente coexistem no mesmo navegador', async () => {
  const { tenantA } = await seed();
  const adminCookies = await tenantAdminCookie(tenantA._id as mongoose.Types.ObjectId);
  const customer = await registerCustomer('loja-a', '24999993335');
  const combinedCookies = [...adminCookies, ...customer.cookies];

  const account = await request(app).get('/api/customer/stores/loja-a/me').set('Cookie', combinedCookies).expect(200);
  expect(account.body.user.telefone).toBe('24999993335');
  await request(app).post('/api/customer/stores/loja-a/me/addresses')
    .set('Cookie', combinedCookies)
    .set('x-csrf-token', customer.csrf)
    .send({ titulo: 'Casa', logradouro: 'Rua da Torre', numero: '12', bairro: 'Novo Surubi', cidade: 'Resende', estado: 'RJ', cep: '27512112' })
    .expect(201);
  await request(app).get('/api/tenant/stores/loja-a/products').set('Cookie', combinedCookies).expect(200);
});

it('perfil, enderecos, padrao e logout exigem sessao e CSRF validos', async () => {
  await seed();
  const auth = await registerCustomer('loja-a', '24999994444');
  await request(app).put('/api/customer/stores/loja-a/auth/profile').set('Cookie', auth.cookies).send({ nome: 'Sem CSRF' }).expect(403);
  const profile = await request(app).put('/api/customer/stores/loja-a/auth/profile').set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).send({ nome: 'Cliente Atualizado', email: 'cliente@example.com', nascimento: '2000-01-01', genero: 'nao-informado' }).expect(200);
  expect(profile.body.user.email).toBe('cliente@example.com');
  expect(profile.body.user.nascimento).toBe('2000-01-01');
  await request(app).put('/api/customer/stores/loja-a/auth/profile').set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).send({ nome: 'Cliente Atualizado', nascimento: '31/02/2000' }).expect(400);
  const first = await request(app).post('/api/customer/stores/loja-a/me/addresses').set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).send({ titulo: 'Casa', logradouro: 'Rua A', numero: '10', complemento: '', referencia: 'Portao verde', bairro: 'Centro', cidade: 'Resende', estado: 'RJ', cep: '27500-000', padrao: true }).expect(201);
  const firstId = first.body.user.enderecos[0].id;
  const second = await request(app).post('/api/customer/stores/loja-a/me/addresses').set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).send({ titulo: 'Trabalho', logradouro: 'Rua B', numero: '20', bairro: 'Centro', cidade: 'Resende', estado: 'RJ', cep: '27500001' }).expect(201);
  const secondId = second.body.user.enderecos[1].id;
  const changed = await request(app).patch(`/api/customer/stores/loja-a/me/addresses/${secondId}/default`).set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).expect(200);
  expect(changed.body.user.enderecos.find((item: any) => item.id === secondId).padrao).toBe(true);
  expect(changed.body.user.enderecos.find((item: any) => item.id === firstId).padrao).toBe(false);
  await request(app).delete(`/api/customer/stores/loja-a/me/addresses/${firstId}`).set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).expect(200);
  await request(app).post('/api/customer/stores/loja-a/auth/logout').set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).expect(200);
  await request(app).get('/api/customer/stores/loja-a/me').set('Cookie', auth.cookies).expect(401);
});

it('troca de senha revoga a sessao e exige a nova credencial', async () => {
  await seed();
  const auth = await registerCustomer('loja-a', '24999994445');
  await request(app).put('/api/customer/stores/loja-a/auth/password').set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).send({ currentPassword: 'SenhaErrada123', newPassword: 'NovaSenhaForte123' }).expect(400);
  const changed = await request(app).put('/api/customer/stores/loja-a/auth/password').set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).send({ currentPassword: 'SenhaForte123', newPassword: 'nova12' }).expect(200);
  expect(changed.body.reauthenticationRequired).toBe(true);
  await request(app).get('/api/customer/stores/loja-a/me').set('Cookie', auth.cookies).expect(401);
  await request(app).post('/api/customer/stores/loja-a/auth/login').send({ phone: '24999994445', password: 'SenhaForte123' }).expect(401);
  await request(app).post('/api/customer/stores/loja-a/auth/login').send({ phone: '24999994445', password: 'nova12' }).expect(200);
});

it('recuperacao informa indisponibilidade quando nao existe provedor OTP', async () => {
  await seed();
  const response = await request(app).post('/api/customer/stores/loja-a/auth/password/request').send({ phone: '24999994446' }).expect(503);
  expect(response.body.error.code).toBe('OTP_UNAVAILABLE');
});

it('enderecos e padrao permanecem isolados entre lojas', async () => {
  await seed();
  const authA = await registerCustomer('loja-a', '24999994447');
  const authB = await registerCustomer('loja-b', '24999994447');
  await request(app).post('/api/customer/stores/loja-a/me/addresses').set('Cookie', authA.cookies).set('x-csrf-token', authA.csrf).send({ titulo: 'Casa A', logradouro: 'Rua A', numero: '1', bairro: 'Centro', cidade: 'Resende', estado: 'RJ', cep: '27500000', padrao: true }).expect(201);
  const own = await request(app).get('/api/customer/stores/loja-a/me/addresses').set('Cookie', authA.cookies).expect(200);
  const foreign = await request(app).get('/api/customer/stores/loja-b/me/addresses').set('Cookie', authB.cookies).expect(200);
  expect(own.body.items.map((item: any) => item.titulo)).toEqual(['Casa A']);
  expect(foreign.body.items).toEqual([]);
});

it('cupom e historico nao atravessam tenant nem cliente', async () => {
  const { tenantA, tenantB, productA } = await seed();
  const authA = await registerCustomer('loja-a', '24999995555', 'Cliente A');
  const userA = await User.findOne({ tenantId: tenantA._id, telefone: '24999995555' });
  const userB = await User.create({ tenantId: tenantA._id, nome: 'Cliente B', telefone: '24999996666', normalizedPhone: '5524999996666', senha: await bcrypt.hash('SenhaForte123', 12) });
  await Coupon.create({ tenantId: tenantA._id, codigo: 'A10', normalizedCode: 'A10', tipo: 'porcentagem', valor: 10, minimo_pedido: 0, usos_restantes: -1, ativo: true });
  await Coupon.create({ tenantId: tenantB._id, codigo: 'B10', normalizedCode: 'B10', tipo: 'porcentagem', valor: 10, minimo_pedido: 0, usos_restantes: -1, ativo: true });
  await request(app).post('/api/customer/stores/loja-a/coupon/preview').set('Cookie', authA.cookies).set('x-csrf-token', authA.csrf).send({ code: 'B10', subtotalCents: 1000 }).expect(409);
  const coupon = await request(app).post('/api/customer/stores/loja-a/coupon/preview').set('Cookie', authA.cookies).set('x-csrf-token', authA.csrf).send({ code: 'A10', subtotalCents: 1000 }).expect(200);
  expect(coupon.body.coupon.discountCents).toBe(100);
  const ownOrder = await Order.create({ tenantId: tenantA._id, usuarioId: userA!._id, orderNumber: 11, cliente: { nome: 'Cliente A', telefone: '24999995555', endereco: 'Retirada' }, itens: [{ produtoId: productA._id, nome: 'Produto A', quantidade: 1, preco_unitario: 10, subtotal: 10 }], total: 10, total_centavos: 1000, metodo_pagamento: 'pix', tipo_entrega: 'pickup', status: 'Pendente' });
  const foreignOrder = await Order.create({ tenantId: tenantA._id, usuarioId: userB._id, orderNumber: 12, cliente: { nome: 'Cliente B', telefone: '24999996666', endereco: 'Retirada' }, itens: [{ produtoId: productA._id, nome: 'Produto A', quantidade: 1, preco_unitario: 10, subtotal: 10 }], total: 10, total_centavos: 1000, metodo_pagamento: 'pix', tipo_entrega: 'pickup', status: 'Entregue' });
  const active = await request(app).get('/api/customer/stores/loja-a/me/orders?state=active&page=1&limit=10').set('Cookie', authA.cookies).expect(200);
  expect(active.body.items.map((item: any) => item.id)).toEqual([ownOrder._id.toString()]);
  await request(app).get(`/api/customer/stores/loja-a/me/orders/${foreignOrder._id}`).set('Cookie', authA.cookies).expect(404);
  await request(app).post('/api/customer/stores/loja-a/orders').set('Idempotency-Key', 'anonymous-order-01').send({ items: [], deliveryType: 'pickup', paymentMethod: 'pix' }).expect(401);
});

it('permite avaliar apenas pedido entregue, proprio e dentro de 15 dias', async () => {
  const { tenantA, productA } = await seed();
  const auth = await registerCustomer('loja-a', '24999997777', 'Cliente Avaliador');
  const user = await User.findOne({ tenantId: tenantA._id, telefone: '24999997777' });
  const deliveredAt = new Date(Date.now() - 24 * 60 * 60_000);
  const order = await Order.create({
    tenantId: tenantA._id, usuarioId: user!._id, orderNumber: 77,
    cliente: { nome: 'Cliente Avaliador', telefone: '24999997777', endereco: 'Retirada' },
    itens: [{ produtoId: productA._id, nome: 'Produto A', quantidade: 1, preco_unitario: 10, subtotal: 10 }],
    total: 10, total_centavos: 1000, metodo_pagamento: 'pix', tipo_entrega: 'pickup', status: 'Entregue',
    historico_status: [{ status: 'Entregue', data: deliveredAt }],
  });

  const listed = await request(app).get('/api/customer/stores/loja-a/me/orders?state=completed').set('Cookie', auth.cookies).expect(200);
  expect(listed.body.items[0]).toMatchObject({ id: order._id.toString(), canReview: true, review: null });

  const reviewed = await request(app).post(`/api/customer/stores/loja-a/me/orders/${order._id}/review`)
    .set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf)
    .send({ score: 5, comment: 'Pedido excelente.' }).expect(201);
  expect(reviewed.body.order).toMatchObject({ canReview: false, review: { score: 5, comment: 'Pedido excelente.' } });
  expect((await Order.findById(order._id).lean())?.avaliacao).toMatchObject({ nota: 5, comentario: 'Pedido excelente.' });

  await request(app).post(`/api/customer/stores/loja-a/me/orders/${order._id}/review`)
    .set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf)
    .send({ score: 4, comment: '' }).expect(409);

  const expiredAt = new Date(Date.now() - 16 * 24 * 60 * 60_000);
  const expired = await Order.create({
    tenantId: tenantA._id, usuarioId: user!._id, orderNumber: 78,
    cliente: { nome: 'Cliente Avaliador', telefone: '24999997777', endereco: 'Retirada' },
    itens: [{ produtoId: productA._id, nome: 'Produto A', quantidade: 1, preco_unitario: 10, subtotal: 10 }],
    total: 10, metodo_pagamento: 'pix', tipo_entrega: 'pickup', status: 'Entregue', historico_status: [{ status: 'Entregue', data: expiredAt }],
  });
  const expiredResponse = await request(app).post(`/api/customer/stores/loja-a/me/orders/${expired._id}/review`)
    .set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf)
    .send({ score: 5, comment: '' }).expect(409);
  expect(expiredResponse.body.error.code).toBe('REVIEW_WINDOW_EXPIRED');
});

it('codigo de recuperacao MFA e de uso unico e libera Master somente na sessao verificada', async () => {
  const recoveryCode = 'a1b2c3d4e5f6';
  await AdminAccount.create({
    name: 'Master', email: 'master@example.com', passwordHash: await bcrypt.hash('StrongPassword123', 12),
    active: true, platformRole: 'platform_super_admin',
    mfa: { enabled: true, secretEncrypted: encryptMfaSecret('JBSWY3DPEHPK3PXP'), recoveryCodeHashes: [await bcrypt.hash(recoveryCode, 12)] },
  });
  const login = await request(app).post('/api/platform/auth/admin/login').send({
    email: 'master@example.com', password: 'StrongPassword123', recoveryCode,
  }).expect(200);
  const cookies = login.headers['set-cookie'];
  await request(app).get('/api/master/tenants').set('Cookie', cookies).expect(200);
  await request(app).post('/api/platform/auth/admin/login').send({
    email: 'master@example.com', password: 'StrongPassword123', recoveryCode,
  }).expect(401);
});

it('renova silenciosamente a sessao administrativa e estende sua janela de atividade', async () => {
  const { tenantA } = await seed();
  const account = await AdminAccount.create({ name: 'Operador', email: 'operador@example.com', passwordHash: await bcrypt.hash('StrongPassword123', 12), active: true });
  await TenantMembership.create({ tenantId: tenantA._id, accountId: account._id, role: 'tenant_owner', active: true });
  const login = await request(app).post('/api/platform/auth/admin/login').send({
    email: 'operador@example.com', password: 'StrongPassword123', slug: 'loja-a',
  }).expect(200);
  const cookies = responseCookies(login);
  const csrf = cookies.map((value) => value.split(';')[0]).find((value) => value.startsWith('delivery_csrf='))!.split('=')[1];
  expect(login.body.csrfToken).toBe(csrf);
  const sessionBefore = await AuthSession.findOne({ accountId: account._id }).lean();

  const refreshed = await request(app).post('/api/platform/auth/refresh')
    .set('Cookie', cookies)
    .set('x-csrf-token', csrf)
    .expect(200);

  expect(refreshed.body.csrfToken).toEqual(expect.any(String));
  expect(refreshed.body.csrfToken).not.toBe(csrf);
  const sessionAfter = await AuthSession.findById(sessionBefore!._id).lean();
  expect(sessionAfter!.lastUsedAt.getTime()).toBeGreaterThanOrEqual(sessionBefore!.lastUsedAt.getTime());
  expect(sessionAfter!.expiresAt.getTime()).toBeGreaterThanOrEqual(sessionBefore!.expiresAt.getTime());
});

it('billing manual cria, confirma e estorna fatura sem confiar no navegador', async () => {
  const tenant = await Tenant.create({ legalName: 'Billing', displayName: 'Billing', slug: 'billing', status: 'active', owner: { name: 'Owner', email: 'owner@example.com' } });
  const plan = await Plan.create({ name: 'Pro', code: 'pro', priceCents: 9900, interval: 'monthly' });
  const subscription = await Subscription.create({ tenantId: tenant._id, planId: plan._id, status: 'past_due', provider: 'manual' });
  const actorId = new mongoose.Types.ObjectId();
  const invoice = await manualBilling.createInvoice({
    tenantId: tenant._id as mongoose.Types.ObjectId,
    subscriptionId: subscription._id as mongoose.Types.ObjectId,
    amountCents: 9900,
    dueAt: new Date(),
  });
  const paid = await manualBilling.markPaid(invoice._id.toString(), actorId, 'Pagamento confirmado manualmente');
  expect(paid.status).toBe('paid');
  const refunded = await manualBilling.refundInvoice(invoice._id.toString(), actorId, 'Estorno solicitado e validado');
  expect(refunded.status).toBe('refunded');
  expect((await Subscription.findById(subscription._id).lean())?.status).toBe('past_due');
});

it('Master entrega dashboard, listas, detalhe, financeiro, atividade e relatorios tipados', async () => {
  await request(app).get('/api/master/infrastructure').expect(401);
  const recoveryCode = 'feedface1234';
  const account = await AdminAccount.create({
    name: 'Master', email: 'master-dashboard@example.com', passwordHash: await bcrypt.hash('StrongPassword123', 12),
    active: true, platformRole: 'platform_super_admin',
    mfa: { enabled: true, secretEncrypted: encryptMfaSecret('JBSWY3DPEHPK3PXP'), recoveryCodeHashes: [await bcrypt.hash(recoveryCode, 12)] },
  });
  const tenant = await Tenant.create({ legalName: 'Operacao Teste', displayName: 'Loja Métrica', slug: 'loja-metrica', status: 'active', owner: { name: 'Responsavel', email: 'owner@metrica.test' } });
  const plan = await Plan.create({ name: 'Profissional', code: 'profissional', priceCents: 12990, interval: 'monthly', active: true, trialDays: 7 });
  const subscription = await Subscription.create({ tenantId: tenant._id, planId: plan._id, status: 'active', provider: 'manual', currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000) });
  tenant.planId = plan._id; tenant.subscriptionId = subscription._id; await tenant.save();
  await manualBilling.createInvoice({ tenantId: tenant._id as mongoose.Types.ObjectId, subscriptionId: subscription._id as mongoose.Types.ObjectId, amountCents: 12990, dueAt: new Date(Date.now() + 5 * 86_400_000) });
  await AuditLog.create({ tenantId: tenant._id, adminId: account._id.toString(), acao: 'TENANT_UPDATED', detalhes: 'Loja atualizada', tabela: 'Tenant', targetType: 'Tenant', documentoId: tenant._id.toString() });
  const login = await request(app).post('/api/platform/auth/admin/login').send({ email: 'master-dashboard@example.com', password: 'StrongPassword123', recoveryCode }).expect(200);
  const cookies = login.headers['set-cookie'];

  const dashboard = await request(app).get('/api/master/dashboard?from=2020-01-01&to=2030-12-31').set('Cookie', cookies).expect(200);
  expect(dashboard.body.kpis.totalTenants).toBe(1);
  expect(dashboard.body.kpis.mrrCents).toBe(12990);
  const infrastructure = await request(app).get('/api/master/infrastructure').set('Cookie', cookies).expect(200);
  expect(infrastructure.body.services.mongo.configured).toBe(true);
  expect(infrastructure.body.services.mongo.data.connectionState).toBe(1);
  expect(infrastructure.body.services.atlas.configured).toBe(false);
  expect(infrastructure.body.configuration.missing).toContain('MONGODB_ATLAS_CLIENT_ID');
  const tenants = await request(app).get('/api/master/tenants?search=Métrica&page=1&limit=10').set('Cookie', cookies).expect(200);
  expect(tenants.body.items[0].slug).toBe('loja-metrica');
  expect(tenants.body.pagination.total).toBe(1);
  const detail = await request(app).get(`/api/master/tenants/${tenant._id}?from=2020-01-01&to=2030-12-31`).set('Cookie', cookies).expect(200);
  expect(detail.body.subscription.planId.name).toBe('Profissional');
  expect(detail.body.activities[0].action).toBe('TENANT_UPDATED');
  const [plans, subscriptions, invoices, activity, report, planReport, mrrReport, inactiveReport, settings, search] = await Promise.all([
    request(app).get('/api/master/plans?limit=10').set('Cookie', cookies).expect(200),
    request(app).get('/api/master/subscriptions?limit=10').set('Cookie', cookies).expect(200),
    request(app).get('/api/master/invoices?limit=10').set('Cookie', cookies).expect(200),
    request(app).get('/api/master/activity?limit=10').set('Cookie', cookies).expect(200),
    request(app).get('/api/master/reports/tenant-status').set('Cookie', cookies).expect(200),
    request(app).get('/api/master/reports/tenant-plan').set('Cookie', cookies).expect(200),
    request(app).get('/api/master/reports/mrr-by-plan').set('Cookie', cookies).expect(200),
    request(app).get('/api/master/reports/inactive-stores?from=2020-01-01&to=2030-12-31').set('Cookie', cookies).expect(200),
    request(app).get('/api/master/settings').set('Cookie', cookies).expect(200),
    request(app).get('/api/master/search?q=metrica').set('Cookie', cookies).expect(200),
  ]);
  expect(plans.body.items).toHaveLength(1);
  expect(subscriptions.body.items[0].plan.name).toBe('Profissional');
  expect(invoices.body.items[0].amountCents).toBe(12990);
  expect(activity.body.items[0].action).toBe('TENANT_UPDATED');
  expect(report.body.items[0].value).toBe(1);
  expect(planReport.body.items[0]._id.plan).toBe('Profissional');
  expect(mrrReport.body.items[0].cents).toBe(12990);
  expect(inactiveReport.body.items[0].displayName).toBe('Loja Métrica');
  expect(settings.body.settings.currency).toBe('BRL');
  expect(search.body.groups.tenants[0].slug).toBe('loja-metrica');
});

it('cadastro rápido aceita aniversário ausente e rejeita data inválida sem mudar o nível de sessão', async () => {
  await seed();
  const registered = await request(app).post('/api/customer/stores/loja-a/auth/register-fast').send({ name: 'Cliente sem aniversário', phone: '24999992222' }).expect(201);
  expect(registered.body.passwordVerified).toBe(false);
  expect(registered.body.authenticated).toBe(true);
  // Read by supplied phone as normalization remains the server's responsibility.
  expect(await User.countDocuments({ nome: 'Cliente sem aniversário', nascimento: '' })).toBe(1);
  await request(app).post('/api/customer/stores/loja-a/auth/register-fast').send({ name: 'Cliente', phone: '24999992223', nascimento: '31/02/2000' }).expect(400);
});

it('leitura individual administrativa de produto valida tenant e membership', async () => {
  const { tenantA, tenantB, productA } = await seed();
  const cookieA = await tenantAdminCookie(objectId(tenantA._id));
  const cookieB = await tenantAdminCookie(objectId(tenantB._id));
  await request(app).get('/api/tenant/stores/loja-a/products/' + productA._id).set('Cookie', cookieA).expect(200);
  await request(app).get('/api/tenant/stores/loja-b/products/' + productA._id).set('Cookie', cookieB).expect(404);
  await request(app).get('/api/tenant/stores/loja-a/products/' + productA._id).set('Cookie', cookieB).expect(403);
  await request(app).get('/api/tenant/stores/loja-a/products/' + productA._id).expect(401);
});


it('isola replay entre clientes da mesma loja e preserva retry apos fechamento', async () => {
  const { tenantA, productA } = await seed();
  const a = await registerCustomer('loja-a', '24999997001');
  const b = await registerCustomer('loja-a', '24999997002');
  const payload = { items: [{ productId: String(productA._id), quantity: 1, options: [] }], deliveryType: 'pickup', paymentMethod: 'pix' };
  const create = (auth: typeof a) => request(app).post('/api/customer/stores/loja-a/orders')
    .set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).set('Idempotency-Key', 'isolated-replay-001').send(payload);
  const first = await create(a).expect(201);
  const denied = await create(b).expect(409);
  expect(denied.body.trackingToken).toBeUndefined();
  expect(denied.body.orderId).toBeUndefined();
  await StoreSettings.updateOne({ tenantId: tenantA._id }, { is_open: false });
  const retry = await create(a).expect(201);
  expect(retry.body).toMatchObject(first.body);
  expect(await Order.countDocuments({ tenantId: tenantA._id })).toBe(1);
  expect((await Product.findById(productA._id).lean())?.estoque).toBe(1);
  await Order.updateOne({ _id: first.body.orderId }, { usuarioId: null });
  await create(a).expect(409);
});


it.each(['normal', 'enabled_later', 'disabled_later', 'deleted', 'converted', 'legacy', 'loss', 'mixed'])(
  'cancela com base nas baixas reais: %s', async (scenario) => {
    const { tenantA, productA } = await seed();
    if (scenario === 'enabled_later') await Product.updateOne({ _id: productA._id }, { controlar_estoque: false });
    const customer = await registerCustomer('loja-a', '24999997003');
    const created = await request(app).post('/api/customer/stores/loja-a/orders').set('Cookie', customer.cookies)
      .set('x-csrf-token', customer.csrf).set('Idempotency-Key', 'stock-ledger-test-001')
      .send({ items: [{ productId: String(productA._id), quantity: 1, options: [] }], deliveryType: 'pickup', paymentMethod: 'pix' }).expect(201);
    if (scenario === 'enabled_later') await Product.updateOne({ _id: productA._id }, { controlar_estoque: true });
    if (scenario === 'disabled_later') await Product.updateOne({ _id: productA._id }, { controlar_estoque: false });
    if (scenario === 'converted') await Product.updateOne({ _id: productA._id }, { tipo: 'combo', controlar_estoque: false, estoque: 0 });
    if (scenario === 'deleted') await Product.deleteOne({ _id: productA._id });
    if (scenario === 'legacy') await StockMovement.deleteMany({ orderId: created.body.orderId });
    const cookies = await tenantAdminCookie(objectId(tenantA._id));
    const cancel = (body: object) => request(app).patch(`/api/tenant/stores/loja-a/orders/${created.body.orderId}/status`)
      .set('Cookie', cookies).set('x-csrf-token', 'tenant-test-csrf').send({ status: 'Cancelado', reason: 'Cliente desistiu', ...body });
    if (scenario === 'mixed') {
      await cancel({ stockDisposition: 'mixed', stockReturns: [{ productId: String(productA._id), returnQuantity: 2 }] }).expect(400);
      await cancel({ stockDisposition: 'mixed', stockReturns: [{ productId: String(productA._id), returnQuantity: 1 }, { productId: String(productA._id), returnQuantity: 1 }] }).expect(400);
    }
    const body = { stockDisposition: scenario === 'loss' ? 'loss' : 'return' };
    const cancelled = await cancel(body).expect(200);
    await cancel(body).expect(200);
    const pending = ['disabled_later', 'deleted', 'converted'].includes(scenario);
    const noDebit = ['enabled_later', 'legacy'].includes(scenario);
    expect(await StockMovement.countDocuments({ orderId: created.body.orderId, type: 'cancellation_return' })).toBe(pending || noDebit || scenario === 'loss' ? 0 : 1);
    expect(await StockMovement.countDocuments({ orderId: created.body.orderId, type: 'cancellation_loss' })).toBe(scenario === 'loss' ? 1 : 0);
    if (pending) expect(cancelled.body.order.cancellation.items[0].pendingQuantity).toBe(1);
    if (noDebit) expect(cancelled.body.order.cancellation.stockDisposition).toBe('not_applicable');
    if (scenario === 'converted') expect((await Product.findById(productA._id).lean())?.estoque).toBe(0);
    if (!['deleted', 'converted'].includes(scenario)) expect((await Product.findById(productA._id).lean())?.estoque).toBe(['disabled_later', 'legacy', 'loss'].includes(scenario) ? 1 : 2);
  },
);


it('usa o fuso do tenant no status publico, painel e checkout imediato', async () => {
  const { tenantA, tenantB, productA } = await seed();
  const a = await registerCustomer('loja-a', '24999997004');
  const b = await registerCustomer('loja-b', '24999997005');
  const admin = await tenantAdminCookie(objectId(tenantA._id));
  await Tenant.updateOne({ _id: tenantA._id }, { timezone: 'America/Manaus' });
  await Tenant.updateOne({ _id: tenantB._id }, { timezone: 'America/Sao_Paulo' });
  await StoreSettings.updateMany({}, { abertura_automatica: true, horarios_funcionamento: { sabado: { aberto: true, inicio: '08:00', fim: '08:30' } } });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-14T12:00:00Z'));
  try {
    for (const [slug, expected] of [['loja-a', true], ['loja-b', false]] as const) {
      const status = await request(app).get(`/api/public/stores/${slug}/status`).expect(200);
      const store = await request(app).get(`/api/public/stores/${slug}/store`).expect(200);
      expect(status.body.is_open).toBe(expected);
      expect(store.body.settings.is_open).toBe(expected);
      expect(store.body.settings.timezone).toBe(status.body.timezone);
    }
    const operation = await request(app).get('/api/tenant/stores/loja-a/settings/operational-status').set('Cookie', admin).expect(200);
    const dashboard = await request(app).get('/api/tenant/stores/loja-a/dashboard').set('Cookie', admin).expect(200);
    const me = await request(app).get('/api/tenant/stores/loja-a/me').set('Cookie', admin).expect(200);
    expect(operation.body.is_open).toBe(true);
    expect(dashboard.body.settings.is_open).toBe(true);
    expect(me.body.tenant.isOpen).toBe(true);
    // Sessions were issued before the frozen instant. Exercise the service with server-resolved identity.
    const userA = await User.findOne({ tenantId: tenantA._id }).lean();
    const userB = await User.findOne({ tenantId: tenantB._id }).lean();
    const input: CreateOrderInput = { items: [{ productId: String(productA._id), quantity: 1, options: [], comboSelections: [] }], deliveryType: 'pickup', paymentMethod: 'pix' };
    await expect(createAuthoritativeOrder(objectId(tenantA._id), objectId(userA!._id), 'timezone-open-001', input, { timezone: 'America/Manaus', now: new Date() })).resolves.toHaveProperty('orderId');
    await expect(createAuthoritativeOrder(objectId(tenantB._id), objectId(userB!._id), 'timezone-closed-001', input, { timezone: 'America/Sao_Paulo', now: new Date() })).rejects.toMatchObject({ code: 'STORE_CLOSED' });
    await StoreSettings.updateMany({}, { aberto_manualmente_ate: new Date('2026-11-14T13:00:00Z') });
    expect((await request(app).get('/api/public/stores/loja-b/status')).body.is_open).toBe(true);
    expect((await request(app).get('/api/public/stores/loja-b/store')).body.settings.is_open).toBe(true);
  } finally { vi.useRealTimers(); }
  const session = await request(app).get('/api/tenant/stores/loja-a/me').set('Cookie', admin).expect(200);
  expect(session.body.tenant.timezone).toBe('America/Manaus');
  expect(a.csrf).toBeTruthy();
  expect(b.csrf).toBeTruthy();
});


it('resolve corrida de idempotencia sem replay entre contas e sem duplicar efeitos', async () => {
  const { tenantA, productA } = await seed();
  const a = await registerCustomer('loja-a', '24999997006');
  const b = await registerCustomer('loja-a', '24999997007');
  const create = (auth: typeof a, quantity = 1) => request(app).post('/api/customer/stores/loja-a/orders')
    .set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).set('Idempotency-Key', 'race-isolation-001')
    .send({ items: [{ productId: String(productA._id), quantity, options: [] }], deliveryType: 'pickup', paymentMethod: 'pix' });
  const results = await Promise.all([create(a), create(b)]);
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  const winner = results[0].status === 201 ? a : b;
  const loser = winner === a ? b : a;
  const success = results.find(r => r.status === 201)!;
  expect((await create(winner).expect(201)).body.orderId).toBe(success.body.orderId);
  await create(winner, 2).expect(409);
  const denied = await create(loser).expect(409);
  expect(JSON.stringify(denied.body)).not.toContain(success.body.trackingToken);
  expect(await Order.countDocuments({ tenantId: tenantA._id })).toBe(1);
  expect(await StockMovement.countDocuments({ tenantId: tenantA._id, type: 'sale' })).toBe(1);
  const admin = await tenantAdminCookie(objectId(tenantA._id));
  const cancel = () => request(app).patch(`/api/tenant/stores/loja-a/orders/${success.body.orderId}/status`)
    .set('Cookie', admin).set('x-csrf-token', 'tenant-test-csrf').send({ status: 'Cancelado', reason: 'Cliente desistiu', stockDisposition: 'return' });
  const cancellations = await Promise.all([cancel(), cancel()]);
  expect(cancellations.map(r => r.status)).toEqual([200, 200]);
  expect(await StockMovement.countDocuments({ tenantId: tenantA._id, type: 'cancellation_return' })).toBe(1);
  expect((await Product.findById(productA._id).lean())?.estoque).toBe(2);
});


it('falha de forma controlada para fuso legado invalido e usa padrao para ausente', async () => {
  const { tenantA } = await seed();
  await Tenant.updateOne({ _id: tenantA._id }, { timezone: 'invalid/zone' });
  const response = await request(app).get('/api/public/stores/loja-a/status').expect(409);
  expect(response.body.error.code).toBe('INVALID_STORE_TIMEZONE');
  await Tenant.updateOne({ _id: tenantA._id }, { $unset: { timezone: 1 } });
  expect((await request(app).get('/api/public/stores/loja-a/status').expect(200)).body.timezone).toBe('America/Sao_Paulo');
});


it('devolve somente componentes baixados de combo e preserva esgotamento manual', async () => {
  const { tenantA, productA } = await seed();
  await Product.updateOne({ _id: productA._id }, { estoque: 5 });
  const combo = await Product.create({ tenantId: objectId(tenantA._id), nome: 'Combo fixo', tipo: 'combo', combo_mode: 'fixed', preco_centavos: 1500, preco: 15, ativo: true,
    combo_itens_fixos: [{ produtoId: productA._id, quantidade: 2 }] });
  const auth = await registerCustomer('loja-a', '24999997008');
  const created = await request(app).post('/api/customer/stores/loja-a/orders').set('Cookie', auth.cookies)
    .set('x-csrf-token', auth.csrf).set('Idempotency-Key', 'combo-restock-001')
    .send({ items: [{ productId: String(combo._id), quantity: 1, options: [] }, { productId: String(productA._id), quantity: 1, options: [] }], deliveryType: 'pickup', paymentMethod: 'pix' }).expect(201);
  expect((await Product.findById(productA._id).lean())?.estoque).toBe(2);
  await Product.updateOne({ _id: productA._id }, { esgotado: true, esgotado_automatico: false });
  const admin = await tenantAdminCookie(objectId(tenantA._id));
  const cancelled = await request(app).patch(`/api/tenant/stores/loja-a/orders/${created.body.orderId}/status`).set('Cookie', admin)
    .set('x-csrf-token', 'tenant-test-csrf').send({ status: 'Cancelado', reason: 'Cliente desistiu', stockDisposition: 'mixed', stockReturns: [{ productId: String(productA._id), returnQuantity: 2 }] }).expect(200);
  expect(cancelled.body.order.cancellation.items).toHaveLength(1);
  expect(cancelled.body.order.cancellation.items[0]).toMatchObject({ orderedQuantity: 3, returnedQuantity: 2, lostQuantity: 1, pendingQuantity: 0 });
  const product = await Product.findById(productA._id).lean();
  expect(product?.estoque).toBe(4);
  expect(product?.esgotado).toBe(true);
  expect(await StockMovement.countDocuments({ orderId: created.body.orderId, productId: combo._id })).toBe(0);
});


it('rejeita troca de conta entre consulta da sessao e envio sem criar pedido', async () => {
  const { tenantA, productA } = await seed();
  const a = await registerCustomer('loja-a', '24999997009');
  const b = await registerCustomer('loja-a', '24999997010');
  const session = await request(app).get('/api/customer/stores/loja-a/auth/session').set('Cookie', a.cookies).expect(200);
  const accountId = session.body.user.id;
  const payload = { items: [{ productId: String(productA._id), quantity: 1, options: [] }], deliveryType: 'pickup', paymentMethod: 'cash' };
  const create = (auth: typeof a) => request(app).post('/api/customer/stores/loja-a/orders')
    .set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).set('idempotency-key', 'account-precondition-001')
    .set('x-checkout-account-id', accountId).send(payload);
  const rejected = await create(b).expect(409);
  expect(rejected.body.error.code).toBe('CHECKOUT_ACCOUNT_CHANGED');
  expect(await Order.countDocuments({ tenantId: tenantA._id })).toBe(0);
  expect(await StockMovement.countDocuments({ tenantId: tenantA._id })).toBe(0);
  const original = await create(a).expect(201);
  // The client may lose this response and then need a new authenticated session.
  await request(app).post('/api/customer/stores/loja-a/orders').set('Cookie', a.cookies)
    .set('x-csrf-token', 'invalid').set('idempotency-key', 'account-precondition-001')
    .set('x-checkout-account-id', accountId).send(payload).expect(403);
  const login = await request(app).post('/api/customer/stores/loja-a/auth/login')
    .send({ phone: '24999997009', password: 'SenhaForte123' }).expect(200);
  const renewedCookies = responseCookies(login);
  const replay = await create({ response: login, cookies: renewedCookies, csrf: csrfFrom(renewedCookies) }).expect(201);
  expect(replay.body.orderId).toBe(original.body.orderId);
  await create(b).expect(409);
  expect(await Order.countDocuments({ tenantId: tenantA._id })).toBe(1);
  expect(await StockMovement.countDocuments({ tenantId: tenantA._id, type: 'sale' })).toBe(1);
});

it('exige comprovante e conta para vincular uma compra por telefone e credita uma única vez', async () => {
  const { tenantA, productA } = await seed();
  const base = '/api/customer/stores/loja-a';
  const phone = '24999997011';
  const account = await registerCustomer('loja-a', phone);
  const another = await registerCustomer('loja-a', '24999997012');
  await StoreSettings.updateOne({ tenantId: tenantA._id }, { fidelidade_ativa: true, pontos_por_real: 1 });
  const identify = await request(app).post(base + '/auth/identify').send({ phone }).expect(200);
  const cookies = responseCookies(identify);
  const receipt = await request(app).post(base + '/orders').set('Cookie', cookies).set('x-csrf-token', csrfFrom(cookies))
    .set('idempotency-key', 'pending-points-order').send({ items: [{ productId: String(productA._id), quantity: 1 }], deliveryType: 'pickup', paymentMethod: 'pix' }).expect(201);
  const { orderId, trackingToken } = receipt.body;
  const detail = base + '/me/orders/' + orderId;
  await request(app).get(detail).set('Cookie', account.cookies).expect(404);
  const claim = (auth: typeof account, token: string) => request(app).post(detail + '/claim').set('Cookie', auth.cookies).set('x-csrf-token', auth.csrf).send({ token });
  await claim(another, trackingToken).expect(404);
  await claim(account, 'z'.repeat(43)).expect(404);
  const admin = await tenantAdminCookie(objectId(tenantA._id));
  await request(app).patch(`/api/tenant/stores/loja-a/orders/${orderId}/status`).set('Cookie', admin)
    .set('x-csrf-token', 'tenant-test-csrf').send({ status: 'Entregue' }).expect(200);
  expect((await User.findById(account.response.body.user.id).lean())?.pontos).toBe(0);
  await Promise.all([claim(account, trackingToken).expect(200), claim(account, trackingToken).expect(200)]);
  await request(app).get(detail).set('Cookie', account.cookies).expect(200);
  expect((await User.findById(account.response.body.user.id).lean())?.pontos).toBe(10);
});
