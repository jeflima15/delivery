import { expect, test, type Page } from '@playwright/test';

const slug = 'invariantes-pedido';
const instant = '2026-11-14T03:30:00.000Z';
const cancellation = {
  reason: 'Cancelado pelo cliente',
  stockDisposition: 'mixed',
  items: [
    { productId: '507f1f77bcf86cd799439021', productName: 'Produto excluído do catálogo', returnedQuantity: 0, lostQuantity: 1, pendingQuantity: 2 },
    { productId: '507f1f77bcf86cd799439022', productName: 'Produto com retorno parcial', returnedQuantity: 3, lostQuantity: 1, pendingQuantity: 0 },
  ],
};
const order = {
  _id: '507f1f77bcf86cd799439099', orderNumber: 42, status: 'Cancelado', tipo_entrega: 'pickup', metodo_pagamento: 'pix',
  cliente: { nome: 'Cliente do histórico', telefone: '24999999999' }, total: 50, total_centavos: 5000, frete: 0,
  itens: [{ nome: 'Bolo de chocolate', quantidade: 1, preco_unitario: 50, subtotal: 50 }],
  historico_status: [{ status: 'Cancelado', data: instant }], createdAt: instant, updatedAt: instant, cancellation,
};

async function adminHistory(page: Page, historyOrder = order) {
  await page.route(`**/api/tenant/stores/${slug}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/me')) return route.fulfill({ json: {
      success: true, account: { id: '507f1f77bcf86cd799439011', name: 'Lojista' },
      tenant: { id: '507f1f77bcf86cd799439012', slug, name: 'Loja Manaus', timezone: 'America/Manaus', onboarding: { completed: true } },
      membership: { role: 'tenant_owner' }, permissions: ['orders:read', 'orders:write'],
    } });
    if (path.endsWith('/orders/history')) return route.fulfill({ json: {
      success: true, items: [historyOrder], pagination: { page: 1, pages: 1, total: 1 }, period: { timezone: 'America/Manaus' },
    } });
    if (path.endsWith('/settings/operational-status')) return route.fulfill({ json: { success: true, is_open: true, statusText: 'Aberta' } });
    return route.fulfill({ json: { success: true, items: [], settings: {}, metrics: {} } });
  });
  await page.goto(`/${slug}/admin/pedidos`);
  await page.getByRole('button', { name: 'Historico', exact: true }).click();
  await page.getByRole('button', { name: 'Detalhes', exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole('heading', { name: 'Detalhes do pedido', exact: true })).toBeVisible();
}

test.use({ timezoneId: 'Asia/Tokyo', viewport: { width: 1440, height: 900 } });

test('histórico usa data e hora de Manaus e identifica quantidades do cancelamento', async ({ page }) => {
  await adminHistory(page);
  const stock = page.getByRole('region', { name: 'Estoque no cancelamento' });
  const pendingItem = stock.getByRole('listitem').filter({ hasText: 'Produto excluído do catálogo' });
  const returnedItem = stock.getByRole('listitem').filter({ hasText: 'Produto com retorno parcial' });
  await expect(pendingItem).toContainText('Pendente de revisão');
  await expect(pendingItem.locator('dd')).toHaveText(['0', '1', '2']);
  await expect(returnedItem.locator('dd')).toHaveText(['3', '1', '0']);
  await page.getByRole('button', { name: 'Pedido Cancelado', exact: true }).click();
  await expect(page.getByText('13 de nov de 2026, 23:30', { exact: true })).toBeVisible();
  await expect(page.getByText('14 de nov de 2026, 23:30', { exact: true })).toHaveCount(0);
});

test('histórico legado sem quantidades mantém o detalhe acessível', async ({ page }) => {
  await adminHistory(page, { ...order, cancellation: { ...cancellation, items: [] } });
  await expect(page.getByRole('region', { name: 'Estoque no cancelamento' }))
    .toContainText('Não há quantidades de estoque detalhadas neste cancelamento.');
  await page.getByRole('button', { name: 'Pedido Cancelado', exact: true }).click();
  await expect(page.getByText('13 de nov de 2026, 23:30', { exact: true })).toBeVisible();
});

test('pedido entregue com objeto cancellation vazio não exibe estoque de cancelamento', async ({ page }) => {
  await adminHistory(page, { ...order, status: 'Entregue', cancellation: { ...cancellation, items: [] } });
  await expect(page.getByRole('region', { name: 'Estoque no cancelamento' })).toHaveCount(0);
});

test('cliente mantém calendário do dispositivo e oculta dados internos de cancelamento', async ({ page }) => {
  await page.route(`**/api/public/stores/${slug}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/status')) return route.fulfill({ json: { success: true, is_open: true, timezone: 'America/Manaus' } });
    return route.fulfill({ json: {
      success: true, tenant: { slug }, settings: { nome_loja: 'Loja Manaus', is_open: true, timezone: 'America/Manaus' },
      categories: [], products: [], blocks: [],
    } });
  });
  await page.route(`**/api/customer/stores/${slug}/auth/session`, route => route.fulfill({ json: {
    success: true, authenticated: true, passwordVerified: true,
    user: { id: '507f1f77bcf86cd799439013', nome: 'Cliente do histórico', telefone: '24999999999', enderecos: [] },
  } }));
  await page.route(`**/api/customer/stores/${slug}/me/orders?*`, route => route.fulfill({ json: {
    success: true, pagination: { page: 1, pages: 1, total: 1 }, items: [{
      id: order._id, orderNumber: 42, status: 'Cancelado', deliveryType: 'pickup', paymentMethod: 'pix', totalCents: 5000,
      shippingCents: 0, discountCents: 0, createdAt: instant, history: order.historico_status, cancellation,
      items: [{ name: 'Bolo de chocolate', quantity: 1, unitPriceCents: 5000, subtotalCents: 5000, options: [] }],
    }],
  } }));
  await page.goto(`/${slug}`);
  await page.getByRole('button', { name: 'Pedidos', exact: true }).filter({ visible: true }).first().click();
  await page.getByRole('button', { name: 'Finalizados', exact: true }).click();
  await page.getByRole('button', { name: /Pedido #?42/ }).click();
  await expect(page.getByRole('heading', { name: 'Detalhes do pedido', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Estoque no cancelamento' })).toHaveCount(0);
  await expect(page.getByText('Produto excluído do catálogo')).toHaveCount(0);
  await page.getByRole('button', { name: 'Pedido Cancelado', exact: true }).click();
  await expect(page.getByText('14 de nov de 2026, 12:30', { exact: true })).toBeVisible();
});
