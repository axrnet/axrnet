import react from '@vitejs/plugin-react';
import { createAxrnetViteConfig } from '../../packages/vite/index.mjs';

export default createAxrnetViteConfig({
  plugins: [react()],
  host: '127.0.0.1',
  port: 3200,
});
