/**
 * PostCSS configuration (client).
 *
 * Stale-config hazard: this file is the second PostCSS config in the repo — the
 * other one lives at the repository root and duplicates this one. Vite resolves
 * a directory's own PostCSS config before its parent's, so this file is the one
 * that actually loads. Both import their plugins as modules (`autoprefixer`,
 * `@tailwindcss/postcss`) rather than naming them as strings, because Vite
 * resolves the plugin from THIS folder while the packages are installed one
 * level up at the repository root. String names are only resolved through
 * Node's lookup from the config file's directory, which does not walk the
 * workspace root reliably and produced:
 *
 *   Loading PostCSS Plugin failed: Cannot find module '@tailwindcss/postcss'
 *
 * Importing the packages lets Node's own (parent-walking) resolution run from
 * the file that does the import, which is the repository root's node_modules.
 */
import tailwindcss from '@tailwindcss/postcss';
import autoprefixer from 'autoprefixer';

export default {
  plugins: [
    tailwindcss(),
    autoprefixer()
  ]
};
