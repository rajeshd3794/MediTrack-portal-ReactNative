import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  ScrollView,
  TouchableOpacity,
  Platform,
  Modal,
  Pressable,
  Animated,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getPatientByUsername, Patient } from '../../../db/db';
import { useActivity } from '../../../context/ActivityContext';
import { saveHeartRate, initHealthServices } from '../../../services/healthService';
import HeartRateMonitor from '../../../components/HeartRateMonitor';
import { useVoiceForm } from '../../../hooks/useVoiceForm';

export default function PatientHub() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const { steps, calories } = useActivity();
  const [patient, setPatient] = useState<Patient | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isNutritionExpanded, setIsNutritionExpanded] = useState(false);
  const [isWorkoutExpanded, setIsWorkoutExpanded] = useState(false);

  // Heart Rate Features
  const [isMeasuring, setIsMeasuring] = useState(false);
  const [bpm, setBpm] = useState<number | null>(null);

  // Toggle button animation (0 = closed, 1 = open)
  const menuToggleAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.spring(menuToggleAnim, {
      toValue: isMenuOpen ? 1 : 0,
      tension: 80,
      friction: 11,
      useNativeDriver: false,
    }).start();
  }, [isMenuOpen, menuToggleAnim]);

  useVoiceForm('patient-hub', {
    onHamburgerMenuClick: (mode) => {
      if (mode === 'open') setIsMenuOpen(true);
      else if (mode === 'close') setIsMenuOpen(false);
      else setIsMenuOpen((prev) => !prev);
    },
    triggerAction: (action) => {
      if (action === 'START_MEASURE') setIsMeasuring(true);
      if (action === 'OPEN_MENU') setIsMenuOpen(true);
      if (action === 'CLOSE_MENU') setIsMenuOpen(false);
      if (action === 'TOGGLE_MENU') setIsMenuOpen((prev) => !prev);
      if (action === 'TOGGLE_NUTRITION') setIsNutritionExpanded((prev) => !prev);
      if (action === 'TOGGLE_WORKOUT') setIsWorkoutExpanded((prev) => !prev);
    },
  });

  useEffect(() => {
    const fetchPatientData = async () => {
      try {
        const storedUsername = await AsyncStorage.getItem('logged_in_patient');
        const username =
          storedUsername || (params.patient as string) || (params.name as string) || 'patient';

        const data = await getPatientByUsername(username);
        if (data) {
          setPatient(data);
        }
      } catch (e) {
        console.error('Failed to fetch patient data for Hub', e);
      } finally {
        setLoading(false);
      }
    };
    fetchPatientData();
    initHealthServices();
  }, [params.patient, params.name]);

  const toggleMenu = () => setIsMenuOpen((prev) => !prev);

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/patient-records/patient-info');
    }
  };

  const toggleTrackBg = menuToggleAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#EDF2F7', '#1A365D'],
  });
  const toggleBorderColor = menuToggleAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#CBD5E0', '#1A365D'],
  });
  const toggleKnobBg = menuToggleAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#FFFFFF', '#3182CE'],
  });

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <Text>Loading Hub...</Text>
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />

      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerInner}>
          <TouchableOpacity style={styles.backButton} onPress={handleBack}>
            <Text style={styles.backButtonText}>←</Text>
          </TouchableOpacity>
          <View style={styles.headerTitleGroup}>
            <Text style={styles.welcomeText}>Patient Portal</Text>
            <Text style={styles.patientName}>{patient?.name || 'User'}'s Hub</Text>
          </View>

          {/* Toggle Button with Existing Hamburger Menu Icon + Menu Text inside */}
          <TouchableOpacity
            onPress={toggleMenu}
            activeOpacity={0.85}
            accessibilityRole="switch"
            accessibilityLabel="Menu Toggle Button"
            accessibilityState={{ checked: isMenuOpen }}
            testID="hamburger-menu"
          >
            <Animated.View
              style={[
                styles.menuToggleTrack,
                {
                  backgroundColor: toggleTrackBg,
                  borderColor: toggleBorderColor,
                },
              ]}
            >
              <Animated.View
                style={[
                  styles.menuToggleKnob,
                  { backgroundColor: toggleKnobBg },
                ]}
                testID="hamburger-menu-icon"
              >
                <View
                  style={[
                    styles.hamburgerLine,
                    isMenuOpen && styles.hamburgerLineActive,
                  ]}
                />
                <View
                  style={[
                    styles.hamburgerLine,
                    isMenuOpen && styles.hamburgerLineActive,
                  ]}
                />
                <View
                  style={[
                    styles.hamburgerLine,
                    isMenuOpen && styles.hamburgerLineActive,
                  ]}
                />
              </Animated.View>
              <Text
                style={[
                  styles.menuToggleText,
                  isMenuOpen && styles.menuToggleTextActive,
                ]}
                testID="menu-toggle-text"
              >
                Menu
              </Text>
            </Animated.View>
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
          <View style={styles.modalDropdownAnchor}>
            <View style={styles.menuDropdown} testID="hub-menu-dropdown">
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  toggleMenu();
                  router.push('/patient/hub/pchs');
                }}
              >
                <Text style={styles.menuItemText}>🩺 Patient Current health status</Text>
              </TouchableOpacity>
              <View style={styles.menuDivider} />
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  toggleMenu();
                  router.push('/patient/hub/fitnessplan');
                }}
              >
                <Text style={styles.menuItemText}>📋 Patient fitness plan</Text>
              </TouchableOpacity>
              <View style={styles.menuDivider} />
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  toggleMenu();
                  router.push('/patient/hub/fitnesstrack');
                }}
              >
                <Text style={styles.menuItemText}>🏃 Patient fitness track</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Pressable>
      </Modal>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.centerContainer}>
          {/* Hub Overview */}
          <View style={styles.overviewCard}>
            <Text style={styles.cardTitle}>Daily Overview</Text>
            <Text style={styles.cardSubtitle}>Your health and fitness goals for today.</Text>

            <View style={styles.statsGrid}>
              <View style={styles.statBox}>
                <Text style={styles.statEmoji}>❤️</Text>
                <Text style={styles.statValue}>{patient?.status || 'Stable'}</Text>
                <Text style={styles.statLabel}>Health Status</Text>
              </View>
              <View style={styles.statBox}>
                <Text style={styles.statEmoji}>🔥</Text>
                <Text style={styles.statValue}>{calories}</Text>
                <Text style={styles.statLabel}>Calories</Text>
              </View>
              <View style={styles.statBox}>
                <Text style={styles.statEmoji}>👣</Text>
                <Text style={styles.statValue}>{steps.toLocaleString()}</Text>
                <Text style={styles.statLabel}>Steps</Text>
              </View>
            </View>
          </View>

          {/* Real-time Metrics Section */}
          <Text style={styles.sectionTitle}>Real-time Metrics</Text>
          <View style={styles.metricsCard}>
            <View style={styles.metricRow}>
              <View style={styles.metricInfo}>
                <Text style={styles.metricLabel}>Heart Rate</Text>
                <Text style={styles.metricValue}>{bpm ? `${bpm} BPM` : '--'}</Text>
              </View>
              <TouchableOpacity
                style={styles.measureBtn}
                onPress={() => setIsMeasuring(true)}
              >
                <Text style={styles.measureBtnText}>Start Measure</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.metricsFooter}>
              <Text style={styles.footerText}>Live accurate tracking with flash light</Text>
            </View>
          </View>

          {/* Conditional Wellness Section for Critical Patients */}
          {patient?.status === 'Critical' && (
            <>
              <Text style={styles.sectionTitle}>Critical Care Wellness</Text>

              <TouchableOpacity
                style={styles.actionCard}
                onPress={() => setIsNutritionExpanded(!isNutritionExpanded)}
                activeOpacity={0.8}
              >
                <View style={styles.actionIconContainer}>
                  <Text style={styles.actionEmoji}>🍎</Text>
                </View>
                <View style={styles.actionTextContainer}>
                  <Text style={styles.actionTitle}>Nutrition Plan</Text>
                  <Text style={styles.actionDesc}>
                    {isNutritionExpanded ? 'Hide details' : 'View your personalized diet chart'}
                  </Text>
                </View>
                <Text
                  style={[
                    styles.actionArrow,
                    { transform: [{ rotate: isNutritionExpanded ? '90deg' : '0deg' }] },
                  ]}
                >
                  →
                </Text>
              </TouchableOpacity>

              {isNutritionExpanded && (
                <View style={styles.expandedContent}>
                  <View style={styles.planItem}>
                    <Text style={styles.planDot}>•</Text>
                    <Text style={styles.planText}>
                      High-protein, low-sodium breakfast (Oatmeal with berries)
                    </Text>
                  </View>
                  <View style={styles.planItem}>
                    <Text style={styles.planDot}>•</Text>
                    <Text style={styles.planText}>
                      Leafy green salad with grilled chicken and olive oil
                    </Text>
                  </View>
                  <View style={styles.planItem}>
                    <Text style={styles.planDot}>•</Text>
                    <Text style={styles.planText}>
                      Evening snack: Handful of walnuts and 1 apple
                    </Text>
                  </View>
                  <View style={styles.planItem}>
                    <Text style={styles.planDot}>•</Text>
                    <Text style={styles.planText}>
                      Hydration: Minimum 2.5 liters of water daily
                    </Text>
                  </View>
                </View>
              )}

              <TouchableOpacity
                style={styles.actionCard}
                onPress={() => setIsWorkoutExpanded(!isWorkoutExpanded)}
                activeOpacity={0.8}
              >
                <View style={styles.actionIconContainer}>
                  <Text style={styles.actionEmoji}>🧘</Text>
                </View>
                <View style={styles.actionTextContainer}>
                  <Text style={styles.actionTitle}>Workout Routine</Text>
                  <Text style={styles.actionDesc}>
                    {isWorkoutExpanded ? 'Hide details' : 'Strength training and cardio'}
                  </Text>
                </View>
                <Text
                  style={[
                    styles.actionArrow,
                    { transform: [{ rotate: isWorkoutExpanded ? '90deg' : '0deg' }] },
                  ]}
                >
                  →
                </Text>
              </TouchableOpacity>

              {isWorkoutExpanded && (
                <View style={styles.expandedContent}>
                  <View style={styles.planItem}>
                    <Text style={styles.planDot}>•</Text>
                    <Text style={styles.planText}>15 mins low-impact morning stretches</Text>
                  </View>
                  <View style={styles.planItem}>
                    <Text style={styles.planDot}>•</Text>
                    <Text style={styles.planText}>
                      20 mins light aerobic walk (maintain {'<'} 100 BPM)
                    </Text>
                  </View>
                  <View style={styles.planItem}>
                    <Text style={styles.planDot}>•</Text>
                    <Text style={styles.planText}>
                      Breathing exercises (3 sets of 5 mins each)
                    </Text>
                  </View>
                  <View style={styles.planItem}>
                    <Text style={styles.planDot}>•</Text>
                    <Text style={styles.planText}>Avoid heavy lifting until next review</Text>
                  </View>
                </View>
              )}
            </>
          )}

          {/* Global Wellness */}
          {patient?.status !== 'Critical' && (
            <>
              <Text style={styles.sectionTitle}>My Wellness</Text>
              <TouchableOpacity style={styles.actionCard}>
                <View style={styles.actionIconContainer}>
                  <Text style={styles.actionEmoji}>🏥</Text>
                </View>
                <View style={styles.actionTextContainer}>
                  <Text style={styles.actionTitle}>Standard Health Tips</Text>
                  <Text style={styles.actionDesc}>General wellness guidelines</Text>
                </View>
                <Text style={styles.actionArrow}>→</Text>
              </TouchableOpacity>
            </>
          )}

          <View style={{ height: 40 }} />
        </View>
      </ScrollView>

      <HeartRateMonitor
        visible={isMeasuring}
        onClose={() => setIsMeasuring(false)}
        onResult={(val) => {
          setBpm(val);
          saveHeartRate(val);
        }}
      />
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
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    paddingHorizontal: 24,
    paddingBottom: 16,
    paddingTop: 16,
  },
  headerInner: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerTitleGroup: {
    flex: 1,
    marginLeft: 16,
    marginRight: 12,
  },
  welcomeText: {
    fontSize: 14,
    color: '#718096',
    fontWeight: '500',
  },
  patientName: {
    fontSize: 22,
    fontWeight: '800',
    color: '#1A365D',
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#EDF2F7',
    justifyContent: 'center',
    alignItems: 'center',
  },
  backButtonText: {
    fontSize: 24,
    color: '#1A365D',
    fontWeight: '700',
  },
  menuToggleTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 999,
    borderWidth: 1.5,
    paddingVertical: 4,
    paddingLeft: 4,
    paddingRight: 14,
    gap: 8,
    shadowColor: '#1A365D',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
  },
  menuToggleKnob: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 3.5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.12,
    shadowRadius: 3,
    elevation: 2,
  },
  hamburgerLine: {
    width: 16,
    height: 2,
    backgroundColor: '#1A365D',
    borderRadius: 1,
  },
  hamburgerLineActive: {
    backgroundColor: '#FFFFFF',
  },
  menuToggleText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1A365D',
  },
  menuToggleTextActive: {
    color: '#FFFFFF',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.12)',
    justifyContent: 'flex-start',
    alignItems: 'center',
  },
  modalDropdownAnchor: {
    width: '100%',
    maxWidth: 768,
    alignItems: 'flex-end',
    paddingRight: 24,
  },
  menuDropdown: {
    marginTop: Platform.OS === 'web' ? 76 : 104,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    width: 280,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 8,
  },
  menuItem: {
    padding: 16,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
  },
  menuItemText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#2D3748',
  },
  menuDivider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    marginVertical: 2,
    marginHorizontal: 16,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    padding: 24,
    alignItems: 'center',
  },
  centerContainer: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  overviewCard: {
    backgroundColor: '#3182CE',
    borderRadius: 20,
    padding: 24,
    marginBottom: 32,
    shadowColor: '#3182CE',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.3,
    shadowRadius: 12,
    elevation: 6,
  },
  cardTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#FFFFFF',
    marginBottom: 4,
  },
  cardSubtitle: {
    fontSize: 14,
    color: '#EBF8FF',
    marginBottom: 20,
  },
  statsGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  statBox: {
    flex: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    borderRadius: 16,
    padding: 12,
    alignItems: 'center',
  },
  statEmoji: {
    fontSize: 20,
    marginBottom: 4,
  },
  statValue: {
    fontSize: 16,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  statLabel: {
    fontSize: 10,
    color: '#EBF8FF',
    fontWeight: '600',
    marginTop: 2,
    textAlign: 'center',
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#2D3748',
    marginBottom: 16,
  },
  actionCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  actionIconContainer: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: '#F7FAFC',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 16,
  },
  actionEmoji: {
    fontSize: 24,
  },
  actionTextContainer: {
    flex: 1,
  },
  actionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#2D3748',
  },
  actionDesc: {
    fontSize: 12,
    color: '#718096',
    marginTop: 2,
  },
  actionArrow: {
    fontSize: 18,
    color: '#CBD5E0',
    fontWeight: '700',
  },
  expandedContent: {
    backgroundColor: '#FFFFFF',
    padding: 16,
    borderRadius: 12,
    marginTop: -8,
    marginBottom: 16,
    marginLeft: 32,
    borderLeftWidth: 2,
    borderLeftColor: '#3182CE',
  },
  planItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  planDot: {
    fontSize: 18,
    color: '#3182CE',
    marginRight: 8,
    lineHeight: 20,
  },
  planText: {
    fontSize: 14,
    color: '#4A5568',
    flex: 1,
    lineHeight: 20,
  },
  metricsCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    marginBottom: 24,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 10,
    elevation: 3,
  },
  metricRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  metricInfo: {
    flex: 1,
  },
  metricLabel: {
    fontSize: 14,
    color: '#718096',
    fontWeight: '600',
    marginBottom: 4,
  },
  metricValue: {
    fontSize: 28,
    fontWeight: '800',
    color: '#2D3748',
  },
  measureBtn: {
    backgroundColor: '#EDF2F7',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  measureBtnText: {
    color: '#3182CE',
    fontWeight: '700',
    fontSize: 14,
  },
  metricsFooter: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#F7FAFC',
  },
  footerText: {
    fontSize: 12,
    color: '#A0AEC0',
    fontStyle: 'italic',
  },
});
