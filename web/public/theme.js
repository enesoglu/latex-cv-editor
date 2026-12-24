(() => {
  const device = matchMedia('(prefers-color-scheme: dark)');
  let choice;
  try {
    choice = localStorage.getItem('latex-cv-editor:theme');
  } catch {
    // The device theme still works when browser storage is unavailable.
  }
  function applyDeviceTheme() {
    if (choice !== 'dark' && choice !== 'light') {
      document.documentElement.dataset.theme = device.matches ? 'dark' : 'light';
    }
  }
  document.documentElement.dataset.theme = choice;
  applyDeviceTheme();
  device.addEventListener('change', applyDeviceTheme);
  document.addEventListener('cv-theme-change', (event) => {
    choice = event.detail;
    document.documentElement.dataset.theme = choice;
    try {
      localStorage.setItem('latex-cv-editor:theme', choice);
    } catch {
      // Keep the choice in this tab.
    }
  });
})();
