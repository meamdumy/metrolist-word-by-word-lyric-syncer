// Before first paint: light or dark, so the page never flashes the wrong one.
try { var p = JSON.parse(localStorage.getItem('wlf.prefs') || '{}'); if (p.theme === 'dark' || ((p.theme || 'auto') === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches)) document.documentElement.setAttribute('data-dark', ''); } catch (e) { /* defaults */ }
