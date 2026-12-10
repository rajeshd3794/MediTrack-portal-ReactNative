/**
 * Push Admin Table Schema (Columns + Security RLS/RPCs) and Records to Supabase
 *
 * Usage:
 *   1. (Recommended - Full Automatic Table Creation + Record Push)
 *      Set SUPABASE_ACCESS_TOKEN=sbp_... in .env (from https://supabase.com/dashboard/account/tokens)
 *      and run: npm run db:push-admin
 *
 *   2. (If you already ran db/create_admin_table.sql in Supabase SQL Editor)
 *      Simply run: npm run db:push-admin
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://sakzbxvbqjsbrwtbedde.supabase.co').replace(/\/+$/, '');
const PROJECT_REF = SUPABASE_URL.replace(/^https?:\/\//, '').split('.')[0];
const SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNha3pieHZicWpzYnJ3dGJlZGRlIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3MzM3MDYwMSwiZXhwIjoyMDg4OTQ2NjAxfQ.nOtGhlLgWNPDJFj0b1H_jCmFWfYIo10s9LXjDKdiJ90';
const ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_jxJxTby9UXtwGPbvY7pbWA_F8WXtoxk';
const ACCESS_TOKEN = process.env.SUPABASE_ACCESS_TOKEN || '';
const DATABASE_URL = process.env.DATABASE_URL || '';

const ADMIN_HASH_PREFIX = 'enc_sha256$';
const ADMIN_HASH_ROUNDS = 1000;

function encryptAdminPassword(email, plainPassword) {
  if (plainPassword.startsWith(ADMIN_HASH_PREFIX) && plainPassword.length === 75) {
    return plainPassword;
  }
  const salt = `meditrack_admin_v1:${email.trim().toLowerCase()}`;
  let digest = crypto.createHash('sha256').update(`${salt}:${plainPassword}`).digest('hex');
  for (let i = 1; i < ADMIN_HASH_ROUNDS; i++) {
    digest = crypto.createHash('sha256').update(`${digest}:${salt}`).digest('hex');
  }
  return `${ADMIN_HASH_PREFIX}${digest}`;
}

function decryptLegacyV2(enc) {
  if (!enc || !enc.startsWith('v2_')) return enc;
  const hex = enc.substring(3);
  let res = '';
  for (let i = 0; i < hex.length; i += 2) {
    const code = parseInt(hex.substring(i, i + 2), 16);
    if (isNaN(code)) return enc;
    res += String.fromCharCode(code - 5);
  }
  return res;
}

async function checkAdminTableExists() {
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/admin?select=id&limit=1`, {
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    },
  });
  return resp.status === 200;
}

async function pushAdminSchema(sqlContent) {
  // Strategy 1: Supabase Management API (requires SUPABASE_ACCESS_TOKEN = sbp_...)
  if (ACCESS_TOKEN) {
    console.log('🔐 Pushing Admin table schema & RLS protections via Supabase Management API...');
    const resp = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: sqlContent }),
    });
    if (resp.ok) {
      console.log('✅ Admin table schema, columns, triggers, RLS, and RPCs pushed to Supabase!');
      return true;
    }
    const errText = await resp.text();
    console.warn(`⚠️ Management API error (${resp.status}): ${errText}`);
  }

  // Strategy 2: Direct PostgreSQL via psql if DATABASE_URL is configured
  if (DATABASE_URL) {
    try {
      console.log('🐘 Pushing Admin table schema via PostgreSQL (DATABASE_URL)...');
      execFileSync('psql', [DATABASE_URL, '-v', 'ON_ERROR_STOP=1', '-f', path.join(__dirname, 'create_admin_table.sql')], {
        stdio: 'inherit',
      });
      console.log('✅ Admin table schema pushed via PostgreSQL!');
      return true;
    } catch (e) {
      console.warn('⚠️ psql execution skipped:', e.message);
    }
  }

  // Strategy 3: Custom exec_sql RPC if installed
  try {
    const rpcResp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/exec_sql`, {
      method: 'POST',
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: sqlContent }),
    });
    if (rpcResp.ok) {
      console.log('✅ Admin table schema pushed via exec_sql RPC!');
      return true;
    }
  } catch {}

  return false;
}

async function main() {
  console.log('🚀 MediTrack: Pushing Admin Table & Encrypted Records to Supabase...');
  const sqlPath = path.join(__dirname, 'create_admin_table.sql');
  const sqlContent = fs.readFileSync(sqlPath, 'utf8');

  let tableExists = await checkAdminTableExists();
  if (!tableExists) {
    const created = await pushAdminSchema(sqlContent);
    if (created) {
      // Wait briefly for PostgREST schema cache reload
      await new Promise((r) => setTimeout(r, 1500));
      tableExists = await checkAdminTableExists();
    }
  }

  if (!tableExists) {
    console.log('\n⚠️  The `public.admin` table does not exist in Supabase yet.');
    console.log('   To push the table schema automatically, either:');
    console.log('   1) Set SUPABASE_ACCESS_TOKEN=sbp_... (from https://supabase.com/dashboard/account/tokens) and re-run:');
    console.log('      npm run db:push-admin');
    console.log('   2) Or run db/create_admin_table.sql once in Supabase Dashboard > SQL Editor, then re-run:');
    console.log('      npm run db:push-admin\n');
    process.exit(1);
  }

  console.log('✅ Verified `public.admin` table exists in Supabase.');

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY || ANON_KEY);

  // Build admin records to push: migrate existing Administrator rows from `doctors` + default seed
  const recordsMap = new Map();

  // Default seed admin record (encrypted with enc_sha256$, never plaintext)
  recordsMap.set('admin@medicore.com', {
    firstname: 'Admin',
    lastname: 'User',
    username: 'admin',
    email: 'admin@medicore.com',
    password: encryptAdminPassword('admin@medicore.com', 'password123'),
  });

  // Pull any Administrator accounts from Supabase `doctors` table to migrate into `admin`
  const { data: docAdmins, error: docErr } = await supabase
    .from('doctors')
    .select('firstname, lastname, email, username, designation, password')
    .or('username.eq.admin,designation.ilike.%admin%');

  if (!docErr && Array.isArray(docAdmins)) {
    for (const d of docAdmins) {
      const email = (d.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) continue;
      const plainPwd = decryptLegacyV2(d.password || 'password123');
      const fallbackUsername = email.split('@')[0].replace(/[^a-z0-9._-]/g, '') || 'admin_user';
      recordsMap.set(email, {
        firstname: (d.firstname || 'Admin').trim(),
        lastname: (d.lastname || 'User').trim(),
        username: (d.username || fallbackUsername).trim().toLowerCase(),
        email,
        password: encryptAdminPassword(email, plainPwd),
      });
    }
  }

  const adminRecords = Array.from(recordsMap.values());
  let pushed = 0;

  for (const record of adminRecords) {
    // Try secure RPC first, then direct upsert using service_role
    const { error: rpcErr } = await supabase.rpc('register_admin', {
      p_firstname: record.firstname,
      p_lastname: record.lastname,
      p_username: record.username,
      p_email: record.email,
      p_password: record.password,
    });

    if (!rpcErr) {
      pushed++;
      console.log(`   ✅ Pushed admin: ${record.firstname} ${record.lastname} (@${record.username}, ${record.email}) [password encrypted]`);
      continue;
    }

    if (
      rpcErr.code === '23505' ||
      (rpcErr.message && (rpcErr.message.toLowerCase().includes('already exists') || rpcErr.message.toLowerCase().includes('already taken')))
    ) {
      console.log(`   ℹ️  Admin already exists in Supabase: @${record.username} (${record.email})`);
      pushed++;
      continue;
    }

    const { error: upsertErr } = await supabase
      .from('admin')
      .upsert(
        {
          FirstName: record.firstname,
          LastName: record.lastname,
          username: record.username,
          Email: record.email,
          Password: record.password,
        },
        { onConflict: 'Email' }
      );

    if (upsertErr) {
      console.error(`   ❌ Failed to push ${record.email}:`, upsertErr.message);
    } else {
      pushed++;
      console.log(`   ✅ Upserted admin: ${record.firstname} ${record.lastname} (@${record.username}, ${record.email}) [password encrypted]`);
    }
  }

  // Verify via password-free public view
  const { data: verified } = await supabase.from('admin_public').select('id, FirstName, LastName, username, Email');
  console.log(`\n🎉 Admin push complete! Records synced: ${pushed}/${adminRecords.length}`);
  if (verified) {
    console.table(verified);
  }
}

main().catch((err) => {
  console.error('❌ Push failed:', err.message || err);
  process.exit(1);
});

