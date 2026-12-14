import { el, icon, connected, emitError, fillRanges, setChildren, setText, syncRange, throttle, type Hass, type Entity } from './types';
import css from './tv.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import { photo as photoUrl, hasPhoto, knownRatio, reserveBox } from './photos';

/** Where the screen sits inside tv.webp, in % of the photo. Set `screen` to match your own photo. */
export const DEFAULT_SCREEN = { left: 0.833, top: 1.689, width: 98.333, height: 90.203 };

/**
 * TV card: the user's TV, with a daily illustration on its screen
 * (optional `daily` site serving latest.webp + history.json), power, volume, mute, source and play / pause.
 */
export interface TvConfig {
  type?: string;
  entity: string;
  name?: string;
  /** Site that publishes latest.webp and history.json. */
  daily?: string;
  /**
   * Caption under the daily picture. A string names the series ("Two of a
   * Kind"), joined with the day's title when the daily site reports one;
   * `false` or `""` hides it. Left out, the caption is the day's title from
   * history.json / latest.json (`caption`/`title`/`file` fields), or hidden
   * when the daily source provides neither.
   */
  caption?: string | false;
  /** Screen area inside your tv.webp photo, in % of the photo. */
  screen?: { left: number; top: number; width: number; height: number };
  /** Frame art switch (the frame_art integration): turns the dashboard art on and off, and enables photo upload. */
  art?: string;
}

const FAVOURITES: [string, string][] = [['Netflix', 'Netflix'], ['YouTube AdFree', 'YouTube'], ['YouTube', 'YouTube'], ['Prime Video', 'Prime'], ['Disney+', 'Disney+'], ['Apple TV', 'Apple TV'], ['NOW', 'NOW'], ['Live TV', 'Live TV']];
const SMALL = new Set(['a', 'an', 'and', 'of', 'the', 'in', 'on', 'at', 'to', 'for', 'with', 'by', 'or']);

/**
 * The caption under the daily picture. An explicit caption names the series
 * and is joined with the day's title; `false`/`""` hides it. Without an
 * explicit caption, the daily source's own caption is used, else just the
 * day's title, else nothing — never a hardcoded series name.
 */
export function dailyCaption(configCaption: string | false | undefined, daily?: { caption?: unknown; file?: unknown }): string {
  if (configCaption === false || configCaption === '') return '';
  const file = typeof daily?.file === 'string' && daily.file ? dailyTitle(daily.file) : '';
  const base = typeof configCaption === 'string' && configCaption ? configCaption
    : typeof daily?.caption === 'string' && daily.caption.trim() ? daily.caption.trim() : '';
  return base && file ? `${base} · ${file}` : base || file;
}

/** Same title rule as the daily site: "125-blanket-burritos.webp" → "Blanket Burritos". */
export function dailyTitle(file: string) {
  return file.replace(/\.webp$/i, '').replace(/^\d+-/, '').split('-')
    .map((w, i) => (i > 0 && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
}

export class FlatwhiteTvCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: TvConfig = { entity: '' };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private busy = false;
  private uploading = false;
  private artMessage = '';
  private dailyDay = '';
  private dailyCaptionText = '';
  private setVolume = throttle((v) => void this.call('volume_set', { volume_level: v / 100 }));

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: TvConfig) {
    if (!config.entity?.startsWith('media_player.')) throw new Error('Select the TV media player.');
    this.config = { ...config };
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() { this.build(); this.update(); }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 12, rows: 5, min_columns: 6, min_rows: 4 }; }

  private get tv(): Entity | undefined { return this.data?.states[this.config.entity]; }
  private get site() { return (this.config.daily || '').replace(/\/$/, ''); }

  private applyAppearance() {
    const card = this.nodes.card;
    if (!card) return;
    const dark = this.getAttribute('appearance') === 'dark';
    card.classList.toggle('dark', dark);
    card.classList.toggle('light', !dark);
  }

  private build() {
    if (this.nodes.card || !this.config.entity) return;
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', 'tv light');
    this.nodes.card = card;

    const head = el('header');
    const titles = el('div', 'titles');
    this.nodes.name = el('h2');
    this.nodes.status = el('p', 'status');
    titles.append(this.nodes.name, this.nodes.status);
    this.nodes.power = el('button', 'power');
    (this.nodes.power as HTMLButtonElement).type = 'button';
    this.nodes.power.append(icon('mdi:power'));
    this.nodes.power.addEventListener('click', () => void this.togglePower());
    head.append(titles, this.nodes.power);

    // The set: photo of the TV, with the daily illustration placed exactly over its screen.
    const set = el('div', 'set');
    // With tv.webp the illustration sits on the photo's screen; without it, on a drawn panel.
    const frame = el('div', 'frame drawn');
    const photo = el('img', 'photo');
    photo.alt = '';
    photo.hidden = true;
    const screen = el('div', 'screen');
    const url = photoUrl('tv.webp');
    const showPhoto = (on: boolean) => {
      const box = this.config.screen ?? DEFAULT_SCREEN;
      if (on && photo.getAttribute('src') !== url) photo.src = url;
      if (!on) photo.removeAttribute('src');
      photo.hidden = !on;
      frame.classList.toggle('drawn', !on);
      screen.style.left = on ? `${box.left}%` : '';
      screen.style.top = on ? `${box.top}%` : '';
      screen.style.width = on ? `${box.width}%` : '';
      screen.style.height = on ? `${box.height}%` : '';
    };
    // Seen before: lay the photo out at once in its remembered shape, so it can't change the card's height.
    const ratio = knownRatio(url);
    if (ratio) { reserveBox(photo, ratio); showPhoto(true); }
    void hasPhoto(url).then((ok) => { if (ok || ratio) showPhoto(ok); });
    const art = el('img', 'art');
    art.alt = '';
    art.decoding = 'async';
    art.addEventListener('error', () => { art.hidden = true; });
    art.addEventListener('load', () => { art.hidden = false; });
    this.nodes.art = art;
    screen.append(art);
    frame.append(photo, screen);
    set.append(frame);
    this.nodes.caption = el('a', 'caption');
    (this.nodes.caption as HTMLAnchorElement).href = this.site;
    (this.nodes.caption as HTMLAnchorElement).target = '_blank';
    (this.nodes.caption as HTMLAnchorElement).rel = 'noopener';
    set.append(this.nodes.caption);

    const controls = el('div', 'controls');
    this.nodes.mute = el('button', 'round');
    (this.nodes.mute as HTMLButtonElement).type = 'button';
    this.nodes.mute.addEventListener('click', () => void this.call('volume_mute', { is_volume_muted: !this.tv?.attributes.is_volume_muted }));
    const volume = el('input', 'volume');
    volume.type = 'range';
    volume.min = '0';
    volume.max = '100';
    volume.setAttribute('aria-label', 'Volume');
    volume.addEventListener('input', () => {
      this.nodes.volumeLabel.textContent = `${volume.value}%`;
      syncRange(volume);
      this.setVolume(Number(volume.value));
    });
    volume.addEventListener('change', () => this.setVolume(Number(volume.value), true));
    this.nodes.volume = volume;
    this.nodes.volumeLabel = el('span', 'volume-label');
    // TVs that don't report a level (Samsung without its UPnP channel) get volume down / up instead.
    const steps = el('div', 'volume-steps');
    for (const [dir, glyph, label] of [['down', 'mdi:minus', 'Volume down'], ['up', 'mdi:plus', 'Volume up']] as const) {
      const b = el('button', 'round step');
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.append(icon(glyph));
      b.addEventListener('click', () => void this.call(`volume_${dir}`));
      steps.append(b);
    }
    this.nodes.steps = steps;
    this.nodes.play = el('button', 'round');
    (this.nodes.play as HTMLButtonElement).type = 'button';
    this.nodes.play.addEventListener('click', () => void this.call('media_play_pause'));
    controls.append(this.nodes.mute, volume, this.nodes.volumeLabel, steps, this.nodes.play);

    const source = el('select', 'source');
    source.setAttribute('aria-label', 'Source');
    source.addEventListener('change', () => { if (source.value) void this.call('select_source', { source: source.value }); });
    this.nodes.source = source;

    this.nodes.apps = el('div', 'apps');

    // Samsung Frame: the dashboard as its art, or your own photo.
    const frameArt = el('div', 'frame-art');
    const artText = el('div', 'frame-art-text');
    artText.append(el('span', 'frame-art-title', 'Frame art'));
    this.nodes.artStatus = el('span', 'frame-art-status');
    artText.append(this.nodes.artStatus);
    this.nodes.artToggle = el('button', 'app frame-art-toggle', 'Dashboard');
    (this.nodes.artToggle as HTMLButtonElement).type = 'button';
    this.nodes.artToggle.addEventListener('click', () => void this.toggleArt());
    const file = el('input');
    file.type = 'file';
    file.accept = 'image/*';
    file.hidden = true;
    file.addEventListener('change', () => { const f = file.files?.[0]; file.value = ''; if (f) void this.uploadPhoto(f); });
    this.nodes.artUpload = el('button', 'app frame-art-upload');
    (this.nodes.artUpload as HTMLButtonElement).type = 'button';
    this.nodes.artUpload.append(icon('mdi:image-plus'), el('span', '', 'Photo'));
    this.nodes.artUpload.setAttribute('aria-label', 'Show your own photo on the Frame');
    this.nodes.artUpload.addEventListener('click', () => file.click());
    frameArt.append(artText, this.nodes.artToggle, this.nodes.artUpload, file);
    this.nodes.frameArt = frameArt;

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    this.nodes.error.hidden = true;

    card.append(head, set, controls, this.nodes.apps, source, frameArt, this.nodes.error);
    this.root.replaceChildren(style, card);
    this.applyAppearance();
    void this.loadDaily();
  }

  /** Today's picture and its caption. Rechecked when the day changes. */
  private async loadDaily() {
    const day = new Date().toISOString().slice(0, 10);
    if (day === this.dailyDay) return;
    this.dailyDay = day;
    if (!this.site) { this.dailyCaptionText = ''; this.nodes.caption.hidden = true; (this.nodes.art as HTMLImageElement).hidden = true; return; }
    (this.nodes.art as HTMLImageElement).src = `${this.site}/latest.webp?d=${day}`;
    const apply = () => {
      setText(this.nodes.caption, this.dailyCaptionText);
      this.nodes.caption.hidden = !this.dailyCaptionText;
    };
    this.dailyCaptionText = dailyCaption(this.config.caption);
    apply();
    const json = async (url: string): Promise<any> => {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        return res.ok ? await res.json() : undefined;
      } catch { return undefined; }
    };
    const [history, latest] = await Promise.all([
      json(`${this.site}/history.json?d=${day}`),
      json(`${this.site}/latest.json?d=${day}`),
    ]);
    // The picture still shows even when neither file answers; only the caption is missing.
    let file: string | undefined;
    let remoteCaption: string | undefined;
    const fromDaily = (d: any) => {
      if (!d || typeof d !== 'object') return;
      if (remoteCaption === undefined && typeof (d.caption ?? d.title) === 'string') remoteCaption = (d.caption ?? d.title).trim() || undefined;
      if (file === undefined && typeof d.file === 'string' && (!d.date || d.date === day)) file = d.file;
    };
    if (Array.isArray(history)) {
      fromDaily(history.find((d: any) => d?.date === day) ?? history[history.length - 1]);
    } else {
      fromDaily(history);
      const days = Array.isArray(history?.days) ? history.days : [];
      fromDaily(days.find((d: any) => d?.date === day) ?? days[days.length - 1]);
    }
    fromDaily(latest);
    this.dailyCaptionText = dailyCaption(this.config.caption, { caption: remoteCaption, file });
    apply();
  }

  private async call(service: string, extra: Record<string, unknown> = {}) {
    if (this.busy || !this.data) return;
    this.busy = true;
    this.setError('');
    this.update();
    try {
      await this.data.callService('media_player', service, { entity_id: this.config.entity, ...extra });
    } catch (err) {
      const message = `The TV didn't respond: ${(err as Error)?.message || 'try again'}`;
      this.setError(message);
      emitError(this, message);
    } finally {
      this.busy = false;
      this.update();
    }
  }

  private get artSwitch(): Entity | undefined { return this.config.art ? this.data?.states[this.config.art] : undefined; }

  private async toggleArt() {
    const sw = this.artSwitch;
    if (!sw || !this.data || this.uploading) return;
    this.setError('');
    try {
      await this.data.callService('switch', sw.state === 'on' ? 'turn_off' : 'turn_on', { entity_id: this.config.art });
    } catch (err) {
      this.setError(`Frame art didn't respond: ${(err as Error)?.message || 'try again'}`);
    }
  }

  /** Sends the photo to Home Assistant, which fits it to the Frame and shows it there. */
  private async uploadPhoto(photo: File) {
    if (!this.data?.fetchWithAuth || this.uploading) return;
    this.uploading = true;
    this.artMessage = '';
    this.setError('');
    this.update();
    try {
      const body = new FormData();
      body.append('photo', photo, photo.name);
      const res = await this.data.fetchWithAuth('/api/frame_art/photo', { method: 'POST', body });
      if (!res.ok) {
        const reply = await res.json().catch(() => ({}));
        throw new Error(reply?.message || `HTTP ${res.status}`);
      }
      this.artMessage = 'Photo sent';
    } catch (err) {
      const message = `The photo didn't upload: ${(err as Error)?.message || 'try again'}`;
      this.setError(message);
      emitError(this, message);
    } finally {
      this.uploading = false;
      this.update();
    }
  }

  private togglePower() {
    return this.call(this.tv?.state === 'off' || this.tv?.state === 'unavailable' ? 'turn_on' : 'turn_off');
  }

  private setError(message: string) {
    if (!this.nodes.error) return;
    setText(this.nodes.error, message);
    this.nodes.error.hidden = !message;
  }

  private update() {
    if (!this.nodes.card || !this.data) return;
    void this.loadDaily();
    const n = this.nodes;
    const tv = this.tv;
    const state = tv?.state ?? 'unavailable';
    const on = state !== 'off' && state !== 'unavailable' && state !== 'standby';
    const a = tv?.attributes ?? {};

    setText(n.name, this.config.name || 'TV');
    const what = a.media_title || a.app_name || a.source;
    setText(n.status, on ? ['On', what].filter(Boolean).join(' · ') : state === 'unavailable' ? 'Unavailable' : 'Off');
    n.card.classList.toggle('on', on);
    n.power.classList.toggle('active', on);
    n.power.setAttribute('aria-label', on ? 'Turn the TV off' : 'Turn the TV on');
    n.power.setAttribute('aria-pressed', String(on));
    (n.power as HTMLButtonElement).disabled = this.busy || !connected(this.data) || state === 'unavailable';

    const volume = Math.round(Number(a.volume_level ?? 0) * 100);
    const input = n.volume as HTMLInputElement;
    const dragging = this.root.activeElement === input || input.matches(':active');
    if (!dragging) input.value = String(volume);
    setText(n.volumeLabel, `${dragging ? input.value : volume}%`);
    input.disabled = !on || !connected(this.data);
    const level = a.volume_level !== undefined && a.volume_level !== null;
    input.hidden = n.volumeLabel.hidden = !level;
    n.steps.hidden = level;
    for (const b of n.steps.querySelectorAll('button')) b.disabled = !on || !connected(this.data);
    const muted = !!a.is_volume_muted;
    setChildren(n.mute, String(muted), () => [icon(muted ? 'mdi:volume-off' : 'mdi:volume-high')]);
    n.mute.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
    (n.mute as HTMLButtonElement).disabled = !on || this.busy;
    const playing = state === 'playing';
    setChildren(n.play, String(playing), () => [icon(playing ? 'mdi:pause' : 'mdi:play')]);
    n.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    (n.play as HTMLButtonElement).disabled = !on || this.busy;

    const sources: string[] = a.source_list ?? [];
    const select = n.source as HTMLSelectElement;
    const signature = sources.join('|');
    if (select.dataset.sig !== signature) {
      select.dataset.sig = signature;
      const more = el('option', '', 'More sources'); more.value = ''; more.disabled = true;
      select.replaceChildren(more, ...sources.map((s) => { const o = el('option', '', s); o.value = s; return o; }));
    }
    select.hidden = !sources.length;
    const favourites = FAVOURITES.filter(([s]) => sources.includes(s));
    const seen = new Set<string>();
    const apps = favourites.filter(([, label]) => (seen.has(label) ? false : (seen.add(label), true)));
    const appSig = apps.map(([s]) => s).join('|');
    if (n.apps.dataset.sig !== appSig) {
      n.apps.dataset.sig = appSig;
      n.apps.replaceChildren(...apps.map(([s, label]) => {
        const b = el('button', 'app', label);
        b.type = 'button';
        b.dataset.source = s;
        b.addEventListener('click', () => void this.call('select_source', { source: s }));
        return b;
      }));
    }
    for (const b of n.apps.querySelectorAll<HTMLButtonElement>('.app')) {
      b.classList.toggle('selected', b.dataset.source === a.source);
      b.disabled = !on || this.busy;
    }
    n.apps.hidden = !apps.length;
    fillRanges(this.root);
    // The app chips already show a favourite that's playing; the menu is for everything else (HDMI, tuner…).
    select.value = a.source && sources.includes(a.source) && !apps.some(([s]) => s === a.source) ? a.source : '';
    select.disabled = !on || this.busy;

    const sw = this.artSwitch;
    n.frameArt.hidden = !sw;
    if (sw) {
      const dashboard = sw.state === 'on';
      const showing = sw.attributes.showing;
      setText(n.artStatus, this.uploading ? 'Uploading photo…'
        : this.artMessage && !dashboard ? this.artMessage
        : dashboard ? 'Home dashboard'
        : showing === 'photo' ? 'Your photo' : 'Paused');
      if (dashboard) this.artMessage = '';
      n.artToggle.classList.toggle('selected', dashboard);
      n.artToggle.setAttribute('aria-pressed', String(dashboard));
      n.artToggle.setAttribute('aria-label', dashboard ? 'Stop showing the dashboard as art' : 'Show the dashboard as art');
      const usable = connected(this.data) && sw.state !== 'unavailable' && !this.uploading;
      (n.artToggle as HTMLButtonElement).disabled = !usable;
      (n.artUpload as HTMLButtonElement).disabled = !usable || !this.data.fetchWithAuth;
    }
  }
}
