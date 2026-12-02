import * as SQLite from 'expo-sqlite';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabaseClient';
import { apiFetch } from './apiClient';
import { encryptAdminPassword, verifyAdminPasswordHash } from './adminCrypto';

// Security: Simple input sanitization to prevent common XSS and injection patterns
export const sanitizeInput = (val: string): string => {
  if (typeof val !== 'string') return val;
  return val.replace(/[<>]/g, '').trim(); 
};

// --- Reversible Encryption Helpers ---
const PWD_SHIFT = 5;
export const encryptPassword = (pwd: string): string => {
  if (!pwd || pwd.startsWith('v2_')) return pwd;
  return 'v2_' + pwd.split('').map(c => (c.charCodeAt(0) + PWD_SHIFT).toString(16).padStart(2, '0')).join('');
};

export const decryptPassword = (enc: string): string => {
  if (!enc || !enc.startsWith('v2_')) return enc;
  const hex = enc.substring(3);
  let res = '';
  for (let i = 0; i < hex.length; i += 2) {
    const code = parseInt(hex.substring(i, i + 2), 16);
    if (isNaN(code)) return enc; 
    res += String.fromCharCode(code - PWD_SHIFT);
  }
  return res;
};

let dbPromise: Promise<any> | null = null;

async function getDb() {
  if (!dbPromise) {
    dbPromise = (async () => {
      try {
        const db = await SQLite.openDatabaseAsync('medicore.db');

        await db.execAsync(`
          PRAGMA journal_mode = WAL;
          CREATE TABLE IF NOT EXISTS Doctors (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            firstName TEXT NOT NULL,
            lastName TEXT NOT NULL,
            username TEXT UNIQUE NOT NULL,
            email TEXT UNIQUE NOT NULL,
            designation TEXT NOT NULL,
            password TEXT NOT NULL,
            timestamp INTEGER,
            timezone TEXT
          );
          CREATE TABLE IF NOT EXISTS Patients (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            username TEXT UNIQUE NOT NULL,
            email TEXT UNIQUE NOT NULL,
            dob TEXT NOT NULL,
            password TEXT NOT NULL,
            nextAppointment TEXT,
            age INTEGER,
            condition TEXT,
            status TEXT,
            timestamp INTEGER,
            notes TEXT
          );
          CREATE TABLE IF NOT EXISTS PatientHistory (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patientUsername TEXT NOT NULL,
            date TEXT NOT NULL,
            event TEXT NOT NULL,
            details TEXT,
            FOREIGN KEY (patientUsername) REFERENCES Patients(username)
          );
          CREATE TABLE IF NOT EXISTS Appointments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL,
            doctor_id INTEGER NOT NULL,
            appointment_date TEXT NOT NULL,
            status TEXT DEFAULT 'Pending'
          );
          CREATE TABLE IF NOT EXISTS Admin (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            FirstName TEXT NOT NULL,
            LastName TEXT NOT NULL,
            Email TEXT UNIQUE NOT NULL,
            Password TEXT NOT NULL,
            created_at INTEGER
          );
        `);

        // Seed default doctor
        try {
          const existingDoctor = await db.getFirstAsync('SELECT * FROM Doctors WHERE username = ?', ['admin']);
          if (!existingDoctor) {
            await db.runAsync(
              'INSERT INTO Doctors (firstName, lastName, username, email, designation, password, timestamp, timezone) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
              ['Admin', 'User', 'admin', 'admin@medicore.com', 'Administrator', 'password123', Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone]
            );
          }
        } catch (e) {}

        // Seed default patient
        try {
          const existingPatient = await db.getFirstAsync('SELECT * FROM Patients WHERE username = ?', ['patient']);
          if (!existingPatient) {
            await db.runAsync(
              'INSERT INTO Patients (name, username, email, dob, password, nextAppointment, age, condition, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
              ['John Doe', 'patient', 'patient@example.com', '01/01/1990', encryptPassword('password123'), 'Oct 15, 10:00 AM', 34, 'General Checkup', 'Stable', Date.now()]
            );
          }
        } catch (e) {}
        
        try {
          await db.execAsync('ALTER TABLE Patients ADD COLUMN notes TEXT;');
        } catch (e) {}

        return db;
      } catch (e) {
        console.warn('Failed to initialize SQLite:', e);
        return null;
      }
    })();
  }
  return await dbPromise;
}

export async function initDatabase() {
  await getDb();
  // Silently sync any pending local Admin records to Supabase if `public.admin` is ready
  pushAdminTableToSupabase().catch(() => {});
}

// --- Interfaces ---

export interface Doctor {
  id?: number;
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  designation: string;
  password: string;
  timestamp?: number;
  timezone?: string;
}

export interface Patient {
  id?: number;
  name: string;
  username: string;
  email: string;
  dob: string;
  password: string;
  nextAppointment?: string;
  age?: number;
  condition?: string;
  status?: string;
  timestamp?: number;
  notes?: string;
}

export interface PatientHistoryItem {
  id?: number;
  patientUsername: string;
  date: string;
  event: string;
  details?: string;
}

export interface Appointment {
  id?: number;
  patient_id: number;
  doctor_id: number;
  appointment_date: string;
  status?: string;
  patient_name?: string;
  patients?: {name?: string, username?: string, condition?: string};
}

export interface AdminAccount {
  id?: number;
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}

export interface PublicAdminAccount {
  id?: number;
  firstName: string;
  lastName: string;
  email: string;
  createdAt?: string | number;
}

// --- Mappings ---

const mapDoctorToCloud = (doc: Doctor) => ({
  firstname: sanitizeInput(doc.firstName),
  lastname: sanitizeInput(doc.lastName),
  username: sanitizeInput(doc.username),
  email: sanitizeInput(doc.email),
  designation: sanitizeInput(doc.designation),
  password: encryptPassword(doc.password),
  timestamp: doc.timestamp || Date.now(),
  timezone: doc.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
});

const mapCloudToDoctor = (row: any): Doctor => ({
  id: row.id,
  firstName: row.firstname,
  lastName: row.lastname,
  username: row.username,
  email: row.email,
  designation: row.designation,
  password: decryptPassword(row.password),
  timestamp: row.timestamp,
  timezone: row.timezone
});

const mapPatientToCloud = (pat: Patient) => ({
  name: pat.name,
  username: pat.username,
  email: pat.email,
  dob: pat.dob,
  password: encryptPassword(pat.password),
  nextappointment: pat.nextAppointment || 'Pending',
  age: pat.age || 30,
  condition: pat.condition || 'General Checkup',
  status: pat.status || 'New',
  timestamp: pat.timestamp || Date.now(),
  notes: pat.notes || null
});

const mapCloudToPatient = (row: any): Patient => ({
  id: row.id,
  name: row.name,
  username: row.username,
  email: row.email,
  dob: row.dob,
  password: decryptPassword(row.password),
  nextAppointment: row.nextappointment,
  age: row.age,
  condition: row.condition,
  status: row.status,
  timestamp: row.timestamp,
  notes: row.notes
});

const mapHistoryToCloud = (h: PatientHistoryItem) => ({
  patientusername: h.patientUsername,
  date: h.date,
  event: h.event,
  details: h.details
});

const mapCloudToHistory = (row: any): PatientHistoryItem => ({
  id: row.id,
  patientUsername: row.patientusername,
  date: row.date,
  event: row.event,
  details: row.details
});

const mapAppointmentsToCloud = (appt: Appointment) => ({
  patient_id: appt.patient_id,
  doctor_id: appt.doctor_id,
  appointment_date: appt.appointment_date,
  status: appt.status || 'Pending'
});

const mapCloudToAppointments = (row: any): Appointment => ({
  id: row.id,
  patient_id: row.patient_id,
  doctor_id: row.doctor_id,
  appointment_date: row.appointment_date,
  status: row.status,
  patients: row.patients
});

// --- Doctor Functions ---

export async function addDoctor(doctor: Doctor) {
  const { error } = await supabase.from('doctors').insert([mapDoctorToCloud(doctor)]);
  if (error) throw new Error(`Cloud storage error: ${error.message}`);
  return { success: true }; 
}

export async function getDoctorByUsername(username: string): Promise<Doctor | null> {
  const { data, error } = await supabase.from('doctors').select('*').eq('username', sanitizeInput(username)).single();
  if (!error && data) return mapCloudToDoctor(data);
  const db = await getDb();
  if (db) {
    const doc = await db.getFirstAsync('SELECT * FROM Doctors WHERE username = ?', [sanitizeInput(username)]) as Doctor | null;
    if (doc) doc.password = decryptPassword(doc.password);
    return doc;
  }
  return null;
}

export async function getAllDoctors(): Promise<Doctor[]> {
  const { data, error } = await supabase.from('doctors').select('*').order('timestamp', { ascending: false });
  if (!error && data) return data.map(mapCloudToDoctor);
  const db = await getDb();
  if (db) {
    const rows = await db.getAllAsync('SELECT * FROM Doctors') as Doctor[];
    return rows.map(r => ({...r, password: decryptPassword(r.password)}));
  }
  return [];
}

export async function getDoctorByEmail(email: string): Promise<Doctor | null> {
  const { data, error } = await supabase.from('doctors').select('*').eq('email', sanitizeInput(email)).single();
  if (!error && data) return mapCloudToDoctor(data);
  const db = await getDb();
  if (db) {
    const doc = await db.getFirstAsync('SELECT * FROM Doctors WHERE email = ?', [sanitizeInput(email)]) as Doctor | null;
    if (doc) doc.password = decryptPassword(doc.password);
    return doc;
  }
  return null;
}

export async function updateDoctorPasswordByEmail(email: string, newPassword: string): Promise<void> {
  const { error } = await supabase.from('doctors').update({ password: encryptPassword(newPassword) }).eq('email', email);
  if (error) throw new Error(`Cloud update failed: ${error.message}`);
}

export async function updateDoctorPassword(
  username: string,
  newPassword: string,
  doctorId?: number
): Promise<void> {
  const cleanUsername = sanitizeInput(username);
  const encryptedPassword = encryptPassword(newPassword);

  let query = supabase
    .from('doctors')
    .update({ password: encryptedPassword });

  if (doctorId !== undefined && doctorId !== null) {
    query = query.eq('id', doctorId);
  } else {
    query = query.eq('username', cleanUsername);
  }

  const { data, error } = await query.select();
  if (error) {
    throw new Error(`Supabase password update failed: ${error.message}`);
  }

  if (!data || data.length === 0) {
    const { data: fallbackData, error: fallbackError } = await supabase
      .from('doctors')
      .update({ password: encryptedPassword })
      .ilike('username', cleanUsername)
      .select();

    if (fallbackError) {
      throw new Error(`Supabase password update failed: ${fallbackError.message}`);
    }
    if (!fallbackData || fallbackData.length === 0) {
      throw new Error(`Doctor "${cleanUsername}" not found in Supabase.`);
    }
  }

  try {
    const db = await getDb();
    if (db) {
      await db.runAsync('UPDATE Doctors SET password = ? WHERE username = ?', [
        encryptedPassword,
        cleanUsername,
      ]);
    }
  } catch (localErr) {
    console.warn('Local SQLite doctor password update skipped:', localErr);
  }
}

export async function syncGlobalDoctors(): Promise<Doctor[]> {
  try {
    const db = await getDb();
    if (db) {
      const localDoctors = (await db.getAllAsync('SELECT * FROM Doctors')) as Doctor[];
      for (const doc of localDoctors) {
        await supabase.from('doctors').upsert(mapDoctorToCloud(doc), { onConflict: 'username' });
      }
    }
  } catch (e) {
    console.warn('Local-to-cloud doctor sync skipped:', e);
  }
  return await getAllDoctors();
}

// --- Patient Functions ---

export async function addPatient(patient: Patient) {
  const { error } = await supabase.from('patients').insert([mapPatientToCloud(patient)]);
  if (error) throw new Error(`Cloud storage error: ${error.message}`);
  const db = await getDb();
  if (db) {
    await db.runAsync(
      'INSERT INTO Patients (name, username, email, dob, password, nextAppointment, age, condition, status, timestamp, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [patient.name, patient.username, patient.email, patient.dob, encryptPassword(patient.password), patient.nextAppointment || 'Pending', patient.age || 30, patient.condition || 'General Checkup', patient.status || 'New', patient.timestamp || Date.now(), patient.notes || null]
    );
  }
  return { success: true };
}

export async function getAllPatients(): Promise<Patient[]> {
  const { data, error } = await supabase.from('patients').select('*').order('timestamp', { ascending: false });
  if (!error && data) return data.map(mapCloudToPatient);
  const db = await getDb();
  if (db) {
    const rows = await db.getAllAsync('SELECT * FROM Patients ORDER BY timestamp DESC') as Patient[];
    return rows.map(r => ({...r, password: decryptPassword(r.password)}));
  }
  return [];
}

export async function updatePatient(patient: Patient): Promise<void> {
  const { error } = await supabase.from('patients').update(mapPatientToCloud(patient)).eq('username', patient.username);
  if (error) throw new Error(`Cloud update failed: ${error.message}`);
  const db = await getDb();
  if (db) {
    await db.runAsync(
      'UPDATE Patients SET name = ?, email = ?, dob = ?, password = ?, nextAppointment = ?, age = ?, condition = ?, status = ?, notes = ? WHERE username = ?',
      [patient.name, patient.email, patient.dob, encryptPassword(patient.password), patient.nextAppointment ?? null, patient.age ?? null, patient.condition ?? null, patient.status ?? null, patient.notes || null, patient.username]
    );
  }
}

// --- Appointment Functions ---

export async function addAppointments(appt: Appointment): Promise<void> {
  // Sync to Cloud via Backend API
  try {
    const { error } = await apiFetch('/appointments', {
      method: 'POST',
      body: JSON.stringify(mapAppointmentsToCloud(appt))
    });
    if (error) console.warn('Supabase addAppointments sync failed:', error.message);
  } catch (e) {
    console.warn('API sync error:', e);
  }

  // Local Cache
  const db = await getDb();
  if (db) {
    await db.runAsync(
      'INSERT INTO Appointments (patient_id, doctor_id, appointment_date, status) VALUES (?, ?, ?, ?)',
      [appt.patient_id, appt.doctor_id, appt.appointment_date, appt.status || 'Pending']
    );
  }
}

export async function getAppointmentbyAppId(id: number): Promise<Appointment | null> {
  const { data, error } = await apiFetch(`/appointments/${id}`);
  if (!error && data) return mapCloudToAppointments(data);
  const db = await getDb();
  if (db) {
    return await db.getFirstAsync('SELECT * FROM Appointments WHERE id = ?', [id]) as Appointment | null;
  }
  return null;
}

export async function getAllAppointments(): Promise<Appointment[]> {
  try {
    const { data, error } = await apiFetch('/appointments');
    if (!error && data && data.success && Array.isArray(data.data)) {
      console.log(`Sync: Fetched ${data.data.length} appointments from cloud.`);
      return data.data.map(mapCloudToAppointments);
    }
    if (error) console.warn('Fetch appointments from cloud failed:', error.message);
  } catch (err) {
    console.error('getAllAppointments sync error:', err);
  }

  const db = await getDb();
  if (db) {
    console.log('Sync: Falling back to local SQLite for appointments.');
    return await db.getAllAsync('SELECT * FROM Appointments ORDER BY appointment_date ASC') as Appointment[];
  }
  return [];
}

export async function updateAppointmentStatus(id: string | number, status: string): Promise<void> {
  try {
    const { error } = await apiFetch(`/appointments/${id}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status })
    });
    if (error) console.warn('Supabase update status failed:', error.message);
  } catch (e) {}

  const db = await getDb();
  if (db) {
    await db.runAsync('UPDATE Appointments SET status = ? WHERE id = ?', [status, id]);
  }
}

export async function updateAppointment(id: string | number, data: Partial<Appointment>): Promise<void> {
  // 1. Sync to Cloud
  try {
    const { error } = await apiFetch(`/appointments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
    if (error) console.warn('Supabase updateAppointment sync failed:', error.message);
  } catch (e) {}

  // 2. Local Update
  try {
    const db = await getDb();
    if (db) {
      if (data.appointment_date) {
        await db.runAsync('UPDATE Appointments SET appointment_date = ? WHERE id = ?', [data.appointment_date, id]);
      }
      if (data.status) {
        await db.runAsync('UPDATE Appointments SET status = ? WHERE id = ?', [data.status, id]);
      }
    }
  } catch (e) {
    console.warn('Local updateAppointment failed:', e);
  }
}

export async function deleteAppointment(id: string | number): Promise<void> {
  try {
    const { error } = await apiFetch(`/appointments/${id}`, {
      method: 'DELETE'
    });
    if (error) console.warn('Supabase delete failed:', error.message);
  } catch (e) {}

  const db = await getDb();
  if (db) {
    await db.runAsync('DELETE FROM Appointments WHERE id = ?', [id]);
  }
}

// --- Other Logic ---

export async function pushAdminTableToSupabase(): Promise<{
  pushed: number;
  existing: number;
  failed: number;
  tableReady: boolean;
  message: string;
}> {
  const pendingMap = new Map<
    string,
    { firstName: string; lastName: string; email: string; encryptedPassword: string }
  >();

  // 1. Collect encrypted records from local SQLite Admin table
  try {
    const db = await getDb();
    if (db) {
      const localRows = (await db.getAllAsync(
        'SELECT FirstName, LastName, Email, Password FROM Admin'
      )) as Array<{ FirstName: string; LastName: string; Email: string; Password: string }>;
      for (const row of localRows) {
        const email = sanitizeInput(row.Email).toLowerCase();
        if (!email) continue;
        pendingMap.set(email, {
          firstName: sanitizeInput(row.FirstName),
          lastName: sanitizeInput(row.LastName),
          email,
          encryptedPassword: encryptAdminPassword(email, row.Password),
        });
      }
    }
  } catch (e) {
    console.warn('SQLite Admin read skipped during sync:', e);
  }

  // 2. Collect encrypted records from AsyncStorage fallback cache
  try {
    const raw = await AsyncStorage.getItem(ADMIN_CACHE_KEY);
    if (raw) {
      const cached: Array<{ firstName: string; lastName: string; email: string; password: string }> =
        JSON.parse(raw);
      for (const item of cached) {
        const email = sanitizeInput(item.email).toLowerCase();
        if (!email) continue;
        pendingMap.set(email, {
          firstName: sanitizeInput(item.firstName),
          lastName: sanitizeInput(item.lastName),
          email,
          encryptedPassword: encryptAdminPassword(email, item.password),
        });
      }
    }
  } catch (e) {
    console.warn('AsyncStorage Admin cache read skipped during sync:', e);
  }

  // 3. Ensure default Administrator account is included if no records exist yet
  if (pendingMap.size === 0) {
    const defaultEmail = 'admin@medicore.com';
    pendingMap.set(defaultEmail, {
      firstName: 'Admin',
      lastName: 'User',
      email: defaultEmail,
      encryptedPassword: encryptAdminPassword(defaultEmail, 'password123'),
    });
  }

  const records = Array.from(pendingMap.values());

  // 4. First try FastAPI backend sync endpoint (`POST /api/v1/admin/sync`) if backend tunnel is running
  try {
    const { data: apiResp, error: apiErr } = await apiFetch('/admin/sync', {
      method: 'POST',
      body: JSON.stringify({
        migrate_doctors: true,
        records: records.map((r) => ({
          FirstName: r.firstName,
          LastName: r.lastName,
          Email: r.email,
          Password: r.encryptedPassword,
        })),
      }),
    });
    if (!apiErr && apiResp?.success) {
      return {
        pushed: apiResp.pushed ?? records.length,
        existing: apiResp.existing ?? 0,
        failed: apiResp.failed ?? 0,
        tableReady: true,
        message: apiResp.message || 'Admin table and records synced to Supabase.',
      };
    }
  } catch {
    // Fall through to direct Supabase sync
  }

  // 5. Direct Supabase push via SECURITY DEFINER RPC (`register_admin`) or `admin` table upsert
  let pushed = 0;
  let existing = 0;
  let failed = 0;
  let tableMissing = false;

  for (const rec of records) {
    const { error: rpcError } = await supabase.rpc('register_admin', {
      p_firstname: rec.firstName,
      p_lastname: rec.lastName,
      p_email: rec.email,
      p_password: rec.encryptedPassword,
    });

    if (!rpcError) {
      pushed++;
      continue;
    }

    if (
      rpcError.code === '23505' ||
      rpcError.message?.toLowerCase().includes('already exists')
    ) {
      existing++;
      continue;
    }

    const { error: upsertError } = await supabase
      .from('admin')
      .upsert(
        {
          FirstName: rec.firstName,
          LastName: rec.lastName,
          Email: rec.email,
          Password: rec.encryptedPassword,
        },
        { onConflict: 'Email' }
      );

    if (!upsertError) {
      pushed++;
    } else if (
      upsertError.code === 'PGRST205' ||
      upsertError.message?.toLowerCase().includes('could not find the table')
    ) {
      tableMissing = true;
      failed++;
    } else {
      failed++;
    }
  }

  if (tableMissing) {
    return {
      pushed,
      existing,
      failed,
      tableReady: false,
      message:
        'Supabase `admin` table not found yet. Run db/create_admin_table.sql in Supabase SQL Editor or `npm run db:push-admin` with SUPABASE_ACCESS_TOKEN.',
    };
  }

  return {
    pushed,
    existing,
    failed,
    tableReady: true,
    message: `Synced Admin table to Supabase (Pushed: ${pushed}, Existing: ${existing}).`,
  };
}

export async function migrateLocalToCloud(): Promise<{
  doctorsMoved: number;
  patientsMoved: number;
  adminsMoved: number;
  adminTableReady: boolean;
}> {
  let doctorsMoved = 0;
  let patientsMoved = 0;
  try {
    const db = await getDb();
    if (db) {
      const localDoctors = (await db.getAllAsync('SELECT * FROM Doctors')) as Doctor[];
      for (const doc of localDoctors) {
        const { error } = await supabase.from('doctors').upsert(mapDoctorToCloud(doc), { onConflict: 'username' });
        if (!error) doctorsMoved++;
      }

      const localPatients = (await db.getAllAsync('SELECT * FROM Patients')) as Patient[];
      for (const pat of localPatients) {
        const { error } = await supabase.from('patients').upsert(mapPatientToCloud(pat), { onConflict: 'username' });
        if (!error) patientsMoved++;
      }
    }
  } catch (e) {
    console.warn('Local doctors/patients migration skipped:', e);
  }

  const adminSync = await pushAdminTableToSupabase();
  return {
    doctorsMoved,
    patientsMoved,
    adminsMoved: adminSync.pushed + adminSync.existing,
    adminTableReady: adminSync.tableReady,
  };
}

const ADMIN_CACHE_KEY = 'meditrack_admin_accounts_enc';

async function saveAdminToLocalCache(record: { firstName: string; lastName: string; email: string; encryptedPassword: string }) {
  try {
    const raw = await AsyncStorage.getItem(ADMIN_CACHE_KEY);
    const list: Array<{ firstName: string; lastName: string; email: string; password: string }> = raw ? JSON.parse(raw) : [];
    const idx = list.findIndex((a) => a.email.toLowerCase() === record.email.toLowerCase());
    const entry = {
      firstName: record.firstName,
      lastName: record.lastName,
      email: record.email.toLowerCase(),
      password: record.encryptedPassword,
    };
    if (idx >= 0) {
      list[idx] = entry;
    } else {
      list.push(entry);
    }
    await AsyncStorage.setItem(ADMIN_CACHE_KEY, JSON.stringify(list));
  } catch (e) {
    console.warn('Local admin cache write skipped:', e);
  }
}

export async function addAdmin(admin: AdminAccount): Promise<{ success: boolean; admin: PublicAdminAccount; syncedToSupabase: boolean }> {
  const firstName = sanitizeInput(admin.firstName);
  const lastName = sanitizeInput(admin.lastName);
  const email = sanitizeInput(admin.email).toLowerCase();
  const encryptedPassword = encryptAdminPassword(email, admin.password);

  let syncedToSupabase = false;
  let savedId: number | undefined;

  // 1. Primary: Secure Supabase RPC `register_admin` (SECURITY DEFINER, never exposes password)
  const { data: rpcData, error: rpcError } = await supabase.rpc('register_admin', {
    p_firstname: firstName,
    p_lastname: lastName,
    p_email: email,
    p_password: encryptedPassword,
  });

  if (!rpcError && rpcData) {
    syncedToSupabase = true;
    const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    savedId = row?.id;
  } else if (rpcError?.message?.toLowerCase().includes('already exists') || rpcError?.code === '23505') {
    throw new Error('An admin account with this email already exists.');
  } else {
    // 2. Fallback: Direct Supabase insert into `admin` table using PascalCase columns
    const { data: insertData, error: insertError } = await supabase
      .from('admin')
      .insert([
        {
          FirstName: firstName,
          LastName: lastName,
          Email: email,
          Password: encryptedPassword,
        },
      ])
      .select('id, FirstName, LastName, Email');

    if (!insertError) {
      syncedToSupabase = true;
      savedId = insertData?.[0]?.id;
    } else if (insertError.code === '23505' || insertError.message?.toLowerCase().includes('duplicate')) {
      throw new Error('An admin account with this email already exists.');
    } else {
      throw new Error(`Failed to save admin record to Supabase: ${rpcError?.message || insertError.message}`);
    }
  }

  // 3. Persist encrypted record to local SQLite Admin table
  try {
    const db = await getDb();
    if (db) {
      const existing = await db.getFirstAsync('SELECT id FROM Admin WHERE lower(Email) = ?', [email]);
      if (existing && !syncedToSupabase) {
        throw new Error('An admin account with this email already exists.');
      }
      if (!existing) {
        await db.runAsync(
          'INSERT INTO Admin (FirstName, LastName, Email, Password, created_at) VALUES (?, ?, ?, ?, ?)',
          [firstName, lastName, email, encryptedPassword, Date.now()]
        );
      }
    }
  } catch (localErr: any) {
    if (localErr?.message?.includes('already exists')) throw localErr;
    console.warn('Local SQLite Admin insert skipped:', localErr);
  }

  // 4. Persist encrypted record to encrypted cache fallback (never stores plaintext password)
  await saveAdminToLocalCache({ firstName, lastName, email, encryptedPassword });

  return {
    success: true,
    syncedToSupabase,
    admin: { id: savedId, firstName, lastName, email },
  };
}

export async function updateAdminPassword(
  firstName: string,
  lastName: string,
  email: string,
  newPassword: string
): Promise<{ success: boolean; admin: PublicAdminAccount }> {
  const cleanFirst = sanitizeInput(firstName);
  const cleanLast = sanitizeInput(lastName);
  const cleanEmail = sanitizeInput(email).toLowerCase();
  const encryptedPassword = encryptAdminPassword(cleanEmail, newPassword);

  // 1. Try FastAPI PUT endpoint first
  const { data: apiData, error: apiError } = await apiFetch('/admin/password', {
    method: 'PUT',
    body: JSON.stringify({
      FirstName: cleanFirst,
      LastName: cleanLast,
      Email: cleanEmail,
      NewPassword: newPassword,
    }),
  });

  let updatedInCloud = Boolean(!apiError && apiData?.success);

  // 2. Fallback directly to Supabase secure RPC `update_admin_password`
  if (!updatedInCloud) {
    const { data: rpcData, error: rpcError } = await supabase.rpc('update_admin_password', {
      p_firstname: cleanFirst,
      p_lastname: cleanLast,
      p_email: cleanEmail,
      p_new_password_hash: encryptedPassword,
    });
    if (!rpcError && rpcData && (!Array.isArray(rpcData) || rpcData.length > 0)) {
      updatedInCloud = true;
    } else {
      const { data: directData, error: directError } = await supabase
        .from('admin')
        .update({ Password: encryptedPassword })
        .ilike('Email', cleanEmail)
        .ilike('FirstName', cleanFirst)
        .ilike('LastName', cleanLast)
        .select('id, FirstName, LastName, Email');
      if (!directError && directData && directData.length > 0) {
        updatedInCloud = true;
      }
    }
  }

  // 3. Keep local SQLite & cache synchronized with encrypted hash
  try {
    const db = await getDb();
    if (db) {
      await db.runAsync(
        'UPDATE Admin SET Password = ? WHERE lower(Email) = ? AND lower(FirstName) = ? AND lower(LastName) = ?',
        [encryptedPassword, cleanEmail, cleanFirst.toLowerCase(), cleanLast.toLowerCase()]
      );
    }
  } catch (e) {
    console.warn('Local SQLite Admin password update skipped:', e);
  }
  await saveAdminToLocalCache({ firstName: cleanFirst, lastName: cleanLast, email: cleanEmail, encryptedPassword });

  return {
    success: true,
    admin: { firstName: cleanFirst, lastName: cleanLast, email: cleanEmail },
  };
}

export async function verifyAdmin(identifier: string, password: string): Promise<boolean> {
  const cleanId = sanitizeInput(identifier).toLowerCase();
  if (!cleanId || !password) return false;

  const passwordHash = encryptAdminPassword(cleanId, password);

  // 1. Secure Supabase RPC `verify_admin_login` (never retrieves password column to client)
  try {
    const { data: rpcResult, error: rpcError } = await supabase.rpc('verify_admin_login', {
      p_email: cleanId,
      p_password_hash: passwordHash,
    });
    if (!rpcError && rpcResult === true) return true;
  } catch {}

  // 2. Direct Supabase `admin` table verification (compares one-way encrypted hash only)
  try {
    const { data: adminRow, error: adminErr } = await supabase
      .from('admin')
      .select('Email, Password')
      .ilike('Email', cleanId)
      .single();
    if (!adminErr && adminRow && verifyAdminPasswordHash(adminRow.Email || cleanId, password, adminRow.Password)) {
      return true;
    }
  } catch {}

  // 3. Local SQLite Admin table check (compares encrypted hash only)
  try {
    const db = await getDb();
    if (db) {
      const localAdmin = (await db.getFirstAsync(
        'SELECT Email, Password FROM Admin WHERE lower(Email) = ?',
        [cleanId]
      )) as { Email: string; Password: string } | null;
      if (localAdmin && verifyAdminPasswordHash(localAdmin.Email, password, localAdmin.Password)) {
        return true;
      }
    }
  } catch {}

  // 4. Local encrypted cache fallback check
  try {
    const raw = await AsyncStorage.getItem(ADMIN_CACHE_KEY);
    if (raw) {
      const list: Array<{ email: string; password: string }> = JSON.parse(raw);
      const found = list.find((a) => a.email.toLowerCase() === cleanId);
      if (found && verifyAdminPasswordHash(found.email, password, found.password)) {
        return true;
      }
    }
  } catch {}

  // 5. Legacy fallback: existing `doctors` table admin credentials
  const { data, error } = await supabase.from('doctors').select('id, password').eq('username', cleanId).single();
  if (error || !data) return false;
  return decryptPassword(data.password) === password;
}

export async function verifyPatient(username: string, password: string): Promise<boolean> {
  const { data, error } = await supabase.from('patients').select('username, password').eq('username', username.trim()).single();
  if (error || !data) return false;
  return decryptPassword(data.password) === password;
}

export async function checkAndAutoUpdateAppointments(): Promise<void> {
  try {
    const patients = await getAllPatients();
    const now = Date.now();
    for (const p of patients) {
      if (p.nextAppointment && !['Completed', 'Pending', 'None'].includes(p.nextAppointment)) {
        const apptTime = new Date(p.nextAppointment).getTime();
        if (!isNaN(apptTime) && (now - apptTime > 60000)) {
          await updatePatient({ ...p, nextAppointment: 'Completed' });
        }
      }
    }
  } catch (e) {}
}
