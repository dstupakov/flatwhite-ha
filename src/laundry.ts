import { el, icon, connected, emitError, setChildren, setText, type Hass, type Entity } from './types';
import css from './laundry.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };

/**
 * Laundry card: one row per washer or dryer (LG ThinQ), with a progress ring, the phase of
 * the cycle, time left and finish time, and Start / Stop when Remote Start is on.
 */
export interface LaundryMachine {
  kind: 'washer' | 'dryer';
  name?: string;
  /** HA device id, for identity. */
  device?: string;
  /** `sensor` with the machine's state (LG: `current_state`). */
  status: string;
  /** `sensor`, timestamp of the cycle's end (LG: `remain`). */
  remaining?: string;
  /** `sensor`, minutes for the whole cycle (LG: `total`). */
  total?: string;
  /** `select` with start / stop options (LG: `operation_mode`). */
  operation?: string;
  /** `binary_sensor`, on when Remote Start is enabled at the machine. */
  remote?: string;
  /** `sensor`, cycles run so far. */
  cycles?: string;
}
export interface LaundryConfig { type?: string; machines: LaundryMachine[]; name?: string }

const PHASE: Record<string, string> = {
  running: 'Running', rinsing: 'Rinsing', spinning: 'Spinning', cooling: 'Cooling', wrinkle_care: 'Wrinkle care',
  detergent_amount: 'Sensing load', add_drain: 'Draining', initial: 'Ready', pause: 'Paused', end: 'Done',
  error: 'Needs attention', power_off: 'Off', frozen_prevent_initial: 'Freeze guard', frozen_prevent_pause: 'Freeze guard',
  frozen_prevent_running: 'Freeze guard', reserved: 'Delayed start', dry: 'Drying', drying: 'Drying', unavailable: 'Offline',
};
/** The cycle is under way: a ring, a time left and a Stop button. */
const ACTIVE = new Set(['running', 'rinsing', 'spinning', 'cooling', 'detergent_amount', 'add_drain', 'pause', 'dry', 'drying',
  'frozen_prevent_running', 'frozen_prevent_pause', 'reserved']);
const CONFIRM_MS = 4000;

export function laundryPhase(machine: LaundryMachine, state: string) {
  if (machine.kind === 'dryer' && state === 'running') return 'Drying';
  if (machine.kind === 'washer' && state === 'running') return 'Washing';
  return PHASE[state] ?? state.replace(/_/g, ' ');
}
export const laundryActive = (state: string) => ACTIVE.has(state);
export const laundryName = (m: LaundryMachine) => m.name || (m.kind === 'dryer' ? 'Dryer' : 'Washer');

/** Minutes left (from the end timestamp) and the share of the cycle done, when known. */
export function laundryProgress(hass: Hass, m: LaundryMachine) {
  const end = new Date(hass.states[m.remaining ?? '']?.state ?? '');
  const left = Number.isNaN(end.getTime()) ? NaN : Math.max(0, Math.round((end.getTime() - Date.now()) / 60000));
  const total = Number(hass.states[m.total ?? '']?.state);
  const done = Number.isFinite(left) && total > 0 ? Math.max(0, Math.min(100, (1 - left / total) * 100)) : NaN;
  return { end, left, done };
}

export const duration = (mins: number) => mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins} min`;

interface Row { root: HTMLElement; ring: HTMLElement; percent: HTMLElement; glyph: HTMLElement; name: HTMLElement; status: HTMLElement; detail: HTMLElement; action: HTMLButtonElement; confirmAt: number }

export class FlatwhiteLaundryCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: LaundryConfig = { machines: [] };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private rows: Row[] = [];
  private busy = false;
  private confirmTimer?: ReturnType<typeof setTimeout>;

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: LaundryConfig) {
    if (!config.machines?.length) throw new Error('Add at least one washer or dryer under `machines`.');
    this.config = { ...config, machines: config.machines.map(m => ({ ...m })) };
    this.nodes = {};
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() { this.build(); this.update(); }
  disconnectedCallback() { if (this.confirmTimer) clearTimeout(this.confirmTimer); }
  getCardSize() { return 4; }
  getGridOptions() { return { columns: 6, rows: 4, min_columns: 4, min_rows: 3 }; }

  private applyAppearance() {
    const card = this.nodes.card;
    if (!card) return;
    const dark = this.getAttribute('appearance') === 'dark';
    card.classList.toggle('dark', dark);
    card.classList.toggle('light', !dark);
  }

  private build() {
    if (this.nodes.card || !this.config.machines.length) return;
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', 'laundry light');
    this.nodes.card = card;
    const head = el('header');
    this.nodes.title = el('h2');
    this.nodes.summary = el('p', 'summary');
    const titles = el('div', 'titles');
    titles.append(this.nodes.title, this.nodes.summary);
    head.append(titles);
    const list = el('div', 'machines');
    this.rows = this.config.machines.map((m, i) => {
      const root = el('section', 'machine');
      const ring = el('div', 'ring');
      ring.setAttribute('role', 'img');
      const glyph = el('span', 'ring-icon');
      glyph.append(icon(m.kind === 'dryer' ? 'mdi:tumble-dryer' : 'mdi:washing-machine'));
      const percent = el('span', 'ring-percent');
      ring.append(glyph, percent);
      const text = el('div', 'text');
      const name = el('h3');
      const status = el('p', 'status');
      const detail = el('p', 'detail');
      text.append(name, status, detail);
      const action = el('button', 'action');
      action.type = 'button';
      action.addEventListener('click', () => void this.press(i));
      root.append(ring, text, action);
      list.append(root);
      return { root, ring, percent, glyph, name, status, detail, action, confirmAt: 0 };
    });
    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    this.nodes.error.hidden = true;
    card.append(head, list, this.nodes.error);
    this.root.replaceChildren(style, card);
    this.applyAppearance();
  }

  private e(id?: string): Entity | undefined { return id ? this.data?.states[id] : undefined; }

  private async press(i: number) {
    const m = this.config.machines[i], row = this.rows[i];
    if (!m.operation || !this.data || this.busy) return;
    const active = laundryActive(this.e(m.status)?.state ?? '');
    // Stopping a load half way is not undoable: ask for a second tap.
    if (active && Date.now() - row.confirmAt > CONFIRM_MS) {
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
      await this.data.callService('select', 'select_option', { entity_id: m.operation, option: active ? 'stop' : 'start' });
    } catch (err) {
      const message = `The ${laundryName(m).toLowerCase()} didn't respond: ${(err as Error)?.message || 'try again'}`;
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
    const time = (d: Date) => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(d);
    setText(this.nodes.title, this.config.name || 'Laundry');
    const summary: string[] = [];
    this.config.machines.forEach((m, i) => {
      const row = this.rows[i];
      const state = this.e(m.status)?.state ?? 'unavailable';
      const active = laundryActive(state);
      const { end, left, done } = laundryProgress(this.data!, m);
      const remote = this.e(m.remote)?.state === 'on';
      row.root.dataset.state = state;
      row.root.classList.toggle('active', active);
      row.root.classList.toggle('done', state === 'end');
      setText(row.name, laundryName(m));
      setText(row.status, laundryPhase(m, state));
      let detail = '';
      if (active && Number.isFinite(left)) detail = `${duration(left)} left · done at ${time(end)}`;
      else if (state === 'end') detail = m.kind === 'dryer' ? 'Ready to fold' : 'Ready for the dryer';
      else if (state === 'error') detail = 'Check the machine';
      else if (!active && m.cycles && Number(this.e(m.cycles)?.state) > 0) detail = `${this.e(m.cycles)!.state} cycles`;
      setText(row.detail, detail);
      row.detail.hidden = !detail;
      const pct = active ? (Number.isFinite(done) ? done : 0) : state === 'end' ? 100 : 0;
      row.ring.style.setProperty('--p', String(pct));
      row.ring.classList.toggle('show-percent', active && Number.isFinite(done));
      setText(row.percent, `${Math.round(pct)}%`);
      row.ring.setAttribute('aria-label', `${laundryName(m)}: ${laundryPhase(m, state)}`);
      // LG only accepts a start or stop while Remote Start is on at the machine.
      const confirming = Date.now() - row.confirmAt < CONFIRM_MS;
      const label = active ? (confirming ? 'Tap to stop' : 'Stop') : 'Start';
      setChildren(row.action, label, () => [icon(active ? 'mdi:stop' : 'mdi:play'), el('span', '', label)]);
      row.action.classList.toggle('confirm', confirming);
      row.action.hidden = !m.operation || !remote;
      row.action.disabled = this.busy || !live;
      if (active) summary.push(`${laundryName(m)} ${Number.isFinite(left) ? `· ${duration(left)}` : 'running'}`);
      else if (state === 'end') summary.push(`${laundryName(m)} done`);
    });
    setText(this.nodes.summary, summary.join('  ·  ') || 'Nothing running');
  }
}
