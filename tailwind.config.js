/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        // PocketDB dark studio palette
        ink: {
          950: '#0b0f14',
          900: '#0e141b',
          850: '#121a23',
          800: '#16202b',
          700: '#1e2b38',
          600: '#2a3b4d',
        },
        brand: {
          300: '#5eead4',
          400: '#2dd4bf',
          500: '#14b8a6',
          600: '#0d9488',
        },
        // PocketDB Web Studio — calm offline-first surface tiers
        studio: {
          canvas: '#080c12',
          pane: '#0c1119',
          elevated: '#101722',
          line: 'rgba(255, 255, 255, 0.07)',
          lineStrong: 'rgba(255, 255, 255, 0.12)',
          hover: 'rgba(255, 255, 255, 0.04)',
          accent: '#10b981',
          accentSoft: 'rgba(16, 185, 129, 0.12)',
          text: '#cbd5e1',
          muted: '#94a3b8',
          faint: '#64748b',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'Segoe UI', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Fira Code"', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
