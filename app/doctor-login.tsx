import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  SafeAreaView,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  addDoctor,
  getDoctorByEmail,
  getDoctorByUsername,
  verifyDoctor,
} from '../db/db';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useVoiceForm } from '../hooks/useVoiceForm';
import { AuthToggleSwitch } from '../components/AuthToggleSwitch';
import {
  checkLoginRateLimit,
  clearFailedLoginAttempts,
  createSecureSession,
  detectSecurityThreat,
  recordFailedLoginAttempt,
} from '../services/securityService';

type DoctorAuthMode = 'login' | 'signup';

export default function DoctorLogin() {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string }>();

  const initialMode: DoctorAuthMode =
    params.mode === 'signup' || params.mode === 'register' ? 'signup' : 'login';

  const [authMode, setAuthMode] = useState<DoctorAuthMode>(initialMode);

  // Login State
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  // Sign Up State
  const [signupForm, setSignupForm] = useState({
    firstName: '',
    lastName: '',
    username: '',
    email: '',
    designation: '',
    password: '',
    confirmPassword: '',
  });

  // Feedback & Loading State
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const switchAuthMode = (nextMode: DoctorAuthMode) => {
    setAuthMode(nextMode);
    setError('');
    setSuccessMessage('');
  };

  useEffect(() => {
    if (params.mode === 'signup' || params.mode === 'register') {
      setAuthMode('signup');
    } else if (params.mode === 'login') {
      setAuthMode('login');
    }
  }, [params.mode]);

  useVoiceForm('doctor-login', {
    setField: (field, value) => {
      if (authMode === 'login') {
        if (field === 'username' || field === 'name') setUsername(value);
        if (field === 'password') setPassword(value);
      } else {
        if (field === 'name') {
          const parts = value.split(' ');
          setSignupForm((prev) => ({
            ...prev,
            firstName: parts[0] || value,
            lastName: parts.slice(1).join(' ') || prev.lastName,
          }));
        }
        if (field === 'firstName') setSignupForm((prev) => ({ ...prev, firstName: value }));
        if (field === 'lastName') setSignupForm((prev) => ({ ...prev, lastName: value }));
        if (field === 'username') setSignupForm((prev) => ({ ...prev, username: value }));
        if (field === 'email') setSignupForm((prev) => ({ ...prev, email: value }));
        if (field === 'designation') setSignupForm((prev) => ({ ...prev, designation: value }));
        if (field === 'password') {
          setSignupForm((prev) => ({ ...prev, password: value, confirmPassword: value }));
        }
        if (field === 'confirmPassword') {
          setSignupForm((prev) => ({ ...prev, confirmPassword: value }));
        }
      }
    },
    clear: () => {
      if (authMode === 'login') {
        setUsername('');
        setPassword('');
      } else {
        setSignupForm({
          firstName: '',
          lastName: '',
          username: '',
          email: '',
          designation: '',
          password: '',
          confirmPassword: '',
        });
      }
      setError('');
      setSuccessMessage('');
    },
    submit: () => {
      if (authMode === 'login') {
        handleLogin();
      } else {
        handleSignup();
      }
    },
    triggerAction: (actionName) => {
      const normalized = actionName.toLowerCase();
      if (normalized.includes('sign up') || normalized.includes('signup') || normalized.includes('register')) {
        switchAuthMode('signup');
      } else if (normalized.includes('login') || normalized.includes('sign in')) {
        switchAuthMode('login');
      }
    },
  });

  useEffect(() => {
    const checkSession = async () => {
      try {
        const storedUser = await AsyncStorage.getItem('logged_in_doctor');
        if (storedUser) {
          const doctor = await getDoctorByUsername(storedUser);
          if (doctor) {
            router.replace('/dashboard');
            return;
          }
        }
      } catch (e) {
        console.error('Session check failed', e);
      } finally {
        setLoading(false);
      }
    };
    checkSession();
  }, []);

  const handleLogin = async () => {
    if (isSubmitting) return;
    setError('');
    setSuccessMessage('');

    if (!username || !password) {
      setError('Please enter both username and password.');
      return;
    }

    if (detectSecurityThreat(username)) {
      setError('Blocked unsafe characters in username.');
      return;
    }

    const rateCheck = await checkLoginRateLimit('doctor', username);
    if (!rateCheck.allowed) {
      setError(`Too many failed attempts. Please wait ${rateCheck.remainingSeconds}s before trying again.`);
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await verifyDoctor(username, password);
      if (result.valid) {
        setError('');
        await clearFailedLoginAttempts('doctor', username);
        await createSecureSession('doctor', username);
        await AsyncStorage.setItem('logged_in_doctor', username.trim());
        router.replace('/dashboard');
        return;
      }

      const failInfo = await recordFailedLoginAttempt('doctor', username);
      if (failInfo.locked) {
        setError(`Too many failed attempts. Locked for ${failInfo.lockoutSeconds}s for security.`);
      } else {
        setError(result.reason || 'Invalid username or password.');
      }
    } catch (e) {
      console.error('Failed to access database', e);
      setError('Database error. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignup = async () => {
    if (isSubmitting) return;
    setError('');
    setSuccessMessage('');

    const cleanFirst = signupForm.firstName.trim();
    const cleanLast = signupForm.lastName.trim();
    const cleanUsername = signupForm.username.trim();
    const cleanEmail = signupForm.email.trim();
    const cleanDesignation = signupForm.designation.trim();

    if (
      !cleanFirst ||
      !cleanLast ||
      !cleanUsername ||
      !cleanEmail ||
      !cleanDesignation ||
      !signupForm.password ||
      !signupForm.confirmPassword
    ) {
      setError('Please fill in all the required fields.');
      return;
    }

    if (
      detectSecurityThreat(cleanFirst) ||
      detectSecurityThreat(cleanLast) ||
      detectSecurityThreat(cleanUsername) ||
      detectSecurityThreat(cleanEmail) ||
      detectSecurityThreat(cleanDesignation)
    ) {
      setError('Blocked unsafe characters in registration fields.');
      return;
    }

    if (signupForm.password !== signupForm.confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    if (cleanUsername.toLowerCase() === 'admin') {
      setError('Username is already taken.');
      return;
    }

    const validDomains = ['@gmail.com', '@yahoo.com', '@outlook.com'];
    const hasValidDomain = validDomains.some((domain) => cleanEmail.toLowerCase().endsWith(domain));
    if (!hasValidDomain) {
      setError('Email must end with @gmail.com, @yahoo.com, or @outlook.com');
      return;
    }

    setIsSubmitting(true);
    try {
      const existingDoctorByUsername = await getDoctorByUsername(cleanUsername);
      if (existingDoctorByUsername) {
        setError('Username is already taken.');
        return;
      }

      const existingDoctorByEmail = await getDoctorByEmail(cleanEmail);
      if (existingDoctorByEmail) {
        setError('Email already taken');
        return;
      }

      await addDoctor({
        firstName: cleanFirst,
        lastName: cleanLast,
        username: cleanUsername,
        email: cleanEmail,
        designation: cleanDesignation,
        password: signupForm.password,
        timestamp: Date.now(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });

      await createSecureSession('doctor', cleanUsername);
      await AsyncStorage.setItem('logged_in_doctor', cleanUsername);
      setSuccessMessage('Successfully registered! Redirecting to dashboard...');

      setTimeout(() => {
        router.replace({
          pathname: '/dashboard',
          params: { doctorName: `Dr. ${cleanFirst} ${cleanLast}` },
        });
      }, 1200);
    } catch (e: any) {
      console.error('Failed to access database', e);
      setError(`Registration failed: ${e?.message || 'Please try again.'}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) return null;

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.keyboardView}
      >
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <View style={styles.centerCard}>
            <TouchableOpacity style={styles.backButton} onPress={() => router.replace('/')}>
              <Text style={styles.backText}>← Back to Home</Text>
            </TouchableOpacity>

            {/* Left / Right Sliding Toggle Button: Doctor Login <-> Doctor Sign Up */}
            <AuthToggleSwitch
              activeSide={authMode === 'login' ? 'left' : 'right'}
              onChange={(side) => switchAuthMode(side === 'left' ? 'login' : 'signup')}
              leftLabel="Login"
              rightLabel="Sign Up"
              testID="doctor-auth-toggle"
              leftTestID="doctor-toggle-login"
              rightTestID="doctor-toggle-signup"
            />

            <View style={styles.header}>
              <Text style={styles.title}>
                {authMode === 'login' ? 'Welcome Back, Doctor' : 'Doctor Sign Up'}
              </Text>
              <Text style={styles.subtitle}>
                {authMode === 'login'
                  ? 'Sign in to access patient records'
                  : 'Join MediTrack as a Healthcare Provider'}
              </Text>
            </View>

            {authMode === 'login' ? (
              <View style={styles.form}>
                {error ? <Text style={styles.errorText}>{error}</Text> : null}

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Username</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Enter your username"
                    value={username}
                    onChangeText={setUsername}
                    autoCapitalize="none"
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Password</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Enter your password"
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.forgotLinks}>
                  <TouchableOpacity onPress={() => router.push('/fetch-username')}>
                    <Text style={styles.linkText}>Forgot Username?</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => router.push('/fetch-password')}>
                    <Text style={styles.linkText}>Forgot Password?</Text>
                  </TouchableOpacity>
                </View>

                <TouchableOpacity
                  style={[styles.loginButton, isSubmitting && styles.buttonDisabled]}
                  onPress={handleLogin}
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <Text style={styles.loginButtonText}>Login</Text>
                  )}
                </TouchableOpacity>

                <View style={styles.signupContainer}>
                  <Text style={styles.signupText}>Don't have an account? </Text>
                  <TouchableOpacity onPress={() => switchAuthMode('signup')}>
                    <Text style={styles.signupLink}>Sign Up</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.form}>
                {error ? <Text style={styles.errorText}>{error}</Text> : null}
                {successMessage ? <Text style={styles.successText}>{successMessage}</Text> : null}

                <View style={styles.row}>
                  <View style={[styles.inputContainer, { flex: 1 }]}>
                    <Text style={styles.label}>First Name</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="John"
                      value={signupForm.firstName}
                      onChangeText={(text) => setSignupForm({ ...signupForm, firstName: text })}
                      placeholderTextColor="#A0AEC0"
                    />
                  </View>
                  <View style={[styles.inputContainer, { flex: 1 }]}>
                    <Text style={styles.label}>Last Name</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="Doe"
                      value={signupForm.lastName}
                      onChangeText={(text) => setSignupForm({ ...signupForm, lastName: text })}
                      placeholderTextColor="#A0AEC0"
                    />
                  </View>
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Username</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="doctor_doe"
                    value={signupForm.username}
                    onChangeText={(text) => setSignupForm({ ...signupForm, username: text })}
                    autoCapitalize="none"
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Email Address</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="doctor@gmail.com"
                    value={signupForm.email}
                    onChangeText={(text) => setSignupForm({ ...signupForm, email: text })}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Doctor Designation</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. Cardiologist, General Physician"
                    value={signupForm.designation}
                    onChangeText={(text) => setSignupForm({ ...signupForm, designation: text })}
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Password</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Enter password"
                    value={signupForm.password}
                    onChangeText={(text) => setSignupForm({ ...signupForm, password: text })}
                    secureTextEntry
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Confirm Password</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Confirm password"
                    value={signupForm.confirmPassword}
                    onChangeText={(text) => setSignupForm({ ...signupForm, confirmPassword: text })}
                    secureTextEntry
                    placeholderTextColor="#A0AEC0"
                  />
                  {signupForm.confirmPassword.length > 0 &&
                    signupForm.password !== signupForm.confirmPassword && (
                      <Text style={styles.mismatchText}>
                        Password does not match confirm password
                      </Text>
                    )}
                </View>

                <TouchableOpacity
                  style={[styles.loginButton, isSubmitting && styles.buttonDisabled]}
                  onPress={handleSignup}
                  disabled={isSubmitting || Boolean(successMessage)}
                >
                  {isSubmitting ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <Text style={styles.loginButtonText}>Create Account</Text>
                  )}
                </TouchableOpacity>

                <View style={styles.signupContainer}>
                  <Text style={styles.signupText}>Already have an account? </Text>
                  <TouchableOpacity onPress={() => switchAuthMode('login')}>
                    <Text style={styles.signupLink}>Log In</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F7F9FC',
  },
  keyboardView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    padding: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  centerCard: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 32,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.1,
    shadowRadius: 20,
    elevation: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  backButton: {
    alignSelf: 'flex-start',
  },
  backText: {
    fontSize: 16,
    color: '#3182CE',
    fontWeight: '700',
    marginBottom: 20,
  },
  header: {
    marginBottom: 28,
    alignItems: 'center',
  },
  title: {
    fontSize: 28,
    fontWeight: '800',
    color: '#1A365D',
    marginBottom: 8,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 15,
    color: '#718096',
    textAlign: 'center',
  },
  form: {
    gap: 18,
  },
  row: {
    flexDirection: 'row',
    gap: 12,
  },
  inputContainer: {
    gap: 8,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: '#4A5568',
  },
  input: {
    backgroundColor: '#F7FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 14,
    fontSize: 15,
    color: '#2D3748',
  },
  forgotLinks: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: -6,
  },
  linkText: {
    color: '#3182CE',
    fontSize: 14,
    fontWeight: '500',
  },
  loginButton: {
    backgroundColor: '#3182CE',
    padding: 16,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 8,
    shadowColor: '#3182CE',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  buttonDisabled: {
    opacity: 0.7,
  },
  loginButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  signupContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: 12,
  },
  signupText: {
    color: '#718096',
    fontSize: 14,
  },
  signupLink: {
    color: '#3182CE',
    fontSize: 14,
    fontWeight: '700',
  },
  mismatchText: {
    color: '#E53E3E',
    fontSize: 12,
    marginTop: -2,
  },
  errorText: {
    color: '#E53E3E',
    fontSize: 14,
    fontWeight: '500',
    backgroundColor: '#FFF5F5',
    padding: 12,
    borderRadius: 8,
    overflow: 'hidden',
    textAlign: 'center',
  },
  successText: {
    color: '#22543D',
    fontSize: 14,
    fontWeight: '600',
    backgroundColor: '#F0FFF4',
    borderWidth: 1,
    borderColor: '#9AE6B4',
    padding: 12,
    borderRadius: 8,
    textAlign: 'center',
  },
});
