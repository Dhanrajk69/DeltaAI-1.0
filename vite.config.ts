import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function computeFrontendBuildId(): string {
  if (process.env.SERVER_BUILD_ID && process.env.SERVER_BUILD_ID.trim()) {
    return process.env.SERVER_BUILD_ID.trim();
  }
  try {
    const pkgPath = path.resolve(__dirname, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const stat = fs.statSync(pkgPath);
      const serverPath = path.resolve(__dirname, 'src/server/serverAutoEngine.ts');
      const srvMtime = fs.existsSync(serverPath) ? Math.floor(fs.statSync(serverPath).mtimeMs) : 0;
      const hash = crypto
        .createHash('sha256')
        .update(`${pkg.version || '1.0.0'}:${Math.floor(stat.mtimeMs)}:${srvMtime}`)
        .digest('hex')
        .slice(0, 10);
      return `v${pkg.version || '1.0.0'}-${hash}`;
    }
  } catch {
    // ignore
  }
  return 'dev-local';
}

export default defineConfig(() => {
  const frontendBuildId = computeFrontendBuildId();
  return {
    define: {
      __FRONTEND_BUILD_ID__: JSON.stringify(frontendBuildId),
    },
    plugins: [
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'lucide-react',
        'recharts',
        'framer-motion',
      ],
    },
    build: {
      target: 'es2022',
      minify: false,
    },
    server: {
      // HMR is disabled in AI Studio environment
      hmr: false,
      // Disable file watching to save CPU during agent edits
      watch: null,
    },
  };
});
