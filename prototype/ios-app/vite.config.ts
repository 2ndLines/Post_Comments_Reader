import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function buildSelfContainedHtmlPlugin(): Plugin {
  return {
    name: 'pcr-self-contained-html',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const indexHtmlPath = path.join(distDir, 'index.html');
      if (!fs.existsSync(indexHtmlPath)) {
        return;
      }

      let html = fs.readFileSync(indexHtmlPath, 'utf8');

      html = html.replace(
        /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/g,
        (_full, href: string) => {
          const cleanRel = href.replace(/^\.?\//, '');
          const cssPath = path.join(distDir, cleanRel);
          if (!fs.existsSync(cssPath)) return _full;
          const cssRaw = fs.readFileSync(cssPath, 'utf8');
          return `<style>\n${cssRaw}\n</style>`;
        }
      );

      html = html.replace(
        /<script\b[^>]*src=["']([^"']+)["'][^>]*><\/script>/g,
        (_full, src: string) => {
          const cleanRel = src.replace(/^\.?\//, '');
          const jsPath = path.join(distDir, cleanRel);
          if (!fs.existsSync(jsPath)) return _full;
          const jsRaw = fs.readFileSync(jsPath, 'utf8').replace(/<\/script>/gi, '<\\/script>');
          return `<script type="module">\n${jsRaw}\n</script>`;
        }
      );

      const standaloneTarget = path.resolve(__dirname, '../post_comments_reader_ios_v2_6.html');
      fs.writeFileSync(standaloneTarget, html, 'utf8');
    }
  };
}

export default defineConfig({
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  },
  plugins: [react(), tailwindcss(), buildSelfContainedHtmlPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 100_000,
    cssCodeSplit: false
  }
});
