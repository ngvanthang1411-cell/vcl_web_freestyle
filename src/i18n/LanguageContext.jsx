import { createContext, useCallback, useContext, useEffect, useMemo } from 'react';
import { DEFAULT_LOCALE, LANGUAGES, translations } from './translations';

const LanguageContext = createContext(null);

export function LanguageProvider({ children }) {
  const locale = DEFAULT_LOCALE;

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = 'vi';
    }
  }, []);

  const setLocale = useCallback(() => {
    // Vietnamese-only app
  }, []);

  /**
   * Translates a key using the Vietnamese dictionary.
   * @param {string} key     Dotted translation key.
   * @param {object} [vars]  Values for {placeholder} interpolation.
   */
  const t = useCallback((key, vars) => {
    const dict = translations[DEFAULT_LOCALE];
    const value = dict?.[key];
    if (value === undefined) return key;

    if (!vars) return value;
    return value.replace(/\{(\w+)\}/g, (match, name) =>
      vars[name] !== undefined ? String(vars[name]) : match,
    );
  }, []);

  const value = useMemo(
    () => ({
      locale,
      setLocale,
      t,
      languages: LANGUAGES,
    }),
    [locale, setLocale, t],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

/** Access the active locale and the translate function. */
export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useLanguage must be used inside a <LanguageProvider>.');
  }
  return context;
}

/** Convenience hook for components that only need the translate function. */
export function useT() {
  return useLanguage().t;
}
