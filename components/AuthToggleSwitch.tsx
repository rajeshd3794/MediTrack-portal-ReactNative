import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Animated,
  PanResponder,
  StyleProp,
  ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';

export type ToggleSide = 'left' | 'right';

interface AuthToggleSwitchProps {
  activeSide: ToggleSide;
  onChange: (side: ToggleSide) => void;
  leftLabel: string;
  rightLabel: string;
  leftIcon?: keyof typeof Ionicons.glyphMap;
  rightIcon?: keyof typeof Ionicons.glyphMap;
  leftColor?: string;
  rightColor?: string;
  compact?: boolean;
  containerStyle?: StyleProp<ViewStyle>;
  testID?: string;
  leftTestID?: string;
  rightTestID?: string;
}

export function AuthToggleSwitch({
  activeSide,
  onChange,
  leftLabel,
  rightLabel,
  leftIcon = 'log-in-outline',
  rightIcon = 'person-add-outline',
  leftColor = '#1A365D',
  rightColor = '#3182CE',
  compact = false,
  containerStyle,
  testID = 'auth-mode-toggle',
  leftTestID = 'toggle-left',
  rightTestID = 'toggle-right',
}: AuthToggleSwitchProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const slideAnim = useRef(new Animated.Value(activeSide === 'left' ? 0 : 1)).current;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    Animated.spring(slideAnim, {
      toValue: activeSide === 'left' ? 0 : 1,
      tension: 75,
      friction: 11,
      useNativeDriver: false,
    }).start();
  }, [activeSide, slideAnim]);

  const swipePanResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gestureState) =>
        Math.abs(gestureState.dx) > 12 && Math.abs(gestureState.dx) > Math.abs(gestureState.dy),
      onPanResponderRelease: (_, gestureState) => {
        if (gestureState.dx > 20) {
          onChangeRef.current('right');
        } else if (gestureState.dx < -20) {
          onChangeRef.current('left');
        }
      },
    })
  ).current;

  const insetTotal = compact ? 8 : 10;
  const thumbWidth = trackWidth > insetTotal ? (trackWidth - insetTotal) / 2 : 0;
  const thumbTranslateX = slideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, thumbWidth],
  });
  const thumbBackgroundColor = slideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [leftColor, rightColor],
  });

  const iconSize = compact ? 13 : 18;

  return (
    <View
      style={[styles.toggleTrack, compact && styles.toggleTrackCompact, containerStyle]}
      onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
      accessibilityRole="tablist"
      testID={testID}
      {...swipePanResponder.panHandlers}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          styles.toggleThumb,
          compact && styles.toggleThumbCompact,
          thumbWidth > 0
            ? {
                width: thumbWidth,
                transform: [{ translateX: thumbTranslateX }],
                backgroundColor: thumbBackgroundColor,
              }
            : {
                width: '49%',
                left: activeSide === 'left' ? (compact ? 3 : 4) : '50%',
                backgroundColor: activeSide === 'left' ? leftColor : rightColor,
              },
        ]}
      />

      <TouchableOpacity
        style={[styles.toggleOption, compact && styles.toggleOptionCompact]}
        onPress={() => onChange('left')}
        activeOpacity={0.85}
        accessibilityRole="tab"
        accessibilityState={{ selected: activeSide === 'left' }}
        testID={leftTestID}
      >
        <Ionicons
          name={leftIcon}
          size={iconSize}
          color={activeSide === 'left' ? '#FFFFFF' : '#4A5568'}
        />
        <Text
          numberOfLines={1}
          style={[
            styles.toggleOptionText,
            compact && styles.toggleOptionTextCompact,
            activeSide === 'left' && styles.toggleOptionTextActive,
          ]}
        >
          {leftLabel}
        </Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.toggleOption, compact && styles.toggleOptionCompact]}
        onPress={() => onChange('right')}
        activeOpacity={0.85}
        accessibilityRole="tab"
        accessibilityState={{ selected: activeSide === 'right' }}
        testID={rightTestID}
      >
        <Ionicons
          name={rightIcon}
          size={iconSize}
          color={activeSide === 'right' ? '#FFFFFF' : '#4A5568'}
        />
        <Text
          numberOfLines={1}
          style={[
            styles.toggleOptionText,
            compact && styles.toggleOptionTextCompact,
            activeSide === 'right' && styles.toggleOptionTextActive,
          ]}
        >
          {rightLabel}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  toggleTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    position: 'relative',
    backgroundColor: '#EDF2F7',
    borderRadius: 999,
    padding: 4,
    height: 52,
    marginBottom: 24,
    borderWidth: 1,
    borderColor: '#CBD5E0',
    overflow: 'hidden',
  },
  toggleTrackCompact: {
    height: 34,
    padding: 3,
    marginBottom: 0,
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
  toggleThumbCompact: {
    top: 3,
    bottom: 3,
    left: 3,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 4,
    elevation: 2,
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
  toggleOptionCompact: {
    gap: 4,
    paddingHorizontal: 6,
  },
  toggleOptionText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#4A5568',
  },
  toggleOptionTextCompact: {
    fontSize: 11.5,
  },
  toggleOptionTextActive: {
    color: '#FFFFFF',
  },
});
