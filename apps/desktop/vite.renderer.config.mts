import { fileURLToPath } from 'node:url';
import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Strict CSP for packaged builds only; the dev server needs React Refresh's inline script.
const csp: Plugin = {
  name: 'supahelp-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<head>',
      `<head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:">`,
    ),
};

const contractsSource = fileURLToPath(
  new URL('../../packages/contracts/src', import.meta.url),
);

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss(), csp],
  ...(command === 'serve' && {
    // Treat editable contracts as source. Even excluded dependencies under
    // node_modules get immutable URLs whose hash can survive a contract edit.
    resolve: {
      alias: [
        {
          find: /^@supahelp\/contracts\/(.+)$/,
          replacement: `${contractsSource}/$1.js`,
        },
      ],
    },
    server: {
      fs: { allow: [searchForWorkspaceRoot(process.cwd()), contractsSource] },
    },
  }),
}));
