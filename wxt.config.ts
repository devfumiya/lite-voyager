import { defineConfig } from 'wxt';
import tailwindcss, { type Config as TailwindConfig } from 'tailwindcss';
import autoprefixer from 'autoprefixer';

const tailwindConfig: TailwindConfig = {
  content: [
    './entrypoints/**/*.{html,ts,tsx,vue}',
    './src/**/*.{html,ts,tsx,vue}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Google Sans', 'Roboto', 'system-ui', '-apple-system', 'sans-serif'],
      },
    },
  },
  plugins: [],
};

export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  runner: {
    disabled: true,
  },
  manifest: {
    name: 'Gemini Folders & Timeline',
    description:
      'Lightweight Gemini web enhancer with colored folders, conversation timeline, quota tracker, and collapsible code blocks.',
    version: '1.0.0',
    permissions: ['storage'],
    host_permissions: ['https://gemini.google.com/*'],
  },
  vite: () => ({
    css: {
      postcss: {
        plugins: [
          tailwindcss(tailwindConfig),
          autoprefixer(),
        ],
      },
    },
  }),
});