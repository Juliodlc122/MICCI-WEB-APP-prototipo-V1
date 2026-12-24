import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_PRODUCTS,
  addToCart,
  calculateCartSummary,
  computeSalesAnalytics,
  escapeCsvCell,
  filterOrders,
  formatCurrency,
  formatTelUrl,
  formatWhatsappUrl,
  generateOrdersCsv,
  generateOrdersPdfBytes,
  getCategories,
  isValidPhoneNumber,
  normalizeCustomization,
  removeCartItem,
  reorderSections,
  updateCartItemQuantity,
} from '../js/core.js';

test('cart merges identical product + customization and separates different engravings', () => {
  const passport = INITIAL_PRODUCTS[0];
  let cart = addToCart([], passport, 2, '  M.C.R.  ');
  cart = addToCart(cart, passport, 1, 'M.C.R.');
  assert.equal(cart.length, 1);
  assert.equal(cart[0].quantity, 3);
  assert.equal(cart[0].customization, 'M.C.R.');

  cart = addToCart(cart, passport, 1, 'J.D.');
  cart = addToCart(cart, passport, 1, '');
  assert.equal(cart.length, 3);
});

test('cart quantity increment, decrement, and removal behave deterministically', () => {
  const tag = INITIAL_PRODUCTS[1];
  let cart = addToCart([], tag, 1, 'A.B.');
  const key = cart[0].lineKey;

  cart = updateCartItemQuantity(cart, key, 2);
  assert.equal(cart[0].quantity, 3);

  cart = updateCartItemQuantity(cart, key, -3);
  assert.equal(cart.length, 0);

  cart = addToCart([], tag, 2, '');
  cart = removeCartItem(cart, cart[0].lineKey);
  assert.equal(cart.length, 0);
});

test('calculateCartSummary uses exact DOP cents math and configurable CMS shipping/ITBIS rates', () => {
  // Default mock initial rates: shipping 350 DOP, free threshold 5000 DOP, ITBIS 18%
  const below = calculateCartSummary([{ price: 4200, quantity: 1 }]);
  assert.equal(below.subtotal, 4200);
  assert.equal(below.tax, 756);
  assert.equal(below.shipping, 350);
  assert.equal(below.total, 5306);
  assert.equal(below.isFreeShipping, false);
  assert.equal(below.freeShippingEnabled, true);
  assert.equal(below.remainingForFreeShipping, 800);
  assert.equal(below.freeShippingProgress, 84);

  // At/above threshold: 6800 DOP -> ITBIS 1224 + Shipping 0 = 8024
  const above = calculateCartSummary([{ price: 6800, quantity: 1 }]);
  assert.equal(above.subtotal, 6800);
  assert.equal(above.tax, 1224);
  assert.equal(above.shipping, 0);
  assert.equal(above.total, 8024);
  assert.equal(above.isFreeShipping, true);
  assert.equal(above.freeShippingProgress, 100);

  // Custom CMS rates: freeShippingThresholdDop = 0 disables automatic free shipping
  const noFreeThreshold = calculateCartSummary([{ price: 12000, quantity: 1 }], {
    shippingFeeDop: 500,
    freeShippingThresholdDop: 0,
    taxRatePercent: 10,
  });
  assert.equal(noFreeThreshold.subtotal, 12000);
  assert.equal(noFreeThreshold.tax, 1200);
  assert.equal(noFreeThreshold.shipping, 500);
  assert.equal(noFreeThreshold.total, 13700);
  assert.equal(noFreeThreshold.isFreeShipping, false);
  assert.equal(noFreeThreshold.freeShippingEnabled, false);

  // Custom CMS rates: shippingFeeDop = 0 and taxRatePercent = 0
  const zeroFees = calculateCartSummary([{ price: 3500, quantity: 1 }], {
    shippingFeeDop: 0,
    freeShippingThresholdDop: 0,
    taxRatePercent: 0,
  });
  assert.equal(zeroFees.subtotal, 3500);
  assert.equal(zeroFees.tax, 0);
  assert.equal(zeroFees.shipping, 0);
  assert.equal(zeroFees.total, 3500);
  assert.equal(zeroFees.isFreeShipping, true);
});

test('currency formatting uses RD$ (DOP) exclusively without floating point drift', () => {
  assert.equal(formatCurrency(3500), 'RD$ 3,500.00');
  assert.equal(formatCurrency(0), 'RD$ 0.00');
  assert.equal(formatCurrency(14500.5), 'RD$ 14,500.50');
});

test('customization enforces 24-character max and strips unsafe characters', () => {
  const cleaned = normalizeCustomization('  <script>M.C.R. 12345678901234567890  ');
  assert.equal(cleaned.length <= 24, true);
  assert.equal(cleaned.includes('<'), false);
});

test('dynamic categories and order filtering combine search, status, and date ranges', () => {
  const cats = getCategories([
    ...INITIAL_PRODUCTS,
    { id: 'prod-new', name: 'Caja Relojes', category: 'Relojería', price: 5400, active: true },
  ]);
  assert.equal(cats.includes('Todas'), true);
  assert.equal(cats.includes('Relojería'), true);

  const orders = [
    {
      id: 'MICCI-20260501-AAAA',
      createdAt: '2026-05-01T10:00:00.000Z',
      status: 'Pedido recibido',
      customer: { name: 'Ana Morales', email: 'ana@example.com', phone: '809-555-0199' },
      totals: { total: 4200 },
      items: [{ category: 'Personalizados', unitPrice: 4200, quantity: 1 }],
    },
    {
      id: 'MICCI-20260510-BBBB',
      createdAt: '2026-05-10T10:00:00.000Z',
      status: 'Completado',
      customer: { name: 'Carlos Ruiz', email: 'carlos@example.com', phone: '829-444-0100' },
      totals: { total: 9800 },
      items: [{ category: 'Equipaje de Cabina', unitPrice: 9800, quantity: 1 }],
    },
  ];

  const byDate = filterOrders(orders, { dateFrom: '2026-05-05', dateTo: '2026-05-12' });
  assert.equal(byDate.length, 1);
  assert.equal(byDate[0].id, 'MICCI-20260510-BBBB');

  const byPhone = filterOrders(orders, { search: '809555' });
  assert.equal(byPhone.length, 1);
  assert.equal(byPhone[0].id, 'MICCI-20260501-AAAA');

  const analytics = computeSalesAnalytics(orders, INITIAL_PRODUCTS, { days: 7 });
  assert.equal(analytics.totalReceivedVolume, 14000);
  assert.equal(analytics.totalCollectedRevenue, 9800);
  assert.equal(analytics.pendingOrdersCount, 1);
  assert.equal(analytics.activeProductsCount, 6);
});

test('phone validation and tel/WhatsApp URL helpers format Dominican (809/829/849) and international numbers safely', () => {
  assert.equal(isValidPhoneNumber('809-555-0199'), true);
  assert.equal(isValidPhoneNumber('+1 (829) 555-0122'), true);
  assert.equal(isValidPhoneNumber('8495550100'), true);
  assert.equal(isValidPhoneNumber('12345'), false);
  assert.equal(isValidPhoneNumber('javascript:12345678'), false);

  assert.equal(formatTelUrl('809-555-0199'), 'tel:8095550199');
  assert.equal(formatTelUrl('+1 (809) 555-0199'), 'tel:+18095550199');
  assert.equal(formatTelUrl('invalid'), '');

  assert.equal(formatWhatsappUrl('809-555-0199'), 'https://wa.me/18095550199');
  assert.equal(formatWhatsappUrl('829 555 0144'), 'https://wa.me/18295550144');
  assert.equal(formatWhatsappUrl('849-555-0188'), 'https://wa.me/18495550188');
  assert.equal(formatWhatsappUrl('+1 809-555-0199'), 'https://wa.me/18095550199');
  assert.equal(formatWhatsappUrl('+34 612 345 678'), 'https://wa.me/34612345678');
  assert.equal(formatWhatsappUrl(''), '');
});

test('CSV export includes UTF-8 BOM, phone/reference/mapUrl columns, DOP/RD$ amounts, legacy compatibility, and neutralizes CSV formula injection', () => {
  assert.equal(escapeCsvCell('=CMD()'), "'=CMD()");
  assert.equal(escapeCsvCell('+1+1'), "'+1+1");
  assert.equal(escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");

  const csv = generateOrdersCsv([
    {
      id: 'MICCI-20260501-AAAA',
      createdAt: '2026-05-01T12:00:00.000Z',
      customer: {
        name: '=HYPERLINK("http://evil")',
        email: 'test@example.com',
        phone: '809-555-0199',
        address: 'Calle 1',
        reference: 'Apto 4B, frente al parque',
        mapUrl: 'https://www.google.com/maps?q=18.4861,-69.9312',
      },
      paymentMethod: 'Transferencia Bancaria',
      status: 'Pedido recibido',
      paymentStatus: 'Pago pendiente',
      currency: 'DOP',
      items: [{ name: 'Porta Pasaporte', quantity: 1, customization: 'M.C.' }],
      totals: { subtotal: 4200, tax: 756, shipping: 350, total: 5306 },
    },
    {
      // Legacy order without phone, reference, or mapUrl
      id: 'MICCI-20260401-OLD1',
      createdAt: '2026-04-01T12:00:00.000Z',
      customer: { name: 'Cliente Histórico', email: 'old@example.com', address: 'Calle Antigua 10' },
      paymentMethod: 'Transferencia Bancaria',
      status: 'Completado',
      paymentStatus: 'Pago confirmado',
      currency: 'DOP',
      items: [{ name: 'Porta Pasaporte', quantity: 1 }],
      totals: { subtotal: 4200, tax: 756, shipping: 350, total: 5306 },
    },
  ]);

  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.equal(csv.includes('Teléfono'), true);
  assert.equal(csv.includes('Referencia'), true);
  assert.equal(csv.includes('Enlace de Mapa'), true);
  assert.equal(csv.includes('809-555-0199'), true);
  assert.equal(csv.includes('Apto 4B'), true);
  assert.equal(csv.includes('https://www.google.com/maps?q=18.4861,-69.9312'), true);
  assert.equal(csv.includes('MICCI-20260401-OLD1'), true);
  assert.equal(csv.includes("'=HYPERLINK"), true);
  assert.equal(csv.includes('DOP'), true);
  assert.equal(csv.includes('RD$ 5,306.00'), true);
  assert.equal(csv.includes('USD'), false);
});

test('native PDF 1.4 generator produces valid multi-page binary PDF in DOP (RD$) with phone, address, reference, and legacy fallback', () => {
  const manyOrders = Array.from({ length: 18 }, (_, i) => ({
    id: `MICCI-20260501-${String(i).padStart(4, '0')}`,
    createdAt: '2026-05-01T12:00:00.000Z',
    status: 'Pedido recibido',
    paymentStatus: 'Pago pendiente',
    paymentMethod: 'Transferencia Bancaria',
    currency: 'DOP',
    customer:
      i === 0
        ? {
            name: `Cliente Prueba ${i}`,
            email: `c${i}@example.com`,
            phone: '809-555-0199',
            address: 'Av. Winston Churchill 100',
            reference: 'Torre Norte, Apto 5A',
          }
        : {
            // Legacy order without phone/reference
            name: `Cliente Prueba ${i}`,
            email: `c${i}@example.com`,
            address: 'Av. Winston Churchill 100',
          },
    items: [{ name: 'Porta Pasaporte Bicolor Italiano', quantity: 1, unitPrice: 4200, customization: 'M.C.R.' }],
    totals: { subtotal: 4200, tax: 756, shipping: 350, total: 5306 },
  }));

  const bytes = generateOrdersPdfBytes(manyOrders);
  const text = new TextDecoder().decode(bytes);
  assert.equal(text.startsWith('%PDF-1.4\n'), true);
  assert.equal(text.includes('%%EOF'), true);
  assert.equal(text.includes('Telefono: 809-555-0199'), true);
  assert.equal(text.includes('Referencia: Torre Norte, Apto 5A'), true);
  assert.equal(text.includes('Telefono: -'), true);
  assert.equal(text.includes('RD$'), true);
  assert.equal(text.includes('USD'), false);
  assert.equal(text.includes('/Count 2') || text.includes('/Count 3'), true);
});

test('CMS section reordering stays bounded safely', () => {
  const initial = ['hero', 'catalog', 'atelier'];
  assert.deepEqual(reorderSections(initial, 0, -1), ['hero', 'catalog', 'atelier']);
  assert.deepEqual(reorderSections(initial, 0, 1), ['catalog', 'hero', 'atelier']);
  assert.deepEqual(reorderSections(initial, 2, 1), ['hero', 'catalog', 'atelier']);
});
