/* The theme this browser last used, on <body> before the first paint: settings live in IndexedDB, which answers only
   after the app has started, so every new window used to open in Windows XP and then change. Written by
   src/lib/themeSync.ts (`aasc.theme`). A file, not an inline script: the page's CSP allows scripts from 'self' only. */
(function () {
  try {
    var name = localStorage.getItem('aasc.theme');
    if (!name || !/^[a-z0-9-]{1,40}$/.test(name)) return;
    if (name === 'command-center') document.body.removeAttribute('data-theme');
    else document.body.setAttribute('data-theme', name);
  } catch (e) { /* storage is off: the default theme shows until settings load */ }
})();
