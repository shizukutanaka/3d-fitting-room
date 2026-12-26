import { t } from './i18n';

/** A slow connection is not a failed load. Leave the attempt running
 *  and only ever reload in response to the user's own action. */
export function loadingScreen() {
  const screen = document.getElementById('loading')!;
  const message = document.getElementById('loading-text')!;
  const reload = document.getElementById('loading-reload')!;
  const other = document.getElementById('loading-other')!;
  reload.onclick = () => location.reload();
  let timer: number;

  function begin(): void {
    window.clearTimeout(timer);
    screen.dataset.state = 'pending';
    message.textContent = t('ui.loading');
    reload.textContent = t('ui.reload');
    reload.hidden = other.hidden = true;
    other.onclick = null;
    timer = window.setTimeout(() => {
      screen.dataset.state = 'slow';
      message.textContent = t('ui.loadingSlow');
      reload.hidden = false;
    }, 15000);
  }

  function fail(reason: 'ui.graphicsError' | 'ui.figureError', alternative?: { label: string; run(): void }): void {
    window.clearTimeout(timer);
    screen.dataset.state = 'failed';
    message.textContent = t(reason);
    reload.hidden = false;
    if (alternative) {
      other.textContent = alternative.label;
      other.onclick = alternative.run;
      other.hidden = false;
    }
  }

  function finish(): void {
    window.clearTimeout(timer);
    screen.inert = true;
    screen.classList.add('done');
    document.getElementById('hud-top')!.inert = false;
    document.getElementById('panel')!.inert = false;
    window.setTimeout(() => screen.remove(), 400);
  }

  begin();
  return { begin, fail, finish };
}

/** Separate from startup: a loss can overlap a slow model load or a dialog. */
export function graphicsRecovery(canvas: HTMLCanvasElement, onPause: () => void, onRestore: () => void) {
  const dialog = document.getElementById('graphics-recovery') as HTMLDialogElement;
  const reload = document.getElementById('graphics-reload')!;
  let state: 'running' | 'lost' | 'restoring' = 'running';
  let losses = 0;
  reload.onclick = () => location.reload();
  dialog.oncancel = event => event.preventDefault();

  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    if (state === 'lost') return;
    state = 'lost';
    losses++;
    onPause();
    document.getElementById('graphics-title')!.textContent = t('ui.graphicsPaused');
    document.getElementById('graphics-hint')!.textContent = t('ui.graphicsHint');
    reload.textContent = t('ui.reload');
    if (!dialog.open) dialog.showModal();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (state !== 'lost') return;
    // Three.js has rebuilt its context. Keep the reload action available
    // until the application has also rebuilt its resources and drawn a frame.
    try {
      onRestore();
      state = 'restoring';
    } catch (error) {
      console.warn('Graphics restoration failed', error);
      document.getElementById('graphics-title')!.textContent = t('ui.graphicsError');
    }
  });
  return {
    get paused() { return state === 'lost'; },
    get losses() { return losses; },
    // A restored frame must dismiss the modal even if startup failed
    // and the user needs the alternative figure button underneath.
    shouldRender(visible: boolean) {
      return state === 'restoring' || (visible && state === 'running');
    },
    frameRendered() {
      if (state !== 'restoring') return;
      state = 'running';
      dialog.close();
    },
  };
}
