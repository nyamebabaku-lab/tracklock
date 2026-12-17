import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAddress } from '../src/lib/address.js';

test('reads the GhanaPostGPS code and a short place name', () => {
  const a = parseAddress({ digitalCode: 'GD-110-6313', addressLine1: '19, Patrice Lumumba Road, Airport Residential Area, Accra, Ayawaso West Municipal District, Greater Accra Region, GD-110-6313, Ghana', postalCode: 'GD-110-6313' });
  assert.equal(a.code, 'GD-110-6313');
  assert.equal(a.place, 'Patrice Lumumba Road, Airport Residential Area, Accra, Ayawaso West Municipal District');
});

test('array answer without a code still gives the area', () => {
  const a = parseAddress([{ digitalCode: '', addressLine1: 'Ofankor, Pokuase, Ga North Municipal District, Greater Accra Region, Ghana' }]);
  assert.equal(a.code, '');
  assert.equal(a.place, 'Ofankor, Pokuase, Ga North Municipal District, Greater Accra Region');
});

test('wrapped {data} answer and nothing useful', () => {
  assert.equal(parseAddress({ success: true, data: { digitalCode: 'GA-123-4567', addressLine1: '' } }).code, 'GA-123-4567');
  assert.equal(parseAddress([]), null);
});
