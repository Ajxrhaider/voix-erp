/**
 * PostCSS configuration (repository root).
 *
 * The client's own `client/postcss.config.js` wins for files under `client/`
 * (Vite's root), so this file only matters if it is ever the nearest config —
 * keep the two identical so that cannot become a silent difference.
 * See the client config for why the plugins are imported, not named as strings.
 */
import tailwindcss from '@tailwindcss/postcss';
import autoprefixer from 'autoprefixer';

export default {
  plugins: [
    tailwindcss(),
    autoprefixer()
  ]
};
