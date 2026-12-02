import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, StyleSheet, SafeAreaView, ScrollView, TouchableOpacity, Platform, TextInput, Alert, ActivityIndicator } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAllDoctors, updateDoctorPassword, syncGlobalDoctors, Doctor } from '../db/db';

export default function DoctorsList() {
  const router = useRouter();
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [savingUsername, setSavingUsername] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Partial<Doctor>>({});

  // Strict Admin Auth Guard: never render Doctors-list records unless logged in as Admin
  useFocusEffect(
    useCallback(() => {
      let active = true;
      const checkAdminAccess = async () => {
        try {
          const webSession = Platform.OS === 'web' && typeof window !== 'undefined'
            ? window.localStorage.getItem('admin_session')
            : null;
          const asyncSession = await AsyncStorage.getItem('admin_session');
          if (!webSession && !asyncSession) {
            if (active) {
              setIsAuthorized(false);
              router.replace({
                pathname: '/admin-login',
                params: { redirect: '/Doctors-list', reason: 'admin_required' },
              });
            }
            return;
          }
          if (active) setIsAuthorized(true);
        } catch {
          if (active) {
            setIsAuthorized(false);
            router.replace({
              pathname: '/admin-login',
              params: { redirect: '/Doctors-list', reason: 'admin_required' },
            });
          }
        }
      };
      checkAdminAccess();
      return () => {
        active = false;
      };
    }, [router])
  );

  const showBanner = (type: 'success' | 'error', text: string) => {
    setStatusBanner({ type, text });
    setTimeout(() => {
      setStatusBanner((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const fetchDoctors = async (isManual = false) => {
    if (isManual) {
      setRefreshing(true);
      try {
        await syncGlobalDoctors();
        showBanner('success', 'Synced doctors records with Supabase.');
        if (Platform.OS !== 'web') {
          Alert.alert('Cloud Sync', 'Migration to Supabase complete! All records are now in sync.');
        }
      } catch (err) {
        console.error('Global sync failed', err);
        showBanner('error', 'Failed to sync data with Supabase.');
        if (Platform.OS !== 'web') {
          Alert.alert('Sync Error', 'Failed to migrate data to Supabase.');
        }
      }
    }

    try {
      const data = await getAllDoctors({ forceRefresh: isManual });
      data.sort((a, b) => (a.id || 0) - (b.id || 0));
      setDoctors(data);
      setLastUpdated(new Date().toLocaleTimeString());
    } catch (e) {
      console.error('Failed to fetch doctors', e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!isAuthorized) return;
    fetchDoctors(false);

    const interval = setInterval(() => {
      fetchDoctors(false);
    }, 60000);

    return () => clearInterval(interval);
  }, [isAuthorized]);

  const handleEdit = (doctor: Doctor) => {
    setStatusBanner(null);
    setEditingId(doctor.username);
    setEditForm({ ...doctor });
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditForm({});
  };

  const handleSave = async (doctor: Doctor) => {
    if (savingUsername) return;
    const updatedPassword = (editForm.password ?? '').trim();
    if (!updatedPassword) {
      showBanner('error', 'Password cannot be empty.');
      if (Platform.OS !== 'web') {
        Alert.alert('Error', 'Password cannot be empty');
      }
      return;
    }

    setSavingUsername(doctor.username);
    try {
      await updateDoctorPassword(doctor.username, updatedPassword, doctor.id);
      setDoctors((prev) =>
        prev.map((d) =>
          d.username === doctor.username ? { ...d, password: updatedPassword } : d
        )
      );
      setEditingId(null);
      setEditForm({});
      await fetchDoctors();
      showBanner('success', `Updated password for "${doctor.username}" saved to Supabase.`);
      if (Platform.OS !== 'web') {
        Alert.alert('Success', 'Password updated and saved to Supabase.');
      }
    } catch (e: any) {
      console.error('Failed to update doctor password in Supabase', e);
      const errMsg = e?.message || 'Failed to save password to Supabase.';
      showBanner('error', errMsg);
      if (Platform.OS !== 'web') {
        Alert.alert('Error', errMsg);
      }
    } finally {
      setSavingUsername(null);
    }
  };

  if (!isAuthorized) {
    return null;
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <View style={{ width: 40 }} />
        <View style={styles.headerTitleContainer}>
          <Text style={styles.headerTitle}>Doctors Records</Text>
          {lastUpdated ? <Text style={styles.lastUpdatedText}>Last Sync: {lastUpdated}</Text> : null}
        </View>
        <View style={styles.headerRight}>
          <TouchableOpacity 
            style={[styles.refreshButton, refreshing && styles.refreshingButton]} 
            onPress={() => fetchDoctors(true)}
            disabled={refreshing}
          >
            <Text style={styles.refreshButtonText}>{refreshing ? 'Syncing...' : 'Refresh'}</Text>
          </TouchableOpacity>
          <TouchableOpacity 
            style={styles.exitButton} 
            onPress={() => router.replace('/admin')}
          >
            <Text style={styles.exitButtonText}>Exit</Text>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView style={styles.content} horizontal={false}>
        {statusBanner ? (
          <View
            style={[
              styles.banner,
              statusBanner.type === 'success' ? styles.bannerSuccess : styles.bannerError,
            ]}
          >
            <Text
              style={[
                styles.bannerText,
                statusBanner.type === 'success' ? styles.bannerSuccessText : styles.bannerErrorText,
              ]}
            >
              {statusBanner.text}
            </Text>
          </View>
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={true}>
          <View style={styles.table}>
            {/* Table Header */}
            <View style={[styles.tableRow, styles.tableHeader]}>
               <Text style={[styles.cell, styles.headerCell, { width: 60 }]}>ID</Text>
               <Text style={[styles.cell, styles.headerCell, { width: 120 }]}>First Name</Text>
               <Text style={[styles.cell, styles.headerCell, { width: 120 }]}>Last Name</Text>
               <Text style={[styles.cell, styles.headerCell, { width: 120 }]}>Username</Text>
               <Text style={[styles.cell, styles.headerCell, { width: 200 }]}>Email Address</Text>
               <Text style={[styles.cell, styles.headerCell, { width: 160 }]}>Password</Text>
               <Text style={[styles.cell, styles.headerCell, { width: 130 }]}>Action</Text>
            </View>

            {/* Table Body */}
            {loading ? (
              <ActivityIndicator size="small" color="#3182CE" style={{ marginVertical: 20 }} />
            ) : (
              doctors.map((doc) => (
                <View key={doc.username} style={styles.tableRow}>
                  <Text style={[styles.cell, { width: 60 }]}>{doc.id || '-'}</Text>
                  <Text style={[styles.cell, { width: 120 }]}>{doc.firstName}</Text>
                  <Text style={[styles.cell, { width: 120 }]}>{doc.lastName}</Text>
                  <Text style={[styles.cell, { width: 120 }]}>{doc.username}</Text>
                  <Text style={[styles.cell, { width: 200 }]}>{doc.email}</Text>
                  <View style={[styles.cell, { width: 160 }]}>
                    {editingId === doc.username ? (
                      <TextInput
                        style={styles.inlineInput}
                        value={editForm.password ?? ''}
                        onChangeText={(t) => setEditForm({ ...editForm, password: t })}
                        onSubmitEditing={() => handleSave(doc)}
                        autoCapitalize="none"
                        autoCorrect={false}
                        editable={savingUsername !== doc.username}
                        autoFocus
                      />
                    ) : (
                      <Text style={styles.passwordText}>{doc.password}</Text>
                    )}
                  </View>
                  <View style={[styles.cell, styles.actionCell, { width: 130 }]}>
                    {editingId === doc.username ? (
                      <>
                        <TouchableOpacity
                          onPress={() => handleSave(doc)}
                          disabled={savingUsername === doc.username}
                        >
                          <Text style={styles.saveLink}>
                            {savingUsername === doc.username ? 'Saving...' : 'Save'}
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={handleCancelEdit}
                          disabled={savingUsername === doc.username}
                        >
                          <Text style={styles.cancelLink}>Cancel</Text>
                        </TouchableOpacity>
                      </>
                    ) : (
                      <TouchableOpacity onPress={() => handleEdit(doc)}>
                        <Text style={styles.editLink}>Edit</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              ))
            )}
          </View>
        </ScrollView>
        <View style={{ height: 40 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F7F9FC',
    paddingTop: Platform.OS === 'android' ? 40 : 0,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 24,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  backText: {
    color: '#3182CE',
    fontSize: 16,
    fontWeight: '600',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#1A365D',
  },
  headerTitleContainer: {
    alignItems: 'center',
  },
  lastUpdatedText: {
    fontSize: 10,
    color: '#718096',
    marginTop: 2,
  },
  refreshButton: {
    backgroundColor: '#EBF8FF',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#BEE3F8',
  },
  refreshingButton: {
    opacity: 0.6,
  },
  refreshButtonText: {
    color: '#3182CE',
    fontSize: 12,
    fontWeight: '700',
  },
  headerRight: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  exitButton: {
    backgroundColor: '#FED7D7',
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#FEB2B2',
  },
  exitButtonText: {
    color: '#E53E3E',
    fontSize: 12,
    fontWeight: '800',
  },
  content: {
    flex: 1,
    padding: 16,
  },
  table: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    alignItems: 'center',
    minHeight: 56,
  },
  tableHeader: {
    backgroundColor: '#3182CE',
  },
  cell: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    fontSize: 14,
    color: '#4A5568',
  },
  headerCell: {
    fontWeight: '700',
    color: '#FFFFFF',
  },
  passwordText: {
    color: '#2D3748',
    fontWeight: '500',
  },
  inlineInput: {
    borderWidth: 1,
    borderColor: '#3182CE',
    borderRadius: 6,
    backgroundColor: '#F7FAFC',
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 14,
    color: '#2D3748',
  },
  actionCell: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  editLink: {
    color: '#3182CE',
    fontWeight: '700',
  },
  saveLink: {
    color: '#38A169',
    fontWeight: '700',
  },
  cancelLink: {
    color: '#718096',
    fontWeight: '600',
  },
  banner: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 10,
    marginBottom: 14,
    borderWidth: 1,
  },
  bannerSuccess: {
    backgroundColor: '#F0FFF4',
    borderColor: '#9AE6B4',
  },
  bannerError: {
    backgroundColor: '#FFF5F5',
    borderColor: '#FEB2B2',
  },
  bannerText: {
    fontSize: 14,
    fontWeight: '600',
  },
  bannerSuccessText: {
    color: '#22543D',
  },
  bannerErrorText: {
    color: '#C53030',
  },
});
