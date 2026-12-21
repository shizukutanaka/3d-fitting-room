import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '../src/i18n';
import { loadingScreen } from '../src/loading';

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
  vi.unstubAllGlobals();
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
