import { t } from '../i18n';

export function ThemeButton() {
  return (
    <button className="theme-button plain" type="button" aria-label={t('bar.theme')} onClick={(event) => {
      const root = document.documentElement;
      const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      const apply = () => document.dispatchEvent(new CustomEvent('cv-theme-change', { detail: theme }));
      if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        apply();
        return;
      }
      const { x, y, width, height } = event.currentTarget.getBoundingClientRect();
      root.style.setProperty('--theme-origin', `${x + width / 2}px ${y + height / 2}px`);
      document.startViewTransition(() => { apply(); });
    }}>
      <span />
    </button>
  );
}
