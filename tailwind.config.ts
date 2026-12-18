import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: ['selector', '[data-color="dark"]'],
  content: [
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        columbia: {
          50: '#f0f7ff',
          100: '#e0efff',
          200: '#b9dfff',
          300: '#7cc4ff',
          400: '#36a5ff',
          500: '#0c87f2',
          600: '#006fcf',
          700: '#0058a7',
          800: '#004a8a',
          900: '#003d72',
        },
      },
    },
  },
  plugins: [],
};

export default config;
