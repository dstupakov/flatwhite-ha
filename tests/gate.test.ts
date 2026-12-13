import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => document.body.replaceChildren());

const { discover } = await import('../src/discover');
const { FlatwhiteGateCard, gateSince } = await import('../src/gate');
if (!customElements.get('flatwhite-gate-card')) customElements.define('flatwhite-gate-card', FlatwhiteGateCard);

/** A Meross MSG100 used on a driveway gate. */
function gateHass(state = 'closed', changed = new Date(Date.now() - 12 * 60000).toISOString()) {
  const calls: unknown[][] = [];
  const id = 'cover.frontyard_gate_msg100_main_channel';
  return {
    calls,
    hass: {
      states: {
        [id]: { entity_id: id, state, last_changed: changed, attributes: { device_class: 'garage', friendly_name: 'Gate Main channel' } },
        'cover.living_room_blind': { entity_id: 'cover.living_room_blind', state: 'open', attributes: { device_class: 'blind' } },
      },
      entities: { [id]: { entity_id: id, platform: 'meross_cloud', device_id: 'g' } },
      devices: { g: { id: 'g', name: 'Gate', area_id: 'frontyard' } },
      areas: { frontyard: { area_id: 'frontyard', name: 'Front yard' } }, floors: {},
      connection: { connected: true },
      callService: async (...a: unknown[]) => { calls.push(a); },
    } as any,
  };
}

describe('gate', () => {
  test('discovers garage and gate covers (not blinds), named after the device, in its room', () => {
    const found = discover(gateHass().hass);
    expect(found.gate).toEqual({ doors: [{ entity: 'cover.frontyard_gate_msg100_main_channel', name: 'Gate' }] });
    expect(found.placement?.gate).toBe('frontyard');
  });
  test('says how long it has been that way', () => {
    const now = Date.now();
    expect(gateSince({ last_changed: new Date(now - 12 * 60000).toISOString() } as any, 'en-US', now)).toBe('for 12 min');
    expect(gateSince({ last_changed: new Date(now - 95 * 60000).toISOString() } as any, 'en-US', now)).toBe('for 1h 35m');
  });
  test('opens only on the second tap', async () => {
    const { hass, calls } = gateHass();
    const card = new FlatwhiteGateCard();
    card.setConfig(discover(hass).gate!);
    card.hass = hass;
    document.body.append(card);
    const button = card.shadowRoot!.querySelector('.action') as HTMLButtonElement;
    expect(card.shadowRoot!.querySelector('.status')!.textContent).toBe('Closed');
    expect(button.textContent).toBe('Open');
    button.click();
    expect(calls).toEqual([]);
    expect(button.textContent).toBe('Tap to open');
    button.click();
    await Promise.resolve();
    expect(calls).toEqual([['cover', 'open_cover', { entity_id: 'cover.frontyard_gate_msg100_main_channel' }]]);
  });
  test('no button while it moves', () => {
    const { hass } = gateHass('opening');
    const card = new FlatwhiteGateCard();
    card.setConfig(discover(hass).gate!);
    card.hass = hass;
    document.body.append(card);
    const button = card.shadowRoot!.querySelector('.action') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Opening…');
  });
});
