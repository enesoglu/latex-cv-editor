(() => {
  let choice;
  try {
    choice = localStorage.getItem('latex-cv-editor:language');
  } catch {
    // The browser language still works when browser storage is unavailable.
  }
  if (choice !== 'en' && choice !== 'tr') {
    choice = /^tr\b/i.test(navigator.language) ? 'tr' : 'en';
  }
  document.documentElement.lang = choice;
  const title = document.querySelector('title[data-tr]');
  if (title && choice === 'tr') title.textContent = title.dataset.tr;
})();
