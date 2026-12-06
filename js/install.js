// Copied from Dirigente Movimento (https://github.com/sirmmo/dirigente-movimento, js/install.js, GPL-3.0-or-later, same author); only the game's name changed.
// Installing Control Tower as an app (a Progressive Web App). sw.js keeps the game's files for offline
// play; it is registered only over http(s) and in the top window, never inside the frames of
// Wavedash or itch.io, which serve the game themselves. Errors are ignored: the game runs anyway.
//
// Every element with the class `install-slot` gets an "Install the app" button when the browser
// can install the game (its data-note is the line under it, data-button its class), or a hint on
// iPhones and iPads, whose Safari installs from Share > Add to Home Screen; nothing once installed.

const topWindow = (() => { try { return window.top === window; } catch { return false; } })();
const offline = 'serviceWorker' in navigator && /^https?:$/.test(location.protocol) && topWindow;

if (offline) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('No offline support:', e));
}

const installed = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
const appleDevice = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installPrompt = null;

function render() {
  for (const slot of document.querySelectorAll('.install-slot')) {
    slot.replaceChildren();
    if (!topWindow || installed()) continue;
    if (installPrompt) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = slot.dataset.button || '';
      b.classList.add('install');
      b.textContent = document.documentElement.lang === 'en' ? 'Install the app' : "Installa l'app";
      if (slot.dataset.note) {
        const small = document.createElement('small');
        small.textContent = slot.dataset.note;
        b.append(small);
      }
      b.addEventListener('click', async () => {
        const p = installPrompt;
        installPrompt = null;
        if (!p) return;
        await p.prompt();
        await p.userChoice.catch(() => {});
        render();
      });
      slot.append(b);
    } else if (appleDevice) {
      const p = document.createElement('p');
      p.className = 'install-hint';
      p.append('To install: tap ', Object.assign(document.createElement('b'), { textContent: 'Share' }),
        ' then ', Object.assign(document.createElement('b'), { textContent: 'Add to Home Screen' }), '.');
      slot.append(p);
    }
  }
}

addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  render();
});
addEventListener('appinstalled', () => {
  installPrompt = null;
  render();
});
render();

export { render as renderInstall };
