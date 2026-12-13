import { el, icon, setText, type Hass } from './types';
import css from './art.css' with { type: 'text' };
import { discover } from './discover';
import { energyFromPreferences, liveEnergy, powerLabel, type EnergyFlowConfig, type EnergySettings } from './energy-sources';
import { carIds, carMake, chargeState, type CarKey, type TeslaConfig } from './tesla';
import { LOOK, WORDS } from './weather';
import { laundryActive, laundryName, laundryPhase, laundryProgress, duration, type LaundryConfig } from './laundry';
import { gateName, gateSince, type GateConfig } from './gate';

/**
 * Frame art: the home as one still picture for a Samsung Frame's Art Mode (or any wall display that
 * shows a screenshot). Laid out for 1920×1080 CSS pixels, read from across a room, with no controls
 * and no clock; it shows when it was drawn instead, because the picture is only refreshed now and then.
 * Anything not set is discovered, like the home card.
 */
export interface ArtConfig {
  type?: string;
  weather?: string;
  tesla?: TeslaConfig;
  energy?: { power?: string; flow?: EnergyFlowConfig };
  laundry?: LaundryConfig;
  gate?: GateConfig;
  /** Greeting name; leave out for "Good afternoon." */
  name?: string;
}
interface Forecast { datetime: string; condition?: string; temperature?: number; templow?: number }

export function greeting(hour: number) { return hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'; }

/** Each car: name, battery %, range with its unit, and what charging is doing. */
export function artCars(hass: Hass, tesla?: TeslaConfig) {
  const list = tesla?.vehicles?.length ? tesla.vehicles : tesla ? [tesla] : [];
  return list.map(car => {
    const ids = carIds(car), make = carMake(car);
    const state = (key: CarKey) => { const id = ids[key]; return id ? hass.states[id]?.state : undefined; };
    const level = Number.parseFloat(state('level') ?? '');
    const rangeEntity = ids.range ? hass.states[ids.range] : undefined;
    const range = Number.parseFloat(rangeEntity?.state ?? '');
    const charge = chargeState(make, state, Number.isFinite(level) ? level : undefined);
    return {
      name: car.name || 'Car',
      level: Number.isFinite(level) ? Math.round(level) : undefined,
      range: Number.isFinite(range) ? `${Math.round(range)} ${rangeEntity?.attributes.unit_of_measurement ?? ''}`.trim() : '',
      charge: charge === 'charging' ? 'Charging' : charge === 'complete' ? 'Charged' : charge === 'stopped' ? 'Plugged in' : '',
    };
  });
}

export class FlatwhiteArtCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: ArtConfig = {};
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private energy?: EnergySettings;
  private energyAsked = false;
  private forecast: Forecast[] = [];
  private forecastAt = 0;

  setConfig(config: ArtConfig) { this.config = { ...config }; this.update(); }
  set hass(value: Hass) { this.data = value; this.build(); this.load(); this.update(); }
  get hass() { return this.data as Hass; }
  getCardSize() { return 12; }

  private build() {
    if (this.nodes.page) return;
    const style = el('style');
    style.textContent = css;
    const page = el('main', 'art');
    const head = el('header');
    const titles = el('div', 'titles');
    this.nodes.date = el('p', 'date');
    this.nodes.hello = el('h1');
    this.nodes.status = el('p', 'status');
    titles.append(this.nodes.date, this.nodes.hello, this.nodes.status);
    this.nodes.updated = el('p', 'updated');
    head.append(titles, this.nodes.updated);

    const weather = el('section', 'panel weather');
    this.nodes.wicon = el('span', 'wicon');
    this.nodes.temp = el('p', 'temp');
    this.nodes.cond = el('p', 'cond');
    this.nodes.hilo = el('p', 'hilo');
    const now = el('div', 'now');
    const nowText = el('div');
    nowText.append(this.nodes.temp, this.nodes.cond, this.nodes.hilo);
    now.append(this.nodes.wicon, nowText);
    this.nodes.week = el('div', 'week');
    weather.append(now, this.nodes.week);

    const energy = el('section', 'panel energy');
    energy.append(el('h2', '', 'Power now'));
    this.nodes.flow = el('div', 'flow');
    energy.append(this.nodes.flow);

    this.nodes.cars = el('section', 'panel cars');
    this.nodes.strip = el('section', 'strip');

    const grid = el('div', 'grid');
    grid.append(weather, energy, this.nodes.cars);
    page.append(head, grid, this.nodes.strip);
    this.nodes.page = page;
    this.root.replaceChildren(style, page);
  }

  private resolved(): ArtConfig & { power?: string } {
    const found = this.data ? discover(this.data) : {};
    return {
      weather: this.config.weather ?? found.weather,
      tesla: this.config.tesla ?? found.tesla,
      laundry: this.config.laundry ?? found.laundry,
      gate: this.config.gate ?? found.gate,
      energy: this.config.energy,
      name: this.config.name,
    };
  }

  /** Energy preferences and the daily forecast come over the websocket; neither is in the state machine. */
  /**
   * Fill the window's width and sit on its bottom edge. Screenshot tools such as the Puppet add-on render
   * the page taller than the picture and crop Home Assistant's toolbar off the top, so the top of the
   * window is the part that gets cut. They also zoom <body>, so sizes are measured in its zoomed pixels.
   */
  private fit() {
    const page = this.nodes.page;
    if (!page || typeof window === 'undefined') return;
    const zoom = Number.parseFloat(getComputedStyle(document.body).zoom) || 1;
    const width = window.innerWidth / zoom, height = window.innerHeight / zoom;
    const scale = width / 1920;
    page.style.transform = Math.abs(scale - 1) > .001 ? `scale(${scale})` : '';
    page.style.left = '0px';
    page.style.top = `${Math.max(0, height - 1080 * scale)}px`;
  }

  connectedCallback() {
    window.addEventListener('resize', this.refit);
    for (const ms of [0, 300, 1500]) setTimeout(this.refit, ms);
  }
  disconnectedCallback() { window.removeEventListener('resize', this.refit); }
  private refit = () => requestAnimationFrame(() => this.fit());

  private load() {
    const hass = this.data;
    if (!hass?.callWS) return;
    if (!this.energyAsked) {
      this.energyAsked = true;
      hass.callWS({ type: 'energy/get_prefs' }).then(p => { this.energy = energyFromPreferences(p); this.update(); }).catch(() => {});
    }
    const weather = this.resolved().weather;
    if (weather && Date.now() - this.forecastAt > 30 * 60000) {
      this.forecastAt = Date.now();
      hass.callWS({ type: 'call_service', domain: 'weather', service: 'get_forecasts', service_data: { type: 'daily' }, target: { entity_id: weather }, return_response: true })
        .then(r => { this.forecast = r?.response?.[weather]?.forecast ?? []; this.update(); })
        .catch(() => { this.forecastAt = 0; });
    }
  }

  private update() {
    const hass = this.data, n = this.nodes;
    if (!hass || !n.page) return;
    const cfg = this.resolved();
    const lang = hass.locale?.language || navigator.language;
    const now = new Date();
    setText(n.date, new Intl.DateTimeFormat(lang, { weekday: 'long', month: 'long', day: 'numeric' }).format(now));
    setText(n.hello, `${greeting(now.getHours())}${cfg.name ? `, ${cfg.name}` : ''}.`);
    setText(n.updated, `Updated ${new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(now)}`);

    // Weather
    const w = cfg.weather ? hass.states[cfg.weather] : undefined;
    const night = hass.states['sun.sun']?.state === 'below_horizon';
    const look = LOOK[w?.state ?? ''] ?? LOOK.cloudy;
    n.wicon.replaceChildren(icon(night ? look[1] : look[0]));
    n.wicon.style.color = look[2];
    const t = Number(w?.attributes.temperature);
    setText(n.temp, Number.isFinite(t) ? `${Math.round(t)}°` : '—');
    setText(n.cond, WORDS[w?.state ?? ''] ?? '');
    const days = this.forecast.slice(0, 5);
    const today = days[0];
    setText(n.hilo, today?.temperature !== undefined ? `High ${Math.round(today.temperature)}°  ·  Low ${Math.round(today.templow ?? today.temperature)}°` : '');
    const lo = Math.min(...days.map(d => d.templow ?? d.temperature ?? 99)), hi = Math.max(...days.map(d => d.temperature ?? -99));
    n.week.replaceChildren(...days.map((d, i) => {
      const row = el('div', 'day');
      const name = i === 0 ? 'Today' : new Intl.DateTimeFormat(lang, { weekday: 'short' }).format(new Date(d.datetime));
      const dl = LOOK[d.condition ?? ''] ?? LOOK.cloudy;
      const glyph = el('span', 'dicon'); glyph.append(icon(dl[0])); glyph.style.color = dl[2];
      const bar = el('span', 'bar'); const fill = el('i');
      const a = d.templow ?? d.temperature ?? lo, b = d.temperature ?? hi, span = Math.max(1, hi - lo);
      fill.style.left = `${((a - lo) / span) * 100}%`; fill.style.width = `${Math.max(4, ((b - a) / span) * 100)}%`;
      bar.append(fill);
      row.append(el('span', 'dname', name), glyph, el('span', 'lo', `${Math.round(a)}°`), bar, el('span', 'hi', `${Math.round(b)}°`));
      return row;
    }));

    // Energy
    const flow = { power: cfg.energy?.power ?? this.energy?.power, flow: cfg.energy?.flow, sources: this.energy?.sources };
    const v = liveEnergy(hass, flow);
    const tiles: [string, string, string, string][] = [];
    tiles.push(['mdi:solar-power', 'Solar', powerLabel(v.solar, lang), v.solar !== undefined && v.solar > 10 ? 'Generating' : 'Resting']);
    tiles.push(['mdi:home-outline', 'Home', powerLabel(v.home, lang), 'Using']);
    tiles.push(['mdi:transmission-tower', 'Grid', powerLabel(v.grid, lang), v.grid === undefined ? '' : v.grid < -10 ? 'Exporting' : v.grid > 10 ? 'Importing' : 'Idle']);
    if (v.battery !== undefined || v.level !== undefined) {
      const b = v.battery ?? 0;
      tiles.push([v.level !== undefined && v.level < 25 ? 'mdi:battery-low' : 'mdi:battery-high', 'Battery', v.level !== undefined ? `${Math.round(v.level)}%` : powerLabel(v.battery, lang),
        b < -10 ? `Charging · ${powerLabel(b, lang)}` : b > 10 ? `Powering home · ${powerLabel(b, lang)}` : 'Idle']);
    }
    n.flow.replaceChildren(...tiles.map(([glyph, name, value, note]) => {
      const tile = el('div', `tile t-${name.toLowerCase()}`);
      const g = el('span', 'tglyph'); g.append(icon(glyph));
      tile.append(g, el('span', 'tname', name), el('strong', 'tvalue', value), el('span', 'tnote', note));
      return tile;
    }));

    // Cars
    const cars = artCars(hass, cfg.tesla);
    n.cars.hidden = !cars.length;
    n.cars.replaceChildren(el('h2', '', cars.length > 1 ? 'Cars' : 'Car'), ...cars.map(c => {
      const row = el('div', 'car');
      const ring = el('span', 'ring'); ring.style.setProperty('--p', String(c.level ?? 0));
      ring.append(el('b', '', c.level !== undefined ? `${c.level}%` : '—'));
      const text = el('div');
      text.append(el('p', 'cname', c.name), el('p', 'crange', c.range || '—'), el('p', 'cnote', c.charge));
      row.classList.toggle('charging', c.charge === 'Charging');
      row.append(ring, text);
      return row;
    }));

    // Strip: laundry, gate
    const chips: [string, string, string, string][] = [];
    for (const m of cfg.laundry?.machines ?? []) {
      const s = hass.states[m.status]?.state ?? '';
      const glyph = m.kind === 'dryer' ? 'mdi:tumble-dryer' : 'mdi:washing-machine';
      if (laundryActive(s)) { const { left, end } = laundryProgress(hass, m); chips.push([glyph, laundryName(m), laundryPhase(m, s), Number.isFinite(left) ? `${duration(left)} left · done ${new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(end)}` : '']); }
      else if (s === 'end') chips.push([glyph, laundryName(m), 'Done', m.kind === 'dryer' ? 'Ready to fold' : 'Ready for the dryer']);
      else chips.push([glyph, laundryName(m), 'Off', '']);
    }
    for (const d of cfg.gate?.doors ?? []) {
      const e = hass.states[d.entity];
      const s = e?.state ?? 'unavailable';
      chips.push([s === 'closed' ? 'mdi:gate' : 'mdi:gate-open', gateName(hass, d), s === 'closed' ? 'Closed' : s === 'open' ? 'Open' : s[0].toUpperCase() + s.slice(1), gateSince(e, lang)]);
    }
    n.strip.hidden = !chips.length;
    n.strip.replaceChildren(...chips.map(([glyph, name, state, note]) => {
      const chip = el('div', 'chip');
      chip.dataset.state = state.toLowerCase();
      const g = el('span', 'cglyph'); g.append(icon(glyph));
      const text = el('div');
      text.append(el('p', 'chname', name), el('p', 'chstate', state), el('p', 'chnote', note));
      chip.append(g, text);
      return chip;
    }));

    // One line of what's going on.
    const status: string[] = [];
    for (const c of chips) if (!['off', 'closed'].includes(c[2].toLowerCase())) status.push(`${c[1]} ${c[2].toLowerCase()}`);
    if (v.solar !== undefined && v.solar > 10) status.push(`solar ${powerLabel(v.solar, lang)}`);
    for (const c of cars) if (c.charge === 'Charging') status.push(`${c.name} charging`);
    const line = status.join(' · ');
    setText(n.status, line ? line[0].toUpperCase() + line.slice(1) : 'All quiet at home');
    this.refit();
  }
}
