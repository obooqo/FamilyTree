import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // 只监听 localhost 时 Node 可能只绑到 ::1（IPv6），
    // 浏览器用 127.0.0.1 会 ERR_CONNECTION_REFUSED；绑 0.0.0.0 让 IPv4/IPv6 都能进
    host: true,
    port: 5183,
    // 端口被占时直接报错，避免静默换端口后各处配置对不上
    strictPort: true,
    // 用真实域名访问 dev server 时放行
    allowedHosts: ['family.b-tree.cn', 'familytree.cc'],
    // 代理到本地 API，前端用相对路径 /api，避免跨域与 cookie 问题
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
    },
  },
});
