import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Animated,
  ScrollView,
  StyleProp,
  ViewStyle,
} from 'react-native';

export interface SegmentedOption<T extends string = string> {
  key: T;
  label: string;
  testID?: string;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  selectedKey: T;
  onSelect: (key: T) => void;
  activeColor?: string;
  compact?: boolean;
  fullWidth?: boolean;
  scrollable?: boolean;
  containerStyle?: StyleProp<ViewStyle>;
  testID?: string;
}

export function SegmentedControl<T extends string>({
  options,
  selectedKey,
  onSelect,
  activeColor = '#1A365D',
  compact = false,
  fullWidth = false,
  scrollable = false,
  containerStyle,
  testID,
}: SegmentedControlProps<T>) {
  const [layouts, setLayouts] = useState<Record<string, { x: number; width: number }>>({});
  const thumbX = useRef(new Animated.Value(0)).current;
  const thumbW = useRef(new Animated.Value(0)).current;
  const initializedRef = useRef(false);

  const selectedLayout = layouts[selectedKey];

  useEffect(() => {
    if (!selectedLayout) return;
    if (!initializedRef.current) {
      thumbX.setValue(selectedLayout.x);
      thumbW.setValue(selectedLayout.width);
      initializedRef.current = true;
      return;
    }

    Animated.parallel([
      Animated.spring(thumbX, {
        toValue: selectedLayout.x,
        tension: 85,
        friction: 12,
        useNativeDriver: false,
      }),
      Animated.spring(thumbW, {
        toValue: selectedLayout.width,
        tension: 85,
        friction: 12,
        useNativeDriver: false,
      }),
    ]).start();
  }, [selectedKey, selectedLayout?.x, selectedLayout?.width, thumbX, thumbW]);

  const trackContent = (
    <View
      style={[
        styles.track,
        compact && styles.trackCompact,
        fullWidth && styles.trackFullWidth,
        !scrollable && containerStyle,
      ]}
      accessibilityRole="tablist"
      testID={testID}
    >
      {selectedLayout ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            compact && styles.thumbCompact,
            {
              backgroundColor: activeColor,
              left: thumbX,
              width: thumbW,
            },
          ]}
        />
      ) : null}

      {options.map((opt) => {
        const isActive = opt.key === selectedKey;
        return (
          <TouchableOpacity
            key={opt.key}
            style={[
              styles.option,
              compact && styles.optionCompact,
              fullWidth && styles.optionFlex,
              !selectedLayout && isActive && { backgroundColor: activeColor },
            ]}
            onPress={() => onSelect(opt.key)}
            onLayout={(e) => {
              const { x, width } = e.nativeEvent.layout;
              setLayouts((prev) => {
                const existing = prev[opt.key];
                if (existing && Math.abs(existing.x - x) < 0.5 && Math.abs(existing.width - width) < 0.5) {
                  return prev;
                }
                return { ...prev, [opt.key]: { x, width } };
              });
            }}
            activeOpacity={0.85}
            accessibilityRole="tab"
            accessibilityState={{ selected: isActive }}
            testID={opt.testID}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.optionText,
                compact && styles.optionTextCompact,
                isActive && styles.optionTextActive,
              ]}
            >
              {opt.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );

  if (scrollable) {
    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scrollTrackContainer}
        style={containerStyle}
      >
        {trackContent}
      </ScrollView>
    );
  }

  return trackContent;
}

const styles = StyleSheet.create({
  scrollTrackContainer: {
    flexGrow: 0,
    alignItems: 'center',
  },
  track: {
    flexDirection: 'row',
    alignItems: 'center',
    position: 'relative',
    backgroundColor: '#EDF2F7',
    borderRadius: 999,
    padding: 4,
    borderWidth: 1,
    borderColor: '#CBD5E0',
    overflow: 'hidden',
  },
  trackCompact: {
    padding: 3,
  },
  trackFullWidth: {
    width: '100%',
  },
  thumb: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    borderRadius: 999,
    shadowColor: '#1A365D',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 5,
    elevation: 3,
  },
  thumbCompact: {
    top: 3,
    bottom: 3,
  },
  option: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  optionCompact: {
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  optionFlex: {
    flex: 1,
    paddingHorizontal: 8,
  },
  optionText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#4A5568',
  },
  optionTextCompact: {
    fontSize: 12,
  },
  optionTextActive: {
    color: '#FFFFFF',
  },
});
