import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// findBy*/waitFor : 1 s par defaut est trop juste quand 22 fichiers tournent en parallele sous la mesure v8 (course, pas defaut)
configure({ asyncUtilTimeout: 10_000 });

afterEach(() => {
  cleanup();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
});

// jsdom 25 n'implemente pas Blob#text() (utilise par le serveur simule pour lire les CSV importes).
if (typeof Blob.prototype.text !== 'function') {
  Blob.prototype.text = function text(this: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsText(this);
    });
  };
}
