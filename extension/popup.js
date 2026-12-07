const find = (id) => document.getElementById(id);
const status = find('status');
const bookingStatus = find('booking-status');
const feedback = find('feedback');
const checkButton = find('check');
const form = find('pair');
const pairing = find('pairing');
const code = find('code');
let firstRender = true;

async function render() {
  const { paired, view, connection } = await chrome.storage.local.get(['paired', 'view', 'connection']);
  checkButton.hidden = !paired;
  checkButton.disabled = ['preparing', 'submitting'].includes(view?.status);
  status.textContent = paired ? connection?.message ?? 'No recent check from this extension.'
    : 'Paste the pairing code from the local assistant.';
  bookingStatus.hidden = !paired || !view?.message || ['idle', 'login'].includes(view.status);
  bookingStatus.textContent = view?.message ?? '';
  if (firstRender) pairing.open = !paired;
  firstRender = false;
}

async function action(kind, button, payload = {}) {
  button.disabled = true;
  feedback.hidden = true;
  let timer;
  const label = button.textContent;
  try {
    const request = chrome.runtime.sendMessage({ kind, ...payload });
    if (kind === 'pair') button.textContent = 'Pairing…';
    const result = kind === 'pair' ? await Promise.race([request, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(
        'Chrome did not finish pairing. Keep the local assistant open, reload this extension in chrome://extensions/, then try again.',
      )), 10_000);
    })]) : await request;
    if (!result?.ok) throw new Error(result?.message || 'The extension restarted. Try again.');
    if (kind === 'pair') {
      code.value = '';
      pairing.open = false;
    }
  } catch (error) {
    feedback.textContent = error.message;
    feedback.hidden = false;
  } finally {
    clearTimeout(timer);
    button.textContent = label;
    button.disabled = false;
    await render();
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  action('pair', form.querySelector('button'), { token: code.value });
});
find('open').addEventListener('click', (event) => action('open', event.currentTarget));
checkButton.addEventListener('click', () => action('check', checkButton));
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') render();
});
render();
