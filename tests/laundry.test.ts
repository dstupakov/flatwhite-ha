import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => document.body.replaceChildren());

const { discover } = await import('../src/discover');
const { laundryPhase, laundryProgress, laundryActive, FlatwhiteLaundryCard } = await import('../src/laundry');
if (!customElements.get('flatwhite-laundry-card')) customElements.define('flatwhite-laundry-card', FlatwhiteLaundryCard);

/** An LG ThinQ washer and dryer as Home Assistant 2026.12 reports them. */
function lgHass(states: Record<string, string> = {}) {
  const machine = (prefix: string, device: string) => ({
    [`sensor.${prefix}_current_status`]: ['sensor', 'current_state', device],
    [`sensor.${prefix}_remaining_time`]: ['sensor', 'remain', device],
    [`sensor.${prefix}_total_time`]: ['sensor', 'total', device],
    [`select.${prefix}_operation`]: ['select', 'operation_mode', device],
    [`binary_sensor.${prefix}_remote_start`]: ['binary_sensor', 'remote_control_enabled', device],
  });
  const all = { ...machine('laundry_dryer', 'dry'), ...machine('laundry_front_load_washer', 'wash') };
  const entities: Record<string, any> = {}, hassStates: Record<string, any> = {};
  for (const [id, [, tk, device]] of Object.entries(all)) {
    entities[id] = { entity_id: id, platform: 'lg_thinq', translation_key: tk, device_id: device };
    hassStates[id] = { entity_id: id, state: states[id] ?? 'unknown', attributes: {} };
  }
  return {
    states: hassStates, entities,
    devices: { dry: { id: 'dry', name: 'Dryer', model: 'RV13D4AMH_D_US (DEVICE_DRYER)', area_id: 'laundry' }, wash: { id: 'wash', name: 'Front Load Washer', model: 'F3P2CYVAT__ (DEVICE_WASHER)', area_id: 'laundry' } },
    areas: { laundry: { area_id: 'laundry', name: 'Laundry' } }, floors: {},
    callService: async () => {}, connection: { connected: true },
  } as any;
}

describe('laundry discovery', () => {
  test('finds an LG washer then dryer with their sibling entities, in their room', () => {
    const found = discover(lgHass());
    expect(found.laundry?.machines.map(m => m.kind)).toEqual(['washer', 'dryer']);
    expect(found.laundry?.machines[1]).toMatchObject({
      name: 'Dryer', status: 'sensor.laundry_dryer_current_status', remaining: 'sensor.laundry_dryer_remaining_time',
      total: 'sensor.laundry_dryer_total_time', operation: 'select.laundry_dryer_operation', remote: 'binary_sensor.laundry_dryer_remote_start',
    });
    expect(found.placement?.laundry).toBe('laundry');
  });
});

describe('laundry state', () => {
  test('names the phase by machine', () => {
    expect(laundryPhase({ kind: 'dryer', status: '' }, 'running')).toBe('Drying');
    expect(laundryPhase({ kind: 'washer', status: '' }, 'spinning')).toBe('Spinning');
    expect(laundryActive('power_off')).toBe(false);
    expect(laundryActive('rinsing')).toBe(true);
  });
  test('works out time left and share done from the end time and the cycle length', () => {
    const end = new Date(Date.now() + 30 * 60000).toISOString();
    const hass = lgHass({ 'sensor.laundry_front_load_washer_remaining_time': end, 'sensor.laundry_front_load_washer_total_time': '60' });
    const p = laundryProgress(hass, discover(hass).laundry!.machines[0]);
    expect(p.left).toBe(30);
    expect(Math.round(p.done)).toBe(50);
  });
  test('the card shows time left, and Start only with Remote Start on', () => {
    const end = new Date(Date.now() + 45 * 60000).toISOString();
    const hass = lgHass({ 'sensor.laundry_front_load_washer_current_status': 'rinsing', 'sensor.laundry_front_load_washer_remaining_time': end,
      'sensor.laundry_dryer_current_status': 'power_off', 'binary_sensor.laundry_dryer_remote_start': 'on' });
    const card = new FlatwhiteLaundryCard();
    card.setConfig(discover(hass).laundry!);
    card.hass = hass;
    document.body.append(card);
    const rows = [...card.shadowRoot!.querySelectorAll('.machine')] as HTMLElement[];
    expect(rows[0].querySelector('.status')!.textContent).toBe('Rinsing');
    expect(rows[0].querySelector('.detail')!.textContent).toStartWith('45 min left');
    expect((rows[0].querySelector('.action') as HTMLElement).hidden).toBe(true);
    expect((rows[1].querySelector('.action') as HTMLElement).hidden).toBe(false);
    expect(card.shadowRoot!.querySelector('.summary')!.textContent).toBe('Front Load Washer · 45 min');
  });
});
