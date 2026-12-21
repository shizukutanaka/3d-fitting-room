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
