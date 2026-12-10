import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, SafeAreaView, ScrollView, TouchableOpacity, Platform, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useActivity } from '../../../context/ActivityContext';
import HeartRateMonitor from '../../../components/HeartRateMonitor';
import { AuthToggleSwitch, ToggleSide } from '../../../components/AuthToggleSwitch';

export default function PatientFitnessTrack() {
  const router = useRouter();
  const { steps, calories, duration, isWalking, isTracking, isPocketed, toggleTracking, resetActivity, permissionStatus } = useActivity();
  const [trackingToggleSide, setTrackingToggleSide] = useState<ToggleSide>(isTracking ? 'left' : 'right');
  const [navToggleSide, setNavToggleSide] = useState<ToggleSide>('left');

  useEffect(() => {
    if (isTracking) {
      setTrackingToggleSide('left');
    }
  }, [isTracking]);

  const handleTrackingToggleChange = (side: ToggleSide) => {
    setTrackingToggleSide(side);
    if (side === 'left') {
      toggleTracking();
    } else {
      resetActivity();
    }
  };

  const handleNavToggleChange = (side: ToggleSide) => {
    setNavToggleSide(side);
    const targetRoute = side === 'left' ? '/patient/hub/pchs' : '/patient/hub/fitnessplan';
    setTimeout(() => {
      router.push(targetRoute);
    }, 150);
  };
  
  // Real-time Heart Rate State
  const [showMonitor, setShowMonitor] = useState(false);

  const maxHR = 120;

  const [stepPulse, setStepPulse] = useState(false);

  // Sync refs with state
  const [heart_bpm, setHeartBpm] = useState(75);
  const [heartRateHistory, setHeartRateHistory] = useState([65, 72, 68, 85, 92, 78, 70, 68, 75, 82]);

  // Pulse effect when steps increase
  useEffect(() => {
    if (steps > 0) {
      setStepPulse(true);
      const timer = setTimeout(() => setStepPulse(false), 200);
      return () => clearTimeout(timer);
    }
  }, [steps]);

  // Session Cleanup: None (New requirement: Persist on Stop, only reset on Reset button)
  // Removed automatic resetActivity call on unmount to enable session recovery.

  // Handle permission denials
  useEffect(() => {
    if (isTracking && permissionStatus === 'denied') {
      Alert.alert(
        "Permission Required",
        "Motion & Fitness permission is required for accurate step tracking. Please enable it in your device settings.",
        [{ text: "OK" }]
      );
    }
  }, [isTracking, permissionStatus]);

  // Logic removed: Delegated to HeartRateMonitor component

  // Logic removed: Delegated to HeartRateMonitor component

  const toggleMeasurement = () => {
    setShowMonitor(true);
  };

  const [bpmPulse, setBpmPulse] = useState(false);

  const handleMeasurementResult = (finalBpm: number) => {
    setHeartBpm(finalBpm);
    setHeartRateHistory(prev => [...prev.slice(1), finalBpm]);
    setBpmPulse(true);
    setTimeout(() => {
      setBpmPulse(false);
    }, 3000); // Pulse effect duration
  };

  const formatDuration = (s: number) => {
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${mins}m ${secs}s`;
  };

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/patient/hub');
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.headerTitleRow}>
            <TouchableOpacity style={styles.backButton} onPress={handleBack}>
              <Text style={styles.backButtonText}>←</Text>
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Fitness Track</Text>
            <View style={{ width: 40 }} />
          </View>

          <View style={styles.togglesBar}>
            <AuthToggleSwitch
              compact
              activeSide={navToggleSide}
              onChange={handleNavToggleChange}
              leftLabel="Health Status"
              rightLabel="Fitness Plan"
              leftIcon="heart-outline"
              rightIcon="clipboard-outline"
              leftColor="#3182CE"
              rightColor="#1A365D"
              containerStyle={styles.navToggle}
              testID="hub-nav-toggle"
              leftTestID="toggle-health-status"
              rightTestID="toggle-fitness-plan"
            />
          </View>
        </View>
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.centerContainer}>
        {/* Activity Summary */}
        <View style={styles.summaryCard}>
          <View style={styles.summaryHeaderRow}>
            <View style={styles.summaryTitleGroup}>
              <Text style={styles.cardTitle}>Activity Summary</Text>
              {isTracking ? (
                <View style={styles.trackingActiveIndicator}>
                  <View style={[styles.activeDot, isWalking && { backgroundColor: '#48BB78', transform: [{ scale: stepPulse ? 1.5 : 1 }] }]} />
                  <Text style={styles.activeText}>{isWalking ? 'WALKING...' : 'ACTIVE'}</Text>
                </View>
              ) : (
                <Text style={styles.pausedText}>PAUSED</Text>
              )}
            </View>

            <AuthToggleSwitch
              compact
              activeSide={trackingToggleSide}
              onChange={handleTrackingToggleChange}
              leftLabel={isTracking ? 'Stop' : 'Start'}
              rightLabel="Reset"
              leftIcon={isTracking ? 'pause-circle-outline' : 'play-circle-outline'}
              rightIcon="refresh-outline"
              leftColor={isTracking ? '#D69E2E' : '#2F855A'}
              rightColor="#E53E3E"
              containerStyle={styles.trackingToggle}
              testID="tracking-action-toggle"
              leftTestID="toggle-start-stop"
              rightTestID="toggle-reset"
            />
          </View>
          <View style={styles.summaryGrid}>
            <View style={styles.summaryItem}>
              <Text style={[styles.summaryValue, stepPulse && { color: '#48BB78', transform: [{ scale: 1.1 }] }]}>
                {steps.toLocaleString()}
              </Text>
              <Text style={styles.summaryLabel}>Steps</Text>
            </View>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryValue}>{calories}</Text>
              <Text style={styles.summaryLabel}>Calories</Text>
            </View>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryValue}>{formatDuration(duration || 0)}</Text>
              <Text style={styles.summaryLabel}>Duration</Text>
            </View>
          </View>


          {isTracking && !isPocketed && (
             <Text style={[styles.accuracyHint, { color: '#E53E3E' }]}>⚠️ Please place the phone in your pocket to accurately track steps.</Text>
          )}
          {isTracking && isPocketed && (
             <Text style={styles.accuracyHint}>Tip: Keep phone in pocket for best step accuracy</Text>
          )}
        </View>

        {/* Real-time Metrics (Graph) */}
        <Text style={styles.sectionTitle}>Real-time Metrics</Text>
        <View style={styles.graphCard}>
          <View style={styles.graphHeader}>
            <View>
              <Text style={styles.graphTitle}>Heart Rate BPM</Text>
            </View>

            <Text style={[styles.graphValue, bpmPulse && { color: '#FEB2B2', transform: [{ scale: 1.1 }] }]}>
              {heart_bpm > 0 ? heart_bpm : '--'} <Text style={styles.graphUnit}>BPM</Text>
            </Text>
          </View>
          
          <View style={styles.chartContainer}>
            {heartRateHistory.map((val, idx) => (
              <View key={idx} style={styles.barContainer}>
                <View 
                  style={[
                    styles.bar, 
                    { 
                      height: (val / maxHR) * 100,
                      backgroundColor: val > 100 ? '#F56565' : '#4299E1',
                    }
                  ]} 
                />
              </View>
            ))}
          </View>

          <View style={styles.graphFooter}>
            <TouchableOpacity 
              style={styles.measureButton} 
              onPress={toggleMeasurement}
            >
              <Text style={styles.measureButtonText}>❤️ Start Measure</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* PPG Sensor Interface (Visible when measuring) */}
        {/* PPG Sensor Interface handled by HeartRateMonitor Modal */}

        {/* Goals Meter */}
        <Text style={styles.sectionTitle}>Goals Meter</Text>
        <View style={styles.goalsCard}>
          <View style={styles.goalItem}>
            <View style={styles.goalInfo}>
              <Text style={styles.goalName}>Daily Step Target (10,000)</Text>
              <Text style={styles.goalPercent}>{Math.min(Math.round((steps / 10000) * 100), 100)}%</Text>
            </View>
            <View style={styles.meterBase}>
              <View style={[styles.meterFill, { width: `${Math.min((steps / 10000) * 100, 100)}%`, backgroundColor: '#48BB78' }]} />
            </View>
          </View>
          <View style={[styles.goalItem, { marginTop: 16 }]}>
            <View style={styles.goalInfo}>
              <Text style={styles.goalName}>Weekly Workout Goal</Text>
              <Text style={styles.goalPercent}>66%</Text>
            </View>
            <View style={styles.meterBase}>
              <View style={[styles.meterFill, { width: '66%', backgroundColor: '#3182CE' }]} />
            </View>
          </View>
        </View>

        {/* Workout Log */}
        <Text style={styles.sectionTitle}>Workout Log</Text>
        <View style={styles.logCard}>
          <View style={styles.logItem}>
            <View style={styles.logIcon}>
              <Text style={{fontSize: 20}}>🏃</Text>
            </View>
            <View style={styles.logDetails}>
              <Text style={styles.logTitle}>Morning Jog</Text>
              <Text style={styles.logMeta}>Today, 08:30 AM • 30 mins</Text>
            </View>
            <View style={styles.intensityBadge}>
              <Text style={styles.intensityText}>High</Text>
            </View>
          </View>
          <View style={styles.logDivider} />
          <View style={styles.logItem}>
            <View style={styles.logIcon}>
              <Text style={{fontSize: 20}}>🧘</Text>
            </View>
            <View style={styles.logDetails}>
              <Text style={styles.logTitle}>Evening Yoga</Text>
              <Text style={styles.logMeta}>Yesterday, 06:15 PM • 45 mins</Text>
            </View>
            <View style={[styles.intensityBadge, { backgroundColor: '#C6F6D5' }]}>
              <Text style={[styles.intensityText, { color: '#22543D' }]}>Low</Text>
            </View>
          </View>
        </View>

        <View style={{ height: 40 }} />
        </View>
      </ScrollView>

      <HeartRateMonitor 
        visible={showMonitor}
        onClose={() => setShowMonitor(false)}
        onResult={handleMeasurementResult}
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
    paddingHorizontal: 24,
    paddingVertical: 16,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  headerInner: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    gap: 14,
  },
  headerTitleRow: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  togglesBar: {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
  },
  trackingToggle: {
    width: 150,
  },
  navToggle: {
    width: 224,
  },
  headerTitle: {
    fontSize: 18,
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
  trackingActiveIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  activeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#48BB78',
  },
  activeText: {
    fontSize: 12,
    color: '#48BB78',
    fontWeight: '800',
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
  summaryCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 20,
    marginBottom: 32,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  summaryHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    rowGap: 10,
    columnGap: 12,
    marginBottom: 18,
  },
  summaryTitleGroup: {
    gap: 4,
  },
  pausedText: {
    fontSize: 11,
    color: '#A0AEC0',
    fontWeight: '700',
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#2D3748',
  },
  summaryGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  summaryItem: {
    alignItems: 'center',
  },
  summaryValue: {
    fontSize: 18,
    fontWeight: '900',
    color: '#3182CE',
  },
  summaryLabel: {
    fontSize: 12,
    color: '#718096',
    marginTop: 4,
  },
  accuracyHint: {
    fontSize: 10,
    color: '#718096',
    fontStyle: 'italic',
    marginTop: 12,
    textAlign: 'center',
    width: '100%',
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#1A365D',
    marginBottom: 16,
  },
  graphCard: {
    backgroundColor: '#1A365D',
    borderRadius: 24,
    padding: 24,
    marginBottom: 24,
  },
  graphHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 24,
  },
  graphTitle: {
    fontSize: 14,
    color: '#EBF8FF',
    fontWeight: '600',
  },
  graphValue: {
    fontSize: 28,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  graphUnit: {
    fontSize: 14,
    color: '#48BB78',
  },
  chartContainer: {
    height: 100,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    marginBottom: 20,
  },
  barContainer: {
    flex: 1,
    marginHorizontal: 4,
    height: '100%',
    justifyContent: 'flex-end',
  },
  bar: {
    borderRadius: 4,
    width: '100%',
  },
  graphFooter: {
    alignItems: 'center',
  },
  measureButton: {
    backgroundColor: '#48BB78',
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 12,
    width: '100%',
    alignItems: 'center',
  },
  stopButton: {
    backgroundColor: '#F56565',
  },
  measureButtonText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 15,
  },
  goalsCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    marginBottom: 32,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  goalItem: {
    width: '100%',
  },
  goalInfo: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  goalName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#4A5568',
  },
  goalPercent: {
    fontSize: 14,
    fontWeight: '800',
    color: '#2D3748',
  },
  meterBase: {
    height: 10,
    backgroundColor: '#EDF2F7',
    borderRadius: 5,
    overflow: 'hidden',
  },
  meterFill: {
    height: '100%',
    borderRadius: 5,
  },
  logCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 8,
    marginBottom: 32,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  logItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
  },
  logIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#F7FAFC',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  logDetails: {
    flex: 1,
  },
  logTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#2D3748',
  },
  logMeta: {
    fontSize: 12,
    color: '#718096',
    marginTop: 2,
  },
  intensityBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: '#FED7D7',
  },
  intensityText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#822727',
    textTransform: 'uppercase',
  },
  logDivider: {
    height: 1,
    backgroundColor: '#F7FAFC',
    marginHorizontal: 12,
  },
});
