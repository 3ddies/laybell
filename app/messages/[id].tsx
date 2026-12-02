import {
  View, Text, StyleSheet, FlatList, TextInput, Image,
  TouchableOpacity, Platform, ActivityIndicator,
  Keyboard, Animated, Alert, Modal, Pressable,
} from 'react-native';
// Keyboard-synced, not keyboard-event-driven: this KeyboardAvoidingView moves
// with the keyboard frame by frame on the UI thread, where React Native's own
// animates on a guessed duration once the event lands. Same props (1.0.4).
import { KeyboardAvoidingView, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Reanimated, { runOnJS, useAnimatedReaction, useAnimatedStyle } from 'react-native-reanimated';
import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import SwipeBackPager from '../../components/SwipeBackPager';
import { supabase } from '../../lib/supabase';
import { useIsOnline } from '../../lib/onlineStatus';
import { SPACING, RADIUS, GRADIENTS, type ThemePalette } from '../../constants/theme';
import { useTheme, useThemedStyles } from '../../contexts/ThemeContext';
import { useTranslation } from '../../contexts/LanguageContext';
import { useLinkGuard } from '../../contexts/LinkGuardContext';
import { scanText } from '../../lib/linkSafety';
import { createNotification } from '../../lib/createNotification';
import { reportUser } from '../../lib/postActions';
import { parseAttachment, attachmentBody, pickImageAttachment, type Attachment } from '../../lib/attachments';
import { parseOffer } from '../../lib/offerMessage';
import { parseStudioInvite, studioInviteBody } from '../../lib/studioInvite';
import StudioInviteCard from '../../components/StudioInviteCard';
import { createStudioSession } from '../../lib/studio';
import { fetchOrdersByIds, type ShopOrder } from '../../lib/shop';
import OfferMessageCard from '../../components/OfferMessageCard';
import { openGifAttachment } from '../../lib/gifAttachmentActions';
import GifPickerModal from '../../components/GifPickerModal';
import AttachmentView from '../../components/AttachmentView';
import ImageViewerModal from '../../components/ImageViewerModal';
import { useProfile } from '../../contexts/ProfileContext';
import { sharedPostId, internalPathFromUrl, parseStoryReply, type StoryReplyRef } from '../../lib/postLinks';
import { maskHiddenProfile } from '../../lib/hiddenProfile';
import SharedPostCard from '../../components/SharedPostCard';
import BadgeEmblem from '../../components/BadgeEmblem';
import TranslatableText from '../../components/TranslatableText';
import { ChatThreadSkeleton } from '../../components/Skeleton';
import { tabTick, reactionPop, impactLight } from '../../lib/haptics';
import { unsendMessage, hideMessageForMe, fetchHiddenMessageIds, copyText } from '../../lib/messageActions';

type Message = { id: string; body: string; sender_id: string; receiver_id: string; created_at: string };
type Reaction = { message_id: string; user_id: string; emoji: string };

// Classic iMessage "tapback" set — press-and-hold a bubble to pick one.
const TAPBACKS = ['❤️', '👍', '👎', '😂', '‼️', '❓'];
// iOS-standard destructive red for the Unsend action (theme-independent).
const UNSEND_RED = '#FF3B30';
// The FlatList cell wrapper. When a message is being removed (Unsend / Delete for
// you) it FADES the bubble out, then reports back so it can be pulled from state —
// LayoutAnimation doesn't run on the New Architecture, so RN Animated opacity (which
// does) drives the removal instead. Opacity only: the cell's own style carries the
// inverted-list transform, which must not be overridden.
function MessageCell({ removing, onRemoved, style, children, ...rest }: any) {
  const fade = useRef(new Animated.Value(1)).current;
  const started = useRef(false);
  useEffect(() => {
    if (removing && !started.current) {
      started.current = true;
      Animated.timing(fade, { toValue: 0, duration: 220, useNativeDriver: true })
        .start(({ finished }) => { if (finished) onRemoved(); });
    }
  }, [removing]);
  return <Animated.View {...rest} style={[style, { opacity: fade }]}>{children}</Animated.View>;
}
// Captured by the compose bar's UI-thread style worklet, so it has to be a plain value.
const IOS = Platform.OS === 'ios';

export default function ChatScreen() {
  const { colors, mode } = useTheme();
  const { t } = useTranslation();
  const { profile: myProfile } = useProfile();
  const linkGuard = useLinkGuard();
  const styles = useThemedStyles(makeStyles);
  const { id, sharedPost } = useLocalSearchParams<{ id: string; sharedPost?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const otherOnline = useIsOnline(id); // green dot in the header when they're active now
  // The floating input bar is a frosted-glass strip; in Light mode it must use a
  // light blur + light fills (it was hardcoded dark → a dark bar on a white app).
  const light = mode === 'light';
  const inputFill = light ? colors.surface : colors.surfaceElevated;
  const inputBorder = light ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.14)';
  // iMessage-style blue for the user's own (sent) bubbles.
  const bubbleBlue = ['#1FA0FF', '#0A7CFF'] as const;
  // Message times: visible for the first 4s after the convo opens, then fade out.
  // Tapping a message re-reveals just that one's time (fades 4s after the tap).
  // Each message owns its OWN opacity value + fade timer, and a tap animates it
  // DIRECTLY (no React state / re-render), so a tap always takes effect instantly.
  const opacityMap = useRef<Record<string, Animated.Value>>({}).current;
  const fadeTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({}).current;
  const getTimeOpacity = (msgId: string) => (opacityMap[msgId] ||= new Animated.Value(0));
  const scheduleFade = (msgId: string) => {
    if (fadeTimers[msgId]) clearTimeout(fadeTimers[msgId]);
    fadeTimers[msgId] = setTimeout(() => {
      Animated.timing(getTimeOpacity(msgId), { toValue: 0, duration: 500, useNativeDriver: true }).start();
    }, 4000);
  };
  const flatListRef = useRef<FlatList>(null);
  // NOTE ON SCROLL POSITION — there is deliberately none of it.
  //
  // The transcript is an INVERTED list: newest message first in the data, and
  // scroll offset 0 IS the bottom of the conversation. So a thread does not
  // scroll to its newest message on open, it STARTS there, with no scroll to be
  // choppy about.
  //
  // Two rounds of pinning tried to do this by scrolling and both fought the same
  // thing: in a normal list, a cell that measures late (a shared-post card
  // resolving, an offer card appearing once its order loads, a GIF decoding)
  // pushes the newest message off the bottom, and the catch-up scroll IS the
  // jump. Inverted, those cells grow towards the older end — away from the
  // viewport — so the newest message never moves and there is nothing to catch.
  //
  // It also retires the "glitchy shift" guard wholesale: a reaction growing a
  // bubble in history now shifts only the content above the reader.
  const [messages, setMessages] = useState<Message[]>([]);
  // Oldest-first everywhere else in this file (appending a sent message, the
  // realtime insert, the initial fetch); reversed ONLY here, for the inverted
  // list. Keeping the state in reading order means nothing else has to think
  // about it.
  const orderedMessages = useMemo(() => [...messages].reverse(), [messages]);

  // Fade-out-then-remove for Unsend / Delete-for-you. `removingRef` marks ids that
  // are animating out; the cell fades then calls finishRemove, which pulls it from
  // state. beginRemove also schedules a safety-net removal so an OFF-SCREEN row (its
  // cell never mounted to animate — e.g. the other side unsent an old message) is
  // still removed.
  const orderedRef = useRef(orderedMessages);
  orderedRef.current = orderedMessages;
  const removingRef = useRef<Set<string>>(new Set());
  const [, forceRemoveTick] = useState(0);
  const finishRemove = useCallback((id: string) => {
    removingRef.current.delete(id);
    setMessages(prev => prev.filter(m => m.id !== id));
  }, []);
  const beginRemove = useCallback((id?: string | null) => {
    if (!id || removingRef.current.has(id)) return;
    removingRef.current.add(id);
    forceRemoveTick(t => t + 1);
    setTimeout(() => finishRemove(id), 360);
  }, [finishRemove]);
  const CellRenderer = useMemo(() => function MsgCell({ index, style, children, ...rest }: any) {
    const it = orderedRef.current[index];
    const removing = !!it && removingRef.current.has(it.id);
    return (
      <MessageCell removing={removing} onRemoved={() => it && finishRemove(it.id)} style={style} {...rest}>
        {children}
      </MessageCell>
    );
  }, [finishRemove]);
  // The live ORDER behind every offer card in the thread, keyed by order id. The
  // MESSAGE can't carry this: a sent message is immutable, so an offer accepted an
  // hour ago would still be showing Accept and Decline. The whole row rather than
  // just the status, because the card also needs created_at to know whether the
  // 24h has run out. Read in one query for the thread, re-read when it changes.
  const [offerOrders, setOfferOrders] = useState<Record<string, ShopOrder>>({});
  // Bumped after a card settles an order, to re-read from the server rather than
  // trusting what the button thinks it did — accepting also declines every other
  // pending offer on that listing, so one tap can change several cards at once.
  const [offerNonce, setOfferNonce] = useState(0);
  // Reactions keyed by message id. Loaded with the thread, kept live via realtime,
  // and updated optimistically the instant the user taps an emoji.
  const [reactions, setReactions] = useState<Record<string, Reaction[]>>({});
  // The message whose reaction picker is open (null = picker closed).
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  // Messages this user has "deleted for you" — filtered out of the fetch + live
  // inserts (message_unsend.sql / lib/messageActions). A ref so realtime callbacks
  // read the current set without re-subscribing.
  const hiddenRef = useRef<Set<string>>(new Set());
  // The message whose reactor list is open (tap a reaction to see who reacted).
  const [reactorsFor, setReactorsFor] = useState<string | null>(null);
  // Header 3-dot chat-options menu (report, and room for more later).
  const [menuOpen, setMenuOpen] = useState(false);
  // Staged image/GIF attachment (sent with the next message) + GIF picker.
  const [pendingAttachment, setPendingAttachment] = useState<Attachment | null>(null);
  const [gifOpen, setGifOpen] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  const [newMessage, setNewMessage] = useState('');
  // A post staged as a reply — opened from a feed "social proof" bubble
  // (?sharedPost=<id>). It shows above the composer and is sent as its own card
  // message, then whatever you type, so the thread reads post-then-reply.
  const [stagedPost, setStagedPost] = useState<string | null>(null);
  useEffect(() => { if (sharedPost) setStagedPost(String(sharedPost)); }, [sharedPost]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [otherUser, setOtherUser] = useState<any>(null);

  // The compose bar is absolutely positioned (so messages scroll under its
  // blur), which means the KAV's padding never moves it — it rides the keyboard
  // itself. Its height comes from the keyboard's own animation, frame by frame
  // on the UI thread, so there is no longer anything to race: this replaced five
  // listeners and a guessed duration, all of which existed to survive the stray
  // off-screen frame iOS emits after a show ("slides up then glitches back
  // down"). iOS only, as before — Android resizes the window, so the bar already
  // rides up for free.
  const { height: kbHeight, progress: kbProgress } = useReanimatedKeyboardAnimation();
  const barSlide = useAnimatedStyle(() => ({
    transform: [{ translateY: IOS ? kbHeight.value : 0 }],
  }));
  // Just the up/down fact, for the bar's resting padding.
  const [kbUp, setKbUp] = useState(false);
  useAnimatedReaction(
    () => kbProgress.value > 0.5,
    (up, was) => { if (up !== was) runOnJS(setKbUp)(up); },
    [],
  );

  useEffect(() => { setup(); }, [id]);

  // Reveal every loaded message's time on open, then fade them out after 4s.
  useEffect(() => {
    if (loading) return;
    messages.forEach((m) => getTimeOpacity(m.id).setValue(1));
    const timer = setTimeout(() => {
      messages.forEach((m) =>
        Animated.timing(getTimeOpacity(m.id), { toValue: 0, duration: 500, useNativeDriver: true }).start());
    }, 4000);
    return () => clearTimeout(timer);
    // Runs once, right after the initial load resolves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  // Tap a message → show its time now, fading out 4s later.
  const showTap = (msgId: string) => {
    const o = getTimeOpacity(msgId);
    o.stopAnimation();
    o.setValue(1);
    scheduleFade(msgId);
  };
  // Clear any pending fade timers on unmount.
  useEffect(() => () => { Object.values(fadeTimers).forEach((t) => clearTimeout(t)); }, []);

  useEffect(() => {
    if (!currentUserId) return;
    // Per-mount suffix: a repeated channel name returns the EXISTING (already
    // subscribed) instance and .on() then throws — fatal if this conversation
    // is ever stacked twice.
    const channel = supabase
      .channel(`chat-${currentUserId}-${id}-${Date.now().toString(36)}`)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `receiver_id=eq.${currentUserId}` },
        (payload) => {
          const msg = payload.new as Message;
          if (String(msg.sender_id) === String(id)) {
            setMessages(prev => [...prev, msg]);
            // onContentSizeChange follows the bottom only if already there, so an
            // incoming message while reading history won't yank the view.
            // Already viewing this conversation — mark it read immediately
            supabase.from('messages').update({ read: true }).eq('id', msg.id);
          }
        }
      )
      // Unsend: when the other person hard-deletes a message they sent to me, drop
      // it live. (My own unsends are handled optimistically.) Needs replica identity
      // full so receiver_id survives in the delete payload for this filter.
      .on('postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'messages', filter: `receiver_id=eq.${currentUserId}` },
        (payload) => {
          const gone = (payload.old as any)?.id;
          if (gone) beginRemove(gone);
        }
      )
      // RLS scopes reaction events to threads this user is part of, but that still
      // spans every conversation — reconcile only when the change touches a message
      // currently on screen. Read live message ids via the setState updater so this
      // effect needn't re-subscribe as messages arrive.
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'message_reactions' },
        () => { setMessages(curr => { fetchReactions(curr.map(m => m.id)); return curr; }); }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [currentUserId, id]);

  // Offer cards read their state from the ORDER, so any change to the transcript
  // (loaded, an offer arriving live, one just answered) re-reads them. Keyed on
  // the joined order ids rather than the message array, so an unrelated incoming
  // message doesn't cost a query.
  const offerOrderIds = messages.map(m => parseOffer(m.body)?.orderId).filter(Boolean).join(',');
  useEffect(() => {
    const ids = offerOrderIds ? offerOrderIds.split(',') : [];
    if (!ids.length) return;
    let alive = true;
    fetchOrdersByIds(ids)
      .then((orders) => {
        if (!alive) return;
        const next: Record<string, ShopOrder> = {};
        for (const o of orders) next[o.id] = o;
        setOfferOrders(next);
      })
      .catch(() => { /* the card simply withholds its buttons */ });
    return () => { alive = false; };
  }, [offerOrderIds, offerNonce]);

  async function setup() {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        setCurrentUserId(user.id);
        hiddenRef.current = await fetchHiddenMessageIds(user.id);
        await fetchMessages(user.id);
        markAsRead(user.id);
      }
      const { data: profile } = await supabase.from('profiles').select('username, display_name, avatar_url, badge_tier, badge_show, profile_theme, hidden').eq('id', id).single();
      // A partner who has since hidden their account reads as "Hidden account".
      if (profile) setOtherUser(maskHiddenProfile(profile as any));
    } finally {
      // Never leave the thread stuck on a skeleton if a fetch rejects.
      setLoading(false);
    }
  }

  // Mark this sender's messages to me as read
  async function markAsRead(userId: string) {
    await supabase.from('messages')
      .update({ read: true })
      .eq('receiver_id', userId).eq('sender_id', id).eq('read', false);
  }

  async function fetchMessages(userId: string) {
    const { data } = await supabase
      .from('messages').select('*')
      .or(`and(sender_id.eq.${userId},receiver_id.eq.${id}),and(sender_id.eq.${id},receiver_id.eq.${userId})`)
      .order('created_at', { ascending: true });
    if (data) {
      const visible = data.filter((m: any) => !hiddenRef.current.has(m.id)); // drop "deleted for you"
      setMessages(visible);
      fetchReactions(visible.map((m: any) => m.id));
    }
  }

  // Pull every reaction for the given messages and group them by message id.
  async function fetchReactions(ids: string[]) {
    if (!ids.length) { setReactions({}); return; }
    const { data } = await supabase
      .from('message_reactions').select('message_id, user_id, emoji').in('message_id', ids);
    if (!data) return;
    const map: Record<string, Reaction[]> = {};
    for (const r of data as Reaction[]) (map[r.message_id] ||= []).push(r);
    setReactions(map);
  }

  // Press-and-hold a bubble → open the tapback picker (with a haptic tick).
  const openPicker = (msgId: string) => { tabTick(); setPickerFor(msgId); };

  // Delete one of your own messages (used by the GIF sheet's "Delete GIF"). Needs
  // the senders-delete-own RLS policy (supabase/sql/message_delete.sql).
  async function deleteMessage(msgId: string) {
    beginRemove(msgId);
    await supabase.from('messages').delete().eq('id', msgId);
  }

  // Unsend (your own message only) — hard-delete for everyone; optimistic locally
  // (fading out), and the DELETE realtime event removes it on the other side.
  async function unsendPicker(msgId: string) {
    const m = messages.find((x) => x.id === msgId);
    setPickerFor(null);
    impactLight();
    beginRemove(msgId);
    await unsendMessage(msgId, m?.body ?? '');
  }

  // Delete for you — hide the message from MY view only (the other side keeps it).
  async function deleteForMe(msgId: string) {
    if (!currentUserId) return;
    setPickerFor(null);
    impactLight();
    beginRemove(msgId);
    await hideMessageForMe(msgId, currentUserId);
  }

  // Copy a text message to the clipboard (no-op on a dev client without the native
  // module — see lib/messageActions.copyText).
  async function copyPicker(text: string) {
    setPickerFor(null);
    const ok = await copyText(text);
    if (ok) impactLight();
  }

  // Apply (or toggle off) a reaction. Optimistic: the emoji lands instantly, then
  // the DB write follows — realtime later reconciles the other participant's view.
  async function applyReaction(messageId: string, emoji: string) {
    if (!currentUserId) return;
    setPickerFor(null);
    reactionPop();
    const mine = (reactions[messageId] || []).find(r => r.user_id === currentUserId);
    const removing = mine?.emoji === emoji; // tapping your current emoji clears it
    setReactions(prev => {
      const rest = (prev[messageId] || []).filter(r => r.user_id !== currentUserId);
      if (!removing) rest.push({ message_id: messageId, user_id: currentUserId, emoji });
      return { ...prev, [messageId]: rest };
    });
    const { error } = removing
      ? await supabase.from('message_reactions')
          .delete().eq('message_id', messageId).eq('user_id', currentUserId)
      : await supabase.from('message_reactions')
          .upsert({ message_id: messageId, user_id: currentUserId, emoji }, { onConflict: 'message_id,user_id' });
    // If the write failed (most commonly: the message_reactions table/policies
    // haven't been created yet — run supabase/sql/message_reactions.sql), the DB
    // never changed, so reconcile local state back to the truth instead of
    // leaving a phantom reaction that would vanish on the next open.
    if (error) {
      if (__DEV__) console.warn('[reactions] write failed — did you run message_reactions.sql?', error.message);
      setMessages(curr => { fetchReactions(curr.map(m => m.id)); return curr; });
    }
  }

  // A small pill of reaction chips that hangs off the bubble's outer-bottom edge.
  function renderReactions(messageId: string, isOwn: boolean) {
    const list = reactions[messageId];
    if (!list?.length) return null;
    const counts: Record<string, number> = {};
    for (const r of list) counts[r.emoji] = (counts[r.emoji] || 0) + 1;
    return (
      <TouchableOpacity
        activeOpacity={0.7}
        onPress={() => setReactorsFor(messageId)}
        style={[styles.reactions, isOwn ? styles.reactionsOwn : styles.reactionsOther]}
      >
        {Object.entries(counts).map(([emoji, count]) => (
          <View key={emoji} style={styles.reactionChip}>
            <Text style={[styles.reactionEmoji, emoji === '❤️' && styles.reactionHeart]}>{emoji}</Text>
            {count > 1 && <Text style={styles.reactionCount}>{count}</Text>}
          </View>
        ))}
      </TouchableOpacity>
    );
  }

  // Name/avatar for whoever left a reaction (me, or the person I'm chatting with).
  function reactorName(userId: string) {
    if (userId === currentUserId) return t('messages.reactionYou');
    return otherUser?.display_name || otherUser?.username || '—';
  }
  function renderReactorAvatar(userId: string, size: number) {
    const p = userId === currentUserId ? myProfile : otherUser;
    if ((p as any)?.avatar_url) return <Image source={{ uri: (p as any).avatar_url }} style={{ width: size, height: size, borderRadius: RADIUS.full }} />;
    return (
      <LinearGradient colors={GRADIENTS.avatar} style={{ width: size, height: size, borderRadius: RADIUS.full, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: '#fff', fontSize: size * 0.42, fontWeight: '800' }}>
          {((p as any)?.display_name || (p as any)?.username || '?').charAt(0).toUpperCase()}
        </Text>
      </LinearGradient>
    );
  }

  // Pick an image/GIF from the library and stage it as the next message's attachment.
  async function attachImage() {
    if (!currentUserId || attaching) return;
    setAttaching(true);
    try {
      const att = await pickImageAttachment(currentUserId);
      if (att) setPendingAttachment(att);
    } catch { Alert.alert(t('attach.uploadFailed')); }
    setAttaching(false);
  }

  // Start a studio session and drop the invite into this thread. Deliberately
  // NOT a ring: the card waits in the conversation and gets opened when the
  // other person is actually free (see lib/studioInvite for the reasoning).
  // The session is created FIRST — if that fails there's nothing to invite to,
  // and a card pointing at a session that doesn't exist is worse than no card.
  const [startingStudio, setStartingStudio] = useState(false);
  async function startStudioInvite() {
    if (startingStudio || !currentUserId) return;
    if ((myProfile as any)?.hidden) {
      Alert.alert(t('messages.hiddenTitle'), t('messages.hiddenBody'));
      return;
    }
    setStartingStudio(true);
    try {
      const session = await createStudioSession('');
      const body = studioInviteBody({
        sessionId: session.id,
        code: session.join_code,
        title: session.title || '',
      });
      const { data, error } = await supabase.from('messages')
        .insert({ sender_id: currentUserId, receiver_id: id, body })
        .select().single();
      if (error || !data) throw error ?? new Error('send failed');
      impactLight();
      setMessages(prev => [...prev, data]);
      flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
      // A dedicated notification type so the push can say "invited you to a
      // studio session" rather than showing the encoded body.
      createNotification({ userId: String(id), actorId: currentUserId, type: 'studio_invite' });
      router.push(`/studio/${session.id}`);
    } catch {
      Alert.alert(t('studioInvite.failedTitle'), t('studioInvite.failedBody'));
    } finally {
      setStartingStudio(false);
    }
  }

  async function sendMessage() {
    if ((!newMessage.trim() && !pendingAttachment && !stagedPost) || !currentUserId || sending) return;
    // Hidden accounts browse/listen only — no DMs while invisible.
    if ((myProfile as any)?.hidden) {
      Alert.alert(t('messages.hiddenTitle'), t('messages.hiddenBody'));
      return;
    }
    // Link safety: refuse to SEND a message containing a dangerous link (bad
    // scheme, embedded credentials, blocklisted host) — stops malicious links
    // from propagating, in addition to the open-time guard on the recipient side.
    const linkScan = scanText(newMessage.trim());
    if (linkScan.verdict === 'block') {
      Alert.alert(t('messages.unsafeLinkTitle'), t('messages.unsafeLinkBody'));
      return;
    }
    setSending(true);
    const prevText = newMessage;
    const prevAttachment = pendingAttachment;
    const prevStaged = stagedPost;
    // What to send, in order: the staged post first (a bare post link, which the
    // thread renders as a rich card), then the typed text / attachment. Either
    // half may be absent — a bubble reply with no text just sends the card.
    const bodies: string[] = [];
    if (stagedPost) bodies.push(`https://laybell.app/post/${stagedPost}`);
    const textBody = pendingAttachment ? attachmentBody(pendingAttachment, newMessage.trim()) : newMessage.trim();
    if (textBody) bodies.push(textBody);
    setNewMessage('');
    setPendingAttachment(null);
    setStagedPost(null);
    let anyOk = false;
    let firstErr: any = null;
    for (const body of bodies) {
      const { data, error } = await supabase.from('messages')
        .insert({ sender_id: currentUserId, receiver_id: id, body })
        .select().single();
      if (!error && data) { anyOk = true; setMessages(prev => [...prev, data]); }
      else if (!firstErr) firstErr = error;
    }
    if (anyOk) {
      impactLight(); // soft confirming tap on a sent message
      // Offset 0 is the bottom on an inverted list — a no-op unless they'd
      // scrolled up; the sent message lands at the bottom on its own.
      flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
      // Notify recipient — only on first message of session to avoid spam
      if (messages.filter(m => m.sender_id === currentUserId).length === 0) {
        createNotification({ userId: String(id), actorId: currentUserId, type: 'message' });
      }
    } else {
      // Send failed — restore everything so nothing the user staged or wrote is
      // silently dropped.
      setNewMessage(prevText);
      setPendingAttachment(prevAttachment);
      setStagedPost(prevStaged);
      // The minor-safety policy (supabase/sql/minor_safety.sql) rejects a first
      // DM to an under-18 who doesn't follow you. That surfaces as a generic RLS
      // violation, so translate it rather than leaving the sender staring at a
      // failed send with no reason.
      if (/row-level security|violates row/i.test(firstErr?.message ?? '')) {
        Alert.alert(t('messages.cannotMessageTitle'), t('messages.cannotMessageBody'));
      }
    }
    setSending(false);
  }

  function formatTime(dateString: string) {
    return new Date(dateString).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // Open the story a reply points at — stories live 24h, so check first and
  // explain when it's gone (the stillshot in the chat remains either way).
  async function openStoryReply(ref: StoryReplyRef) {
    try {
      const { data } = await supabase
        .from('stories').select('id, expires_at').eq('id', ref.storyId).maybeSingle();
      if (!data || new Date(data.expires_at).getTime() <= Date.now()) {
        Alert.alert(t('messages.storyUnavailableTitle'), t('messages.storyUnavailableBody'));
        return;
      }
      router.push(`/story/${ref.ownerId}`);
    } catch {
      Alert.alert(t('messages.storyUnavailableTitle'), t('messages.storyUnavailableBody'));
    }
  }

  // Open a link found in a message. Laybell links route inside the app; anything
  // else opens externally.
  function openLink(url: string) {
    const path = internalPathFromUrl(url);
    if (path) router.push(path as any);
    // External links route through the safety guard (destination shown, risky
    // links flagged, dangerous ones blocked) instead of opening directly.
    else linkGuard.open(url, { context: 'message' });
  }

  // Render a message body with any URLs as tappable links. Laybell post links
  // show as a friendly "View post" instead of the raw URL.
  function renderBody(body: string, isOwn: boolean) {
    const parts = body.split(/(laybell:\/\/\S+|https?:\/\/\S+)/g);
    return (
      <Text style={[styles.bubbleText, isOwn && styles.bubbleTextOwn]}>
        {parts.map((part, i) => {
          if (!part) return null;
          if (part.startsWith('laybell://') || /^https?:\/\//.test(part)) {
            const path = internalPathFromUrl(part);
            const label = path?.startsWith('/post/') ? t('messages.viewPost') : part;
            return (
              <Text
                key={i}
                style={[styles.link, isOwn ? styles.linkOwn : styles.linkOther]}
                onPress={() => openLink(part)}
              >
                {label}
              </Text>
            );
          }
          return part;
        })}
      </Text>
    );
  }

  if (loading) {
    return (
      <SwipeBackPager>
      <View style={styles.container}>
        <View style={[styles.header, { paddingTop: insets.top }]}>
          <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}
          accessibilityRole="button" accessibilityLabel={t('a11y.back')}>
            <Ionicons name="chevron-back" size={26} color={colors.text} />
          </TouchableOpacity>
        </View>
        <ChatThreadSkeleton rows={9} />
      </View>
      </SwipeBackPager>
    );
  }

  return (
    <SwipeBackPager>
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}
          accessibilityRole="button" accessibilityLabel={t('a11y.back')}>
          <Ionicons name="chevron-back" size={26} color={colors.text} />
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerUser} activeOpacity={0.7} onPress={() => router.push(`/profile/${id}`)}>
          <View>
            {otherUser?.avatar_url ? (
              <Image source={{ uri: otherUser.avatar_url }} style={styles.headerAvatar} />
            ) : (
              <LinearGradient colors={GRADIENTS.avatar} style={styles.headerAvatar}>
                <Text style={styles.headerAvatarText}>{(otherUser?.display_name || otherUser?.username || '?').charAt(0).toUpperCase()}</Text>
              </LinearGradient>
            )}
            {otherOnline && <View style={styles.headerPresenceDot} pointerEvents="none" />}
          </View>
          <View style={styles.headerInfo}>
            <View style={styles.headerNameRow}>
              <Text style={styles.headerName} numberOfLines={1}>{otherUser?.display_name}</Text>
              <BadgeEmblem profile={otherUser} size={14} />
            </View>
            {!!otherUser?.username && <Text style={styles.headerUsername} numberOfLines={1}>@{otherUser.username}</Text>}
          </View>
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerMenuBtn} onPress={startStudioInvite} disabled={startingStudio}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button" accessibilityLabel={t('studioInvite.start')}>
          {startingStudio
            ? <ActivityIndicator size="small" color={colors.textSecondary} />
            : <Ionicons name="mic-outline" size={21} color={colors.text} />}
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerMenuBtn} onPress={() => setMenuOpen(true)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button" accessibilityLabel={t('a11y.moreOptions')}>
          <Ionicons name="ellipsis-horizontal" size={22} color={colors.text} />
        </TouchableOpacity>
      </View>

      {/* Only the message list avoids the keyboard. The compose bar lives OUTSIDE
          this KAV and slides itself (kbShift) — so the KAV's padding can't also
          shove the absolute bar, which is what made the pill vanish while typing. */}
      <KeyboardAvoidingView style={styles.chatBody} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <FlatList
        ref={flatListRef}
        // See the note by `orderedMessages`. Offset 0 is the bottom of the
        // conversation, so the thread opens there without scrolling.
        inverted
        data={orderedMessages}
        keyExtractor={item => item.id}
        CellRendererComponent={CellRenderer}
        // 'on-drag', NOT 'interactive'. Interactive dismissal tracks the finger in
        // the ScrollView's OWN coordinate space, and `inverted` flips that space —
        // so a swipe up was read as a swipe down and the keyboard/compose bar moved
        // the wrong way. on-drag needs no direction: any drag dismisses. Taps
        // (long-press to react) stay alive with the keyboard up either way.
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        // paddingTOP, not bottom: inverted flips the content, so the start of the
        // content is the visual bottom. This is the clearance under the floating
        // compose bar, which the transcript scrolls beneath.
        contentContainerStyle={[styles.messagesList, { paddingTop: insets.bottom + 76 }]}
        ListEmptyComponent={
          // Counter-flipped: inverted applies scaleY(-1) to the list, and unlike
          // the cells the empty component gets no correction of its own.
          <View style={[styles.emptyContainer, styles.unflip]}>
            <Text style={styles.emptyText}>{t('messages.startConversation', { name: otherUser?.display_name ?? '' })}</Text>
          </View>
        }
        renderItem={({ item }) => {
          const isOwn = item.sender_id === currentUserId;
          const timeOpacity = getTimeOpacity(item.id);
          // A story reply renders as its stillshot + the text underneath.
          const storyRef = parseStoryReply(item.body);
          if (storyRef) {
            return (
              <View style={[styles.bubbleWrap, isOwn ? styles.bubbleWrapOwn : styles.bubbleWrapOther]}>
                <Text style={styles.storyReplyLabel}>
                  {isOwn ? t('messages.youRepliedStory') : t('messages.repliedYourStory')}
                </Text>
                <TouchableOpacity activeOpacity={0.85} onPress={() => openStoryReply(storyRef)} onLongPress={() => openPicker(item.id)} delayLongPress={280}>
                  {storyRef.thumb ? (
                    <Image source={{ uri: storyRef.thumb }} style={styles.storyReplyThumb} />
                  ) : (
                    <LinearGradient colors={GRADIENTS.primarySoft} style={[styles.storyReplyThumb, styles.storyReplyThumbEmpty]}>
                      <Ionicons name="play-circle" size={30} color="#fff" />
                    </LinearGradient>
                  )}
                </TouchableOpacity>
                {storyRef.text ? (
                  isOwn ? (
                    <LinearGradient
                      colors={bubbleBlue}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={[styles.bubble, styles.bubbleOwn, styles.storyReplyBubble]}
                    >
                      <TranslatableText text={storyRef.text} render={(s) => renderBody(s, isOwn)} linkStyle={{ color: isOwn ? 'rgba(255,255,255,0.85)' : colors.textSecondary }} />
                    </LinearGradient>
                  ) : (
                    <View style={[styles.bubble, styles.bubbleOther, styles.storyReplyBubble]}>
                      <TranslatableText text={storyRef.text} render={(s) => renderBody(s, isOwn)} linkStyle={{ color: isOwn ? 'rgba(255,255,255,0.85)' : colors.textSecondary }} />
                    </View>
                  )
                ) : null}
                <Animated.Text style={[styles.cardTime, { opacity: timeOpacity }]}>{formatTime(item.created_at)}</Animated.Text>
                {renderReactions(item.id, isOwn)}
              </View>
            );
          }
          const att = parseAttachment(item.body);
          // An image/GIF attachment: the media, then an optional caption bubble.
          if (att) {
            return (
              <View style={[styles.bubbleWrap, isOwn ? styles.bubbleWrapOwn : styles.bubbleWrapOther]}>
                <TouchableOpacity
                  activeOpacity={0.9}
                  onPress={att.type === 'gif'
                    ? () => openGifAttachment(att, { userId: currentUserId, onView: () => setViewerUrl(att.url), canDelete: isOwn, onDelete: () => deleteMessage(item.id) })
                    : () => setViewerUrl(att.url)}
                  onLongPress={att.type === 'gif'
                    ? () => openGifAttachment(att, { userId: currentUserId, onView: () => setViewerUrl(att.url), canDelete: isOwn, onDelete: () => deleteMessage(item.id) })
                    : () => openPicker(item.id)}
                  delayLongPress={280}
                >
                  <AttachmentView url={att.url} w={att.w} h={att.h} />
                </TouchableOpacity>
                {att.text ? (
                  isOwn ? (
                    <LinearGradient colors={bubbleBlue} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.bubble, styles.bubbleOwn, styles.attachCaption]}>
                      <TranslatableText text={att.text} render={(s) => renderBody(s, isOwn)} linkStyle={{ color: 'rgba(255,255,255,0.85)' }} />
                    </LinearGradient>
                  ) : (
                    <View style={[styles.bubble, styles.bubbleOther, styles.attachCaption]}>
                      <TranslatableText text={att.text} render={(s) => renderBody(s, isOwn)} linkStyle={{ color: colors.textSecondary }} />
                    </View>
                  )
                ) : null}
                <Animated.Text style={[styles.cardTime, { opacity: timeOpacity }]}>{formatTime(item.created_at)}</Animated.Text>
                {renderReactions(item.id, isOwn)}
              </View>
            );
          }
          const offer = parseOffer(item.body);
          // A buy-offer: a standalone card the seller answers in place. No chat
          // bubble — the amount is the message, and Accept/Decline belong on it.
          if (offer) {
            return (
              <View style={[styles.bubbleWrap, isOwn ? styles.bubbleWrapOwn : styles.bubbleWrapOther]}>
                <TouchableOpacity activeOpacity={1} onLongPress={() => openPicker(item.id)} delayLongPress={280}>
                  <OfferMessageCard
                    offer={offer}
                    status={offerOrders[offer.orderId]?.status}
                    createdAt={offerOrders[offer.orderId]?.created_at}
                    isOwn={isOwn}
                    onSettled={() => setOfferNonce((n) => n + 1)}
                  />
                </TouchableOpacity>
                <Animated.Text style={[styles.cardTime, { opacity: timeOpacity }]}>{formatTime(item.created_at)}</Animated.Text>
                {renderReactions(item.id, isOwn)}
              </View>
            );
          }
          const studioInvite = parseStudioInvite(item.body);
          // A studio-session invite: a standalone card with Join, checked against
          // the session's live status so an ended session says so instead of
          // offering a button that fails.
          if (studioInvite) {
            return (
              <View style={[styles.bubbleWrap, isOwn ? styles.bubbleWrapOwn : styles.bubbleWrapOther]}>
                <TouchableOpacity activeOpacity={1} onLongPress={() => openPicker(item.id)} delayLongPress={280}>
                  <StudioInviteCard invite={studioInvite} isOwn={isOwn} />
                </TouchableOpacity>
                <Animated.Text style={[styles.cardTime, { opacity: timeOpacity }]}>{formatTime(item.created_at)}</Animated.Text>
                {renderReactions(item.id, isOwn)}
              </View>
            );
          }
          const postId = sharedPostId(item.body);
          // A shared post renders as a standalone preview card (no chat bubble).
          if (postId) {
            return (
              <View style={[styles.bubbleWrap, isOwn ? styles.bubbleWrapOwn : styles.bubbleWrapOther]}>
                <TouchableOpacity activeOpacity={0.9} onLongPress={() => openPicker(item.id)} delayLongPress={280}>
                  <SharedPostCard postId={postId} />
                </TouchableOpacity>
                <Animated.Text style={[styles.cardTime, { opacity: timeOpacity }]}>{formatTime(item.created_at)}</Animated.Text>
                {renderReactions(item.id, isOwn)}
              </View>
            );
          }
          return (
            <View style={[styles.bubbleRow, isOwn ? styles.bubbleRowOwn : styles.bubbleRowOther]}>
              {/* Time sits OUTSIDE the bubble, vertically centered to its height. */}
              {isOwn && <Animated.Text style={[styles.msgTime, { opacity: timeOpacity }]}>{formatTime(item.created_at)}</Animated.Text>}
              {/* Bubble + its reactions stack together, so the reaction anchors to
                  the bubble's inner-bottom corner regardless of the row's width. */}
              <View style={[styles.bubbleStack, isOwn ? styles.bubbleStackOwn : styles.bubbleStackOther]}>
                <TouchableOpacity activeOpacity={1} onPress={() => showTap(item.id)} onLongPress={() => openPicker(item.id)} delayLongPress={280} style={styles.bubbleFill}>
                  {isOwn ? (
                    <LinearGradient
                      colors={bubbleBlue}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={[styles.bubble, styles.bubbleFill, styles.bubbleOwn]}
                    >
                      <TranslatableText text={item.body} render={(s) => renderBody(s, isOwn)} linkStyle={{ color: isOwn ? 'rgba(255,255,255,0.85)' : colors.textSecondary }} />
                    </LinearGradient>
                  ) : (
                    <View style={[styles.bubble, styles.bubbleFill, styles.bubbleOther]}>
                      <TranslatableText text={item.body} render={(s) => renderBody(s, isOwn)} linkStyle={{ color: isOwn ? 'rgba(255,255,255,0.85)' : colors.textSecondary }} />
                    </View>
                  )}
                </TouchableOpacity>
                {renderReactions(item.id, isOwn)}
              </View>
              {!isOwn && <Animated.Text style={[styles.msgTime, { opacity: timeOpacity }]}>{formatTime(item.created_at)}</Animated.Text>}
            </View>
          );
        }}
      />
      </KeyboardAvoidingView>

      <Reanimated.View style={[styles.inputBarWrap, barSlide]}>
      {stagedPost && (
        // The post you're replying to (from a feed social-proof bubble), shown as
        // a compact card above the composer with an ✕ to drop it.
        <View style={styles.attachPreviewRow}>
          <View style={styles.stagedPostWrap}>
            <SharedPostCard postId={stagedPost} />
            <TouchableOpacity style={styles.attachRemove} onPress={() => setStagedPost(null)} hitSlop={8}
              accessibilityRole="button" accessibilityLabel={t('a11y.clear')}>
              <Ionicons name="close-circle" size={22} color={colors.text} />
            </TouchableOpacity>
          </View>
        </View>
      )}
      {pendingAttachment && (
        // Full-width row is a keyboard-dismiss zone; the box hugs the GIF only, so
        // tapping the space beside it exits typing rather than doing nothing.
        <Pressable accessibilityRole="button" accessibilityLabel={t('a11y.clear')} style={styles.attachPreviewRow} onPress={() => Keyboard.dismiss()}>
          <View style={styles.attachPreviewItem}>
            <AttachmentView url={pendingAttachment.url} w={pendingAttachment.w} h={pendingAttachment.h} maxWidth={110} radius={12} />
            <TouchableOpacity style={styles.attachRemove} onPress={() => setPendingAttachment(null)} hitSlop={8}
              accessibilityRole="button" accessibilityLabel={t('a11y.removeAttachment')}>
              <Ionicons name="close-circle" size={22} color={colors.text} />
            </TouchableOpacity>
          </View>
        </Pressable>
      )}
      <View
        // No solid bar — just the floating input pill + send circle over the
        // messages, for a cleaner look.
        style={[styles.inputBar, { paddingBottom: kbUp ? SPACING.sm + 2 : Math.max(insets.bottom, SPACING.sm) + SPACING.sm }]}
      >
        <TouchableOpacity style={styles.attachBtn} onPress={attachImage} disabled={attaching} activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={attaching ? t('a11y.uploading') : t('a11y.attachImage')}
          accessibilityState={{ disabled: attaching, busy: attaching }}>
          {attaching ? <ActivityIndicator size="small" color={colors.textSecondary} /> : <Ionicons name="image-outline" size={24} color={colors.textSecondary} />}
        </TouchableOpacity>
        <TouchableOpacity style={styles.gifBtn} onPress={() => setGifOpen(true)} activeOpacity={0.7}>
          <Text style={styles.gifBtnText}>GIF</Text>
        </TouchableOpacity>
        <TextInput
          style={[styles.input, { backgroundColor: inputFill, borderColor: inputBorder }]}
          placeholder={t('messages.inputPlaceholder')}
          placeholderTextColor={colors.textTertiary}
          value={newMessage}
          onChangeText={setNewMessage}
          multiline
          maxLength={500}
        />
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={sendMessage}
          disabled={(!newMessage.trim() && !pendingAttachment && !stagedPost) || sending}
          style={(!newMessage.trim() && !pendingAttachment && !stagedPost) && styles.sendBtnDisabled}
          accessibilityRole="button"
          accessibilityLabel={t('a11y.send')}
          accessibilityState={{
            disabled: (!newMessage.trim() && !pendingAttachment && !stagedPost) || sending,
            busy: sending,
          }}
        >
          <View style={[styles.sendBtn, { backgroundColor: colors.text }]}>
            {sending
              ? <ActivityIndicator color={colors.background} size="small" />
              : <Ionicons name="arrow-up" size={20} color={colors.background} />
            }
          </View>
        </TouchableOpacity>
      </View>
      </Reanimated.View>

      <GifPickerModal visible={gifOpen} userId={currentUserId} onClose={() => setGifOpen(false)} onSelect={(g) => setPendingAttachment({ type: 'gif', url: g.url, w: g.w, h: g.h, src: g.src })} />
      <ImageViewerModal state={viewerUrl ? { url: viewerUrl } : null} onClose={() => setViewerUrl(null)} />

      {/* Reaction picker — a floating tapback pill over a dimmed backdrop. */}
      <Modal visible={pickerFor !== null} transparent animationType="fade" onRequestClose={() => setPickerFor(null)}>
        <Pressable style={styles.pickerBackdrop} onPress={() => setPickerFor(null)}>
          <View style={styles.pickerRow}>
            {TAPBACKS.map((emoji) => (
              <TouchableOpacity
                key={emoji}
                activeOpacity={0.6}
                onPress={() => pickerFor && applyReaction(pickerFor, emoji)}
                style={styles.pickerEmojiBtn}
              >
                <Text style={styles.pickerEmoji}>{emoji}</Text>
              </TouchableOpacity>
            ))}
          </View>
          {/* Message actions — Copy (plain text) + Delete for you (any) + Unsend (own). */}
          <Pressable style={styles.msgActionCard} onPress={() => {}}>
            {(() => {
              const b = pickerFor ? messages.find((m) => m.id === pickerFor)?.body : null;
              const text = b && !parseAttachment(b) && !parseOffer(b) && !parseStudioInvite(b) && !sharedPostId(b) && !parseStoryReply(b) ? b : null;
              return text ? (
                <TouchableOpacity style={styles.msgActionRow} activeOpacity={0.7} onPress={() => copyPicker(text)}>
                  <Ionicons name="copy-outline" size={19} color={colors.text} />
                  <Text style={[styles.msgActionText, { color: colors.text }]}>{t('messages.copy')}</Text>
                </TouchableOpacity>
              ) : null;
            })()}
            <TouchableOpacity style={styles.msgActionRow} activeOpacity={0.7} onPress={() => pickerFor && deleteForMe(pickerFor)}>
              <Ionicons name="eye-off-outline" size={19} color={colors.text} />
              <Text style={[styles.msgActionText, { color: colors.text }]}>{t('messages.deleteForYou')}</Text>
            </TouchableOpacity>
            {pickerFor && messages.find((m) => m.id === pickerFor)?.sender_id === currentUserId ? (
              <TouchableOpacity style={styles.msgActionRow} activeOpacity={0.7} onPress={() => pickerFor && unsendPicker(pickerFor)}>
                <Ionicons name="arrow-undo-outline" size={19} color={UNSEND_RED} />
                <Text style={[styles.msgActionText, { color: UNSEND_RED }]}>{t('messages.unsend')}</Text>
              </TouchableOpacity>
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Who reacted — tap a reaction to see each person and their emoji. */}
      <Modal visible={reactorsFor !== null} transparent animationType="fade" onRequestClose={() => setReactorsFor(null)}>
        <Pressable style={styles.reactorBackdrop} onPress={() => setReactorsFor(null)}>
          <Pressable style={styles.reactorCard} onPress={() => {}}>
            <Text style={styles.reactorTitle}>{t('messages.reactionsTitle')}</Text>
            {(reactorsFor ? reactions[reactorsFor] || [] : []).map((r) => (
              <TouchableOpacity
                key={r.user_id + r.emoji}
                style={styles.reactorRow}
                activeOpacity={0.7}
                onPress={() => { setReactorsFor(null); if (r.user_id !== currentUserId) router.push(`/profile/${r.user_id}`); }}
              >
                {renderReactorAvatar(r.user_id, 36)}
                <Text style={styles.reactorName} numberOfLines={1}>{reactorName(r.user_id)}</Text>
                <Text style={[styles.reactorEmoji, r.emoji === '❤️' && styles.reactionHeart]}>{r.emoji}</Text>
              </TouchableOpacity>
            ))}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Chat options — 3-dot menu (report, and more in the future). */}
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={styles.menuBackdrop} onPress={() => setMenuOpen(false)}>
          <View style={[styles.menuCard, { top: insets.top + 52 }]}>
            <TouchableOpacity
              style={styles.menuItem}
              activeOpacity={0.7}
              onPress={() => { setMenuOpen(false); reportUser(String(id)); }}
            >
              <Ionicons name="flag-outline" size={18} color={colors.error} />
              <Text style={[styles.menuItemText, { color: colors.error }]}>{t('chat.report')}</Text>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Modal>
    </View>
    </SwipeBackPager>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  chatBody: { flex: 1 },
  loadingContainer: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },

  // The chat presents as an iOS page sheet (it sits above the messages list's
  // transparent modal), so content starts at the SHEET's top — only a little
  // breathing room is needed, not status-bar clearance.
  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: SPACING.sm,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.md,
    borderBottomWidth: 0.5, borderBottomColor: colors.border, gap: SPACING.xs,
  },
  backBtn: { padding: SPACING.xs },
  headerUser: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  headerAvatar: {
    width: 40, height: 40, borderRadius: RADIUS.full,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)',
  },
  headerAvatarText: { color: colors.text, fontSize: 17, fontWeight: '800' },
  headerPresenceDot: {
    position: 'absolute', bottom: -1, right: -1,
    width: 13, height: 13, borderRadius: 999,
    backgroundColor: colors.success, borderWidth: 2.5, borderColor: colors.background,
  },
  headerInfo: { flex: 1 },
  headerNameRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  headerName: { color: colors.text, fontSize: 16, fontWeight: '800', letterSpacing: -0.2 },
  headerUsername: { color: colors.textSecondary, fontSize: 13 },
  headerMenuBtn: { padding: SPACING.xs, marginLeft: SPACING.xs },

  // 3-dot chat-options menu: a small card dropping from the top-right.
  menuBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.15)' },
  menuCard: {
    position: 'absolute', right: SPACING.md,
    minWidth: 180, backgroundColor: colors.surfaceElevated,
    borderRadius: RADIUS.lg, paddingVertical: SPACING.xs,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 10,
  },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm + 2 },
  menuItemText: { fontSize: 15, fontWeight: '600' },

  messagesList: { padding: SPACING.md, gap: 2, flexGrow: 1 },

  bubbleWrap: { marginBottom: SPACING.xs },
  bubbleWrapOwn: { alignItems: 'flex-end' },
  bubbleWrapOther: { alignItems: 'flex-start' },
  // Text-message row: the bubble + a small time on its INNER side, bottom-aligned
  // (time to the left of sent bubbles, to the right of received ones).
  bubbleRow: { flexDirection: 'row', alignItems: 'flex-end', marginBottom: SPACING.xs, gap: 6 },
  bubbleRowOwn: { justifyContent: 'flex-end' },
  bubbleRowOther: { justifyContent: 'flex-start' },
  // Side time, vertically centered to the bubble's mid-height (not the corner).
  msgTime: { fontSize: 10, color: colors.textTertiary, alignSelf: 'center' },
  // The stack carries the width cap; the bubble fills it (a %-maxWidth on the
  // bubble wouldn't resolve inside an auto-width wrapper).
  bubbleFill: { maxWidth: '100%' },
  bubble: { maxWidth: '80%', paddingHorizontal: 15, paddingVertical: 10, borderRadius: 26 },
  bubbleOwn: {
    borderBottomRightRadius: 9,
    shadowColor: '#0A7CFF', shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: { width: 0, height: 3 },
    elevation: 3,
  },
  bubbleOther: {
    backgroundColor: colors.surfaceElevated, borderBottomLeftRadius: 9,
    borderWidth: 1, borderColor: colors.border,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  // Regular (not medium) weight + SF's natural tight tracking = clean iOS look.
  bubbleText: { color: colors.text, fontSize: 17, lineHeight: 22, letterSpacing: -0.4, fontWeight: '400' },
  // Sent bubbles are the orange gradient → keep their text white in every theme
  // (the themed color went dark-on-orange in Light mode).
  bubbleTextOwn: { color: '#fff' },
  link: { textDecorationLine: 'underline', fontWeight: '700' },
  linkOwn: { color: '#fff' },
  linkOther: { color: colors.primaryLight },
  // Inline trailing timestamp — small + faded, baseline-flows after the message.
  inlineTime: { fontSize: 11, color: 'rgba(255,255,255,0.55)', fontWeight: '500' },
  inlineTimeOther: { color: colors.textTertiary },
  cardTime: { fontSize: 10, color: colors.textTertiary, marginTop: 3 },

  // Who-reacted list (tap a reaction).
  reactorBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', alignItems: 'center', justifyContent: 'center', padding: SPACING.xl },
  reactorCard: {
    width: '100%', maxWidth: 340, backgroundColor: colors.surfaceElevated,
    borderRadius: RADIUS.xl, paddingVertical: SPACING.md, paddingHorizontal: SPACING.md,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
  reactorTitle: { color: colors.text, fontSize: 16, fontWeight: '800', textAlign: 'center', marginBottom: SPACING.sm },
  reactorRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm + 2, paddingVertical: 7 },
  reactorName: { flex: 1, color: colors.text, fontSize: 15, fontWeight: '600' },
  reactorEmoji: { fontSize: 20 },

  // Bubble + reactions stack: caps the bubble width and holds the tapback pill
  // directly under it, aligned to the bubble's INNER edge (toward the middle) —
  // left for your own bubbles, right for received ones.
  bubbleStack: { maxWidth: '80%' },
  bubbleStackOwn: { alignItems: 'flex-start' },
  bubbleStackOther: { alignItems: 'flex-end' },
  // Rides up the bubble's inner side edge and pokes slightly OUT past the corner
  // (negative side margin) so it hugs the side edge, not the bottom edge.
  reactions: { flexDirection: 'row', gap: 3, marginTop: -12, zIndex: 2 },
  reactionsOwn: { marginLeft: -6 },
  reactionsOther: { marginRight: -6 },
  // No chip/border — just the bare emoji (+ count) hanging off the bubble.
  reactionChip: {
    flexDirection: 'row', alignItems: 'center', gap: 2,
    paddingHorizontal: 2,
  },
  reactionEmoji: { fontSize: 13 },
  // ❤️ (U+2764 + emoji VS) is drawn smaller and lower than the pictographic
  // tapbacks; bump its size and lift it so it lines up with the rest.
  reactionHeart: { fontSize: 15, transform: [{ translateY: -1 }] },
  reactionCount: { fontSize: 11, color: colors.textSecondary, fontWeight: '700' },

  // Reaction picker overlay.
  pickerBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'center', justifyContent: 'center' },
  pickerRow: {
    flexDirection: 'row', gap: 4,
    backgroundColor: colors.surfaceElevated,
    borderRadius: RADIUS.full, borderWidth: 1, borderColor: colors.border,
    paddingHorizontal: 8, paddingVertical: 8,
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 16, shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  pickerEmojiBtn: { width: 46, height: 46, borderRadius: RADIUS.full, alignItems: 'center', justifyContent: 'center' },
  pickerEmoji: { fontSize: 28 },
  // The action menu that hangs under the tapback pill on long-press.
  msgActionCard: {
    marginTop: SPACING.md, minWidth: 230, backgroundColor: colors.surfaceElevated,
    borderRadius: RADIUS.lg, paddingVertical: SPACING.xs, overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 10,
  },
  msgActionRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm + 3 },
  msgActionText: { fontSize: 15, fontWeight: '600' },

  emptyContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: SPACING.xxl },
  unflip: { transform: [{ scaleY: -1 }] },
  emptyText: { color: colors.textTertiary, fontSize: 14, textAlign: 'center' },

  // Story replies: the story's stillshot above the text bubble.
  storyReplyLabel: { color: colors.textTertiary, fontSize: 12, fontWeight: '600', marginBottom: 5 },
  storyReplyThumb: {
    width: 112, height: 178, borderRadius: 14,
    backgroundColor: colors.surfaceLight,
  },
  storyReplyThumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  storyReplyBubble: { marginTop: 6 },
  attachCaption: { marginTop: 4 },

  // Staged attachment preview above the compose bar.
  attachPreviewRow: { flexDirection: 'row', paddingHorizontal: SPACING.md, paddingBottom: SPACING.xs },
  attachPreviewItem: { alignSelf: 'flex-start' }, // hug the GIF; rest of the row dismisses the keyboard
  stagedPostWrap: { alignSelf: 'flex-start', maxWidth: 260 }, // the replied-to post card above the composer
  attachRemove: { position: 'absolute', top: -6, right: -6, backgroundColor: colors.background, borderRadius: RADIUS.full },
  // Image + GIF buttons on the compose bar.
  attachBtn: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  gifBtn: {
    height: 44, paddingHorizontal: 8, borderRadius: RADIUS.md,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1.5, borderColor: colors.textSecondary,
  },
  gifBtnText: { color: colors.textSecondary, fontSize: 12, fontWeight: '900', letterSpacing: 0.3 },

  // Floating frosted-glass bar (iOS-style): messages scroll under the blur.
  // The Animated wrapper owns the absolute position + keyboard slide.
  inputBarWrap: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  inputBar: {
    flexDirection: 'row', alignItems: 'flex-end',
    paddingHorizontal: SPACING.md, paddingTop: SPACING.sm + 2, gap: SPACING.xs,
  },
  // Solid rounded pill so it reads cleanly floating over the messages (no bar).
  input: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22, minHeight: 44, paddingHorizontal: SPACING.md + 2,
    paddingVertical: 11, color: colors.text, fontSize: 17, lineHeight: 22, maxHeight: 120,
  },
  // Flat solid circle — no glow/elevation (the halo read as Android Material).
  sendBtn: {
    width: 44, height: 44, borderRadius: RADIUS.full,
    alignItems: 'center', justifyContent: 'center',
  },
  sendBtnDisabled: { opacity: 0.35 },
});
