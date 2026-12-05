import { fileURLToPath } from 'node:url';

// These server-rendered checks run without Vite. Bundle the real public
// faces into their CSS so missing fonts still fail the check.
export const publicFonts = {
  plugins: [{
    name: 'public-fonts',
    setup(build) {
      build.onResolve({ filter: /^\/florrie-landing\/fonts\/[a-z0-9-]+\.woff2$/ }, ({ path }) => ({
        path: fileURLToPath(new URL('../../public' + path, import.meta.url)),
      }));
    },
  }],
  loader: { '.woff2': 'dataurl' },
};
