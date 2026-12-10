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
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  addAdmin,
  checkAdminUsernameAvailable,
  DUPLICATE_ADMIN_USERNAME_MESSAGE,
} from '../db/db';
import { useVoiceForm } from '../hooks/useVoiceForm';
import { detectSecurityThreat } from '../services/securityService';

const USERNAME_REGEX = /^[a-z0-9._-]{3,}$/;

export default function AdminSignUp() {
  const router = useRouter();
  const params = useLocalSearchParams<{ redirect?: string }>();

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [usernameStatus, setUsernameStatus] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [usernameFeedback, setUsernameFeedback] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  // Live debounced username availability check
  useEffect(() => {
    const clean = username.trim().toLowerCase();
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
  }, [username]);

  const handleUsernameBlur = async () => {
    const clean = username.trim().toLowerCase();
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

  useVoiceForm('admin-signup', {
    setField: (field, value) => {
      if (field === 'name') {
        const parts = value.split(' ');
        setFirstName(parts[0] || value);
        if (parts.length > 1) setLastName(parts.slice(1).join(' '));
      }
      if (field === 'firstName') setFirstName(value);
      if (field === 'lastName') setLastName(value);
      if (field === 'username') setUsername(value);
      if (field === 'email') setEmail(value);
      if (field === 'password') {
        setPassword(value);
        setConfirmPassword(value);
      }
      if (field === 'confirmPassword') setConfirmPassword(value);
    },
    clear: () => {
      setFirstName('');
      setLastName('');
      setUsername('');
      setEmail('');
      setPassword('');
      setConfirmPassword('');
      setUsernameStatus('idle');
      setUsernameFeedback('');
      setError('');
    },
    submit: () => handleRegister(),
  });

  const handleRegister = async () => {
    setError('');

    const cleanFirst = firstName.trim();
    const cleanLast = lastName.trim();
    const cleanUsername = username.trim().toLowerCase();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanFirst || !cleanLast || !cleanUsername || !cleanEmail || !password || !confirmPassword) {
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

    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (password !== confirmPassword) {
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
        password,
      });

      setSuccess(true);
      setTimeout(() => {
        router.replace({
          pathname: '/admin-login',
          params: params.redirect
            ? { registered: 'true', redirect: params.redirect }
            : { registered: 'true' },
        });
      }, 1200);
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
            <TouchableOpacity style={styles.backButton} onPress={() => router.replace('/admin-login')}>
              <Text style={styles.backText}>← Back to Admin Login</Text>
            </TouchableOpacity>

            <View style={styles.header}>
              <Text style={styles.title}>Admin Sign-Up</Text>
              <Text style={styles.subtitle}>Create a secure administrator account</Text>
            </View>

            <View style={styles.form}>
              {error ? <Text style={styles.errorText}>{error}</Text> : null}
              {success ? (
                <Text style={styles.successText}>
                  Admin registered successfully! Redirecting to Admin Login...
                </Text>
              ) : null}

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
                    (usernameStatus === 'taken' || usernameStatus === 'invalid') && styles.inputError,
                    usernameStatus === 'available' && styles.inputSuccess,
                  ]}
                  placeholder="Choose a unique username"
                  value={username}
                  onChangeText={(text) => {
                    setUsername(text);
                    if (error) setError('');
                  }}
                  onBlur={handleUsernameBlur}
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID="admin-signup-username"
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
                    testID="admin-username-feedback"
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
                  value={email}
                  onChangeText={setEmail}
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
                  value={password}
                  onChangeText={setPassword}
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
                {confirmPassword.length > 0 && password !== confirmPassword ? (
                  <Text style={styles.mismatchText}>Password does not match Confirm Password</Text>
                ) : null}
              </View>

              <TouchableOpacity
                style={[
                  styles.registerButton,
                  (isLoading || usernameStatus === 'taken') && styles.registerButtonDisabled,
                ]}
                onPress={handleRegister}
                disabled={isLoading || success}
              >
                {isLoading ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.registerButtonText}>Register</Text>
                )}
              </TouchableOpacity>
            </View>

            <View style={styles.footerContainer}>
              <Text style={styles.footerText}>Already have an admin account? </Text>
              <TouchableOpacity onPress={() => router.replace('/admin-login')}>
                <Text style={styles.footerLink}>Log In</Text>
              </TouchableOpacity>
            </View>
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
    fontSize: 15,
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
  registerButton: {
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
  registerButtonDisabled: {
    opacity: 0.7,
  },
  registerButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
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
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 24,
  },
  footerText: {
    fontSize: 14,
    color: '#4A5568',
  },
  footerLink: {
    fontSize: 14,
    color: '#3182CE',
    fontWeight: '700',
  },
});
