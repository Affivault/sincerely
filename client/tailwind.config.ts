import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      // Tints the app uses that sit between Tailwind's default steps (5, 10, 15...).
      // Without these, classes like bg-teal-500/12 generate nothing at all.
      opacity: { 8: '0.08', 12: '0.12' },
      /*
       * The hues, on brand.
       *
       * The brand is near-black ink on paper, with three status pigments
       * (sage, ochre, rust) and one fountain-pen blue for Relay and focus.
       * These replace Tailwind's own scales of the same names on purpose:
       * the app writes emerald, amber and rose some fifteen hundred times,
       * so retuning the scales keeps every chip, dot and icon on brand
       * without touching each one. Same eleven-step lightness ladder, so
       * text-emerald-600 still reads on white and bg-emerald-50 is still a
       * whisper.
       *
       *   emerald, green, lime          -> sage
       *   amber, yellow, orange         -> ochre
       *   rose, red                     -> rust
       *   indigo                        -> pen
       *   violet, purple, fuchsia, pink -> plum
       *   sky, blue, cyan, teal         -> stone blue
       *   slate, gray, zinc, neutral    -> warm paper greys
       */
      colors: {
        indigo: { 50: '#EDF0FB', 100: '#E3E8F8', 200: '#C1CCF5', 300: '#9FB0F2', 400: '#7D90DE', 500: '#566CCB', 600: '#2F48B8', 700: '#263B99', 800: '#1D2C6F', 900: '#141D44', 950: '#10162F' },
        violet: { 50: '#F6F1F5', 100: '#EDE3EC', 200: '#DEC4D9', 300: '#CFA6C6', 400: '#A97C9F', 500: '#8A5E80', 600: '#6B3F62', 700: '#5A3452', 800: '#41263B', 900: '#281924', 950: '#1C1219' },
        purple: { 50: '#F6F1F5', 100: '#EDE3EC', 200: '#DEC4D9', 300: '#CFA6C6', 400: '#A97C9F', 500: '#8A5E80', 600: '#6B3F62', 700: '#5A3452', 800: '#41263B', 900: '#281924', 950: '#1C1219' },
        fuchsia: { 50: '#F6F1F5', 100: '#EDE3EC', 200: '#DEC4D9', 300: '#CFA6C6', 400: '#A97C9F', 500: '#8A5E80', 600: '#6B3F62', 700: '#5A3452', 800: '#41263B', 900: '#281924', 950: '#1C1219' },
        pink: { 50: '#F6F1F5', 100: '#EDE3EC', 200: '#DEC4D9', 300: '#CFA6C6', 400: '#A97C9F', 500: '#8A5E80', 600: '#6B3F62', 700: '#5A3452', 800: '#41263B', 900: '#281924', 950: '#1C1219' },
        sky: { 50: '#F1F4F5', 100: '#E2E8EA', 200: '#C0D0D6', 300: '#9EB8C2', 400: '#7896A2', 500: '#5A7681', 600: '#3C5560', 700: '#33474F', 800: '#25353B', 900: '#182327', 950: '#111A1D' },
        blue: { 50: '#F1F4F5', 100: '#E2E8EA', 200: '#C0D0D6', 300: '#9EB8C2', 400: '#7896A2', 500: '#5A7681', 600: '#3C5560', 700: '#33474F', 800: '#25353B', 900: '#182327', 950: '#111A1D' },
        cyan: { 50: '#F1F4F5', 100: '#E2E8EA', 200: '#C0D0D6', 300: '#9EB8C2', 400: '#7896A2', 500: '#5A7681', 600: '#3C5560', 700: '#33474F', 800: '#25353B', 900: '#182327', 950: '#111A1D' },
        teal: { 50: '#F1F4F5', 100: '#E2E8EA', 200: '#C0D0D6', 300: '#9EB8C2', 400: '#7896A2', 500: '#5A7681', 600: '#3C5560', 700: '#33474F', 800: '#25353B', 900: '#182327', 950: '#111A1D' },
        emerald: { 50: '#F1F4F1', 100: '#E4ECE6', 200: '#C6D7CC', 300: '#A8C2B2', 400: '#8FA898', 500: '#6F8A7A', 600: '#4F6B5C', 700: '#3D5A4A', 800: '#2C4035', 900: '#1B2720', 950: '#121A15' },
        green: { 50: '#F1F4F1', 100: '#E4ECE6', 200: '#C6D7CC', 300: '#A8C2B2', 400: '#8FA898', 500: '#6F8A7A', 600: '#4F6B5C', 700: '#3D5A4A', 800: '#2C4035', 900: '#1B2720', 950: '#121A15' },
        lime: { 50: '#F1F4F1', 100: '#E4ECE6', 200: '#C6D7CC', 300: '#A8C2B2', 400: '#8FA898', 500: '#6F8A7A', 600: '#4F6B5C', 700: '#3D5A4A', 800: '#2C4035', 900: '#1B2720', 950: '#121A15' },
        amber: { 50: '#F6F3EA', 100: '#F0E8D2', 200: '#E4D4AE', 300: '#D8C08A', 400: '#B9A883', 500: '#9A8961', 600: '#7A6A3F', 700: '#6B5524', 800: '#4B3C1A', 900: '#2C2311', 950: '#1C170C' },
        yellow: { 50: '#F6F3EA', 100: '#F0E8D2', 200: '#E4D4AE', 300: '#D8C08A', 400: '#B9A883', 500: '#9A8961', 600: '#7A6A3F', 700: '#6B5524', 800: '#4B3C1A', 900: '#2C2311', 950: '#1C170C' },
        orange: { 50: '#F6F3EA', 100: '#F0E8D2', 200: '#E4D4AE', 300: '#D8C08A', 400: '#B9A883', 500: '#9A8961', 600: '#7A6A3F', 700: '#6B5524', 800: '#4B3C1A', 900: '#2C2311', 950: '#1C170C' },
        rose: { 50: '#F8F0ED', 100: '#F3E3DB', 200: '#EAC6B8', 300: '#E0A894', 400: '#C48B7E', 500: '#AF7163', 600: '#9A5748', 700: '#8A4532', 800: '#5F3124', 900: '#341C15', 950: '#1F120E' },
        red: { 50: '#F8F0ED', 100: '#F3E3DB', 200: '#EAC6B8', 300: '#E0A894', 400: '#C48B7E', 500: '#AF7163', 600: '#9A5748', 700: '#8A4532', 800: '#5F3124', 900: '#341C15', 950: '#1F120E' },
        slate: { 50: '#FAFAF8', 100: '#F0F0ED', 200: '#E6E6E1', 300: '#DCDCD6', 400: '#BDBDB6', 500: '#8E8E88', 600: '#6E6E73', 700: '#5F5F5A', 800: '#3F3F44', 900: '#26262A', 950: '#0B0B0D' },
        gray: { 50: '#FAFAF8', 100: '#F0F0ED', 200: '#E6E6E1', 300: '#DCDCD6', 400: '#BDBDB6', 500: '#8E8E88', 600: '#6E6E73', 700: '#5F5F5A', 800: '#3F3F44', 900: '#26262A', 950: '#0B0B0D' },
        zinc: { 50: '#FAFAF8', 100: '#F0F0ED', 200: '#E6E6E1', 300: '#DCDCD6', 400: '#BDBDB6', 500: '#8E8E88', 600: '#6E6E73', 700: '#5F5F5A', 800: '#3F3F44', 900: '#26262A', 950: '#0B0B0D' },
        neutral: { 50: '#FAFAF8', 100: '#F0F0ED', 200: '#E6E6E1', 300: '#DCDCD6', 400: '#BDBDB6', 500: '#8E8E88', 600: '#6E6E73', 700: '#5F5F5A', 800: '#3F3F44', 900: '#26262A', 950: '#0B0B0D' },
        stone: { 50: '#FAFAF8', 100: '#F0F0ED', 200: '#E6E6E1', 300: '#DCDCD6', 400: '#BDBDB6', 500: '#8E8E88', 600: '#6E6E73', 700: '#5F5F5A', 800: '#3F3F44', 900: '#26262A', 950: '#0B0B0D' },
        accent: {
          DEFAULT: 'var(--accent)',
          hover: 'var(--accent-hover)',
          muted: 'var(--accent-muted)',
          subtle: 'var(--accent-subtle)',
        },
      },
      backgroundColor: {
        'app': 'var(--bg-app)',
        'surface': 'var(--bg-surface)',
        'elevated': 'var(--bg-elevated)',
        'hover': 'var(--bg-hover)',
        'active': 'var(--bg-active)',
        'muted': 'var(--bg-muted)',
        'inset': 'var(--bg-inset)',
      },
      borderColor: {
        'subtle': 'var(--border-subtle)',
        'default': 'var(--border-default)',
        'strong': 'var(--border-strong)',
        'accent': 'var(--accent)',
      },
      textColor: {
        'primary': 'var(--text-primary)',
        'secondary': 'var(--text-secondary)',
        'tertiary': 'var(--text-tertiary)',
        'accent': 'var(--accent)',
      },
      /*
       * The type scale.
       *
       * There were thirty-one sizes before this: twenty-five arbitrary
       * bracket values plus six Tailwind defaults, with NINE of them
       * living between 9px and 13.5px and every one used hundreds of
       * times. 11px, 11.5px, 12px and 12.5px are not four sizes - they
       * are one size that nobody agreed on, and they are why things in
       * this app looked almost aligned and never settled.
       *
       * Eight steps, named by role. Every value here was already one of
       * the dominant sizes in the codebase, so collapsing onto them moves
       * almost nothing visually - it just stops the drift.
       *
       * FONT SIZE ONLY, deliberately. `text-[12px]` sets font-size and
       * leaves line-height to inherit; attaching a line-height to these
       * tokens would silently change the leading of sixteen hundred
       * places at once, which is a different change and not this one.
       */
      fontSize: {
        /** Chips, badges, uppercase labels. */
        micro:   ['10px'],
        /** Secondary and tertiary text, hints, captions. */
        caption: ['11px'],
        /** Default UI text. */
        body:    ['12px'],
        /** Row titles, emphasis, buttons. */
        strong:  ['13px'],
        /** Panel and section headings. */
        heading: ['15px'],
        /** Page titles. */
        title:   ['19px'],
        /** Large figures on a card. */
        display: ['22px'],
        /** The one number a screen is about. */
        hero:    ['28px'],
      },
      fontFamily: {
        sans: ['Geist', 'system-ui', '-apple-system', 'sans-serif'],
        /** Titles. The same family as the UI, set tighter and heavier. */
        serif: ['Newsreader', 'Georgia', 'serif'],
        display: ['"Plus Jakarta Sans"', 'Geist', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"Geist Mono"', 'JetBrains Mono', 'Consolas', 'monospace'],
      },
      boxShadow: {
        'sm': 'var(--shadow-sm)',
        'md': 'var(--shadow-md)',
        'lg': 'var(--shadow-lg)',
        'xl': 'var(--shadow-xl)',
        'card': 'var(--shadow-card)',
        'card-hover': 'var(--shadow-card-hover)',
      },
      animation: {
        'fade-in': 'fadeIn 0.3s ease-out',
        'fade-up': 'fadeUp 0.5s ease-out forwards',
        'fade-up-delay-1': 'fadeUp 0.5s ease-out 0.1s forwards',
        'fade-up-delay-2': 'fadeUp 0.5s ease-out 0.2s forwards',
        'fade-up-delay-3': 'fadeUp 0.5s ease-out 0.3s forwards',
        'slide-up': 'slideUp 0.3s ease-out',
        'slide-down': 'slideDown 0.3s ease-out',
        'slide-in-right': 'slideInRight 0.3s ease-out',
        'marquee': 'marquee 40s linear infinite',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        fadeUp: {
          '0%': { opacity: '0', transform: 'translateY(20px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        slideUp: {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        slideDown: {
          '0%': { opacity: '0', transform: 'translateY(-8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        slideInRight: {
          '0%': { opacity: '0', transform: 'translateX(8px)' },
          '100%': { opacity: '1', transform: 'translateX(0)' },
        },
        marquee: {
          '0%': { transform: 'translateX(0%)' },
          '100%': { transform: 'translateX(-50%)' },
        },
      },
      backgroundImage: {
        'noise': 'url("data:image/svg+xml,%3Csvg viewBox=\'0 0 256 256\' xmlns=\'http://www.w3.org/2000/svg\'%3E%3Cfilter id=\'noise\'%3E%3CfeTurbulence type=\'fractalNoise\' baseFrequency=\'0.65\' numOctaves=\'3\' stitchTiles=\'stitch\'/%3E%3C/filter%3E%3Crect width=\'100%25\' height=\'100%25\' filter=\'url(%23noise)\' opacity=\'0.03\'/%3E%3C/svg%3E")',
      },
      borderRadius: {
        'lg': '7px',
        'xl': '10px',
        '2xl': '14px',
        '3xl': '20px',
        /** Real objects in the builder: an email, the launch panel. */
        'obj': '14px',
      },
      transitionDuration: {
        '250': '250ms',
      },
    },
  },
  plugins: [],
};

export default config;
