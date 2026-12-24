import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSafeMapUrl,
  validateCheckoutInput,
  validateCmsUpdate,
  validatePhone,
} from '../server/validation.js';

test('checkout validation rejects direct card data, unconfigured methods, oversized personalization, and enforces DOP', () => {
  const allowed = ['Transferencia Bancaria', 'Pago Contra Entrega'];
  const baseCustomer = {
    name: 'Lucía Pérez',
    email: 'lucia@example.com',
    phone: '809-555-0199',
    address: 'Av. Abraham Lincoln 45',
  };

  const withCard = validateCheckoutInput(
    {
      customer: baseCustomer,
      paymentMethod: 'Transferencia Bancaria',
      cardNumber: '4111111111111111',
      items: [{ productId: 'prod-passport-01', quantity: 1, customization: 'L.P.' }],
    },
    allowed,
  );
  assert.equal(withCard.ok, false);

  const disabledMethod = validateCheckoutInput(
    {
      customer: baseCustomer,
      paymentMethod: 'Tarjeta de Crédito / Débito',
      items: [{ productId: 'prod-passport-01', quantity: 1, customization: 'L.P.' }],
    },
    allowed,
  );
  assert.equal(disabledMethod.ok, false);

  const tooLongCustom = validateCheckoutInput(
    {
      customer: baseCustomer,
      paymentMethod: 'Transferencia Bancaria',
      items: [
        {
          productId: 'prod-passport-01',
          quantity: 1,
          customization: 'ESTA CADENA SUPERA VEINTICUATRO CARACTERES',
        },
      ],
    },
    allowed,
  );
  assert.equal(tooLongCustom.ok, false);

  const valid = validateCheckoutInput(
    {
      customer: baseCustomer,
      paymentMethod: 'Transferencia Bancaria',
      currency: 'USD', // Must always be coerced to DOP server-side
      items: [{ productId: 'prod-passport-01', quantity: 2, customization: 'L.P.' }],
    },
    allowed,
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.data?.currency, 'DOP');
  assert.equal(valid.data?.customer.phone, '809-555-0199');
  assert.equal(valid.data?.items[0].customization, 'L.P.');
});

test('checkout validation enforces mandatory phone, validates optional reference and coordinates, and blocks client mapUrl injection', () => {
  const allowed = ['Transferencia Bancaria', 'Pago Contra Entrega'];
  const baseItems = [{ productId: 'prod-passport-01', quantity: 1, customization: '' }];

  // Phone unit checks
  assert.equal(validatePhone('').ok, false);
  assert.equal(validatePhone('1234567').ok, false); // < 8 digits
  assert.equal(validatePhone('1234567890123456').ok, false); // > 15 digits
  assert.equal(validatePhone('809-ABC-0000').ok, false); // letters
  assert.equal(validatePhone('+1 (809) 555-0199').ok, true);
  assert.equal(validatePhone('829 555 0144').ok, true);

  // Missing phone rejected
  const missingPhone = validateCheckoutInput(
    {
      customer: { name: 'Lucía Pérez', email: 'lucia@example.com', address: 'Av. Abraham Lincoln 45' },
      paymentMethod: 'Transferencia Bancaria',
      items: baseItems,
    },
    allowed,
  );
  assert.equal(missingPhone.ok, false);

  // Out-of-range coordinates rejected
  const badLat = validateCheckoutInput(
    {
      customer: {
        name: 'Lucía Pérez',
        email: 'lucia@example.com',
        phone: '809-555-0199',
        address: 'Av. Abraham Lincoln 45',
        location: { lat: 95, lng: -69.93 },
      },
      paymentMethod: 'Transferencia Bancaria',
      items: baseItems,
    },
    allowed,
  );
  assert.equal(badLat.ok, false);

  const badLng = validateCheckoutInput(
    {
      customer: {
        name: 'Lucía Pérez',
        email: 'lucia@example.com',
        phone: '809-555-0199',
        address: 'Av. Abraham Lincoln 45',
        location: { lat: 18.48, lng: -190 },
      },
      paymentMethod: 'Transferencia Bancaria',
      items: baseItems,
    },
    allowed,
  );
  assert.equal(badLng.ok, false);

  // Oversized reference (> 160 chars) rejected
  const longRef = validateCheckoutInput(
    {
      customer: {
        name: 'Lucía Pérez',
        email: 'lucia@example.com',
        phone: '809-555-0199',
        address: 'Av. Abraham Lincoln 45',
        reference: 'A'.repeat(165),
      },
      paymentMethod: 'Transferencia Bancaria',
      items: baseItems,
    },
    allowed,
  );
  assert.equal(longRef.ok, false);

  // Client-injected mapUrl rejected in all positions
  const injectedCustomerMapUrl = validateCheckoutInput(
    {
      customer: {
        name: 'Lucía Pérez',
        email: 'lucia@example.com',
        phone: '809-555-0199',
        address: 'Av. Abraham Lincoln 45',
        mapUrl: 'https://evil.example/phish',
      },
      paymentMethod: 'Transferencia Bancaria',
      items: baseItems,
    },
    allowed,
  );
  assert.equal(injectedCustomerMapUrl.ok, false);

  const injectedRootMapUrl = validateCheckoutInput(
    {
      customer: {
        name: 'Lucía Pérez',
        email: 'lucia@example.com',
        phone: '809-555-0199',
        address: 'Av. Abraham Lincoln 45',
      },
      mapUrl: 'javascript:alert(1)',
      paymentMethod: 'Transferencia Bancaria',
      items: baseItems,
    },
    allowed,
  );
  assert.equal(injectedRootMapUrl.ok, false);

  // Valid payload with reference & coordinates
  const validWithMap = validateCheckoutInput(
    {
      customer: {
        name: 'Lucía Pérez',
        email: 'lucia@example.com',
        phone: '809-555-0199',
        address: 'Av. Abraham Lincoln 45, Piantini, Santo Domingo',
        reference: 'Apto 4B, frente al parque',
        location: { lat: 18.48612345, lng: -69.93123456 },
      },
      paymentMethod: 'Transferencia Bancaria',
      items: baseItems,
    },
    allowed,
  );
  assert.equal(validWithMap.ok, true);
  assert.equal(validWithMap.data?.customer.reference, 'Apto 4B, frente al parque');
  assert.deepEqual(validWithMap.data?.customer.location, { lat: 18.486123, lng: -69.931235 });
  assert.equal(
    buildSafeMapUrl(validWithMap.data?.customer.location),
    'https://www.google.com/maps?q=18.486123,-69.931235',
  );
  assert.equal(buildSafeMapUrl(undefined), undefined);
});

test('CMS commerce validation allows zero rates and rejects negative or out-of-range values', () => {
  const validZero = validateCmsUpdate({
    expectedVersion: 1,
    config: {
      commerce: {
        shippingFeeDop: 0,
        freeShippingThresholdDop: 0,
        taxRatePercent: 0,
      },
    },
  });
  assert.equal(validZero.ok, true);
  assert.equal(validZero.data?.config.currency, 'DOP');
  assert.deepEqual(validZero.data?.config.commerce, {
    shippingFeeDop: 0,
    freeShippingThresholdDop: 0,
    taxRatePercent: 0,
  });

  const negShipping = validateCmsUpdate({
    expectedVersion: 1,
    config: { commerce: { shippingFeeDop: -50, freeShippingThresholdDop: 5000, taxRatePercent: 18 } },
  });
  assert.equal(negShipping.ok, false);

  const badTax = validateCmsUpdate({
    expectedVersion: 1,
    config: { commerce: { shippingFeeDop: 350, freeShippingThresholdDop: 5000, taxRatePercent: 105 } },
  });
  assert.equal(badTax.ok, false);
});
