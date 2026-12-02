import { memo, useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import Reanimated, {
  runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { GRADIENTS, type ThemePalette } from '../constants/theme';
import { useTheme, useThemedStyles } from '../contexts/ThemeContext';
import { selection } from '../lib/haptics';
import type { ProofActor } from '../lib/socialProof';

// Instagram-style "social proof": people you follow who liked or reposted this
// post. One engager → a single static avatar. Several → the avatar CYCLES through
// their faces once a second. More than three → a tappable "+N" opens the full
// likes list (with your friends pinned to the top). Each face is a clean profile
// picture lifted by a soft drop shadow for depth — no ring/outline. Swipe LEFT to
// dismiss; TAP the face to message whoever is shown.

const REPOST_GREEN = '#22C55E';
// Swipe thresholds (distance / velocity) for a dismiss.
const DISMISS_DX = 48;
const DISMISS_VX = -600;
// Face rotation: change the shown person at a relaxed pace, with a quick pop.
// (1s felt too fast to actually read a face — owner, 2026-12-02.)
const CYCLE_MS = 2500;
const FADE_OUT = 170;
const FADE_IN = 230;
// Show the "+N" expand affordance only past this many engagers.
const CHIP_AFTER = 3;

type Props = {
  actors: ProofActor[];   // hydrated faces to cycle through (most-recent first)
  total: number;          // true count of distinct followers who engaged
  onReply: (actor: ProofActor) => void;  // DM the person currently shown
  onDismiss: () => void;
  onExpand: () => void;   // open the full likes list (friends pinned on top)
  size?: number;
};

function SocialProofBubbleBase({ actors, total, onReply, onDismiss, onExpand, size = 40 }: Props) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const tx = useSharedValue(0);       // swipe translate
  const op = useSharedValue(1);       // whole-bubble opacity (dismiss)
  const faceFade = useSharedValue(1); // the cycling face's fade+pop

  const cycle = actors.length >= 2;
  const [idx, setIdx] = useState(0);

  // Rotate the shown face once a second when several people engaged: dip it out,
  // swap, pop it back in — a gentle rotation rather than a hard cut.
  useEffect(() => {
    if (!cycle) return;
    let swap: ReturnType<typeof setTimeout>;
    const t = setInterval(() => {
      // Dip the current face out, then swap to the next at the bottom of the dip.
      faceFade.value = withTiming(0, { duration: FADE_OUT });
      swap = setTimeout(() => setIdx((i) => (i + 1) % actors.length), FADE_OUT);
    }, CYCLE_MS);
    return () => { clearInterval(t); clearTimeout(swap); };
  }, [cycle, actors.length, faceFade]);

  // Pop the new face in whenever the index changes.
  useEffect(() => { faceFade.value = withTiming(1, { duration: FADE_IN }); }, [idx, faceFade]);

  const pan = useMemo(() => Gesture.Pan()
    // Claim on a clear horizontal drag, bail on a vertical one so the feed still
    // scrolls. 10px is just under the card's ElasticSwipeView (dx STRICTLY > 12),
    // so this native gesture wins the swipe instead of rubber-banding the card.
    .activeOffsetX([-10, 10])
    .failOffsetY([-10, 10])
    .onUpdate((e) => {
      'worklet';
      tx.value = Math.max(-220, Math.min(14, e.translationX));
    })
    .onEnd((e) => {
      'worklet';
      if (e.translationX < -DISMISS_DX || e.velocityX < DISMISS_VX) {
        tx.value = withTiming(-180, { duration: 180 });
        op.value = withTiming(0, { duration: 180 }, (done) => { if (done) runOnJS(onDismiss)(); });
      } else {
        tx.value = withSpring(0, { damping: 18, stiffness: 240 });
      }
    }), [onDismiss, tx, op]);

  const rootStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }], opacity: op.value }));
  const faceStyle = useAnimatedStyle(() => ({
    opacity: faceFade.value,
    transform: [{ scale: 0.86 + 0.14 * faceFade.value }],
  }));

  const current = actors[idx] ?? actors[0];
  const isRepost = current.kind === 'repost';
  const name = current.display_name || current.username || '';
  const showChip = total > CHIP_AFTER;
  const extra = Math.max(1, total - 1);
  const label = total > 1
    ? `${total} people you follow engaged — tap to message ${name}, or the count to see everyone`
    : `Message ${name}, who ${isRepost ? 'reposted' : 'liked'} this`;

  return (
    <GestureDetector gesture={pan}>
      <Reanimated.View style={[styles.row, rootStyle]}>
        <Pressable
          onPress={() => { selection(); onReply(current); }}
          accessibilityRole="button"
          accessibilityLabel={label}
          hitSlop={6}
          style={({ pressed }) => pressed && { opacity: 0.85 }}
        >
          <Reanimated.View style={[styles.avatarShadow, { width: size, height: size, borderRadius: size / 2 }, faceStyle]}>
            {current.avatar_url ? (
              <Image
                source={{ uri: current.avatar_url }}
                style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}
                contentFit="cover"
                cachePolicy="memory-disk"
              />
            ) : (
              <LinearGradient colors={GRADIENTS.avatar} style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
                <Text style={styles.initial}>{(name || '?').charAt(0).toUpperCase()}</Text>
              </LinearGradient>
            )}
            <View style={[styles.badge, { backgroundColor: isRepost ? REPOST_GREEN : colors.like }]}>
              <Ionicons name={isRepost ? 'repeat' : 'heart'} size={10} color="#fff" />
            </View>
          </Reanimated.View>
        </Pressable>

        {showChip && (
          <Pressable
            onPress={() => { selection(); onExpand(); }}
            accessibilityRole="button"
            accessibilityLabel={`See all ${total} people you follow who engaged`}
            hitSlop={6}
            style={({ pressed }) => [
              styles.chip,
              { height: Math.round(size * 0.6), borderRadius: Math.round(size * 0.3), minWidth: Math.round(size * 0.6) },
              pressed && { opacity: 0.85 },
            ]}
          >
            <Text style={styles.chipText}>+{extra}</Text>
          </Pressable>
        )}
      </Reanimated.View>
    </GestureDetector>
  );
}

const makeStyles = (c: ThemePalette) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  // A clean profile pic lifted off the media by a soft drop shadow — no ring.
  // The solid backing lets the shadow render (iOS needs it) and fills any
  // transparent avatar edge; the image covers it, so nothing shows as an outline.
  avatarShadow: {
    backgroundColor: c.background,
    shadowColor: '#000', shadowOpacity: 0.38, shadowRadius: 6, shadowOffset: { width: 0, height: 2.5 },
    elevation: 6,
  },
  avatar: { alignItems: 'center', justifyContent: 'center', backgroundColor: c.surfaceLight },
  initial: { color: '#fff', fontSize: 15, fontWeight: '700' },
  badge: {
    position: 'absolute', right: -1, bottom: -1,
    width: 18, height: 18, borderRadius: 9,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 2.5, shadowOffset: { width: 0, height: 1 }, elevation: 5,
  },
  // The "+N" expand button — a dark glassy pill that reads over any media.
  chip: {
    marginLeft: 6, paddingHorizontal: 7, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.62)',
    shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 4, shadowOffset: { width: 0, height: 2 }, elevation: 5,
  },
  chipText: { color: '#fff', fontSize: 12, fontWeight: '800' },
});

export default memo(SocialProofBubbleBase);
