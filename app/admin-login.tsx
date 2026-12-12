import React, { useState, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  SafeAreaView,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  addAdmin,
  checkAdminUsernameAvailable,
  DUPLICATE_ADMIN_USERNAME_MESSAGE,
  verifyAdmin,
} from '../db/db';
import { useVoiceForm } from '../hooks/useVoiceForm';
import { AuthToggleSwitch } from '../components/AuthToggleSwitch';
import {
  checkLoginRateLimit,
  clearFailedLoginAttempts,
  createSecureSession,
  detectSecurityThreat,
  recordFailedLoginAttempt,
} from '../services/securityService';
import { grantAdminRouteAccess, isProtectedAdminRoute } from '../utils/adminRouteGuard';

type AdminAuthMode = 'login' | 'register';
const USERNAME_REGEX = /^[a-z0-9._-]{3,}$/;

export default function AdminLogin() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    redirect?: string;
    reason?: string;
    registered?: string;
    mode?: string;
  }>();

  const protectedRedirectNotice =
    params.redirect === '/patient-records'
      ? '🔒 Admin login is required to view the Patient Records page.'
      : params.redirect === '/appointments-list'
        ? '🔒 Admin login is required to view the Appointments List page.'
        : params.redirect === '/Doctors-list'
          ? '🔒 Admin login is required to view the Doctors List page.'
          : params.reason === 'admin_required'
            ? '🔒 Admin login is required to access this protected page.'
            : '';
  const initialMode: AdminAuthMode =
    params.mode === 'register' || params.mode === 'signup' ? 'register' : 'login';

  const [authMode, setAuthMode] = useState<AdminAuthMode>(initialMode);

  // Login State
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  // Register State
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [usernameStatus, setUsernameStatus] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [usernameFeedback, setUsernameFeedback] = useState('');

  // Feedback & Loading State
  const [error, setError] = useState('');
  const [successNotice, setSuccessNotice] = useState(
    params.registered === 'true'
      ? '✅ Admin account created! Log in with your Email and Password.'
      : ''
  );
  const [isLoading, setIsLoading] = useState(false);

  const switchAuthMode = (nextMode: AdminAuthMode, preserveSuccess = false) => {
    setAuthMode(nextMode);
    setError('');
    if (!preserveSuccess) {
      setSuccessNotice('');
    }
  };

  useEffect(() => {
    if (params.mode === 'register' || params.mode === 'signup') {
      setAuthMode('register');
    } else if (params.mode === 'login') {
      setAuthMode('login');
    }
  }, [params.mode]);

  useEffect(() => {
    if (params.registered === 'true') {
      setSuccessNotice('✅ Admin account created! Log in with your Email and Password.');
    }
  }, [params.registered]);

  // Live debounced username availability check in Register mode
  useEffect(() => {
    if (authMode !== 'register') return;
    const clean = regUsername.trim().toLowerCase();
    if (!clean) {
      setUsernameStatus('idle');
      setUsernameFeedback('');
      return;
    }

    if (detectSecurityThreat(clean)) {
      setUsernameStatus('invalid');
      setUsernameFeedback('Blocked unsafe characters in username.');
      return;
    }

    if (!USERNAME_REGEX.test(clean)) {
      setUsernameStatus('invalid');
      setUsernameFeedback(
        'Username must be at least 3 characters (letters, numbers, ".", "_", or "-").'
      );
      return;
    }

    let cancelled = false;
    setUsernameStatus('checking');
    setUsernameFeedback('Checking username availability...');

    const timer = setTimeout(async () => {
      try {
        const available = await checkAdminUsernameAvailable(clean);
        if (cancelled) return;
        if (available) {
          setUsernameStatus('available');
          setUsernameFeedback('Username is available.');
        } else {
          setUsernameStatus('taken');
          setUsernameFeedback(DUPLICATE_ADMIN_USERNAME_MESSAGE);
        }
      } catch {
        if (!cancelled) {
          setUsernameStatus('idle');
          setUsernameFeedback('');
        }
      }
    }, 400);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [regUsername, authMode]);

  const handleRegUsernameBlur = async () => {
    const clean = regUsername.trim().toLowerCase();
    if (!clean || !USERNAME_REGEX.test(clean) || detectSecurityThreat(clean)) {
      return;
    }
    setUsernameStatus('checking');
    setUsernameFeedback('Checking username availability...');
    try {
      const available = await checkAdminUsernameAvailable(clean);
      if (available) {
        setUsernameStatus('available');
        setUsernameFeedback('Username is available.');
      } else {
        setUsernameStatus('taken');
        setUsernameFeedback(DUPLICATE_ADMIN_USERNAME_MESSAGE);
      }
    } catch {
      setUsernameStatus('idle');
      setUsernameFeedback('');
    }
  };

  useVoiceForm('admin-login', {
    setField: (field, value) => {
      if (authMode === 'login') {
        if (field === 'username' || field === 'name' || field === 'email') setUsername(value);
        if (field === 'password') setPassword(value);
      } else {
        if (field === 'name') {
          const parts = value.split(' ');
          setFirstName(parts[0] || value);
          if (parts.length > 1) setLastName(parts.slice(1).join(' '));
        }
        if (field === 'firstName') setFirstName(value);
        if (field === 'lastName') setLastName(value);
        if (field === 'username') setRegUsername(value);
        if (field === 'email') setRegEmail(value);
        if (field === 'password') {
          setRegPassword(value);
          setConfirmPassword(value);
        }
        if (field === 'confirmPassword') setConfirmPassword(value);
      }
    },
    clear: () => {
      if (authMode === 'login') {
        setUsername('');
        setPassword('');
      } else {
        setFirstName('');
        setLastName('');
        setRegUsername('');
        setRegEmail('');
        setRegPassword('');
        setConfirmPassword('');
        setUsernameStatus('idle');
        setUsernameFeedback('');
      }
      setError('');
    },
    submit: () => {
      if (authMode === 'login') {
        handleLogin();
      } else {
        handleRegister();
      }
    },
    triggerAction: (actionName) => {
      const normalized = actionName.toLowerCase();
      if (normalized.includes('register') || normalized.includes('sign up') || normalized.includes('signup')) {
        switchAuthMode('register');
      } else if (normalized.includes('login') || normalized.includes('sign in')) {
        switchAuthMode('login');
      }
    },
  });

  // 1. Clear login fields immediately on focus
  useFocusEffect(
    useCallback(() => {
      setUsername('');
      setPassword('');
      setError('');
    }, [])
  );

  // 2. Extra Layer: Delayed Force-Clear for browser autofill on login form
  useEffect(() => {
    const timer = setTimeout(() => {
      setUsername('');
      setPassword('');
    }, 500);
    return () => clearTimeout(timer);
  }, []);

  const handleLogin = async () => {
    if (isLoading) return;
    setError('');
    if (!username || !password) {
      setError('Both fields are required.');
      return;
    }

    if (detectSecurityThreat(username)) {
      setError('Blocked unsafe characters in credentials.');
      return;
    }

    const rateCheck = await checkLoginRateLimit('admin', username);
    if (!rateCheck.allowed) {
      setError(`Too many failed attempts. Please wait ${rateCheck.remainingSeconds}s before trying again.`);
      return;
    }

    setIsLoading(true);
    try {
      const isValid = await verifyAdmin(username, password);

      if (isValid) {
        await clearFailedLoginAttempts('admin', username);
        const sessionValue = await createSecureSession('admin', username);
        await AsyncStorage.setItem('admin_session', sessionValue);
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          window.localStorage.setItem('admin_session', sessionValue);
        }
        if (isProtectedAdminRoute(params.redirect)) {
          grantAdminRouteAccess(params.redirect);
          router.replace(params.redirect);
        } else {
          router.push('/admin');
        }
      } else {
        const failInfo = await recordFailedLoginAttempt('admin', username);
        if (failInfo.locked) {
          setError(`Too many failed attempts. Locked for ${failInfo.lockoutSeconds}s for security.`);
        } else {
          setError('Invalid admin credentials.');
        }
      }
    } catch (e: any) {
      setError(e?.message || 'An error occurred during login. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleRegister = async () => {
    if (isLoading) return;
    setError('');
    setSuccessNotice('');

    const cleanFirst = firstName.trim();
    const cleanLast = lastName.trim();
    const cleanUsername = regUsername.trim().toLowerCase();
    const cleanEmail = regEmail.trim().toLowerCase();

    if (
      !cleanFirst ||
      !cleanLast ||
      !cleanUsername ||
      !cleanEmail ||
      !regPassword ||
      !confirmPassword
    ) {
      setError('Please fill in all required fields.');
      return;
    }

    if (
      detectSecurityThreat(cleanFirst) ||
      detectSecurityThreat(cleanLast) ||
      detectSecurityThreat(cleanUsername) ||
      detectSecurityThreat(cleanEmail)
    ) {
      setError('Blocked unsafe characters in registration fields.');
      return;
    }

    if (!USERNAME_REGEX.test(cleanUsername)) {
      const formatMsg =
        'Username must be at least 3 characters and contain only letters, numbers, dots, underscores, or hyphens.';
      setUsernameStatus('invalid');
      setUsernameFeedback(formatMsg);
      setError(formatMsg);
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    if (regPassword.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (regPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setIsLoading(true);
    try {
      const isAvailable = await checkAdminUsernameAvailable(cleanUsername);
      if (!isAvailable) {
        setUsernameStatus('taken');
        setUsernameFeedback(DUPLICATE_ADMIN_USERNAME_MESSAGE);
        setError(DUPLICATE_ADMIN_USERNAME_MESSAGE);
        return;
      }

      await addAdmin({
        firstName: cleanFirst,
        lastName: cleanLast,
        username: cleanUsername,
        email: cleanEmail,
        password: regPassword,
      });

      setFirstName('');
      setLastName('');
      setRegUsername('');
      setRegEmail('');
      setRegPassword('');
      setConfirmPassword('');
      setUsernameStatus('idle');
      setUsernameFeedback('');
      setUsername(cleanEmail);
      setPassword('');
      setSuccessNotice('✅ Admin account created! Log in with your Email and Password.');
      switchAuthMode('login', true);
    } catch (e: any) {
      console.error('Admin registration failed:', e);
      const message = e?.message || 'Registration failed. Please try again.';
      if (
        message.toLowerCase().includes('username') ||
        message.toLowerCase().includes('already taken')
      ) {
        setUsernameStatus('taken');
        setUsernameFeedback(DUPLICATE_ADMIN_USERNAME_MESSAGE);
        setError(DUPLICATE_ADMIN_USERNAME_MESSAGE);
      } else {
        setError(message);
      }
    } finally {
      setIsLoading(false);
    }
  };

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

            {/* Left / Right Sliding Toggle Button: Admin Login <-> Admin Register */}
            <AuthToggleSwitch
              activeSide={authMode === 'login' ? 'left' : 'right'}
              onChange={(side) => switchAuthMode(side === 'left' ? 'login' : 'register')}
              leftLabel="Login"
              rightLabel="Register"
              testID="admin-auth-toggle"
              leftTestID="admin-toggle-login"
              rightTestID="admin-toggle-register"
            />

            <View style={styles.header}>
              <Text style={styles.title}>
                {authMode === 'login' ? 'Admin Login' : 'Admin Sign-Up'}
              </Text>
              <Text style={styles.subtitle}>
                {authMode === 'login'
                  ? 'Enter your credentials to access the admin portal'
                  : 'Create a secure administrator account'}
              </Text>
            </View>

            {authMode === 'login' ? (
              <View style={styles.form}>
                {successNotice ? <Text style={styles.successText}>{successNotice}</Text> : null}
                {protectedRedirectNotice ? (
                  <Text style={styles.noticeText}>
                    {protectedRedirectNotice}
                  </Text>
                ) : null}
                {error ? <Text style={styles.errorText}>{error}</Text> : null}

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Email / Username</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Admin Email or Username"
                    value={username}
                    onChangeText={setUsername}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect={false}
                    importantForAutofill="no"
                    textContentType="none"
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Password</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Password"
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoComplete="new-password"
                    autoCorrect={false}
                    importantForAutofill="no"
                    textContentType="none"
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <TouchableOpacity
                  style={[styles.submitButton, isLoading && styles.submitButtonDisabled]}
                  onPress={handleLogin}
                  disabled={isLoading}
                >
                  {isLoading ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <Text style={styles.submitButtonText}>Submit</Text>
                  )}
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.form}>
                {error ? <Text style={styles.errorText}>{error}</Text> : null}

                <View style={styles.row}>
                  <View style={[styles.inputContainer, { flex: 1 }]}>
                    <Text style={styles.label}>FirstName</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="First Name"
                      value={firstName}
                      onChangeText={setFirstName}
                      autoCorrect={false}
                      placeholderTextColor="#A0AEC0"
                    />
                  </View>

                  <View style={[styles.inputContainer, { flex: 1 }]}>
                    <Text style={styles.label}>LastName</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="Last Name"
                      value={lastName}
                      onChangeText={setLastName}
                      autoCorrect={false}
                      placeholderTextColor="#A0AEC0"
                    />
                  </View>
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Username</Text>
                  <TextInput
                    style={[
                      styles.input,
                      (usernameStatus === 'taken' || usernameStatus === 'invalid') &&
                        styles.inputError,
                      usernameStatus === 'available' && styles.inputSuccess,
                    ]}
                    placeholder="Choose a unique username"
                    value={regUsername}
                    onChangeText={(text) => {
                      setRegUsername(text);
                      if (error) setError('');
                    }}
                    onBlur={handleRegUsernameBlur}
                    autoCapitalize="none"
                    autoCorrect={false}
                    testID="admin-login-register-username"
                    placeholderTextColor="#A0AEC0"
                  />
                  {usernameFeedback ? (
                    <Text
                      style={
                        usernameStatus === 'taken' || usernameStatus === 'invalid'
                          ? styles.fieldErrorText
                          : usernameStatus === 'available'
                            ? styles.fieldSuccessText
                            : styles.fieldCheckingText
                      }
                    >
                      {usernameFeedback}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Email</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="admin@example.com"
                    value={regEmail}
                    onChangeText={setRegEmail}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Password</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Enter password"
                    value={regPassword}
                    onChangeText={setRegPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoComplete="new-password"
                    autoCorrect={false}
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Confirm Password</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Confirm password"
                    value={confirmPassword}
                    onChangeText={setConfirmPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoComplete="new-password"
                    autoCorrect={false}
                    placeholderTextColor="#A0AEC0"
                  />
                  {confirmPassword.length > 0 && regPassword !== confirmPassword ? (
                    <Text style={styles.mismatchText}>
                      Password does not match Confirm Password
                    </Text>
                  ) : null}
                </View>

                <TouchableOpacity
                  style={[
                    styles.submitButton,
                    (isLoading || usernameStatus === 'taken') && styles.submitButtonDisabled,
                  ]}
                  onPress={handleRegister}
                  disabled={isLoading}
                >
                  {isLoading ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <Text style={styles.submitButtonText}>Register</Text>
                  )}
                </TouchableOpacity>
              </View>
            )}
          </View>

          {/* Centered Footer Section */}
          <View style={styles.footerContainer}>
            {authMode === 'login' ? (
              <>
                <Text style={styles.footerText}>New Admin? </Text>
                <TouchableOpacity onPress={() => switchAuthMode('register')}>
                  <Text style={styles.footerLink}>Register</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <Text style={styles.footerText}>Already have an admin account? </Text>
                <TouchableOpacity onPress={() => switchAuthMode('login')}>
                  <Text style={styles.footerLink}>Log In</Text>
                </TouchableOpacity>
              </>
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
    marginBottom: 20,
  },
  backText: {
    fontSize: 16,
    color: '#3182CE',
    fontWeight: '700',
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
    color: '#4A5568',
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
    gap: 6,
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
  inputError: {
    borderColor: '#E53E3E',
    backgroundColor: '#FFF5F5',
  },
  inputSuccess: {
    borderColor: '#38A169',
  },
  fieldErrorText: {
    color: '#E53E3E',
    fontSize: 12,
    fontWeight: '600',
    marginTop: -2,
  },
  fieldSuccessText: {
    color: '#2F855A',
    fontSize: 12,
    fontWeight: '600',
    marginTop: -2,
  },
  fieldCheckingText: {
    color: '#718096',
    fontSize: 12,
    marginTop: -2,
  },
  mismatchText: {
    color: '#E53E3E',
    fontSize: 12,
    marginTop: -2,
  },
  submitButton: {
    backgroundColor: '#1A365D',
    padding: 16,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 8,
    shadowColor: '#1A365D',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  submitButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  submitButtonDisabled: {
    opacity: 0.7,
  },
  errorText: {
    color: '#E53E3E',
    fontSize: 14,
    fontWeight: '500',
    backgroundColor: '#FFF5F5',
    padding: 12,
    borderRadius: 8,
    textAlign: 'center',
  },
  noticeText: {
    color: '#1A365D',
    fontSize: 14,
    fontWeight: '600',
    backgroundColor: '#EBF8FF',
    borderWidth: 1,
    borderColor: '#BEE3F8',
    padding: 12,
    borderRadius: 8,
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
  footerContainer: {
    flexDirection: 'row',
    marginTop: 28,
    justifyContent: 'center',
    alignItems: 'center',
    width: '100%',
  },
  footerText: {
    fontSize: 15,
    color: '#4A5568',
  },
  footerLink: {
    fontSize: 15,
    color: '#3182CE',
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
});
