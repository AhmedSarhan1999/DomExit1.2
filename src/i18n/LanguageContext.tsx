import React, { createContext, useContext, useState, useEffect } from 'react';
import { Language } from '../types';
import { translations, TranslationDict } from './translations';

interface LanguageContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: TranslationDict;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

export const LanguageProvider: React.FC<{ children: React.FC<{ children: React.ReactNode }> extends never ? never : React.ReactNode }> = ({ children }) => {
  const [language, setLanguageState] = useState<Language>(() => {
    try {
      if (typeof window !== 'undefined') {
        const { pathname, search } = window.location;
        if (pathname === '/en' || pathname.startsWith('/en/')) {
          localStorage.setItem('domexit_lang', 'en');
          return 'en';
        }
        const queryLang = new URLSearchParams(search).get('lang');
        if (queryLang === 'en' || queryLang === 'ru') {
          localStorage.setItem('domexit_lang', queryLang);
          return queryLang;
        }
        const saved = localStorage.getItem('domexit_lang');
        if (saved === 'en' || saved === 'ru') {
          return saved;
        }
      }
    } catch {
      // Ignore storage access errors
    }
    return 'ru';
  });

  const setLanguage = (lang: Language) => {
    setLanguageState(lang);
    try {
      localStorage.setItem('domexit_lang', lang);
    } catch {
      // Ignore storage access errors
    }
  };

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = 'ltr'; // Strictly LTR for both RU and EN
    try {
      localStorage.setItem('domexit_lang', language);
    } catch {
      // Ignore storage access errors
    }
  }, [language]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'domexit_lang' && (e.newValue === 'en' || e.newValue === 'ru')) {
        setLanguageState(e.newValue);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const value = {
    language,
    setLanguage,
    t: translations[language],
  };

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
};

export const useLanguage = (): LanguageContextType => {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
};
