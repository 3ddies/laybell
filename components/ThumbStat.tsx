import type { ComponentProps } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { RADIUS, type ThemePalette } from '../constants/theme';
import { useTheme, useThemedStyles } from '../contexts/ThemeContext';
import { formatCount } from '../lib/format';
import { isAudioPost } from '../lib/genres';

// Corner overlay on a post thumbnail: video → view count, audio → listen (stream)
// count. Renders nothing for images or zero counts.
export default function ThumbStat({ type, viewCount, streamCount, style, bare, audioIcon = 'headset' }: {
  type?: string | null;
  viewCount?: number | null;
  streamCount?: number | null;
  style?: any;
  // `bare` drops the dark pill and tucks the count into the corner as a shadowed
  // glyph + number (used on the Explore grid, where the pill read as clutter).
  bare?: boolean;
  // Glyph for the audio (stream-count) variant. Defaults to the listen headset; the
  // Explore song squares pass a music note so the count reads as "plays".
  audioIcon?: ComponentProps<typeof Ionicons>['name'];
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const isVideo = type === 'video';
  const isAudio = isAudioPost(type ?? '');
  const count = isVideo ? (viewCount ?? 0) : isAudio ? (streamCount ?? 0) : 0;
  if ((!isVideo && !isAudio) || count <= 0) return null;
  return (
    <View style={[bare ? styles.bare : styles.badge, style]}>
      <Ionicons name={isVideo ? 'play' : audioIcon} size={bare ? 10 : 9} color="#fff" style={bare ? styles.bareShadow : undefined} />
      <Text style={[styles.text, bare && styles.bareText]}>{formatCount(count)}</Text>
    </View>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  badge: {
    position: 'absolute', bottom: 6, right: 6,
    flexDirection: 'row', alignItems: 'center', gap: 3,
    paddingHorizontal: 6, paddingVertical: 2, borderRadius: RADIUS.full,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  text: { color: '#fff', fontSize: 10, fontWeight: '700' },
  // No pill — just icon + count in the very corner, legible on any thumbnail via a shadow halo.
  bare: { position: 'absolute', bottom: 4, right: 5, flexDirection: 'row', alignItems: 'center', gap: 2 },
  bareText: {
    fontSize: 11, fontWeight: '600',
    textShadowColor: 'rgba(0,0,0,0.9)', textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 3,
  },
  bareShadow: { textShadowColor: 'rgba(0,0,0,0.9)', textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 3 },
});
