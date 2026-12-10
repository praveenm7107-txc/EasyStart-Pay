import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

const Context = createContext<{ theme: 'light' | 'dark'; toggle: () => void } | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('easystart_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#081520' : '#CBF3F0');
    try {
      localStorage.setItem('easystart_theme', theme);
    } catch {
      // ignore storage availability errors
    }
  }, [theme]);

  return (
    <Context.Provider value={{ theme, toggle: () => setTheme((v) => (v === 'light' ? 'dark' : 'light')) }}>
      {children}
    </Context.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(Context);
  if (!ctx) throw new Error('ThemeProvider missing');
  return ctx;
}
