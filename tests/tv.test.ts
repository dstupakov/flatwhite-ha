import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => document.body.replaceChildren());

const { discover } = await import('../src/discover');

describe('tv placement', () => {
  test('the TV card goes to the room the TV is in', () => {
    const id = 'media_player.the_frame';
    const hass = {
      states: { [id]: { entity_id: id, state: 'on', attributes: { device_class: 'tv', friendly_name: 'The Frame' } } },
      entities: { [id]: { entity_id: id, platform: 'samsungtv', device_id: 'tv' } },
      devices: { tv: { id: 'tv', name: 'The Frame', area_id: 'upstairs' } },
      areas: { upstairs: { area_id: 'upstairs', name: 'Upstairs' } }, floors: {},
    } as any;
    const found = discover(hass);
    expect(found.tv).toBe(id);
    expect(found.placement?.tv).toBe('upstairs');
  });
});

describe('tv volume', () => {
  test('a TV with no volume level gets down / up buttons instead of a slider', async () => {
    const { FlatwhiteTvCard } = await import('../src/tv');
    if (!customElements.get('flatwhite-tv-card')) customElements.define('flatwhite-tv-card', FlatwhiteTvCard);
    const calls: unknown[][] = [];
    const id = 'media_player.the_frame';
    const hass = { states: { [id]: { entity_id: id, state: 'on', attributes: { device_class: 'tv', source_list: ['TV', 'HDMI'] } } }, connection: { connected: true }, callService: async (...a: unknown[]) => { calls.push(a); } } as any;
    const card = new FlatwhiteTvCard();
    card.setConfig({ entity: id } as any);
    card.hass = hass;
    document.body.append(card);
    const root = card.shadowRoot!;
    expect((root.querySelector('.volume') as HTMLElement).hidden).toBe(true);
    expect((root.querySelector('.volume-steps') as HTMLElement).hidden).toBe(false);
    (root.querySelector('[aria-label="Volume up"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(calls[0]?.slice(0, 2)).toEqual(['media_player', 'volume_up']);
    hass.states[id].attributes.volume_level = 0.3;
    card.hass = { ...hass };
    expect((root.querySelector('.volume') as HTMLElement).hidden).toBe(false);
    expect((root.querySelector('.volume-steps') as HTMLElement).hidden).toBe(true);
  });
});
