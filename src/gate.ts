import { el, icon, connected, emitError, setChildren, setText, type Hass, type Entity } from './types';
import css from './gate.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };

/**
 * Gate card: driveway gates and garage doors (any `cover` with device class gate or garage, e.g. a
 * Meross MSG100). State, how long it has been that way, and Open / Close behind a second tap.
 */
export interface GateDoor { entity: string; name?: string }
export interface GateConfig { type?: string; doors: GateDoor[]; name?: string }

const CONFIRM_MS = 4000;
const LABEL: Record<string, string> = { open: 'Open', closed: 'Closed', opening: 'Opening', closing: 'Closing', unavailable: 'Offline', unknown: 'Unknown' };
export const gateMoving = (state: string) => state === 'opening' || state === 'closing';
export const gateName = (hass: Hass | undefined, d: GateDoor) => d.name || hass?.states[d.entity]?.attributes.friendly_name || 'Gate';

/** "for 12 min", "since 7:05 AM", or '' when unknown. */
export function gateSince(e: Entity | undefined, locale?: string, now = Date.now()) {
  const t = new Date(e?.last_changed ?? '').getTime();
  if (!Number.isFinite(t)) return '';
  const mins = Math.max(0, Math.round((now - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `for ${mins} min`;
  if (mins < 12 * 60) return `for ${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `since ${new Intl.DateTimeFormat(locale, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(t)}`;
}

interface Row { root: HTMLElement; glyph: HTMLElement; name: HTMLElement; status: HTMLElement; detail: HTMLElement; action: HTMLButtonElement; confirmAt: number }

export class FlatwhiteGateCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: GateConfig = { doors: [] };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private rows: Row[] = [];
  private busy = false;
  private timer?: ReturnType<typeof setInterval>;
  private confirmTimer?: ReturnType<typeof setTimeout>;

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: GateConfig) {
    if (!config.doors?.length) throw new Error('Add at least one gate or garage door under `doors`.');
    this.config = { ...config, doors: config.doors.map(d => ({ ...d })) };
    this.nodes = {};
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  // "for 12 min" moves on without a state change.
  connectedCallback() { this.build(); this.update(); this.timer ??= setInterval(() => this.update(), 30000); }
  disconnectedCallback() { if (this.timer) clearInterval(this.timer); this.timer = undefined; if (this.confirmTimer) clearTimeout(this.confirmTimer); }
  getCardSize() { return 3; }
  getGridOptions() { return { columns: 6, rows: 3, min_columns: 4, min_rows: 2 }; }

  private applyAppearance() {
    const card = this.nodes.card;
    if (!card) return;
    const dark = this.getAttribute('appearance') === 'dark';
    card.classList.toggle('dark', dark);
    card.classList.toggle('light', !dark);
  }

  private build() {
    if (this.nodes.card || !this.config.doors.length) return;
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', 'gate light');
    this.nodes.card = card;
    const head = el('header');
    this.nodes.title = el('h2');
    this.nodes.summary = el('p', 'summary');
    const titles = el('div', 'titles');
    titles.append(this.nodes.title, this.nodes.summary);
    head.append(titles);
    const list = el('div', 'doors');
    this.rows = this.config.doors.map((_, i) => {
      const root = el('section', 'door');
      const glyph = el('span', 'glyph');
      const text = el('div', 'text');
      const name = el('h3');
      const status = el('p', 'status');
      const detail = el('p', 'detail');
      text.append(name, status, detail);
      const action = el('button', 'action');
      action.type = 'button';
      action.addEventListener('click', () => void this.press(i));
      root.append(glyph, text, action);
      list.append(root);
      return { root, glyph, name, status, detail, action, confirmAt: 0 };
    });
    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    this.nodes.error.hidden = true;
    card.append(head, list, this.nodes.error);
    this.root.replaceChildren(style, card);
    this.applyAppearance();
  }

  private e(id: string): Entity | undefined { return this.data?.states[id]; }

  private async press(i: number) {
    const d = this.config.doors[i], row = this.rows[i];
    const state = this.e(d.entity)?.state ?? 'unavailable';
    if (!this.data || this.busy || gateMoving(state) || state === 'unavailable') return;
    // A gate moves across the drive: every command needs a second tap.
    if (Date.now() - row.confirmAt > CONFIRM_MS) {
      for (const r of this.rows) r.confirmAt = 0;
      row.confirmAt = Date.now();
      if (this.confirmTimer) clearTimeout(this.confirmTimer);
      this.confirmTimer = setTimeout(() => { row.confirmAt = 0; this.update(); }, CONFIRM_MS);
      this.update();
      return;
    }
    row.confirmAt = 0;
    this.busy = true;
    this.setError('');
    this.update();
    try {
      await this.data.callService('cover', state === 'closed' ? 'open_cover' : 'close_cover', { entity_id: d.entity });
    } catch (err) {
      const message = `The ${gateName(this.data, d).toLowerCase()} didn't respond: ${(err as Error)?.message || 'try again'}`;
      this.setError(message);
      emitError(this, message);
    } finally {
      this.busy = false;
      this.update();
    }
  }

  private setError(message: string) {
    if (!this.nodes.error) return;
    setText(this.nodes.error, message);
    this.nodes.error.hidden = !message;
  }

  private update() {
    if (!this.nodes.card || !this.data) return;
    const live = connected(this.data);
    const locale = this.data.locale?.language || navigator.language;
    const doors = this.config.doors;
    setText(this.nodes.title, this.config.name || (doors.length === 1 ? gateName(this.data, doors[0]) : 'Gates'));
    const open: string[] = [];
    doors.forEach((d, i) => {
      const row = this.rows[i], e = this.e(d.entity);
      const state = e?.state ?? 'unavailable';
      const moving = gateMoving(state);
      row.root.dataset.state = state;
      setText(row.name, gateName(this.data, d));
      row.name.hidden = doors.length === 1;
      setChildren(row.glyph, state, () => [icon(state === 'open' || state === 'opening' ? 'mdi:gate-open' : 'mdi:gate')]);
      setText(row.status, LABEL[state] ?? state);
      const since = moving || state === 'unavailable' ? '' : gateSince(e, locale);
      setText(row.detail, since);
      row.detail.hidden = !since;
      const confirming = Date.now() - row.confirmAt < CONFIRM_MS;
      const verb = state === 'closed' ? 'Open' : 'Close';
      const label = moving ? `${LABEL[state]}…` : confirming ? `Tap to ${verb.toLowerCase()}` : verb;
      setChildren(row.action, label, () => [icon(moving ? 'mdi:progress-clock' : state === 'closed' ? 'mdi:gate-open' : 'mdi:gate'), el('span', '', label)]);
      row.action.classList.toggle('confirm', confirming);
      row.action.disabled = this.busy || !live || moving || state === 'unavailable' || state === 'unknown';
      if (state !== 'closed' && state !== 'unavailable' && state !== 'unknown') open.push(doors.length === 1 ? LABEL[state] : `${gateName(this.data, d)} ${LABEL[state].toLowerCase()}`);
    });
    const allClosed = doors.every(d => this.e(d.entity)?.state === 'closed');
    setText(this.nodes.summary, open.join(' · ') || (allClosed ? (doors.length === 1 ? 'Closed' : 'All closed') : ''));
    this.nodes.summary.hidden = doors.length === 1;
  }
}
