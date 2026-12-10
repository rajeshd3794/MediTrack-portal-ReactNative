import React, { useState, useEffect, useRef } from 'react';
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
  Modal,
  Pressable,
  Animated,
  PanResponder,
  ActivityIndicator,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { addPatient, verifyPatient } from '../db/db';
import { useVoiceForm } from '../hooks/useVoiceForm';
import {
  checkLoginRateLimit,
  clearFailedLoginAttempts,
  createSecureSession,
  detectSecurityThreat,
  recordFailedLoginAttempt,
} from '../services/securityService';

type AuthMode = 'login' | 'register';

export default function Landing() {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string }>();

  const [authMode, setAuthMode] = useState<AuthMode>(
    params.mode === 'register' ? 'register' : 'login'
  );
  const [toggleTrackWidth, setToggleTrackWidth] = useState(0);
  const slideAnim = useRef(new Animated.Value(params.mode === 'register' ? 1 : 0)).current;

  // Login Form State
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  // Register Form State
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [dob, setDob] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Feedback & UI State
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [logoTapCount, setLogoTapCount] = useState(0);
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  const toggleMenu = () => setIsMenuOpen((prev) => !prev);

  const switchAuthMode = (nextMode: AuthMode, preserveSuccess = false) => {
    setAuthMode(nextMode);
    setError('');
    if (!preserveSuccess) {
      setSuccessMessage('');
    }
    Animated.spring(slideAnim, {
      toValue: nextMode === 'login' ? 0 : 1,
      tension: 75,
      friction: 11,
      useNativeDriver: false,
    }).start();
  };

  useEffect(() => {
    if (params.mode === 'register') {
      switchAuthMode('register');
    } else if (params.mode === 'login') {
      switchAuthMode('login');
    }
  }, [params.mode]);

  const swipePanResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gestureState) =>
        Math.abs(gestureState.dx) > 12 && Math.abs(gestureState.dx) > Math.abs(gestureState.dy),
      onPanResponderRelease: (_, gestureState) => {
        if (gestureState.dx > 20) {
          switchAuthMode('register');
        } else if (gestureState.dx < -20) {
          switchAuthMode('login');
        }
      },
    })
  ).current;

  useVoiceForm('landing', {
    setField: (field, value) => {
      if (authMode === 'login') {
        if (field === 'username' || field === 'name') setUsername(value);
        if (field === 'password') setPassword(value);
      } else {
        if (field === 'name' || field === 'firstName') setName(value);
        if (field === 'email') setEmail(value);
        if (field === 'dob') setDob(value);
        if (field === 'username') setRegUsername(value);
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
        setName('');
        setEmail('');
        setDob('');
        setRegUsername('');
        setRegPassword('');
        setConfirmPassword('');
      }
      setError('');
      setSuccessMessage('');
    },
    submit: () => {
      if (authMode === 'login') {
        handleLoginSubmit();
      } else {
        handleRegisterSubmit();
      }
    },
    onHamburgerMenuClick: (mode) => {
      if (mode === 'open') setIsMenuOpen(true);
      else if (mode === 'close') setIsMenuOpen(false);
      else setIsMenuOpen((prev) => !prev);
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

  const navigateTo = (path: string) => {
    setIsMenuOpen(false);
    router.push(path as any);
  };

  // Hidden admin logic
  const handleLogoTap = async () => {
    const newCount = logoTapCount + 1;
    setLogoTapCount(newCount);
    if (newCount >= 7) {
      await AsyncStorage.setItem('admin_access_token', 'dronavalli_secure_token');
      setLogoTapCount(0);
      alert('Admin Portal activated');
      router.push('/admin-login');
    }
  };

  const handleLoginSubmit = async () => {
    if (isSubmitting) return;
    setSuccessMessage('');

    if (!username || !password) {
      setError('Please enter both username and password.');
      return;
    }

    if (detectSecurityThreat(username)) {
      setError('Blocked unsafe characters in username.');
      return;
    }

    const rateCheck = await checkLoginRateLimit('patient', username);
    if (!rateCheck.allowed) {
      setError(`Too many failed attempts. Please wait ${rateCheck.remainingSeconds}s before trying again.`);
      return;
    }

    setIsSubmitting(true);
    try {
      const isValid = await verifyPatient(username, password);

      if (isValid) {
        setError('');
        await clearFailedLoginAttempts('patient', username);
        await createSecureSession('patient', username);
        await AsyncStorage.removeItem('viewing_patient_username');
        await AsyncStorage.setItem('logged_in_patient', username.trim());
        router.replace(`/patient-records/patient-info`);
      } else {
        const failInfo = await recordFailedLoginAttempt('patient', username);
        if (failInfo.locked) {
          setError(`Too many failed attempts. Locked for ${failInfo.lockoutSeconds}s for security.`);
        } else {
          setError('Invalid username or password.');
        }
      }
    } catch (e) {
      console.error('Failed to authenticate with cloud', e);
      setError('Connection error. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegisterSubmit = async () => {
    if (isSubmitting) return;
    setSuccessMessage('');

    if (!name.trim() || !regUsername.trim() || !dob.trim() || !email.trim() || !regPassword || !confirmPassword) {
      setError('Please fill in all fields to register.');
      return;
    }

    if (
      detectSecurityThreat(name) ||
      detectSecurityThreat(regUsername) ||
      detectSecurityThreat(email)
    ) {
      setError('Blocked unsafe characters in registration details.');
      return;
    }

    if (regPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    const validDomains = ['@gmail.com', '@yahoo.com', '@outlook.com'];
    const hasValidDomain = validDomains.some((domain) => email.trim().toLowerCase().endsWith(domain));
    if (!hasValidDomain) {
      setError('Email must end with @gmail.com, @yahoo.com, or @outlook.com');
      return;
    }

    setError('');
    setIsSubmitting(true);

    try {
      const registeredUsername = regUsername.trim();
      await addPatient({
        name: name.trim(),
        email: email.trim(),
        username: registeredUsername,
        password: regPassword,
        dob: dob.trim(),
        age: 30,
        condition: 'General Checkup',
        status: 'New',
        timestamp: Date.now(),
      });

      setName('');
      setEmail('');
      setDob('');
      setRegUsername('');
      setRegPassword('');
      setConfirmPassword('');
      setUsername(registeredUsername);
      setPassword('');
      setSuccessMessage('Registration successful! Log in with your new account.');
      switchAuthMode('login', true);
    } catch (e) {
      console.error('Failed to save to database', e);
      setError('Registration failed. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const thumbWidth = toggleTrackWidth > 10 ? (toggleTrackWidth - 10) / 2 : 0;
  const thumbTranslateX = slideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, thumbWidth],
  });
  const thumbBackgroundColor = slideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#1A365D', '#3182CE'],
  });

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />

      {/* Header Section */}
      <View style={styles.headerContainer}>
        <TouchableOpacity activeOpacity={1} onPress={handleLogoTap}>
          <Text style={styles.headerLogoInfo}>MediTrack</Text>
        </TouchableOpacity>
        <View style={styles.headerRightGroup}>
          <TouchableOpacity
            style={styles.hamburgerButton}
            onPress={toggleMenu}
            activeOpacity={0.7}
            accessibilityLabel="Hamburger Menu"
            testID="hamburger-menu"
          >
            <View style={styles.hamburgerLine} />
            <View style={styles.hamburgerLine} />
            <View style={styles.hamburgerLine} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Menu Modal */}
      <Modal
        visible={isMenuOpen}
        transparent={true}
        animationType="fade"
        onRequestClose={toggleMenu}
      >
        <Pressable style={styles.modalOverlay} onPress={toggleMenu}>
          <View style={styles.menuDropdown}>
            <TouchableOpacity style={styles.menuItem} onPress={() => navigateTo('/admin-login')}>
              <Text style={styles.menuItemText}>Admin</Text>
            </TouchableOpacity>
            <View style={styles.menuDivider} />
            <TouchableOpacity style={styles.menuItem} onPress={() => navigateTo('/doctor-login')}>
              <Text style={styles.menuItemText}>Doctors</Text>
            </TouchableOpacity>
            <View style={styles.menuDivider} />
            <TouchableOpacity style={styles.menuItem} onPress={() => navigateTo('/patient-auth')}>
              <Text style={styles.menuItemText}>Patients</Text>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Modal>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.keyboardView}
      >
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          {/* Centered Patient Auth Card with Left/Right Switch Toggle */}
          <View style={styles.centerCard}>
            {/* Left / Right Sliding Toggle Button */}
            <View
              style={styles.toggleTrack}
              onLayout={(e) => setToggleTrackWidth(e.nativeEvent.layout.width)}
              accessibilityRole="tablist"
              testID="auth-mode-toggle"
              {...swipePanResponder.panHandlers}
            >
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.toggleThumb,
                  thumbWidth > 0
                    ? {
                        width: thumbWidth,
                        transform: [{ translateX: thumbTranslateX }],
                        backgroundColor: thumbBackgroundColor,
                      }
                    : {
                        width: '49%',
                        left: authMode === 'login' ? 4 : '50%',
                        backgroundColor: authMode === 'login' ? '#1A365D' : '#3182CE',
                      },
                ]}
              />

              <TouchableOpacity
                style={styles.toggleOption}
                onPress={() => switchAuthMode('login')}
                activeOpacity={0.85}
                accessibilityRole="tab"
                accessibilityState={{ selected: authMode === 'login' }}
                testID="toggle-login"
              >
                <Ionicons
                  name="log-in-outline"
                  size={18}
                  color={authMode === 'login' ? '#FFFFFF' : '#4A5568'}
                />
                <Text
                  style={[
                    styles.toggleOptionText,
                    authMode === 'login' && styles.toggleOptionTextActive,
                  ]}
                >
                  Login
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.toggleOption}
                onPress={() => switchAuthMode('register')}
                activeOpacity={0.85}
                accessibilityRole="tab"
                accessibilityState={{ selected: authMode === 'register' }}
                testID="toggle-register"
              >
                <Ionicons
                  name="person-add-outline"
                  size={18}
                  color={authMode === 'register' ? '#FFFFFF' : '#4A5568'}
                />
                <Text
                  style={[
                    styles.toggleOptionText,
                    authMode === 'register' && styles.toggleOptionTextActive,
                  ]}
                >
                  Register
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.cardHeader}>
              <Text style={styles.title}>
                {authMode === 'login' ? 'Patient Login' : 'Patient Registration'}
              </Text>
              <Text style={styles.subtitle}>
                {authMode === 'login'
                  ? 'Access your medical history securely'
                  : 'Sign up to access your health records'}
              </Text>
            </View>

            {authMode === 'login' ? (
              <View style={styles.form}>
                {successMessage ? <Text style={styles.successText}>{successMessage}</Text> : null}

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Username</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="patient_doe"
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
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.forgotLinksRow}>
                  <TouchableOpacity onPress={() => router.push('/fetch-username')}>
                    <Text style={styles.linkText}>Forgot Username?</Text>
                  </TouchableOpacity>
                  <Text style={styles.linkDivider}> | </Text>
                  <TouchableOpacity onPress={() => router.push('/fetch-password')}>
                    <Text style={styles.linkText}>Forgot Password?</Text>
                  </TouchableOpacity>
                </View>

                {error ? <Text style={styles.errorText}>{error}</Text> : null}
                <TouchableOpacity
                  style={[styles.submitButton, isSubmitting && styles.submitButtonDisabled]}
                  onPress={handleLoginSubmit}
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <Text style={styles.submitButtonText}>Log In</Text>
                  )}
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.form}>
                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Full Name</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Jane Doe"
                    value={name}
                    onChangeText={setName}
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Email Address</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="patient@gmail.com"
                    value={email}
                    onChangeText={setEmail}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Date of Birth</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="MM/DD/YYYY"
                    value={dob}
                    onChangeText={setDob}
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Username</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="patient_doe"
                    value={regUsername}
                    onChangeText={setRegUsername}
                    autoCapitalize="none"
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Password</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Enter your password"
                    value={regPassword}
                    onChangeText={setRegPassword}
                    secureTextEntry
                    placeholderTextColor="#A0AEC0"
                  />
                </View>

                <View style={styles.inputContainer}>
                  <Text style={styles.label}>Confirm Password</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Confirm your password"
                    value={confirmPassword}
                    onChangeText={setConfirmPassword}
                    secureTextEntry
                    placeholderTextColor="#A0AEC0"
                  />
                  {confirmPassword.length > 0 && regPassword !== confirmPassword && (
                    <Text style={styles.mismatchText}>
                      Password does not match confirm password
                    </Text>
                  )}
                </View>

                {error ? <Text style={styles.errorText}>{error}</Text> : null}
                <TouchableOpacity
                  style={[styles.submitButton, isSubmitting && styles.submitButtonDisabled]}
                  onPress={handleRegisterSubmit}
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <Text style={styles.submitButtonText}>Register Now</Text>
                  )}
                </TouchableOpacity>
              </View>
            )}
          </View>

          {/* Footer Section */}
          <View style={styles.footerContainer}>
            {authMode === 'login' ? (
              <>
                <Text style={styles.footerText}>New to MediTrack? </Text>
                <TouchableOpacity onPress={() => switchAuthMode('register')}>
                  <Text style={styles.footerLink}>Register Now</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <Text style={styles.footerText}>Already have an account? </Text>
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
  headerContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingTop: Platform.OS === 'android' ? 40 : 16,
    paddingBottom: 16,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  headerLogoInfo: {
    fontSize: 32,
    fontWeight: '800',
    color: '#000000',
    letterSpacing: -0.5,
  },
  headerRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  hamburgerButton: {
    padding: 8,
    backgroundColor: '#F7FAFC',
    borderRadius: 8,
    gap: 4,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  hamburgerLine: {
    width: 20,
    height: 2,
    backgroundColor: '#1A365D',
    borderRadius: 1,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.1)',
    justifyContent: 'flex-start',
    alignItems: 'flex-end',
  },
  menuDropdown: {
    marginTop: Platform.OS === 'android' ? 100 : 70,
    marginRight: 24,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    width: 180,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.1,
    shadowRadius: 20,
    elevation: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  menuItem: {
    padding: 16,
    width: '100%',
  },
  menuItemText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#2D3748',
  },
  menuDivider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    width: '100%',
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
    maxWidth: 440,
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
  toggleTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    position: 'relative',
    backgroundColor: '#EDF2F7',
    borderRadius: 999,
    padding: 4,
    height: 52,
    marginBottom: 28,
    borderWidth: 1,
    borderColor: '#CBD5E0',
    overflow: 'hidden',
  },
  toggleThumb: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    left: 4,
    borderRadius: 999,
    shadowColor: '#1A365D',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.22,
    shadowRadius: 6,
    elevation: 4,
  },
  toggleOption: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: '100%',
    zIndex: 1,
  },
  toggleOptionText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#4A5568',
  },
  toggleOptionTextActive: {
    color: '#FFFFFF',
  },
  cardHeader: {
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
    padding: 16,
    fontSize: 16,
    color: '#2D3748',
  },
  forgotLinksRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    marginTop: -6,
  },
  linkDivider: {
    color: '#CBD5E0',
    fontSize: 14,
    marginHorizontal: 4,
  },
  linkText: {
    color: '#3182CE',
    fontSize: 14,
    fontWeight: '600',
  },
  submitButton: {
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
  submitButtonDisabled: {
    opacity: 0.7,
  },
  submitButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  errorText: {
    color: '#E53E3E',
    backgroundColor: '#FFF5F5',
    padding: 12,
    borderRadius: 8,
    marginBottom: 4,
    fontWeight: '500',
    fontSize: 14,
    textAlign: 'center',
  },
  successText: {
    color: '#22543D',
    backgroundColor: '#F0FFF4',
    borderWidth: 1,
    borderColor: '#9AE6B4',
    padding: 12,
    borderRadius: 8,
    fontWeight: '600',
    fontSize: 14,
    textAlign: 'center',
  },
  mismatchText: {
    color: '#E53E3E',
    fontSize: 12,
    marginTop: -4,
  },
  footerContainer: {
    flexDirection: 'row',
    marginTop: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },
  footerText: {
    fontSize: 15,
    color: '#4A5568',
  },
  footerLink: {
    fontSize: 15,
    color: '#3182CE',
    fontWeight: '700',
  },
});
