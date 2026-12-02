import { useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, Modal, TextInput, TouchableOpacity, Pressable,
  Platform, ActivityIndicator, Image, Keyboard, Animated,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SPACING, RADIUS, GRADIENTS, type ThemePalette } from '../constants/theme';
import { useTheme, useThemedStyles } from '../contexts/ThemeContext';
import { supabase } from '../lib/supabase';
import { createNotification } from '../lib/createNotification';
import { scanText } from '../lib/linkSafety';
import { impactLight } from '../lib/haptics';
import type { ProofActor } from '../lib/socialProof';

// Instagram-style inline reply sheet for the social-proof bubble (feed AND reels):
// a light sheet with the engager's avatar + like/repost badge, "<name> liked/
// reposted this <context>", and a "Reply to @user" pill with quick-reaction emoji
// and a heart. A reply (emoji or text) goes out as the post/reel (a card) then the
// body; the HEART likes the original post (routed through the caller's own toggle
// so the card/count stay in sync). The user stays where they are. Shared so both
// surfaces behave identically (owner's screenshot, 2026-12-02).

const QUICK_REACTIONS = ['😂', '🔥', '😍'];
const REPOST_BADGE_GRADIENT = ['#8B5CF6', '#5B6EF5'] as const;

export type ReplyTarget = { actor: ProofActor; postId: string; liked?: boolean };

export default function SocialReplySheet({ target, currentUserId, onClose, context = 'post', onToggleLike }: {
  target: ReplyTarget | null;
  currentUserId: string | null;
  onClose: () => void;
  context?: 'post' | 'reel';
  // Like/unlike the ORIGINAL post — the caller runs its own toggle (DB + card
  // state) so everything stays in sync; the sheet only reflects the result.
  onToggleLike?: (postId: string) => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [liked, setLiked] = useState(false);
  const [kbHeight, setKbHeight] = useState(0);
  const heartScale = useRef(new Animated.Value(1)).current;

  // Track the keyboard height and drive the card's bottom padding with it, so the
  // card's white always extends behind the keyboard — no dark gap at the bottom
  // corners, ever (the corners sit under the keyboard, fully covered).
  useEffect(() => {
    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const s = Keyboard.addListener(showEvt, (e) => setKbHeight(e.endCoordinates?.height ?? 0));
    const h = Keyboard.addListener(hideEvt, () => setKbHeight(0));
    return () => { s.remove(); h.remove(); };
  }, []);

  // Reset on (re)open; seed the heart from the like state the caller passed.
  useEffect(() => {
    if (!target) return;
    setText(''); setSent(false); setBusy(false); setFailed(false);
    setLiked(!!target.liked);
  }, [target]);

  const actor = target?.actor;
  const handle = actor ? (actor.username || actor.display_name || 'them') : '';
  const displayName = actor ? (actor.display_name || actor.username || 'Someone') : '';
  const isRepost = actor?.kind === 'repost';
  const hasText = text.trim().length > 0;

  async function sendBody(body: string) {
    if (!target || !currentUserId || busy || sent) return;
    setBusy(true); setFailed(false);
    // The post/reel as a card, then the reply — the thread reads context-then-message.
    const bodies = [`https://laybell.app/post/${target.postId}`, body];
    let ok = false;
    for (const b of bodies) {
      const { data, error } = await supabase.from('messages')
        .insert({ sender_id: currentUserId, receiver_id: target.actor.id, body: b }).select().single();
      if (!error && data) ok = true;
    }
    setBusy(false);
    if (ok) {
      createNotification({ userId: target.actor.id, actorId: currentUserId, type: 'message' });
      setSent(true);
      setTimeout(onClose, 850);
    } else {
      setFailed(true);
    }
  }

  function sendText() {
    const t = text.trim();
    if (!t) return;
    if (scanText(t).verdict === 'block') { setFailed(true); return; } // link safety, as in the DM composer
    sendBody(t);
  }

  // The heart LIKES the original post (not a message): flip our display, bounce,
  // and let the caller run the real toggle (DB write + card/count sync).
  function toggleLikePost() {
    if (!target) return;
    const next = !liked;
    setLiked(next);
    impactLight();
    if (next) {
      heartScale.setValue(1);
      Animated.sequence([
        Animated.timing(heartScale, { toValue: 1.3, duration: 110, useNativeDriver: true }),
        Animated.spring(heartScale, { toValue: 1, friction: 3, useNativeDriver: true }),
      ]).start();
    }
    onToggleLike?.(target.postId);
  }

  // Keyboard height when up, else the home-indicator inset — so the card always
  // reaches the screen bottom and nothing dark peeks through the corners.
  const padBottom = (kbHeight > 0 ? kbHeight : insets.bottom) + SPACING.sm;

  return (
    <Modal visible={!!target} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.fill}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.card, { paddingBottom: padBottom }]}>
          {/* Header — who engaged */}
          <View style={styles.header}>
            <View style={styles.avatarWrap}>
              {actor?.avatar_url ? (
                <Image source={{ uri: actor.avatar_url }} style={styles.avatar} />
              ) : (
                <LinearGradient colors={GRADIENTS.avatar} style={styles.avatar}>
                  <Text style={styles.avatarInitial}>{(displayName || '?').charAt(0).toUpperCase()}</Text>
                </LinearGradient>
              )}
              {isRepost ? (
                <LinearGradient colors={REPOST_BADGE_GRADIENT} style={styles.badge}>
                  <Ionicons name="repeat" size={13} color="#fff" />
                </LinearGradient>
              ) : (
                <View style={[styles.badge, { backgroundColor: colors.like }]}>
                  <Ionicons name="heart" size={12} color="#fff" />
                </View>
              )}
            </View>
            <Text style={styles.headerText} numberOfLines={2}>
              <Text style={styles.headerName}>{displayName}</Text>
              {` ${isRepost ? 'reposted' : 'liked'} this ${context}.`}
            </Text>
            <TouchableOpacity onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="ellipsis-horizontal" size={22} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          {/* Reply row, or a Sent confirmation */}
          {sent ? (
            <View style={styles.sentRow}>
              <Ionicons name="checkmark-circle" size={20} color={colors.primary} />
              <Text style={styles.sentText}>Sent</Text>
            </View>
          ) : (
            <View style={styles.inputRow}>
              <View style={styles.pill}>
                <TextInput
                  style={styles.pillInput}
                  value={text}
                  onChangeText={(v) => { setText(v); if (failed) setFailed(false); }}
                  placeholder={`Reply to ${handle}`}
                  placeholderTextColor={colors.textTertiary}
                  autoFocus
                  multiline
                  maxLength={500}
                />
                {!hasText && (
                  <View style={styles.quickRow}>
                    {QUICK_REACTIONS.map((e) => (
                      <TouchableOpacity key={e} onPress={() => sendBody(e)} hitSlop={6} disabled={busy}>
                        <Text style={styles.quickEmoji}>{e}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
              </View>
              {hasText ? (
                <TouchableOpacity onPress={sendText} disabled={busy} style={styles.sendBtn} accessibilityRole="button" accessibilityLabel="Send reply">
                  {busy ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="arrow-up" size={20} color="#fff" />}
                </TouchableOpacity>
              ) : (
                <TouchableOpacity onPress={toggleLikePost} style={styles.heartBtn} accessibilityRole="button" accessibilityLabel={liked ? 'Unlike this post' : 'Like this post'}>
                  <Animated.View style={{ transform: [{ scale: heartScale }] }}>
                    <Ionicons name={liked ? 'heart' : 'heart-outline'} size={28} color={liked ? colors.like : colors.text} />
                  </Animated.View>
                </TouchableOpacity>
              )}
            </View>
          )}
          {failed && <Text style={styles.err}>Couldn't send. Try again.</Text>}
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  card: {
    backgroundColor: colors.background,
    borderTopLeftRadius: 26, borderTopRightRadius: 26,
    paddingHorizontal: SPACING.lg, paddingTop: SPACING.lg, gap: SPACING.md,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md },
  avatarWrap: { width: 56, height: 56 },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.surfaceLight, alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { color: '#fff', fontSize: 22, fontWeight: '700' },
  badge: {
    position: 'absolute', right: -2, bottom: -2,
    width: 26, height: 26, borderRadius: 13,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2.5, borderColor: colors.background,
  },
  headerText: { flex: 1, color: colors.text, fontSize: 16, lineHeight: 21 },
  headerName: { fontWeight: '800' },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  pill: {
    flex: 1, flexDirection: 'row', alignItems: 'center',
    backgroundColor: colors.surfaceLight, borderRadius: RADIUS.full,
    paddingLeft: SPACING.md, paddingRight: SPACING.sm, minHeight: 46,
  },
  pillInput: { flex: 1, color: colors.text, fontSize: 16, paddingVertical: 11, maxHeight: 100 },
  quickRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 8 },
  quickEmoji: { fontSize: 22 },
  sendBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  heartBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sentRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingVertical: SPACING.md },
  sentText: { color: colors.text, fontSize: 15, fontWeight: '700' },
  err: { color: '#FF6B6B', fontSize: 12, paddingHorizontal: SPACING.xs },
});
