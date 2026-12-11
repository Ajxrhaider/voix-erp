// Vite's root is ./client, so PostCSS resolves this file first (before the
// repository-root one). Tailwind CSS v4 ships its PostCSS plugin in a separate
// package: `@tailwindcss/postcss`.
export default {
  plugins: {
    '@tailwindcss/postcss': {},
    autoprefixer: {},
  },
}
