import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '../src/i18n';
import { graphicsRecovery, loadingScreen } from '../src/loading';

function openScreen() {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  const screen = { dataset: { state: '' }, classList: { add: vi.fn() }, remove: vi.fn() };
  const message = { textContent: '' };
  const reload = { hidden: true };
  const other = { hidden: true, onclick: null as (() => void) | null };
  const panel = { inert: true };
  const header = { inert: true };
  const nodes: Record<string, unknown> = {
    loading: screen, 'loading-text': message, 'loading-reload': reload,
    'loading-other': other, panel, 'hud-top': header,
  };
  vi.stubGlobal('document', { getElementById: (id: string) => nodes[id] });
  return { loading: loadingScreen(), screen, message, reload, other, panel, header };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function interruptibleStage() {
  const canvas = new EventTarget() as HTMLCanvasElement;
  const dialog = {
    open: false,
    oncancel: null as ((event: Event) => void) | null,
    showModal() { this.open = true; },
    close() { this.open = false; },
  };
  const reload = { textContent: '', onclick: null as (() => void) | null };
  const title = { textContent: '' };
  const nodes: Record<string, unknown> = {
    'graphics-recovery': dialog, 'graphics-title': title, 'graphics-hint': {}, 'graphics-reload': reload,
  };
  const refresh = vi.fn();
  vi.stubGlobal('location', { reload: refresh });
  vi.stubGlobal('document', { getElementById: (id: string) => nodes[id] });
  const pause = vi.fn();
  const rebuild = vi.fn();
  const recovery = graphicsRecovery(canvas, pause, rebuild);
  const lose = () => canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  const restore = () => canvas.dispatchEvent(new Event('webglcontextrestored'));
  return { lose, restore, recovery, dialog, title, reload, refresh, pause, rebuild };
}

describe('graphics recovery', () => {
  it('skips hidden frames except for one restoration frame over a slow or failed startup', () => {
    const { lose, restore, recovery, dialog } = interruptibleStage();
    expect(recovery.shouldRender(false)).toBe(false);
    expect(recovery.shouldRender(true)).toBe(true);
    lose();
    expect(recovery.shouldRender(false)).toBe(false);
    expect(recovery.shouldRender(true)).toBe(false);
    restore();
    expect(recovery.shouldRender(false)).toBe(true);
    recovery.frameRendered();
    expect(dialog.open).toBe(false);
    expect(recovery.shouldRender(false)).toBe(false);
    expect(recovery.shouldRender(true)).toBe(true);
  });

  it('opts in to restoration, pauses once and waits for the first new frame', () => {
    const { lose, restore, recovery, dialog, title, pause, rebuild, refresh } = interruptibleStage();
    expect(lose()).toBe(false);
    lose();
    expect(pause).toHaveBeenCalledOnce();
    expect(recovery.paused).toBe(true);
    expect(title.textContent).toBe(t('ui.graphicsPaused'));
    const escape = new Event('cancel', { cancelable: true });
    dialog.oncancel!(escape);
    expect(escape.defaultPrevented).toBe(true);
    recovery.frameRendered();
    expect(dialog.open).toBe(true);
    restore();
    expect(recovery.paused).toBe(false);
    expect(rebuild).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(true);
    recovery.frameRendered();
    expect(dialog.open).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('invalidates recordings even if a second loss happens before a restored frame', () => {
    const { lose, restore, recovery, dialog, rebuild } = interruptibleStage();
    restore();
    lose();
    restore();
    lose();
    recovery.frameRendered();
    expect(dialog.open).toBe(true);
    expect(recovery.losses).toBe(2);
    restore();
    recovery.frameRendered();
    expect(dialog.open).toBe(false);
    expect(rebuild).toHaveBeenCalledTimes(2);
  });

  it('leaves an explicit reload available when graphics cannot be rebuilt', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { lose, restore, recovery, dialog, title, reload, refresh, rebuild } = interruptibleStage();
    rebuild.mockImplementation(() => { throw new Error('No GPU'); });
    lose();
    restore();
    recovery.frameRendered();
    expect(dialog.open && recovery.paused).toBe(true);
    expect(title.textContent).toBe(t('ui.graphicsError'));
    expect(refresh).not.toHaveBeenCalled();
    reload.onclick!();
    expect(refresh).toHaveBeenCalledOnce();
  });
});

describe('startup recovery', () => {
  it('offers a reload without interrupting a slow startup, and accepts late success', () => {
    const { loading, screen, message, reload, panel, header } = openScreen();
    expect(reload.hidden).toBe(true);
    vi.advanceTimersByTime(15000);
    expect(message.textContent).toBe(t('ui.loadingSlow'));
    expect(reload.hidden).toBe(false);
    expect(panel.inert).toBe(true);
    loading.finish();
    expect(panel.inert || header.inert).toBe(false);
    vi.runAllTimers();
    expect(screen.remove).toHaveBeenCalledOnce();
  });

  it('keeps failures visible and resets both actions when trying another model', () => {
    const { loading, message, reload, other, panel } = openScreen();
    loading.fail('ui.figureError', { label: 'B', run: loading.begin });
    vi.runAllTimers();
    expect(message.textContent).toBe(t('ui.figureError'));
    expect(other.hidden || reload.hidden).toBe(false);
    other.onclick!();
    expect(message.textContent).toBe(t('ui.loading'));
    expect(other.hidden && reload.hidden).toBe(true);
    loading.fail('ui.graphicsError');
    vi.runAllTimers();
    expect(message.textContent).toBe(t('ui.graphicsError'));
    expect(other.hidden && panel.inert).toBe(true);
    expect(reload.hidden).toBe(false);
  });
});
