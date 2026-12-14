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

describe('frame art', () => {
  const id = 'media_player.the_frame';
  const art = 'switch.frame_art_dashboard';
  const tv = { entity_id: id, state: 'on', attributes: { device_class: 'tv' } };
  const setup = async (sw: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) => {
    const { FlatwhiteTvCard } = await import('../src/tv');
    if (!customElements.get('flatwhite-tv-card')) customElements.define('flatwhite-tv-card', FlatwhiteTvCard);
    const calls: unknown[][] = [];
    const posts: { path: string; init?: RequestInit }[] = [];
    const states: Record<string, unknown> = { [id]: tv };
    if (sw) states[art] = { entity_id: art, ...sw };
    const hass = {
      states, connection: { connected: true },
      callService: async (...a: unknown[]) => { calls.push(a); },
      fetchWithAuth: async (path: string, init?: RequestInit) => { posts.push({ path, init }); return new Response('{"content_id":"MY_F0003"}', { status: 200 }); },
      ...extra,
    } as any;
    const card = new FlatwhiteTvCard();
    card.setConfig({ entity: id, art: sw ? art : undefined } as any);
    card.hass = hass;
    document.body.append(card);
    return { card, root: card.shadowRoot!, calls, posts };
  };

  test('discovery hands the TV card the Frame art switch', () => {
    const hass = {
      states: { [id]: tv, [art]: { entity_id: art, state: 'on', attributes: {} } },
      entities: { [id]: { entity_id: id, platform: 'samsungtv', device_id: 'tv' }, [art]: { entity_id: art, platform: 'frame_art' } },
      devices: { tv: { id: 'tv', name: 'The Frame', area_id: 'upstairs' } },
      areas: { upstairs: { area_id: 'upstairs', name: 'Upstairs' } }, floors: {},
    } as any;
    expect(discover(hass).tv_art).toBe(art);
  });

  test('hidden without the switch', async () => {
    const { root } = await setup(undefined);
    expect((root.querySelector('.frame-art') as HTMLElement).hidden).toBe(true);
  });

  test('the Dashboard button turns the dashboard art off and on', async () => {
    const { root, calls } = await setup({ state: 'on', attributes: { showing: 'dashboard' } });
    expect((root.querySelector('.frame-art') as HTMLElement).hidden).toBe(false);
    expect(root.querySelector('.frame-art-status')?.textContent).toBe('Home dashboard');
    const toggle = root.querySelector('.frame-art-toggle') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    toggle.click();
    await Promise.resolve();
    expect(calls).toEqual([['switch', 'turn_off', { entity_id: art }]]);
  });

  test('says when your photo is showing', async () => {
    const { root } = await setup({ state: 'off', attributes: { showing: 'photo' } });
    expect(root.querySelector('.frame-art-status')?.textContent).toBe('Your photo');
    expect(root.querySelector('.frame-art-toggle')?.getAttribute('aria-pressed')).toBe('false');
  });

  test('a chosen photo is posted to Home Assistant', async () => {
    const { root, posts } = await setup({ state: 'on', attributes: { showing: 'dashboard' } });
    const input = root.querySelector('.frame-art input[type=file]') as HTMLInputElement;
    const file = new File([new Uint8Array([1, 2, 3])], 'beach.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 0));
    expect(posts.length).toBe(1);
    expect(posts[0].path).toBe('/api/frame_art/photo');
    expect(posts[0].init?.method).toBe('POST');
    expect((posts[0].init?.body as FormData).get('photo')).toBeTruthy();
  });

  test('an upload error is shown', async () => {
    const { root } = await setup({ state: 'on', attributes: {} }, {
      fetchWithAuth: async () => new Response('{"message":"That file isn\'t a photo the Frame can show"}', { status: 400 }),
    });
    const input = root.querySelector('.frame-art input[type=file]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'notes.txt')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 0));
    expect(root.querySelector('.error')?.textContent).toBe("The photo didn't upload: That file isn't a photo the Frame can show");
  });
});
