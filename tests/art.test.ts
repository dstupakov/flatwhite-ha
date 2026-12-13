import { afterAll, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());

const { greeting, artCars } = await import('../src/art');

describe('frame art', () => {
  test('greets by the hour', () => {
    expect(greeting(3)).toBe('Good night');
    expect(greeting(9)).toBe('Good morning');
    expect(greeting(13)).toBe('Good afternoon');
    expect(greeting(20)).toBe('Good evening');
  });
  test('each car: battery, range with its unit, and charging', () => {
    const st = (state: string, attributes: Record<string, unknown> = {}) => ({ entity_id: '', state, attributes });
    const hass = { states: {
      'sensor.a6_level': st('80'), 'sensor.a6_range': st('226.4', { unit_of_measurement: 'mi' }), 'binary_sensor.a6_charging': st('off'), 'binary_sensor.a6_plugged': st('off'),
      'sensor.ps_level': st('61'), 'sensor.ps_range': st('124', { unit_of_measurement: 'mi' }), 'binary_sensor.ps_charging': st('on'),
    } } as any;
    const tesla = { vehicles: [
      { make: 'stellantis', name: 'A6 e-tron', entities: { level: 'sensor.a6_level', range: 'sensor.a6_range', charging: 'binary_sensor.a6_charging', plugged: 'binary_sensor.a6_plugged' } },
      { make: 'stellantis', name: 'Polestar 2', entities: { level: 'sensor.ps_level', range: 'sensor.ps_range', charging: 'binary_sensor.ps_charging' } },
    ] } as any;
    expect(artCars(hass, tesla)).toEqual([
      { name: 'A6 e-tron', level: 80, range: '226 mi', charge: '' },
      { name: 'Polestar 2', level: 61, range: '124 mi', charge: 'Charging' },
    ]);
  });
});
