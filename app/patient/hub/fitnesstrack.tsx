import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  ScrollView,
  TouchableOpacity,
  Platform,
  Alert,
} from 'react-native';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useActivity } from '../../../context/ActivityContext';
import HeartRateMonitor from '../../../components/HeartRateMonitor';
import { AuthToggleSwitch, ToggleSide } from '../../../components/AuthToggleSwitch';
import { SegmentedControl, SegmentedOption } from '../../../components/SegmentedControl';
import { HealthStatusContent } from '../../../components/HealthStatusContent';
import { FitnessPlanContent } from '../../../components/FitnessPlanContent';

type HubTabKey = 'track' | 'pchs' | 'plan';
type InsightSectionKey = 'summary' | 'heart' | 'goals' | 'workouts';
type WorkoutIntensityKey = 'all' | 'high' | 'low';

interface WorkoutItem {
  id: string;
  icon: string;
  title: string;
  meta: string;
  intensity: 'high' | 'low';
}

const HUB_NAV_OPTIONS: SegmentedOption<HubTabKey>[] = [
  { key: 'track', label: '🏃 Fitness Track', testID: 'hub-seg-track' },
  { key: 'pchs', label: '🩺 Health Status', testID: 'hub-seg-pchs' },
  { key: 'plan', label: '📋 Fitness Plan', testID: 'hub-seg-plan' },
];

const INSIGHT_OPTIONS: SegmentedOption<InsightSectionKey>[] = [
  { key: 'summary', label: 'Activity Summary', testID: 'insight-seg-summary' },
  { key: 'heart', label: 'Heart Rate', testID: 'insight-seg-heart' },
  { key: 'goals', label: 'Goals', testID: 'insight-seg-goals' },
  { key: 'workouts', label: 'Workouts', testID: 'insight-seg-workouts' },
];

const INTENSITY_OPTIONS: SegmentedOption<WorkoutIntensityKey>[] = [
  { key: 'all', label: 'All', testID: 'intensity-seg-all' },
  { key: 'high', label: 'High', testID: 'intensity-seg-high' },
  { key: 'low', label: 'Low', testID: 'intensity-seg-low' },
];

const WORKOUT_LOG: WorkoutItem[] = [
  { id: '1', icon: '🏃', title: 'Morning Jog', meta: 'Today, 08:30 AM • 30 mins', intensity: 'high' },
  { id: '2', icon: '🧘', title: 'Evening Yoga', meta: 'Yesterday, 06:15 PM • 45 mins', intensity: 'low' },
  { id: '3', icon: '🚴', title: 'Interval Cycling', meta: '2 days ago • 25 mins', intensity: 'high' },
  { id: '4', icon: '🚶', title: 'Recovery Walk', meta: '3 days ago • 20 mins', intensity: 'low' },
];

export default function PatientFitnessTrack() {
  const router = useRouter();
  const {
    steps,
    calories,
    duration,
    isWalking,
    isTracking,
    isPocketed,
    toggleTracking,
    resetActivity,
    permissionStatus,
  } = useActivity();

  const [hubTab, setHubTab] = useState<HubTabKey>('track');
  const [activeInsight, setActiveInsight] = useState<InsightSectionKey>('summary');
  const [intensityFilter, setIntensityFilter] = useState<WorkoutIntensityKey>('all');
  const [trackingToggleSide, setTrackingToggleSide] = useState<ToggleSide>(
    isTracking ? 'left' : 'right'
  );

  // Real-time Heart Rate State
  const [showMonitor, setShowMonitor] = useState(false);
  const [stepPulse, setStepPulse] = useState(false);
  const [bpmPulse, setBpmPulse] = useState(false);
  const [heartBpm, setHeartBpm] = useState(76);
  const [heartRateHistory, setHeartRateHistory] = useState([68, 74, 71, 86, 94, 80, 72, 70, 78, 76]);

  const maxHR = 125;

  useEffect(() => {
    if (isTracking) {
      setTrackingToggleSide('left');
    }
  }, [isTracking]);

  useEffect(() => {
    if (steps > 0) {
      setStepPulse(true);
      const timer = setTimeout(() => setStepPulse(false), 200);
      return () => clearTimeout(timer);
    }
  }, [steps]);

  useEffect(() => {
    if (isTracking && permissionStatus === 'denied') {
      Alert.alert(
        'Permission Required',
        'Motion & Fitness permission is required for accurate step tracking. Please enable it in your device settings.',
        [{ text: 'OK' }]
      );
    }
  }, [isTracking, permissionStatus]);

  // Switch page view in-place while preserving the /patient/hub/fitnesstrack URL
  const handleHubTabSelect = (key: HubTabKey) => {
    setHubTab(key);
  };

  const activeHeaderTitle =
    hubTab === 'pchs'
      ? 'Current Health Status'
      : hubTab === 'plan'
        ? 'Fitness Plan'
        : 'Fitness Track';

  const handleTrackingToggleChange = (side: ToggleSide) => {
    setTrackingToggleSide(side);
    if (side === 'left') {
      toggleTracking();
    } else {
      resetActivity();
    }
  };

  const handleMeasurementResult = (finalBpm: number) => {
    setHeartBpm(finalBpm);
    setHeartRateHistory((prev) => [...prev.slice(1), finalBpm]);
    setBpmPulse(true);
    setTimeout(() => setBpmPulse(false), 3000);
  };

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/patient/hub');
    }
  };

  const formatDuration = (s: number) => {
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${mins}m ${secs}s`;
  };

  const stepGoalPercent = Math.min(Math.round((steps / 10000) * 100), 100);
  const calorieGoalPercent = Math.min(Math.round((calories / 500) * 100), 100);
  const filteredWorkouts = WORKOUT_LOG.filter(
    (item) => intensityFilter === 'all' || item.intensity === intensityFilter
  );

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />

      {/* Header with Centered Title (no PAUSED pill) + Hub Navigation Segmented Control */}
      <View style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.headerTitleRow}>
            <TouchableOpacity style={styles.backButton} onPress={handleBack}>
              <Text style={styles.backButtonText}>←</Text>
            </TouchableOpacity>

            <View style={styles.headerCenterTitle}>
              <Text style={styles.headerTitle}>{activeHeaderTitle}</Text>
              <Text style={styles.headerSubtitle}>MediTrack Patient Hub</Text>
            </View>

            <View style={{ width: 40 }} />
          </View>

          <View style={styles.hubSegWrapper}>
            <SegmentedControl
              options={HUB_NAV_OPTIONS}
              selectedKey={hubTab}
              onSelect={handleHubTabSelect}
              activeColor="#1A365D"
              compact
              fullWidth
              containerStyle={styles.hubSegContainer}
              testID="hub-nav-segmented"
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
          {hubTab === 'pchs' ? (
            <HealthStatusContent />
          ) : hubTab === 'plan' ? (
            <FitnessPlanContent />
          ) : (
            <>
              {/* Activity Insights Segmented Bar (Activity Summary | Heart Rate | Goals | Workouts) */}
              <View style={styles.insightsBar}>
            <Text style={styles.insightsLabel}>ACTIVITY INSIGHTS</Text>
            <SegmentedControl
              options={INSIGHT_OPTIONS}
              selectedKey={activeInsight}
              onSelect={setActiveInsight}
              activeColor="#3182CE"
              compact
              scrollable
              testID="activity-insights-segmented"
            />
          </View>

          {/* Segment 1: Activity Summary (Default) */}
          {activeInsight === 'summary' && (
            <View style={styles.card} testID="panel-summary">
              <View style={styles.summaryHeaderRow}>
                <View style={styles.summaryTitleGroup}>
                  <Text style={styles.cardTitle}>Activity Summary</Text>
                  {isTracking ? (
                    <View style={styles.trackingActiveIndicator}>
                      <View
                        style={[
                          styles.activeDot,
                          isWalking && {
                            backgroundColor: '#48BB78',
                            transform: [{ scale: stepPulse ? 1.45 : 1 }],
                          },
                        ]}
                      />
                      <Text style={styles.activeText}>
                        {isWalking ? 'WALKING — Tracking steps live' : 'ACTIVE — Tracking live'}
                      </Text>
                    </View>
                  ) : (
                    <View style={styles.trackingActiveIndicator}>
                      <View style={styles.pausedDot} />
                      <Text style={styles.pausedText}>PAUSED — Ready to track</Text>
                    </View>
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
                <View style={styles.kpiTile}>
                  <Text
                    style={[
                      styles.summaryValue,
                      stepPulse && { color: '#48BB78', transform: [{ scale: 1.08 }] },
                    ]}
                  >
                    {steps.toLocaleString()}
                  </Text>
                  <Text style={styles.summaryLabel}>Steps</Text>
                </View>
                <View style={styles.kpiTile}>
                  <Text style={styles.summaryValue}>{calories}</Text>
                  <Text style={styles.summaryLabel}>Calories</Text>
                </View>
                <View style={styles.kpiTile}>
                  <Text style={styles.summaryValue}>{formatDuration(duration || 0)}</Text>
                  <Text style={styles.summaryLabel}>Duration</Text>
                </View>
              </View>

              {isTracking && !isPocketed && (
                <Text style={[styles.accuracyHint, { color: '#E53E3E' }]}>
                  ⚠️ Please place the phone in your pocket to accurately track steps.
                </Text>
              )}
              {isTracking && isPocketed && (
                <Text style={styles.accuracyHint}>
                  Tip: Keep phone in pocket for best step accuracy
                </Text>
              )}
            </View>
          )}

          {/* Segment 2: Heart Rate */}
          {activeInsight === 'heart' && (
            <View style={styles.card} testID="panel-heart">
              <View style={styles.cardHeaderRow}>
                <View>
                  <Text style={styles.cardTitle}>Heart Rate BPM</Text>
                  <Text style={styles.cardSubtitle}>Last 10 pulse readings</Text>
                </View>
                <Text
                  style={[
                    styles.bpmValue,
                    bpmPulse && { color: '#38A169', transform: [{ scale: 1.08 }] },
                  ]}
                >
                  {heartBpm > 0 ? heartBpm : '--'}{' '}
                  <Text style={styles.bpmUnit}>BPM</Text>
                </Text>
              </View>

              <View style={styles.chartContainer}>
                {heartRateHistory.map((val, idx) => {
                  const isLatest = idx === heartRateHistory.length - 1;
                  const barHeight = Math.max(16, Math.min(100, (val / maxHR) * 100));
                  const barColor =
                    val > 100 ? '#E53E3E' : isLatest ? '#38A169' : '#3182CE';
                  return (
                    <View key={idx} style={styles.barContainer}>
                      <Text style={styles.barValueLabel}>{val}</Text>
                      <View
                        style={[
                          styles.bar,
                          {
                            height: barHeight,
                            backgroundColor: barColor,
                          },
                        ]}
                      />
                    </View>
                  );
                })}
              </View>

              <View style={styles.heartFooterRow}>
                <Text style={styles.heartHintText}>
                  {heartBpm > 100
                    ? `Elevated pulse detected (${heartBpm} BPM)`
                    : 'Normal resting zone (60–100 BPM)'}
                </Text>
                <TouchableOpacity
                  style={styles.measureButton}
                  onPress={() => setShowMonitor(true)}
                  activeOpacity={0.85}
                >
                  <Text style={styles.measureButtonText}>♥ Start Measure</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* Segment 3: Goals */}
          {activeInsight === 'goals' && (
            <View style={styles.card} testID="panel-goals">
              <View style={styles.cardHeaderRow}>
                <Text style={styles.cardTitle}>Goals Meter</Text>
                <Text style={styles.cardSubtitle}>Daily & Weekly Targets</Text>
              </View>

              <View style={styles.goalsList}>
                <View style={styles.goalItem}>
                  <View style={styles.goalInfo}>
                    <Text style={styles.goalName}>Daily Step Target (10,000)</Text>
                    <Text style={styles.goalPercent}>{stepGoalPercent}%</Text>
                  </View>
                  <View style={styles.meterBase}>
                    <View
                      style={[
                        styles.meterFill,
                        { width: `${stepGoalPercent}%`, backgroundColor: '#48BB78' },
                      ]}
                    />
                  </View>
                </View>

                <View style={styles.goalItem}>
                  <View style={styles.goalInfo}>
                    <Text style={styles.goalName}>Weekly Workout Goal (4 / 6)</Text>
                    <Text style={styles.goalPercent}>66%</Text>
                  </View>
                  <View style={styles.meterBase}>
                    <View
                      style={[styles.meterFill, { width: '66%', backgroundColor: '#3182CE' }]}
                    />
                  </View>
                </View>

                <View style={styles.goalItem}>
                  <View style={styles.goalInfo}>
                    <Text style={styles.goalName}>Active Calorie Burn (500 kcal)</Text>
                    <Text style={styles.goalPercent}>{calorieGoalPercent}%</Text>
                  </View>
                  <View style={styles.meterBase}>
                    <View
                      style={[
                        styles.meterFill,
                        { width: `${calorieGoalPercent}%`, backgroundColor: '#ED8936' },
                      ]}
                    />
                  </View>
                </View>
              </View>
            </View>
          )}

          {/* Segment 4: Workouts */}
          {activeInsight === 'workouts' && (
            <View style={styles.card} testID="panel-workouts">
              <View style={styles.workoutHeaderRow}>
                <Text style={styles.cardTitle}>Workout Log</Text>
                <SegmentedControl
                  options={INTENSITY_OPTIONS}
                  selectedKey={intensityFilter}
                  onSelect={setIntensityFilter}
                  activeColor="#1A365D"
                  compact
                  testID="workout-intensity-segmented"
                />
              </View>

              <View style={styles.logList}>
                {filteredWorkouts.map((item, idx) => (
                  <React.Fragment key={item.id}>
                    {idx > 0 && <View style={styles.logDivider} />}
                    <View style={styles.logItem}>
                      <View style={styles.logIcon}>
                        <Text style={{ fontSize: 20 }}>{item.icon}</Text>
                      </View>
                      <View style={styles.logDetails}>
                        <Text style={styles.logTitle}>{item.title}</Text>
                        <Text style={styles.logMeta}>{item.meta}</Text>
                      </View>
                      <View
                        style={[
                          styles.intensityBadge,
                          item.intensity === 'low' && styles.intensityBadgeLow,
                        ]}
                      >
                        <Text
                          style={[
                            styles.intensityText,
                            item.intensity === 'low' && styles.intensityTextLow,
                          ]}
                        >
                          {item.intensity}
                        </Text>
                      </View>
                    </View>
                  </React.Fragment>
                ))}
              </View>
            </View>
          )}
            </>
          )}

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
    paddingHorizontal: 20,
    paddingVertical: 14,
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
  headerCenterTitle: {
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#1A365D',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#718096',
    fontWeight: '500',
    marginTop: 1,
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
    fontSize: 22,
    color: '#1A365D',
    fontWeight: '700',
  },
  hubSegWrapper: {
    width: '100%',
    alignItems: 'center',
  },
  hubSegContainer: {
    maxWidth: 460,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    padding: 20,
    alignItems: 'center',
  },
  centerContainer: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    gap: 16,
  },
  insightsBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    rowGap: 10,
    columnGap: 12,
  },
  insightsLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#718096',
    letterSpacing: 0.8,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 2,
    gap: 18,
  },
  summaryHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    rowGap: 10,
    columnGap: 12,
  },
  summaryTitleGroup: {
    gap: 4,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#1A365D',
  },
  cardSubtitle: {
    fontSize: 12,
    color: '#718096',
    fontWeight: '600',
    marginTop: 2,
  },
  trackingToggle: {
    width: 158,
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
  pausedDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#A0AEC0',
  },
  activeText: {
    fontSize: 12,
    color: '#2F855A',
    fontWeight: '700',
  },
  pausedText: {
    fontSize: 12,
    color: '#718096',
    fontWeight: '700',
  },
  summaryGrid: {
    flexDirection: 'row',
    gap: 10,
  },
  kpiTile: {
    flex: 1,
    backgroundColor: '#F7FAFC',
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  summaryValue: {
    fontSize: 18,
    fontWeight: '900',
    color: '#3182CE',
  },
  summaryLabel: {
    fontSize: 12,
    color: '#718096',
    fontWeight: '600',
    marginTop: 4,
  },
  accuracyHint: {
    fontSize: 12,
    color: '#718096',
    fontStyle: 'italic',
    textAlign: 'center',
  },
  bpmValue: {
    fontSize: 28,
    fontWeight: '900',
    color: '#1A365D',
  },
  bpmUnit: {
    fontSize: 13,
    fontWeight: '800',
    color: '#38A169',
  },
  chartContainer: {
    height: 126,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  barContainer: {
    flex: 1,
    marginHorizontal: 3,
    height: '100%',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 4,
  },
  barValueLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#718096',
  },
  bar: {
    width: '100%',
    borderTopLeftRadius: 6,
    borderTopRightRadius: 6,
  },
  heartFooterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  heartHintText: {
    fontSize: 12,
    color: '#718096',
    fontWeight: '600',
  },
  measureButton: {
    backgroundColor: '#38A169',
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 12,
  },
  measureButtonText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 13,
  },
  goalsList: {
    gap: 16,
  },
  goalItem: {
    width: '100%',
    gap: 6,
  },
  goalInfo: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  goalName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#4A5568',
  },
  goalPercent: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1A365D',
  },
  meterBase: {
    height: 10,
    backgroundColor: '#EDF2F7',
    borderRadius: 999,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  meterFill: {
    height: '100%',
    borderRadius: 999,
  },
  workoutHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  logList: {
    gap: 2,
  },
  logItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
  },
  logIcon: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: '#F7FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  logDetails: {
    flex: 1,
  },
  logTitle: {
    fontSize: 14,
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
    borderRadius: 999,
    backgroundColor: '#FFF5F5',
    borderWidth: 1,
    borderColor: '#FEB2B2',
  },
  intensityBadgeLow: {
    backgroundColor: '#F0FFF4',
    borderColor: '#9AE6B4',
  },
  intensityText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#C53030',
    textTransform: 'uppercase',
  },
  intensityTextLow: {
    color: '#2F855A',
  },
  logDivider: {
    height: 1,
    backgroundColor: '#EDF2F7',
  },
});
