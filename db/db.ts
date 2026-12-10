import * as SQLite from 'expo-sqlite';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabaseClient';
import { apiFetch } from './apiClient';
import { encryptAdminPassword, sha256Hex, verifyAdminPasswordHash } from './adminCrypto';
import {
  getOrFetchCached,
  invalidateCacheTags,
  invalidateLoginCache,
  runCachedAction,
  storeCachedLogin,
  verifyCachedLogin,
} from '../services/cacheService';
import {
  assertSafeInput,
  detectSecurityThreat,
  sanitizeStrict,
} from '../services/securityService';

// Security: Strict input sanitization preventing XSS, null bytes & injection vectors
export const sanitizeInput = (val: string): string => {
  if (typeof val !== 'string') return val;
  return sanitizeStrict(val);
};

// --- Reversible Encryption Helpers (for legacy doctors/patients records) ---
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
            username TEXT UNIQUE,
            Email TEXT UNIQUE NOT NULL,
            Password TEXT NOT NULL,
            created_at INTEGER
          );
          CREATE INDEX IF NOT EXISTS idx_local_doctors_username ON Doctors(username);
          CREATE INDEX IF NOT EXISTS idx_local_patients_username ON Patients(username);
          CREATE INDEX IF NOT EXISTS idx_local_history_username ON PatientHistory(patientUsername);
          CREATE INDEX IF NOT EXISTS idx_local_appts_date ON Appointments(appointment_date);
        `);

        try {
          await db.execAsync('ALTER TABLE Admin ADD COLUMN username TEXT;');
        } catch (e) {}
        try {
          await db.execAsync('CREATE UNIQUE INDEX IF NOT EXISTS idx_local_admin_username ON Admin(lower(username));');
        } catch (e) {}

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
  patients?: { name?: string; username?: string; condition?: string };
}

export interface AdminAccount {
  id?: number;
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  password: string;
}

export interface PublicAdminAccount {
  id?: number;
  firstName: string;
  lastName: string;
  username?: string;
  email: string;
  createdAt?: string | number;
}

export interface PaginatedResult<T> {
  items: T[];
  nextCursor: number | null;
  hasMore: boolean;
}

// --- Mappings ---

const mapDoctorToCloud = (doc: Doctor) => ({
  firstname: assertSafeInput(doc.firstName, 'First Name'),
  lastname: assertSafeInput(doc.lastName, 'Last Name'),
  username: assertSafeInput(doc.username, 'Username'),
  email: assertSafeInput(doc.email, 'Email'),
  designation: assertSafeInput(doc.designation, 'Designation'),
  password: encryptPassword(doc.password),
  timestamp: doc.timestamp || Date.now(),
  timezone: doc.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
});

const mapCloudToDoctor = (row: any): Doctor => ({
  id: row.id,
  firstName: row.firstname,
  lastName: row.lastname,
  username: row.username,
  email: row.email,
  designation: row.designation,
  password: row.password ? decryptPassword(row.password) : '',
  timestamp: row.timestamp,
  timezone: row.timezone,
});

const mapPatientToCloud = (pat: Patient) => ({
  name: assertSafeInput(pat.name, 'Name'),
  username: assertSafeInput(pat.username, 'Username'),
  email: assertSafeInput(pat.email, 'Email'),
  dob: sanitizeInput(pat.dob),
  password: encryptPassword(pat.password),
  nextappointment: pat.nextAppointment ? sanitizeInput(pat.nextAppointment) : 'Pending',
  age: pat.age || 30,
  condition: pat.condition ? assertSafeInput(pat.condition, 'Condition') : 'General Checkup',
  status: pat.status ? sanitizeInput(pat.status) : 'New',
  timestamp: pat.timestamp || Date.now(),
  notes: pat.notes ? assertSafeInput(pat.notes, 'Notes') : null,
});

const mapCloudToPatient = (row: any): Patient => ({
  id: row.id,
  name: row.name,
  username: row.username,
  email: row.email,
  dob: row.dob,
  password: row.password ? decryptPassword(row.password) : '',
  nextAppointment: row.nextappointment,
  age: row.age,
  condition: row.condition,
  status: row.status,
  timestamp: row.timestamp,
  notes: row.notes,
});

const mapHistoryToCloud = (h: PatientHistoryItem) => ({
  patientusername: assertSafeInput(h.patientUsername, 'Patient Username'),
  date: sanitizeInput(h.date),
  event: assertSafeInput(h.event, 'Event'),
  details: h.details ? assertSafeInput(h.details, 'Details') : null,
});

const mapCloudToHistory = (row: any): PatientHistoryItem => ({
  id: row.id,
  patientUsername: row.patientusername,
  date: row.date,
  event: row.event,
  details: row.details,
});

const mapAppointmentsToCloud = (appt: Appointment) => ({
  patient_id: appt.patient_id,
  doctor_id: appt.doctor_id,
  appointment_date: sanitizeInput(appt.appointment_date),
  status: sanitizeInput(appt.status || 'Pending'),
});

const mapCloudToAppointments = (row: any): Appointment => ({
  id: row.id,
  patient_id: row.patient_id,
  doctor_id: row.doctor_id,
  appointment_date: row.appointment_date,
  status: row.status,
  patients: row.patients,
});

// --- Doctor Functions (Cached, Paginated & Security-Shielded) ---

export async function addDoctor(doctor: Doctor) {
  const payload = mapDoctorToCloud(doctor);
  const { error } = await supabase.from('doctors').insert([payload]);
  if (error) throw new Error(`Cloud storage error: ${error.message}`);
  await invalidateCacheTags('doctors', `doctor:${payload.username.toLowerCase()}`);
  return { success: true };
}

export async function getDoctorByUsername(
  username: string,
  options?: { forceRefresh?: boolean }
): Promise<Doctor | null> {
  const cleanUsername = sanitizeInput(username);
  if (!cleanUsername || detectSecurityThreat(cleanUsername)) return null;

  return getOrFetchCached(
    `doctor:username:${cleanUsername.toLowerCase()}`,
    async () => {
      const { data, error } = await supabase
        .from('doctors')
        .select('*')
        .eq('username', cleanUsername)
        .single();
      if (!error && data) return mapCloudToDoctor(data);
      const db = await getDb();
      if (db) {
        const doc = (await db.getFirstAsync('SELECT * FROM Doctors WHERE username = ?', [
          cleanUsername,
        ])) as Doctor | null;
        if (doc) doc.password = decryptPassword(doc.password);
        return doc;
      }
      return null;
    },
    {
      ttlMs: 60_000,
      tags: ['doctors', `doctor:${cleanUsername.toLowerCase()}`],
      forceRefresh: options?.forceRefresh,
    }
  );
}

export async function getAllDoctors(options?: {
  forceRefresh?: boolean;
  limit?: number;
}): Promise<Doctor[]> {
  const limit = Math.min(Math.max(options?.limit ?? 200, 1), 500);
  return getOrFetchCached(
    `doctors:list:limit=${limit}`,
    async () => {
      const { data, error } = await supabase
        .from('doctors')
        .select('*')
        .order('timestamp', { ascending: false })
        .limit(limit);
      if (!error && data) return data.map(mapCloudToDoctor);
      const db = await getDb();
      if (db) {
        const rows = (await db.getAllAsync('SELECT * FROM Doctors LIMIT ?', [limit])) as Doctor[];
        return rows.map((r) => ({ ...r, password: decryptPassword(r.password) }));
      }
      return [];
    },
    {
      ttlMs: 45_000,
      tags: ['doctors'],
      forceRefresh: options?.forceRefresh,
    }
  );
}

/**
 * O(1) cursor-based doctor pagination via Supabase `get_doctors_paginated` RPC (scales to 3M+ rows).
 */
export async function getDoctorsPaginated(
  cursorId?: number | null,
  limit = 50,
  search?: string
): Promise<PaginatedResult<Doctor>> {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const cleanSearch = search ? sanitizeInput(search) : '';
  const cacheKey = `doctors:page:c=${cursorId ?? 'start'}:l=${safeLimit}:q=${cleanSearch.toLowerCase()}`;

  return getOrFetchCached(
    cacheKey,
    async () => {
      const { data, error } = await supabase.rpc('get_doctors_paginated', {
        p_cursor_id: cursorId ?? null,
        p_limit: safeLimit,
        p_search: cleanSearch || null,
      });
      if (!error && Array.isArray(data)) {
        const items = data.map(mapCloudToDoctor);
        const nextCursor = items.length === safeLimit ? items[items.length - 1]?.id ?? null : null;
        return { items, nextCursor, hasMore: nextCursor !== null };
      }
      const fallback = await getAllDoctors({ limit: safeLimit });
      return { items: fallback, nextCursor: null, hasMore: false };
    },
    { ttlMs: 45_000, tags: ['doctors'] }
  );
}

export async function getDoctorByEmail(
  email: string,
  options?: { forceRefresh?: boolean }
): Promise<Doctor | null> {
  const cleanEmail = sanitizeInput(email);
  if (!cleanEmail || detectSecurityThreat(cleanEmail)) return null;

  return getOrFetchCached(
    `doctor:email:${cleanEmail.toLowerCase()}`,
    async () => {
      const { data, error } = await supabase
        .from('doctors')
        .select('*')
        .eq('email', cleanEmail)
        .single();
      if (!error && data) return mapCloudToDoctor(data);
      const db = await getDb();
      if (db) {
        const doc = (await db.getFirstAsync('SELECT * FROM Doctors WHERE email = ?', [
          cleanEmail,
        ])) as Doctor | null;
        if (doc) doc.password = decryptPassword(doc.password);
        return doc;
      }
      return null;
    },
    {
      ttlMs: 60_000,
      tags: ['doctors'],
      forceRefresh: options?.forceRefresh,
    }
  );
}

export async function getDoctorByNameAndEmail(
  firstName: string,
  lastName: string,
  email: string
): Promise<Doctor | null> {
  const cleanFirst = assertSafeInput(firstName, 'First Name');
  const cleanLast = assertSafeInput(lastName, 'Last Name');
  const cleanEmail = assertSafeInput(email, 'Email');

  return getOrFetchCached(
    `doctor:recover:${cleanEmail.toLowerCase()}:${cleanFirst.toLowerCase()}:${cleanLast.toLowerCase()}`,
    async () => {
      const { data, error } = await supabase
        .from('doctors')
        .select('*')
        .ilike('firstname', cleanFirst)
        .ilike('lastname', cleanLast)
        .ilike('email', cleanEmail)
        .limit(1);
      if (!error && data && data.length > 0) return mapCloudToDoctor(data[0]);
      const db = await getDb();
      if (db) {
        const doc = (await db.getFirstAsync(
          'SELECT * FROM Doctors WHERE lower(firstName) = ? AND lower(lastName) = ? AND lower(email) = ?',
          [cleanFirst.toLowerCase(), cleanLast.toLowerCase(), cleanEmail.toLowerCase()]
        )) as Doctor | null;
        if (doc) doc.password = decryptPassword(doc.password);
        return doc;
      }
      return null;
    },
    { ttlMs: 30_000, tags: ['doctors'], persistent: false }
  );
}

export async function updateDoctorPasswordByEmail(email: string, newPassword: string): Promise<void> {
  const cleanEmail = assertSafeInput(email, 'Email');
  const { error } = await supabase
    .from('doctors')
    .update({ password: encryptPassword(newPassword) })
    .eq('email', cleanEmail);
  if (error) throw new Error(`Cloud update failed: ${error.message}`);
  await invalidateCacheTags('doctors');
  await invalidateLoginCache('doctor');
}

export async function updateDoctorPassword(
  username: string,
  newPassword: string,
  doctorId?: number
): Promise<void> {
  const cleanUsername = assertSafeInput(username, 'Username');
  const encryptedPassword = encryptPassword(newPassword);

  // Deduplicate identical unchanged password save actions within 20s
  await runCachedAction(
    'doctor:updatePassword',
    { username: cleanUsername.toLowerCase(), doctorId: doctorId ?? null, hash: sha256Hex(encryptedPassword) },
    async () => {
      let query = supabase.from('doctors').update({ password: encryptedPassword });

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

      await invalidateCacheTags('doctors', `doctor:${cleanUsername.toLowerCase()}`);
      await invalidateLoginCache('doctor', cleanUsername);
      return { updated: true };
    },
    { ttlMs: 20_000, tags: ['doctors'] }
  );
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
  await invalidateCacheTags('doctors');
  return await getAllDoctors({ forceRefresh: true });
}

/**
 * Verifies doctor credentials while reusing unchanged verified logins from secure cache
 * (stores only salted one-way SHA-256 fingerprint, NEVER plaintext password).
 */
export async function verifyDoctor(
  username: string,
  password: string
): Promise<{ valid: boolean; doctor?: Doctor; fromCache: boolean; reason?: string }> {
  const cleanUsername = sanitizeInput(username);
  if (!cleanUsername || !password || detectSecurityThreat(cleanUsername)) {
    return { valid: false, fromCache: false, reason: 'Invalid credentials.' };
  }

  const credHash = sha256Hex(`doctor_v1:${cleanUsername.toLowerCase()}:${password}`);
  const cached = await verifyCachedLogin('doctor', cleanUsername, credHash);
  if (cached.matched) {
    return { valid: true, fromCache: true };
  }

  const doctor = await getDoctorByUsername(cleanUsername);
  if (!doctor) {
    return { valid: false, fromCache: false, reason: 'Username not found. Please Sign Up.' };
  }
  if (doctor.password !== password) {
    return { valid: false, fromCache: false, reason: 'Incorrect password.' };
  }

  await storeCachedLogin('doctor', cleanUsername, credHash, {
    firstName: doctor.firstName,
    lastName: doctor.lastName,
  });
  return { valid: true, doctor, fromCache: false };
}

// --- Patient Functions (Cached, Paginated & Security-Shielded) ---

export async function addPatient(patient: Patient) {
  const payload = mapPatientToCloud(patient);
  const { error } = await supabase.from('patients').insert([payload]);
  if (error) throw new Error(`Cloud storage error: ${error.message}`);
  const db = await getDb();
  if (db) {
    await db.runAsync(
      'INSERT INTO Patients (name, username, email, dob, password, nextAppointment, age, condition, status, timestamp, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        payload.name,
        payload.username,
        payload.email,
        payload.dob,
        payload.password,
        payload.nextappointment,
        payload.age,
        payload.condition,
        payload.status,
        payload.timestamp,
        payload.notes,
      ]
    );
  }
  await invalidateCacheTags('patients', `patient:${payload.username.toLowerCase()}`);
  return { success: true };
}

export async function getAllPatients(options?: {
  forceRefresh?: boolean;
  limit?: number;
}): Promise<Patient[]> {
  const limit = Math.min(Math.max(options?.limit ?? 200, 1), 500);
  return getOrFetchCached(
    `patients:list:limit=${limit}`,
    async () => {
      const { data, error } = await supabase
        .from('patients')
        .select('*')
        .order('timestamp', { ascending: false })
        .limit(limit);
      if (!error && data) return data.map(mapCloudToPatient);
      const db = await getDb();
      if (db) {
        const rows = (await db.getAllAsync(
          'SELECT * FROM Patients ORDER BY timestamp DESC LIMIT ?',
          [limit]
        )) as Patient[];
        return rows.map((r) => ({ ...r, password: decryptPassword(r.password) }));
      }
      return [];
    },
    {
      ttlMs: 45_000,
      tags: ['patients'],
      forceRefresh: options?.forceRefresh,
    }
  );
}

/**
 * O(1) cursor-based patient pagination via Supabase `get_patients_paginated` RPC (scales to 3M+ rows).
 */
export async function getPatientsPaginated(
  cursorId?: number | null,
  limit = 50,
  status?: string,
  search?: string
): Promise<PaginatedResult<Patient>> {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const cleanStatus = status ? sanitizeInput(status) : '';
  const cleanSearch = search ? sanitizeInput(search) : '';
  const cacheKey = `patients:page:c=${cursorId ?? 'start'}:l=${safeLimit}:s=${cleanStatus}:q=${cleanSearch.toLowerCase()}`;

  return getOrFetchCached(
    cacheKey,
    async () => {
      const { data, error } = await supabase.rpc('get_patients_paginated', {
        p_cursor_id: cursorId ?? null,
        p_limit: safeLimit,
        p_status: cleanStatus || null,
        p_search: cleanSearch || null,
      });
      if (!error && Array.isArray(data)) {
        const items = data.map(mapCloudToPatient);
        const nextCursor = items.length === safeLimit ? items[items.length - 1]?.id ?? null : null;
        return { items, nextCursor, hasMore: nextCursor !== null };
      }
      const fallback = await getAllPatients({ limit: safeLimit });
      return { items: fallback, nextCursor: null, hasMore: false };
    },
    { ttlMs: 45_000, tags: ['patients'] }
  );
}

export async function getPatientByUsername(
  username: string,
  options?: { forceRefresh?: boolean }
): Promise<Patient | null> {
  const cleanUsername = sanitizeInput(username);
  if (!cleanUsername || detectSecurityThreat(cleanUsername)) return null;

  return getOrFetchCached(
    `patient:username:${cleanUsername.toLowerCase()}`,
    async () => {
      const { data, error } = await supabase
        .from('patients')
        .select('*')
        .eq('username', cleanUsername)
        .single();
      if (!error && data) return mapCloudToPatient(data);
      const db = await getDb();
      if (db) {
        const pat = (await db.getFirstAsync('SELECT * FROM Patients WHERE username = ?', [
          cleanUsername,
        ])) as Patient | null;
        if (pat) pat.password = decryptPassword(pat.password);
        return pat;
      }
      return null;
    },
    {
      ttlMs: 45_000,
      tags: ['patients', `patient:${cleanUsername.toLowerCase()}`],
      forceRefresh: options?.forceRefresh,
    }
  );
}

export async function getPatientByEmail(
  email: string,
  options?: { forceRefresh?: boolean }
): Promise<Patient | null> {
  const cleanEmail = sanitizeInput(email);
  if (!cleanEmail || detectSecurityThreat(cleanEmail)) return null;

  return getOrFetchCached(
    `patient:email:${cleanEmail.toLowerCase()}`,
    async () => {
      const { data, error } = await supabase
        .from('patients')
        .select('*')
        .ilike('email', cleanEmail)
        .limit(1);
      if (!error && data && data.length > 0) return mapCloudToPatient(data[0]);
      const db = await getDb();
      if (db) {
        const pat = (await db.getFirstAsync('SELECT * FROM Patients WHERE lower(email) = ?', [
          cleanEmail.toLowerCase(),
        ])) as Patient | null;
        if (pat) pat.password = decryptPassword(pat.password);
        return pat;
      }
      return null;
    },
    {
      ttlMs: 60_000,
      tags: ['patients'],
      forceRefresh: options?.forceRefresh,
    }
  );
}

export async function updatePatientPassword(username: string, newPassword: string): Promise<void> {
  const cleanUsername = assertSafeInput(username, 'Username');
  const encryptedPassword = encryptPassword(newPassword);
  const { error } = await supabase
    .from('patients')
    .update({ password: encryptedPassword })
    .eq('username', cleanUsername);
  if (error) throw new Error(`Cloud password update failed: ${error.message}`);

  try {
    const db = await getDb();
    if (db) {
      await db.runAsync('UPDATE Patients SET password = ? WHERE username = ?', [
        encryptedPassword,
        cleanUsername,
      ]);
    }
  } catch {}

  await invalidateCacheTags('patients', `patient:${cleanUsername.toLowerCase()}`);
  await invalidateLoginCache('patient', cleanUsername);
}

export async function updatePatientAppointment(
  username: string,
  nextAppointment: string
): Promise<void> {
  const cleanUsername = assertSafeInput(username, 'Username');
  const cleanAppt = assertSafeInput(nextAppointment, 'Appointment');

  await runCachedAction(
    'patient:updateAppointment',
    { username: cleanUsername.toLowerCase(), nextAppointment: cleanAppt },
    async () => {
      const { error } = await supabase
        .from('patients')
        .update({ nextappointment: cleanAppt })
        .eq('username', cleanUsername);
      if (error) throw new Error(`Cloud appointment update failed: ${error.message}`);

      try {
        const db = await getDb();
        if (db) {
          await db.runAsync('UPDATE Patients SET nextAppointment = ? WHERE username = ?', [
            cleanAppt,
            cleanUsername,
          ]);
        }
      } catch {}

      await invalidateCacheTags('patients', `patient:${cleanUsername.toLowerCase()}`);
      return { updated: true };
    },
    { ttlMs: 15_000, tags: ['patients'] }
  );
}

export async function getPatientHistory(patientUsername: string): Promise<PatientHistoryItem[]> {
  const cleanUsername = sanitizeInput(patientUsername);
  if (!cleanUsername || detectSecurityThreat(cleanUsername)) return [];

  return getOrFetchCached(
    `history:${cleanUsername.toLowerCase()}`,
    async () => {
      const { data, error } = await supabase
        .from('patienthistory')
        .select('*')
        .eq('patientusername', cleanUsername)
        .order('date', { ascending: false })
        .limit(100);
      if (!error && data) return data.map(mapCloudToHistory);

      const db = await getDb();
      if (db) {
        return (await db.getAllAsync(
          'SELECT * FROM PatientHistory WHERE patientUsername = ? ORDER BY date DESC LIMIT 100',
          [cleanUsername]
        )) as PatientHistoryItem[];
      }
      return [];
    },
    { ttlMs: 60_000, tags: ['history', `patient:${cleanUsername.toLowerCase()}`] }
  );
}

export async function updatePatient(patient: Patient): Promise<void> {
  const payload = mapPatientToCloud(patient);

  // Deduplicate unchanged repeat saves on identical patient record payloads
  await runCachedAction(
    'patient:update',
    payload,
    async () => {
      const { error } = await supabase
        .from('patients')
        .update(payload)
        .eq('username', payload.username);
      if (error) throw new Error(`Cloud update failed: ${error.message}`);
      const db = await getDb();
      if (db) {
        await db.runAsync(
          'UPDATE Patients SET name = ?, email = ?, dob = ?, password = ?, nextAppointment = ?, age = ?, condition = ?, status = ?, notes = ? WHERE username = ?',
          [
            payload.name,
            payload.email,
            payload.dob,
            payload.password,
            payload.nextappointment ?? null,
            payload.age ?? null,
            payload.condition ?? null,
            payload.status ?? null,
            payload.notes || null,
            payload.username,
          ]
        );
      }
      await invalidateCacheTags('patients', `patient:${payload.username.toLowerCase()}`);
      await invalidateLoginCache('patient', payload.username);
      return { updated: true };
    },
    { ttlMs: 15_000, tags: ['patients'] }
  );
}

// --- Appointment Functions (Load-Balanced API + Cached + Invalidated) ---

export async function addAppointments(appt: Appointment): Promise<void> {
  const payload = mapAppointmentsToCloud(appt);
  try {
    const { error } = await apiFetch('/appointments/', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (error) console.warn('Supabase addAppointments sync failed:', error.message);
  } catch (e) {
    console.warn('API sync error:', e);
  }

  const db = await getDb();
  if (db) {
    await db.runAsync(
      'INSERT INTO Appointments (patient_id, doctor_id, appointment_date, status) VALUES (?, ?, ?, ?)',
      [payload.patient_id, payload.doctor_id, payload.appointment_date, payload.status]
    );
  }
  await invalidateCacheTags('appointments');
}

export async function getAppointmentbyAppId(id: number): Promise<Appointment | null> {
  return getOrFetchCached(
    `appointments:id:${id}`,
    async () => {
      const { data, error } = await apiFetch(`/appointments/${id}`);
      if (!error && data) return mapCloudToAppointments(data);
      const db = await getDb();
      if (db) {
        return (await db.getFirstAsync('SELECT * FROM Appointments WHERE id = ?', [
          id,
        ])) as Appointment | null;
      }
      return null;
    },
    { ttlMs: 30_000, tags: ['appointments'] }
  );
}

export async function getAllAppointments(options?: { forceRefresh?: boolean }): Promise<Appointment[]> {
  return getOrFetchCached(
    'appointments:list',
    async () => {
      try {
        const { data, error } = await apiFetch('/appointments/', {
          bypassCache: options?.forceRefresh,
        });
        if (!error && data && data.success && Array.isArray(data.data)) {
          return data.data.map(mapCloudToAppointments);
        }
        if (error) console.warn('Fetch appointments from cloud failed:', error.message);
      } catch (err) {
        console.error('getAllAppointments sync error:', err);
      }

      // Direct Supabase fallback if API tunnel is offline
      try {
        const { data, error } = await supabase
          .from('appointments')
          .select('*')
          .order('appointment_date', { ascending: true })
          .limit(200);
        if (!error && data) return data.map(mapCloudToAppointments);
      } catch {}

      const db = await getDb();
      if (db) {
        return (await db.getAllAsync(
          'SELECT * FROM Appointments ORDER BY appointment_date ASC LIMIT 200'
        )) as Appointment[];
      }
      return [];
    },
    {
      ttlMs: 30_000,
      tags: ['appointments'],
      forceRefresh: options?.forceRefresh,
    }
  );
}

export async function updateAppointmentStatus(id: string | number, status: string): Promise<void> {
  const cleanStatus = assertSafeInput(status, 'Status');
  await runCachedAction(
    'appointments:status',
    { id, status: cleanStatus },
    async () => {
      try {
        const { error } = await apiFetch(`/appointments/${id}/status`, {
          method: 'PUT',
          body: JSON.stringify({ status: cleanStatus }),
        });
        if (error) console.warn('Supabase update status failed:', error.message);
      } catch (e) {}

      const db = await getDb();
      if (db) {
        await db.runAsync('UPDATE Appointments SET status = ? WHERE id = ?', [cleanStatus, id]);
      }
      await invalidateCacheTags('appointments');
      return { updated: true };
    },
    { ttlMs: 15_000, tags: ['appointments'] }
  );
}

export async function updateAppointment(id: string | number, data: Partial<Appointment>): Promise<void> {
  await runCachedAction(
    'appointments:update',
    { id, data },
    async () => {
      try {
        const { error } = await apiFetch(`/appointments/${id}`, {
          method: 'PUT',
          body: JSON.stringify(data),
        });
        if (error) console.warn('Supabase updateAppointment sync failed:', error.message);
      } catch (e) {}

      try {
        const db = await getDb();
        if (db) {
          if (data.appointment_date) {
            await db.runAsync('UPDATE Appointments SET appointment_date = ? WHERE id = ?', [
              data.appointment_date,
              id,
            ]);
          }
          if (data.status) {
            await db.runAsync('UPDATE Appointments SET status = ? WHERE id = ?', [data.status, id]);
          }
        }
      } catch (e) {
        console.warn('Local updateAppointment failed:', e);
      }
      await invalidateCacheTags('appointments');
      return { updated: true };
    },
    { ttlMs: 15_000, tags: ['appointments'] }
  );
}

export async function deleteAppointment(id: string | number): Promise<void> {
  try {
    const { error } = await apiFetch(`/appointments/${id}`, {
      method: 'DELETE',
    });
    if (error) console.warn('Supabase delete failed:', error.message);
  } catch (e) {}

  const db = await getDb();
  if (db) {
    await db.runAsync('DELETE FROM Appointments WHERE id = ?', [id]);
  }
  await invalidateCacheTags('appointments');
}

// --- Admin & Cloud Sync Logic ---

export const DUPLICATE_ADMIN_USERNAME_MESSAGE =
  'This username is already taken by another admin user. Duplicate usernames are not allowed. Please choose a different username.';

function deriveFallbackAdminUsername(email: string): string {
  const localPart = email.split('@')[0]?.replace(/[^a-z0-9._-]/gi, '').toLowerCase() || '';
  return localPart.length >= 3 ? localPart : `admin_${localPart || 'user'}`;
}

export async function checkAdminUsernameAvailable(username: string): Promise<boolean> {
  const cleanUsername = sanitizeInput(username).toLowerCase();
  if (cleanUsername.length < 3 || !/^[a-z0-9._-]+$/.test(cleanUsername) || detectSecurityThreat(cleanUsername)) {
    return false;
  }

  // 1. Primary: Live Supabase SECURITY DEFINER RPC (respects RLS; returns boolean only)
  try {
    const { data, error } = await supabase.rpc('check_admin_username_available', {
      p_username: cleanUsername,
    });
    if (!error && typeof data === 'boolean') {
      return data;
    }
  } catch (e) {
    console.warn('Supabase username availability RPC fallback:', e);
  }

  // 2. Fallback: Direct Supabase query if permitted
  try {
    const { data, error } = await supabase
      .from('admin')
      .select('id')
      .ilike('username', cleanUsername)
      .limit(1);
    if (!error && Array.isArray(data)) {
      if (data.length > 0) return false;
    }
  } catch {}

  // 3. Local SQLite check
  try {
    const db = await getDb();
    if (db) {
      const localMatch = await db.getFirstAsync(
        'SELECT id FROM Admin WHERE lower(username) = ?',
        [cleanUsername]
      );
      if (localMatch) return false;
    }
  } catch {}

  // 4. Local encrypted cache fallback check
  try {
    const raw = await AsyncStorage.getItem(ADMIN_CACHE_KEY);
    if (raw) {
      const list: Array<{ username?: string }> = JSON.parse(raw);
      if (list.some((a) => (a.username || '').toLowerCase() === cleanUsername)) {
        return false;
      }
    }
  } catch {}

  return true;
}

export async function pushAdminTableToSupabase(): Promise<{
  pushed: number;
  existing: number;
  failed: number;
  tableReady: boolean;
  message: string;
}> {
  const pendingMap = new Map<
    string,
    { firstName: string; lastName: string; username: string; email: string; encryptedPassword: string }
  >();

  // 1. Collect encrypted records from local SQLite Admin table
  try {
    const db = await getDb();
    if (db) {
      const localRows = (await db.getAllAsync(
        'SELECT FirstName, LastName, username, Email, Password FROM Admin'
      )) as Array<{ FirstName: string; LastName: string; username?: string; Email: string; Password: string }>;
      for (const row of localRows) {
        const email = sanitizeInput(row.Email).toLowerCase();
        if (!email) continue;
        const username =
          sanitizeInput(row.username || '').toLowerCase() || deriveFallbackAdminUsername(email);
        pendingMap.set(email, {
          firstName: sanitizeInput(row.FirstName),
          lastName: sanitizeInput(row.LastName),
          username,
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
      const cached: Array<{ firstName: string; lastName: string; username?: string; email: string; password: string }> =
        JSON.parse(raw);
      for (const item of cached) {
        const email = sanitizeInput(item.email).toLowerCase();
        if (!email) continue;
        const username =
          sanitizeInput(item.username || '').toLowerCase() || deriveFallbackAdminUsername(email);
        pendingMap.set(email, {
          firstName: sanitizeInput(item.firstName),
          lastName: sanitizeInput(item.lastName),
          username,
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
      username: 'admin',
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
          username: r.username,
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
      p_username: rec.username,
      p_email: rec.email,
      p_password: rec.encryptedPassword,
    });

    if (!rpcError) {
      pushed++;
      continue;
    }

    if (
      rpcError.code === '23505' ||
      rpcError.message?.toLowerCase().includes('already exists') ||
      rpcError.message?.toLowerCase().includes('already taken')
    ) {
      existing++;
      continue;
    }

    const { error: upsertError } = await supabase.from('admin').upsert(
      {
        FirstName: rec.firstName,
        LastName: rec.lastName,
        username: rec.username,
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
        const { error } = await supabase
          .from('doctors')
          .upsert(mapDoctorToCloud(doc), { onConflict: 'username' });
        if (!error) doctorsMoved++;
      }

      const localPatients = (await db.getAllAsync('SELECT * FROM Patients')) as Patient[];
      for (const pat of localPatients) {
        const { error } = await supabase
          .from('patients')
          .upsert(mapPatientToCloud(pat), { onConflict: 'username' });
        if (!error) patientsMoved++;
      }
    }
  } catch (e) {
    console.warn('Local doctors/patients migration skipped:', e);
  }

  const adminSync = await pushAdminTableToSupabase();
  await invalidateCacheTags('doctors', 'patients', 'admin');
  return {
    doctorsMoved,
    patientsMoved,
    adminsMoved: adminSync.pushed + adminSync.existing,
    adminTableReady: adminSync.tableReady,
  };
}

const ADMIN_CACHE_KEY = 'meditrack_admin_accounts_enc';

async function saveAdminToLocalCache(record: {
  firstName: string;
  lastName: string;
  username?: string;
  email: string;
  encryptedPassword: string;
}) {
  try {
    const raw = await AsyncStorage.getItem(ADMIN_CACHE_KEY);
    const list: Array<{ firstName: string; lastName: string; username?: string; email: string; password: string }> = raw
      ? JSON.parse(raw)
      : [];
    const idx = list.findIndex((a) => a.email.toLowerCase() === record.email.toLowerCase());
    const entry = {
      firstName: record.firstName,
      lastName: record.lastName,
      username: (record.username || (idx >= 0 ? list[idx].username : undefined) || deriveFallbackAdminUsername(record.email)).toLowerCase(),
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

export async function addAdmin(
  admin: AdminAccount
): Promise<{ success: boolean; admin: PublicAdminAccount; syncedToSupabase: boolean }> {
  const firstName = assertSafeInput(admin.firstName, 'First Name');
  const lastName = assertSafeInput(admin.lastName, 'Last Name');
  const username = assertSafeInput(admin.username, 'Username').toLowerCase();
  const email = assertSafeInput(admin.email, 'Email').toLowerCase();

  if (username.length < 3 || !/^[a-z0-9._-]+$/.test(username)) {
    throw new Error(
      'Username must be at least 3 characters and contain only letters, numbers, dots, underscores, or hyphens.'
    );
  }

  // Pre-check username availability so duplicate usernames are immediately blocked with a clear validation message
  const isAvailable = await checkAdminUsernameAvailable(username);
  if (!isAvailable) {
    throw new Error(DUPLICATE_ADMIN_USERNAME_MESSAGE);
  }

  const encryptedPassword = encryptAdminPassword(email, admin.password);

  let syncedToSupabase = false;
  let savedId: number | undefined;

  const isDuplicateUsernameError = (msg?: string) => {
    const lower = (msg || '').toLowerCase();
    return (
      lower.includes('username') ||
      lower.includes('already taken') ||
      lower.includes('admin_username_unique') ||
      lower.includes('idx_admin_username_unique_lower')
    );
  };

  // 1. Primary: Secure Supabase RPC `register_admin` (SECURITY DEFINER, enforces unique username & email)
  const { data: rpcData, error: rpcError } = await supabase.rpc('register_admin', {
    p_firstname: firstName,
    p_lastname: lastName,
    p_username: username,
    p_email: email,
    p_password: encryptedPassword,
  });

  if (!rpcError && rpcData) {
    syncedToSupabase = true;
    const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    savedId = row?.id;
  } else if (isDuplicateUsernameError(rpcError?.message)) {
    throw new Error(DUPLICATE_ADMIN_USERNAME_MESSAGE);
  } else if (
    rpcError?.message?.toLowerCase().includes('already exists') ||
    rpcError?.code === '23505'
  ) {
    throw new Error('An admin account with this email already exists.');
  } else {
    const { data: insertData, error: insertError } = await supabase
      .from('admin')
      .insert([
        {
          FirstName: firstName,
          LastName: lastName,
          username,
          Email: email,
          Password: encryptedPassword,
        },
      ])
      .select('id, FirstName, LastName, username, Email');

    if (!insertError) {
      syncedToSupabase = true;
      savedId = insertData?.[0]?.id;
    } else if (isDuplicateUsernameError(insertError.message)) {
      throw new Error(DUPLICATE_ADMIN_USERNAME_MESSAGE);
    } else if (
      insertError.code === '23505' ||
      insertError.message?.toLowerCase().includes('duplicate')
    ) {
      throw new Error('An admin account with this email already exists.');
    } else {
      throw new Error(
        `Failed to save admin record to Supabase: ${rpcError?.message || insertError.message}`
      );
    }
  }

  // 3. Persist encrypted record to local SQLite Admin table
  try {
    const db = await getDb();
    if (db) {
      const existingByUsername = await db.getFirstAsync(
        'SELECT id FROM Admin WHERE lower(username) = ?',
        [username]
      );
      if (existingByUsername && !syncedToSupabase) {
        throw new Error(DUPLICATE_ADMIN_USERNAME_MESSAGE);
      }
      const existing = await db.getFirstAsync('SELECT id FROM Admin WHERE lower(Email) = ?', [
        email,
      ]);
      if (existing && !syncedToSupabase) {
        throw new Error('An admin account with this email already exists.');
      }
      if (!existing && !existingByUsername) {
        await db.runAsync(
          'INSERT INTO Admin (FirstName, LastName, username, Email, Password, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [firstName, lastName, username, email, encryptedPassword, Date.now()]
        );
      }
    }
  } catch (localErr: any) {
    if (
      localErr?.message?.includes('already exists') ||
      localErr?.message?.includes('already taken') ||
      localErr?.message?.includes('Duplicate usernames')
    ) {
      throw localErr;
    }
    console.warn('Local SQLite Admin insert skipped:', localErr);
  }

  // 4. Persist encrypted record to encrypted cache fallback (never stores plaintext password)
  await saveAdminToLocalCache({ firstName, lastName, username, email, encryptedPassword });
  await invalidateLoginCache('admin', email);

  return {
    success: true,
    syncedToSupabase,
    admin: { id: savedId, firstName, lastName, username, email },
  };
}

export async function updateAdminPassword(
  firstName: string,
  lastName: string,
  email: string,
  newPassword: string
): Promise<{ success: boolean; admin: PublicAdminAccount }> {
  const cleanFirst = assertSafeInput(firstName, 'First Name');
  const cleanLast = assertSafeInput(lastName, 'Last Name');
  const cleanEmail = assertSafeInput(email, 'Email').toLowerCase();
  const encryptedPassword = encryptAdminPassword(cleanEmail, newPassword);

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
  await saveAdminToLocalCache({
    firstName: cleanFirst,
    lastName: cleanLast,
    email: cleanEmail,
    encryptedPassword,
  });
  await invalidateLoginCache('admin', cleanEmail);

  return {
    success: true,
    admin: { firstName: cleanFirst, lastName: cleanLast, email: cleanEmail },
  };
}

export async function verifyAdmin(identifier: string, password: string): Promise<boolean> {
  const cleanId = sanitizeInput(identifier).toLowerCase();
  if (!cleanId || !password || detectSecurityThreat(cleanId)) return false;

  const passwordHash = encryptAdminPassword(cleanId, password);

  // 0. Reuse unchanged verified login credentials from multi-tier cache (zero DB load!)
  const cachedAuth = await verifyCachedLogin('admin', cleanId, passwordHash);
  if (cachedAuth.matched) return true;

  // 1. Secure Supabase RPC `verify_admin_login` (DB-rate-limited, never exposes password column)
  try {
    const { data: rpcResult, error: rpcError } = await supabase.rpc('verify_admin_login', {
      p_email: cleanId,
      p_password_hash: passwordHash,
    });
    if (rpcError && rpcError.message?.toLowerCase().includes('locked')) {
      throw new Error(rpcError.message);
    }
    if (!rpcError && rpcResult === true) {
      await storeCachedLogin('admin', cleanId, passwordHash);
      return true;
    }
  } catch (err: any) {
    if (err?.message?.toLowerCase().includes('locked')) throw err;
  }

  // 2. Direct Supabase `admin` table verification (compares one-way encrypted hash only)
  try {
    const { data: adminRow, error: adminErr } = await supabase
      .from('admin')
      .select('Email, Password')
      .ilike('Email', cleanId)
      .single();
    if (!adminErr && adminRow && verifyAdminPasswordHash(adminRow.Email || cleanId, password, adminRow.Password)) {
      await storeCachedLogin('admin', cleanId, passwordHash);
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
        await storeCachedLogin('admin', cleanId, passwordHash);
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
        await storeCachedLogin('admin', cleanId, passwordHash);
        return true;
      }
    }
  } catch {}

  // 5. Legacy fallback: existing `doctors` table admin credentials
  const { data, error } = await supabase
    .from('doctors')
    .select('id, password')
    .eq('username', cleanId)
    .single();
  if (error || !data) return false;
  const legacyMatch = decryptPassword(data.password) === password;
  if (legacyMatch) {
    await storeCachedLogin('admin', cleanId, passwordHash);
  }
  return legacyMatch;
}

export async function verifyPatient(username: string, password: string): Promise<boolean> {
  const cleanUsername = sanitizeInput(username);
  if (!cleanUsername || !password || detectSecurityThreat(cleanUsername)) return false;

  const credHash = sha256Hex(`patient_v1:${cleanUsername.toLowerCase()}:${password}`);

  // 0. Reuse unchanged verified login credentials from cache (zero DB load!)
  const cached = await verifyCachedLogin('patient', cleanUsername, credHash);
  if (cached.matched) return true;

  const { data, error } = await supabase
    .from('patients')
    .select('username, password')
    .eq('username', cleanUsername)
    .single();
  if (error || !data) return false;

  const matched = decryptPassword(data.password) === password;
  if (matched) {
    await storeCachedLogin('patient', cleanUsername, credHash);
  }
  return matched;
}

export async function checkAndAutoUpdateAppointments(): Promise<void> {
  try {
    // Runs at most once per 60s per device to prevent unnecessary write storms at 3M+ users
    await runCachedAction(
      'appointments:autoExpire',
      { minuteBucket: Math.floor(Date.now() / 60_000) },
      async () => {
        const patients = await getAllPatients();
        const now = Date.now();
        for (const p of patients) {
          if (p.nextAppointment && !['Completed', 'Pending', 'None'].includes(p.nextAppointment)) {
            const apptTime = new Date(p.nextAppointment).getTime();
            if (!isNaN(apptTime) && now - apptTime > 60000) {
              await updatePatient({ ...p, nextAppointment: 'Completed' });
            }
          }
        }
        return { checked: true };
      },
      { ttlMs: 60_000 }
    );
  } catch (e) {}
}
