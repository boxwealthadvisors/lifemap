import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync } from 'fs';
import { frontendHeaders } from './frontendSecurity.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Serve static files from the dist directory
const distPath = join(__dirname, 'dist');

console.log('🔍 Checking for dist directory...');
console.log('   Current directory:', __dirname);
console.log('   Dist path:', distPath);
console.log('   Dist exists:', existsSync(distPath));

if (!existsSync(distPath)) {
  console.error('❌ dist directory not found! Please run npm run build first.');
  console.error('   Expected path:', distPath);
  process.exit(1);
}

const indexPath = join(distPath, 'index.html');
const headersFor = frontendHeaders(distPath, process.env.VITE_API_URL);
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.set(headersFor(indexPath));
  next();
});

// Select the calculator policy by the actual file being served.
app.use(express.static(distPath, {
  index: false,
  setHeaders: (res, file) => res.set(headersFor(file)),
}));

// Handle React Router - serve index.html for ALL routes (including root)
// This must be last, after static file serving
app.get(/.*/, (_req, res) => {
  res.sendFile(indexPath);
});

app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(err.status === 400 ? 400 : 500).type('text').send('Unable to load this page');
});

app.listen(PORT, () => {
  console.log('='.repeat(60));
  console.log(`✅ Frontend server running on port ${PORT}`);
  console.log(`📦 Serving files from: ${distPath}`);
  console.log(`🌐 Server ready at http://localhost:${PORT}`);
  console.log('='.repeat(60));
});

