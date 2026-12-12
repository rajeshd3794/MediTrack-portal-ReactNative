const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const DIST_DIR = path.join(__dirname, 'dist');
const ASSETS_DIR = path.join(DIST_DIR, 'assets');
const NODE_MODULES_PATH = path.join(ASSETS_DIR, 'node_modules');
const VENDOR_PATH = path.join(ASSETS_DIR, 'vendor');

console.log('🚀 Starting PRODUCTION Deployment to meditrack-portal.surge.sh...');

// 1. Build the app
console.log('📦 Running expo export...');
const exportResult = spawnSync('npx.cmd', ['expo', 'export', '-p', 'web'], { stdio: 'inherit', shell: true });
if (exportResult.status !== 0) {
  console.error('❌ Expo export failed');
  process.exit(1);
}

// 2. Fix WASM path (Move node_modules to vendor to avoid Surge/browser blocking)
if (fs.existsSync(NODE_MODULES_PATH)) {
  console.log('🛠️ Fixing WASM path: Renaming node_modules to vendor...');
  if (fs.existsSync(VENDOR_PATH)) {
    fs.rmSync(VENDOR_PATH, { recursive: true, force: true });
  }
  try {
    fs.renameSync(NODE_MODULES_PATH, VENDOR_PATH);
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
      fs.cpSync(NODE_MODULES_PATH, VENDOR_PATH, { recursive: true, force: true });
      fs.rmSync(NODE_MODULES_PATH, { recursive: true, force: true });
    } else {
      throw err;
    }
  }

  // 3. Update all JS files to point to 'vendor' instead of 'node_modules'
  const jsDir = path.join(DIST_DIR, '_expo', 'static', 'js', 'web');
  if (fs.existsSync(jsDir)) {
    const files = fs.readdirSync(jsDir);
    files.forEach(file => {
      if (file.endsWith('.js')) {
        const filePath = path.join(jsDir, file);
        let content = fs.readFileSync(filePath, 'utf8');
        if (content.includes('assets/node_modules')) {
          content = content.replace(/assets\/node_modules/g, 'assets/vendor');
          fs.writeFileSync(filePath, content);
        }
      }
    });
  }
}

// 3.5 Inject hardened Web security meta tags & direct-URL admin redirect guard into index.html before creating 200.html
const indexHtmlPath = path.join(DIST_DIR, 'index.html');
if (fs.existsSync(indexHtmlPath)) {
  console.log('🛡️ Injecting Web Security Shield meta policies & direct-URL redirect guard into index.html...');
  let html = fs.readFileSync(indexHtmlPath, 'utf8');
  const securityMeta = [
    '<meta name="referrer" content="strict-origin-when-cross-origin" />',
    '<meta http-equiv="X-Content-Type-Options" content="nosniff" />',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\' \'unsafe-inline\' \'unsafe-eval\' \'wasm-unsafe-eval\' blob:; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob: https:; font-src \'self\' data: blob: https:; connect-src \'self\' https://sakzbxvbqjsbrwtbedde.supabase.co wss://sakzbxvbqjsbrwtbedde.supabase.co https: wss:; worker-src \'self\' blob:; object-src \'none\'; base-uri \'self\'; form-action \'self\';" />',
  ].join('\n    ');
  if (!html.includes('Content-Security-Policy') && html.includes('</head>')) {
    html = html.replace('</head>', `    ${securityMeta}\n  </head>`);
  }

  // Instant pre-React redirect when user enters /patient-records or /appointments-list directly in browser URL bar
  const directUrlGuardScript = `<script>(function(){try{var p=(window.location.pathname||'/').replace(/\\/+$/,'').toLowerCase()||'/';if(p==='/patient-records'){window.location.replace('/admin-login?redirect=%2Fpatient-records&reason=admin_required');}else if(p==='/appointments-list'){window.location.replace('/admin-login?redirect=%2Fappointments-list&reason=admin_required');}}catch(e){}})();</script>`;
  if (!html.includes('redirect=%2Fpatient-records') && html.includes('</head>')) {
    html = html.replace('</head>', `    ${directUrlGuardScript}\n  </head>`);
  }

  fs.writeFileSync(indexHtmlPath, html, 'utf8');
}

// 4. Create 200.html for SPA routing
console.log('📄 Creating 200.html for SPA routing...');
fs.copyFileSync(indexHtmlPath, path.join(DIST_DIR, '200.html'));

// 4.5 Copy SEO Assets from public/ to dist/
const PUBLIC_DIR = path.join(__dirname, 'public');
if (fs.existsSync(PUBLIC_DIR)) {
  console.log('🔍 Copying SEO assets from public/ to dist/...');
  const seoFiles = fs.readdirSync(PUBLIC_DIR);
  seoFiles.forEach(file => {
    fs.copyFileSync(path.join(PUBLIC_DIR, file), path.join(DIST_DIR, file));
  });
}

// 5. Deploy to Surge
const domain = 'meditrack-portal.surge.sh';
console.log('🌐 Publishing to ' + domain + '...');

const deployResult = spawnSync('npx.cmd', ['surge', 'dist', domain], { stdio: 'inherit', shell: true });

if (deployResult.status === 0) {
  console.log('✅ Successfully deployed web app to PRODUCTION: https://' + domain);
} else {
  console.error('❌ Deployment failed with status code ' + deployResult.status);
  process.exit(deployResult.status || 1);
}
