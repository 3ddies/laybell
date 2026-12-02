import {
  View, Text, StyleSheet, TouchableOpacity,
  ScrollView, Switch, Alert, Image, Linking,
  Animated, Easing, AccessibilityInfo,
} from 'react-native';
import { useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { supabase } from '../lib/supabase';
import { passwordResetRedirectUrl } from '../lib/authLink';
import { useProfile } from '../contexts/ProfileContext';
import { useOffline } from '../contexts/OfflineContext';
import { usePremium } from '../contexts/PremiumContext';
import { useTheme, useThemedStyles } from '../contexts/ThemeContext';
import { useTranslation } from '../contexts/LanguageContext';
import { formatBytes } from '../lib/format';
import { fetchWalletBalance } from '../lib/wallet';
import { JOBS_ENABLED } from '../lib/featureFlags';
import { resetAllCoachmarks } from '../lib/coachmarks';
import { fmtCents } from '../lib/donations';
import { LANGUAGES } from '../lib/i18n';
import BadgeEmblem from '../components/BadgeEmblem';
import PremiumBubbles from '../components/PremiumBubbles';
import SwipeBackPager from '../components/SwipeBackPager';
import LanguagePicker from '../components/LanguagePicker';
import ConfirmDialog from '../components/ConfirmDialog';
import Toast from '../components/Toast';
import { displayedTier } from '../lib/badges';
import {
  loadNotifPrefs, saveNotifPrefs, type NotifPrefs,
} from '../lib/notificationPrefs';
import { SPACING, RADIUS, GRADIENTS, PLUS_RED, type ThemeMode, type ThemePalette } from '../constants/theme';

// The three display modes shown in the Settings → Display section.
const DISPLAY_MODES: { key: ThemeMode; label: string; sub: string; swatch: string; ring: string }[] = [
  { key: 'dark',  label: 'Dark',  sub: 'Obsidian black',    swatch: '#040406', ring: '#2A2A2A' },
  { key: 'grey',  label: 'Grey',  sub: 'Lighter graphite',  swatch: '#2B2B2F', ring: '#54545C' },
  { key: 'light', label: 'Light', sub: 'Clean white',        swatch: '#FAFAFA', ring: '#DCDCE2' },
];

const APP_VERSION = '1.0.0';
const SUPPORT_EMAIL = 'support@laybell.app';

type SectionItem = {
  icon: any;
  label: string;
  onPress?: () => void;
  value?: boolean;
  onValueChange?: (v: boolean) => void;
  destructive?: boolean;
  chevron?: boolean;
  subtitle?: string;
};

// Tiny scattered "stars" for the Spotlight card's galaxy look — static layout
// (top in px inside the card, left as a %), varied size/brightness so the
// field reads as depth rather than a pattern. Confined to the TEXT-FREE
// columns — around the icon bubble on the left and the chevron on the right —
// so no dot can ever sit under the label/subtitle (which flex-fill the middle
// and may wrap in longer languages).
const GALAXY_STARS = [
  { top: 8, left: '15%', size: 2, opacity: 0.9 },
  { top: 30, left: '8%', size: 1.5, opacity: 0.55 },
  { top: 48, left: '13%', size: 2, opacity: 0.7 },
  { top: 10, left: '90%', size: 1.5, opacity: 0.8 },
  { top: 46, left: '88%', size: 2, opacity: 0.65 },
  // Densified (owner) — still only in the text-free columns. A couple of
  // 2.5px "near" stars among the 1-1.5px "far" ones is what gives the field
  // its depth; opacities stagger so no two neighbours read as a pair.
  { top: 20, left: '4%', size: 1, opacity: 0.45 },
  { top: 56, left: '7%', size: 1.5, opacity: 0.5 },
  { top: 4, left: '10%', size: 1.5, opacity: 0.6 },
  { top: 38, left: '17%', size: 2.5, opacity: 0.85 },
  { top: 26, left: '93%', size: 2.5, opacity: 0.75 },
  { top: 58, left: '91%', size: 1, opacity: 0.5 },
  { top: 6, left: '84%', size: 1, opacity: 0.45 },
  { top: 36, left: '82%', size: 1.5, opacity: 0.6 },
  // Lower band, added when the card grew to match Premium's height. Without
  // these the field stopped ~58px down and the bottom third read as empty sky.
  { top: 68, left: '11%', size: 1.5, opacity: 0.55 },
  { top: 80, left: '5%', size: 2, opacity: 0.7 },
  { top: 72, left: '16%', size: 1, opacity: 0.45 },
  { top: 70, left: '86%', size: 2, opacity: 0.7 },
  { top: 82, left: '92%', size: 1.5, opacity: 0.5 },
] as const;

// The Premium card's floating bubbles now live in components/PremiumBubbles —
// extracted verbatim (owner-tuned field: champagne-not-confetti, icon circle
// kept clear, ≤0.40 peaks under the label column) so the Premium+ paywall card
// carries the same signature.

function SettingsRow({ item }: { item: SectionItem }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <TouchableOpacity
      style={styles.row}
      onPress={item.onPress}
      disabled={!item.onPress && item.value === undefined}
      activeOpacity={item.onPress ? 0.7 : 1}
    >
      <View style={styles.rowIcon}>
        <Ionicons
          name={item.icon}
          size={22}
          color={item.destructive ? colors.error : colors.text}
        />
      </View>
      <View style={styles.rowContent}>
        <Text style={[styles.rowLabel, item.destructive && styles.rowLabelDestructive]}>
          {item.label}
        </Text>
        {item.subtitle && <Text style={styles.rowSubtitle}>{item.subtitle}</Text>}
      </View>
      {item.value !== undefined ? (
        <Switch
          value={item.value}
          onValueChange={item.onValueChange}
          trackColor={{ false: colors.border, true: colors.primary + '88' }}
          thumbColor={item.value ? colors.primary : colors.textTertiary}
        />
      ) : item.chevron !== false ? (
        <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
      ) : null}
    </TouchableOpacity>
  );
}

function Section({ title, items }: { title: string; items: SectionItem[] }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.sectionCard}>
        {items.map((item, i) => (
          <View key={item.label}>
            <SettingsRow item={item} />
            {i < items.length - 1 && <View style={styles.separator} />}
          </View>
        ))}
      </View>
    </View>
  );
}

// One collapsible row that lives INSIDE a shared card — the header row IS the
// button (icon + title + current-value subtitle + chevron), and tapping it lays
// its rows out below on a faintly recessed panel. It owns no card of its own, so
// a run of these reads as one iOS-style grouped list instead of a column of
// floating cards. `divider` draws the hairline down to the next row in the card.
function CollapsibleRow({ title, icon, subtitle, items, children, divider }: {
  title: string; icon: any; subtitle?: string; items?: SectionItem[]; children?: ReactNode; divider?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [open, setOpen] = useState(false);
  return (
    <>
      <TouchableOpacity style={styles.row} activeOpacity={0.7} onPress={() => setOpen((o) => !o)}>
        <View style={styles.rowIcon}>
          <Ionicons name={icon} size={23} color={colors.text} />
        </View>
        <View style={styles.rowContent}>
          <Text style={styles.rowLabel}>{title}</Text>
          {!!subtitle && <Text style={styles.rowSubtitle} numberOfLines={1}>{subtitle}</Text>}
        </View>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textTertiary} />
      </TouchableOpacity>
      {open && (
        <View style={styles.subPanel}>
          {children ?? (items ?? []).map((item, i) => (
            <View key={item.label}>
              {i > 0 && <View style={styles.separator} />}
              <SettingsRow item={item} />
            </View>
          ))}
        </View>
      )}
      {divider && <View style={styles.separator} />}
    </>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const { profile, update } = useProfile();
  // Mirrors profiles.hidden (the switch needs local state for instant feedback).
  const [hiddenOn, setHiddenOn] = useState(false);
  useEffect(() => { setHiddenOn(!!(profile as any)?.hidden); }, [profile]);
  // Laybell's email list. Mirrors the profile so it is right the moment the
  // screen opens, rather than after a round-trip.
  const [emailsOn, setEmailsOn] = useState(true);
  useEffect(() => { setEmailsOn((profile as any)?.marketing_opt_in !== false); }, [profile]);

  // Re-engagement push. Note the comparison runs the OTHER way to the email one
  // above: email is opt-out and so reads "not false", this is opt-in and reads
  // "is true". An account that has never chosen is OFF, and stays off until it
  // says otherwise. See supabase/sql/reengagement.sql for why the two differ.
  const [remindersOn, setRemindersOn] = useState(false);
  useEffect(() => { setRemindersOn((profile as any)?.reengage_opt_in === true); }, [profile]);
  // Active Status (green online dot). Opt-OUT, on by default — and reciprocal: off
  // means you can't see others' dots and they can't see yours (enforced server-side
  // in online_user_ids()). Mirrors the profile so the switch is right on open.
  const [activeStatusOn, setActiveStatusOn] = useState(true);
  useEffect(() => { setActiveStatusOn((profile as any)?.active_status_enabled !== false); }, [profile]);
  // Account-wide engagement-privacy defaults (post_privacy.sql). Each applies to
  // ALL your posts; a per-post toggle in the composer can still diverge. Mirrors
  // the profile so the switches are right on open.
  const [hideLikesOn, setHideLikesOn] = useState(false);
  const [commentsOffOn, setCommentsOffOn] = useState(false);
  const [hideSavesOn, setHideSavesOn] = useState(false);
  useEffect(() => {
    setHideLikesOn((profile as any)?.hide_like_count_default === true);
    setCommentsOffOn((profile as any)?.comments_disabled_default === true);
    setHideSavesOn((profile as any)?.hide_save_count_default === true);
  }, [profile]);
  const { colors, mode, setMode } = useTheme();
  const { usageBytes, prefs: offlinePrefs, setPref: setOfflinePref } = useOffline();
  const { isPremium, isPremiumPlus } = usePremium();
  const { t, lang } = useTranslation();
  const [langPickerVisible, setLangPickerVisible] = useState(false);
  // Polished confirmations (replace the OS Alerts for logout / change password /
  // delete account) + a toast for the in-place success messages.
  const [dialog, setDialog] = useState<null | 'logout' | 'password' | 'delete' | 'deleteConfirm'>(null);
  const [toast, setToast] = useState<{ title: string; message?: string } | null>(null);
  const styles = useThemedStyles(makeStyles);

  // Per-category notification toggles (persisted locally). The "All" row is
  // derived — on when every category is on, and flips all of them at once.
  const [notifPrefs, setNotifPrefs] = useState<NotifPrefs>({
    likes: true, comments: true, follows: true, messages: true,
  });
  useEffect(() => { loadNotifPrefs().then(setNotifPrefs); }, []);


  const allNotifsOn = notifPrefs.likes && notifPrefs.comments && notifPrefs.follows && notifPrefs.messages;

  function setNotifPref(key: keyof NotifPrefs, value: boolean) {
    const next = { ...notifPrefs, [key]: value };
    setNotifPrefs(next);
    saveNotifPrefs(next);
  }
  function setAllNotifs(value: boolean) {
    const next: NotifPrefs = { likes: value, comments: value, follows: value, messages: value };
    setNotifPrefs(next);
    saveNotifPrefs(next);
    // Turning everything OFF turns reminders off too — "all notifications, off"
    // has to mean it, and a promotional push arriving after that switch is the
    // most annoying notification the app could send.
    //
    // Turning everything ON does NOT turn reminders back on, and the asymmetry
    // is the point: App Store guideline 4.5.4 wants promotional push to be
    // something the user explicitly opted into. A master switch quietly opting
    // them in is exactly what that rule exists to stop. They turn it on itself.
    if (!value && remindersOn) toggleReminders(false);
  }

  function handleLogout() { setDialog('logout'); }

  // ── Polished-dialog actions ──────────────────────────────────────────────
  function doLogout() { setDialog(null); supabase.auth.signOut(); }

  async function doSendPasswordReset() {
    setDialog(null);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user?.email) { setToast({ title: t('cpw.failTitle'), message: t('cpw.failBody') }); return; }
    // redirectTo is what makes the emailed link come BACK to the app, where
    // (auth)/reset-password can actually set the password. Without it Supabase
    // sends the user to the project's Site URL — a web page with no way to
    // finish, which is why "change password" appeared to do nothing.
    const { error } = await supabase.auth.resetPasswordForEmail(user.email, {
      redirectTo: passwordResetRedirectUrl(),
    });
    // Report the real outcome. This used to claim "Email Sent" unconditionally,
    // so a rate-limited or failed send looked identical to a successful one.
    if (error) {
      setToast({
        title: t('cpw.failTitle'),
        message: /rate|security purposes/i.test(error.message) ? t('auth.rateLimited') : error.message,
      });
      return;
    }
    setToast({ title: t('cpw.sentTitle'), message: t('cpw.sentBody') });
  }

  async function doHide3mo() {
    setDialog(null);
    const ok = await setHidden(true, { delete_requested_at: new Date().toISOString(), delete_immediately: false });
    if (ok) setToast({ title: t('delete.hiddenTitle'), message: t('delete.hiddenBody') });
  }

  // Deleting strands any withdrawable balance. The ledger is append-only and
  // deliberately refuses to erase the entries (fix_ledger_blocks_deletion.sql), so
  // the money survives in an anonymised account that nobody can reach — correct
  // accounting, and a horrible surprise if the app never mentioned it.
  //
  // WARN, never block: it is their account and their decision. And a failed
  // balance lookup must not stand between someone and deleting their account, so
  // every error path here falls through to the delete.
  async function confirmDeleteWithBalance() {
    let availableCents = 0;
    try { availableCents = (await fetchWalletBalance()).totalCents ?? 0; } catch { /* fall through */ }
    if (availableCents > 0) {
      setDialog(null);
      Alert.alert(
        t('delete.balanceTitle'),
        t('delete.balanceBody', { amount: fmtCents(availableCents) }),
        [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('delete.balanceDeleteAnyway'), style: 'destructive', onPress: () => { void doDeletePermanent(); } },
        ],
      );
      return;
    }
    void doDeletePermanent();
  }

  async function doDeletePermanent() {
    setDialog(null);
    const ok = await setHidden(true, { delete_requested_at: new Date().toISOString(), delete_immediately: true });
    if (!ok) return;
    // Reported accounts aren't auto-deleted after 48h, so don't promise the email
    // reuse timeline to them. Check before sign-out (the RPC needs auth.uid()).
    let reported = false;
    try { const { data } = await supabase.rpc('current_account_has_reports'); reported = data === true; } catch {}
    await supabase.auth.signOut();
    Alert.alert(t('delete.doneTitle'), reported ? t('delete.doneReported') : t('delete.doneClean'));
  }

  // ── Hide profile / soft deletion ─────────────────────────────────────────
  // hidden=true makes the account invisible to others (server-side restrictive
  // policies hide posts/stories/playlists; the profile page blocks). The owner
  // can still browse + listen — but not DM or comment — and unhide anytime.
  async function setHidden(on: boolean, extra: Record<string, any> = {}) {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return false;
    const patch = on
      ? { hidden: true, ...extra }
      // Unhiding also CANCELS any pending deletion (the 3-month grace path).
      : { hidden: false, delete_requested_at: null, delete_immediately: false };
    const { error } = await supabase.from('profiles').update(patch).eq('id', user.id);
    if (error) { Alert.alert(t('hide.couldNotUpdate'), error.message); return false; }
    setHiddenOn(on);
    return true;
  }

  /**
   * Turn Laybell's marketing email on or off.
   *
   * Optimistic, and deliberately so: an unsubscribe that appears not to have
   * worked is the one people escalate. The switch moves at once and the write
   * follows; a failure puts it back and says so, rather than leaving the UI
   * claiming something the server does not agree with.
   *
   * The timestamp is stamped either way — turning it OFF is a consent event that
   * matters more than turning it on, because it is the one there may later be a
   * complaint about.
   */
  async function toggleMarketingEmail(next: boolean) {
    setEmailsOn(next);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('no session');
      const { error } = await supabase.from('profiles')
        .update({ marketing_opt_in: next, marketing_opt_in_at: new Date().toISOString() })
        .eq('id', user.id);
      if (error) throw error;
      update({ marketing_opt_in: next } as any); // keep the cached profile in step
    } catch {
      setEmailsOn(!next);
      Alert.alert(t('editProfile.error'), t('settings.emailsSaveFailed'));
    }
  }

  /**
   * The opt-in half of App Store guideline 4.5.4, and the opt-out half too —
   * this one switch is both, which is what the guideline asks for.
   *
   * The timestamp is stamped in both directions, same as the email toggle: the
   * moment someone turns this OFF is the one there may later be a complaint
   * about, so it is the more important of the two to have on record.
   */
  async function toggleReminders(next: boolean) {
    setRemindersOn(next);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('no session');
      const { error } = await supabase.from('profiles')
        .update({ reengage_opt_in: next, reengage_opt_in_at: new Date().toISOString() })
        .eq('id', user.id);
      if (error) throw error;
      update({ reengage_opt_in: next } as any); // keep the cached profile in step
    } catch {
      setRemindersOn(!next);
      Alert.alert(t('editProfile.error'), t('notif.remindersSaveFailed'));
    }
  }

  async function toggleActiveStatus(next: boolean) {
    setActiveStatusOn(next);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('no session');
      const { error } = await supabase.from('profiles')
        .update({ active_status_enabled: next })
        .eq('id', user.id);
      if (error) throw error;
      update({ active_status_enabled: next } as any); // ProfileContext re-syncs the heartbeat + poll
    } catch {
      setActiveStatusOn(!next);
      Alert.alert(t('editProfile.error'), t('settings.activeStatusSaveFailed'));
    }
  }

  // One account-wide engagement-privacy default. The DB trigger re-resolves every
  // one of this user's posts (posts that didn't diverge follow the new value).
  async function togglePostPrivacy(
    column: 'hide_like_count_default' | 'comments_disabled_default' | 'hide_save_count_default',
    setLocal: (v: boolean) => void,
    next: boolean,
  ) {
    setLocal(next);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('no session');
      const { error } = await supabase.from('profiles').update({ [column]: next }).eq('id', user.id);
      if (error) throw error;
      update({ [column]: next } as any); // keep the cached profile in step
    } catch {
      setLocal(!next);
      Alert.alert(t('editProfile.error'), t('settings.postPrivacySaveFailed'));
    }
  }

  function toggleHidden(next: boolean) {
    if (next) {
      Alert.alert(
        t('hide.confirmTitle'),
        t('hide.confirmBody'),
        [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('account.hideProfile'), onPress: () => setHidden(true) },
        ],
      );
    } else {
      setHidden(false).then((ok) => {
        if (ok) Alert.alert(t('hide.welcomeBackTitle'), t('hide.welcomeBackBody'));
      });
    }
  }

  function handleDeleteAccount() { setDialog('delete'); }

  // Paid advertising features (Spotlight, Ad Manager) are 18+ per the Terms of
  // Service. Block users we KNOW to be under 18 (age is set during onboarding);
  // if age is unknown we allow it, since we can't determine it.
  function requireAdult(action: () => void) {
    const age = (profile as any)?.age;
    if (typeof age === 'number' && age < 18) {
      Alert.alert(t('adult.title'), t('adult.body'));
      return;
    }
    action();
  }

  // The Account controls, split into groups — each renders as a collapsible
  // button below so the screen isn't one long wall of rows.
  const profileItems: SectionItem[] = [
    {
      icon: 'person-outline',
      label: t('account.editProfile'),
      subtitle: profile ? `@${profile.username}` : undefined,
      onPress: () => router.push('/edit-profile'),
    },
    {
      icon: 'language-outline',
      label: t('settings.section.language'),
      subtitle: LANGUAGES.find((l) => l.code === lang)?.native,
      onPress: () => setLangPickerVisible(true),
    },
    {
      icon: 'people-outline',
      label: t('account.friends'),
      subtitle: t('account.friendsSub'),
      onPress: () => router.push('/friends'),
    },
  ];

  // Wallet + Credits are the two halves of the same idea — money IN (earnings)
  // and money OUT (tips/Shop) — so they share a group.
  const moneyItems: SectionItem[] = [
    {
      icon: 'wallet-outline',
      label: t('account.wallet'),
      subtitle: t('account.walletSub'),
      onPress: () => router.push('/wallet'),
    },
    {
      icon: 'diamond-outline',
      label: t('account.credits'),
      subtitle: t('account.creditsSub'),
      onPress: () => router.push('/credits'),
    },
    // Laybell Jobs — gated by JOBS_ENABLED so the whole feature can be pulled
    // from one flag (lib/featureFlags.ts). English-only while in development.
    ...(JOBS_ENABLED ? [{
      icon: 'briefcase-outline' as const,
      label: 'Laybell Jobs',
      subtitle: 'Earn by taking tasks',
      onPress: () => router.push('/jobs'),
    }] : []),
  ];

  const creatorItems: SectionItem[] = [
    {
      icon: 'stats-chart-outline',
      label: t('account.analytics'),
      subtitle: t('account.analyticsSub'),
      onPress: () => router.push('/analytics'),
    },
    {
      icon: 'person-remove-outline',
      label: t('account.followerInsights'),
      subtitle: t('account.followerInsightsSub'),
      onPress: () => router.push('/follower-insights'),
    },
    {
      icon: 'ribbon-outline',
      label: t('account.badges'),
      subtitle: t('account.badgesSub'),
      onPress: () => router.push('/badges'),
    },
    // Invite sits with Badges (not the paid Promotion Tools): inviting earns the
    // Advocate badge and costs nothing.
    {
      icon: 'person-add-outline',
      label: t('account.invite'),
      subtitle: t('account.inviteSub'),
      onPress: () => router.push('/invite'),
    },
  ];

  const contentItems: SectionItem[] = [
    {
      icon: 'albums-outline',
      label: t('account.playlists'),
      subtitle: t('account.playlistsSub'),
      onPress: () => router.push('/playlists'),
    },
    {
      icon: 'bookmark-outline',
      label: t('account.saved'),
      subtitle: t('account.savedSub'),
      onPress: () => router.push('/saved'),
    },
    {
      icon: 'happy-outline',
      label: t('account.gifs'),
      subtitle: t('account.gifsSub'),
      onPress: () => router.push('/gifs'),
    },
    {
      icon: 'at-outline',
      label: t('account.tagged'),
      subtitle: t('account.taggedSub'),
      onPress: () => router.push('/tagged'),
    },
    {
      icon: 'repeat-outline',
      label: t('account.reposts'),
      subtitle: t('account.repostsSub'),
      onPress: () => router.push('/reposts'),
    },
    {
      icon: 'lock-closed-outline',
      label: t('account.privatePosts'),
      subtitle: t('account.privatePostsSub'),
      onPress: () => router.push('/private-posts'),
    },
    {
      icon: 'calendar-outline',
      label: t('schedule.screenTitle'),
      subtitle: t('schedule.settingsSub'),
      onPress: () => router.push('/scheduled'),
    },
    {
      icon: 'archive-outline',
      label: t('account.archive'),
      subtitle: t('account.archiveSub'),
      onPress: () => router.push('/archive'),
    },
  ];

  const privacyItems: SectionItem[] = [
    {
      icon: 'ellipse',
      label: t('account.activeStatus'),
      subtitle: t('account.activeStatusSub'),
      value: activeStatusOn,
      onValueChange: toggleActiveStatus,
    },
    {
      icon: 'heart-dislike-outline',
      label: t('settings.hideLikesDefault'),
      subtitle: t('settings.hideLikesDefaultSub'),
      value: hideLikesOn,
      onValueChange: (v) => togglePostPrivacy('hide_like_count_default', setHideLikesOn, v),
    },
    {
      icon: 'chatbubble-ellipses-outline',
      label: t('settings.disableCommentsDefault'),
      subtitle: t('settings.disableCommentsDefaultSub'),
      value: commentsOffOn,
      onValueChange: (v) => togglePostPrivacy('comments_disabled_default', setCommentsOffOn, v),
    },
    {
      icon: 'bookmark-outline',
      label: t('settings.hideSavesDefault'),
      subtitle: t('settings.hideSavesDefaultSub'),
      value: hideSavesOn,
      onValueChange: (v) => togglePostPrivacy('hide_save_count_default', setHideSavesOn, v),
    },
    {
      icon: 'eye-off-outline',
      label: t('account.hideProfile'),
      subtitle: t('account.hideProfileSub'),
      value: hiddenOn,
      onValueChange: toggleHidden,
    },
    {
      icon: 'ban-outline',
      label: t('account.blocked'),
      subtitle: t('account.blockedSub'),
      onPress: () => router.push('/blocked'),
    },
    {
      icon: 'options-outline',
      label: t('account.permissions'),
      subtitle: t('account.permissionsSub'),
      onPress: () => router.push('/permissions'),
    },
    {
      icon: 'shield-checkmark-outline',
      label: t('account.privacy'),
      subtitle: t('account.privacySub'),
      onPress: () => router.push('/privacy-center'),
    },
    {
      icon: 'lock-closed-outline',
      label: t('account.changePassword'),
      onPress: () => setDialog('password'),
    },
  ];

  const notifItems: SectionItem[] = [
    {
      // FIRST, because it governs every row under it. A master switch below the
      // things it controls reads as one more item in the list rather than as the
      // one that turns them all off — and this one was pushed into second place
      // when the email row was added.
      icon: 'notifications-outline',
      label: t('notif.all'),
      subtitle: t('notif.allSub'),
      value: allNotifsOn,
      onValueChange: setAllNotifs,
      chevron: false,
    },
    {
      icon: 'heart-outline',
      label: t('notif.likes'),
      value: notifPrefs.likes,
      onValueChange: (v) => setNotifPref('likes', v),
      chevron: false,
    },
    {
      icon: 'chatbubble-outline',
      label: t('notif.comments'),
      value: notifPrefs.comments,
      onValueChange: (v) => setNotifPref('comments', v),
      chevron: false,
    },
    {
      icon: 'person-add-outline',
      label: t('notif.newFollowers'),
      value: notifPrefs.follows,
      onValueChange: (v) => setNotifPref('follows', v),
      chevron: false,
    },
    {
      icon: 'mail-outline',
      label: t('notif.messages'),
      value: notifPrefs.messages,
      onValueChange: (v) => setNotifPref('messages', v),
      chevron: false,
    },
    {
      // After the four kinds of "someone did something", because it is not one
      // of those — nobody did anything, which is the whole point of it. The
      // subtitle is the consent language App Store guideline 4.5.4 asks for, so
      // it says plainly what arrives and how often; a row labelled "Reminders"
      // with no explanation would not be consent to anything.
      icon: 'alarm-outline',
      label: t('notif.reminders'),
      subtitle: t('notif.remindersSub'),
      value: remindersOn,
      onValueChange: toggleReminders,
      chevron: false,
    },
    {
      // LAST, and deliberately not under the master switch. This is email, not
      // push: "All notifications" does not govern it, and a row sitting directly
      // beneath that switch would say it does. At the end of the section it
      // reads as the other way Laybell can reach you, which is what it is.
      icon: 'mail-outline',
      label: t('settings.emails'),
      subtitle: t('settings.emailsSub'),
      value: emailsOn,
      onValueChange: toggleMarketingEmail,
      chevron: false,
    },
  ];


  const offlineItems: SectionItem[] = [
    {
      icon: 'cloud-download-outline',
      label: t('offline.manage'),
      subtitle: t('offline.storageUsed', { size: formatBytes(usageBytes) }),
      onPress: () => router.push('/downloads'),
    },
    {
      icon: 'sync-outline',
      label: t('offline.autoCache'),
      subtitle: t('offline.autoCacheSub'),
      value: offlinePrefs.autoCache,
      onValueChange: (v) => setOfflinePref({ autoCache: v }),
    },
    {
      icon: 'wifi-outline',
      label: t('offline.wifiOnly'),
      value: offlinePrefs.wifiOnly,
      onValueChange: (v) => setOfflinePref({ wifiOnly: v }),
    },
  ];

  const aboutItems: SectionItem[] = [
    {
      icon: 'information-circle-outline',
      label: t('about.version'),
      subtitle: APP_VERSION,
      chevron: false,
      onPress: undefined,
    },
    {
      icon: 'help-circle-outline',
      label: t('about.help'),
      subtitle: t('about.helpSub'),
      // Opens the mail app pre-addressed to support, with the app version in the
      // subject so replies don't start with "which build are you on?". Falls back
      // to showing the address, so this is never a dead end on a device with no
      // mail client set up.
      onPress: () => {
        const subject = encodeURIComponent(`Laybell support (v${APP_VERSION})`);
        Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=${subject}`)
          .catch(() => Alert.alert(t('about.help'), t('help.body')));
      },
    },
    {
      // Clears every coachmark's "seen" flag so the in-app walkthroughs replay.
      icon: 'school-outline',
      label: t('settings.replayTutorials'),
      subtitle: t('settings.replayTutorialsSub'),
      onPress: () => {
        resetAllCoachmarks().then(() => Alert.alert(t('settings.replayDoneTitle'), t('settings.replayDoneBody')));
      },
    },
    {
      icon: 'document-text-outline',
      label: t('about.privacyPolicy'),
      onPress: () => router.push('/privacy-policy'),
    },
    {
      icon: 'shield-outline',
      label: t('about.terms'),
      onPress: () => router.push('/terms-of-service'),
    },
    {
      icon: 'people-outline',
      label: t('about.community'),
      onPress: () => router.push('/community-guidelines'),
    },
    {
      icon: 'megaphone-outline',
      label: t('about.advertiserTerms'),
      onPress: () => router.push('/advertiser-terms'),
    },
    {
      icon: 'storefront-outline',
      label: t('about.marketplace'),
      onPress: () => router.push('/marketplace-terms'),
    },
  ];

  const dangerItems: SectionItem[] = [
    {
      icon: 'log-out-outline',
      label: t('danger.logout'),
      onPress: handleLogout,
      destructive: true,
      chevron: false,
    },
    {
      icon: 'trash-outline',
      label: t('danger.deleteAccount'),
      onPress: handleDeleteAccount,
      destructive: true,
      chevron: false,
    },
  ];

  return (
    // Swipe right anywhere to slide the whole page (header included) off and
    // reveal the screen underneath — one motion, same feel as the tab pager.
    <SwipeBackPager>
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.back')} style={styles.backBtn} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('settings.title')}</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Profile card */}
        {profile && (
          <TouchableOpacity style={styles.profileCard} onPress={() => router.push('/edit-profile')}>
            {profile.avatar_url ? (
              <Image source={{ uri: profile.avatar_url }} style={styles.profileAvatar} />
            ) : (
              <LinearGradient colors={GRADIENTS.avatar} style={styles.profileAvatar}>
                <Text style={styles.profileAvatarText}>
                  {profile.display_name?.charAt(0).toUpperCase()}
                </Text>
              </LinearGradient>
            )}
            <View style={styles.profileInfo}>
              <View style={styles.profileNameRow}>
                <Text style={styles.profileName} numberOfLines={1}>{profile.display_name}</Text>
                <BadgeEmblem tier={displayedTier(profile)} size={16} />
              </View>
              <Text style={styles.profileUsername} numberOfLines={1}>@{profile.username}</Text>
              <Text style={styles.profileEdit}>{t('settings.viewEditProfile')}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
          </TouchableOpacity>
        )}

        {/* Promotion tools — three STANDALONE cards (they were one connected
            flush menu until the owner asked for Premium detached and bigger),
            still ordered by weight: Laybell Premium (flagship brand-orange,
            biggest, drifting sparkle) → Spotlight (galaxy-purple) → Ad Manager
            (inverted mono block: white-on-dark themes / black-on-light). */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('settings.section.promo')}</Text>
          <View style={styles.promoStack}>
            <TouchableOpacity activeOpacity={0.85} onPress={() => router.push('/premium')}>
              {/* A Premium+ member's row wears the plus brand — the same red as
                  the paywall card — so the upgrade they paid for is visible
                  right here, not only inside the paywall. */}
              <LinearGradient
                colors={(isPremiumPlus ? PLUS_RED : [colors.primary, colors.primaryDark]) as any}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.promoPremium}
              >
                {/* Behind the content; the card's overflow:hidden clips it. */}
                <PremiumBubbles />
                <View style={[styles.promoIconBubble, styles.promoIconBubbleLg]}>
                  <Ionicons name={isPremium ? 'star' : 'star-outline'} size={26} color="#FFFFFF" />
                </View>
                <View style={styles.rowContent}>
                  <Text style={styles.promoPremiumLabel}>{t('premium.settingsRow')}</Text>
                  {/* The caption names the member's ACTUAL tier and what it buys —
                      "thanks for your support" described nothing, and a Premium+
                      member reading "Premium" looked like a billing error. */}
                  <Text style={styles.promoPremiumSub}>
                    {isPremiumPlus ? t('premium.settingsActivePlus')
                      : isPremium ? t('premium.settingsActive')
                      : t('premium.settingsUpgrade')}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color="rgba(255,255,255,0.9)" />
              </LinearGradient>
            </TouchableOpacity>
            <TouchableOpacity activeOpacity={0.85} onPress={() => requireAdult(() => router.push('/spotlight'))}>
              <LinearGradient
                colors={['#241147', '#3B1D8F', '#6D28D9']}
                start={{ x: 0, y: 1 }}
                end={{ x: 1, y: 0 }}
                style={styles.promoSpotlight}
              >
                {/* Scattered pin-prick stars sell the galaxy without any assets. */}
                {GALAXY_STARS.map((s, i) => (
                  <View
                    key={i}
                    style={[styles.galaxyStar, {
                      top: s.top, left: s.left,
                      width: s.size, height: s.size, borderRadius: s.size / 2,
                      opacity: s.opacity,
                    }]}
                  />
                ))}
                <View style={[styles.promoIconBubble, styles.promoIconBubbleLg]}>
                  <Ionicons name="sparkles" size={24} color="#FFFFFF" />
                </View>
                <View style={styles.rowContent}>
                  <Text style={styles.promoSpotlightLabel}>Spotlight</Text>
                  <Text style={styles.promoSpotlightSub}>{t('account.spotlightSub')}</Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color="rgba(255,255,255,0.85)" />
              </LinearGradient>
            </TouchableOpacity>
            <TouchableOpacity
              activeOpacity={0.85}
              style={styles.promoAd}
              onPress={() => requireAdult(() => router.push('/ad-manager'))}
            >
              <View style={[styles.promoIconBubble, styles.promoIconBubbleLg, styles.promoAdBubble]}>
                <Ionicons name="megaphone-outline" size={24} color={colors.background} />
              </View>
              <View style={styles.rowContent}>
                {/* Its own string, not account.adManager — that one also titles
                    the Ad Manager screen, which lists, pauses and ends running
                    campaigns. Calling that screen "Create Ads" would misname it. */}
                <Text style={styles.promoAdLabel}>{t('account.createAds')}</Text>
                <Text style={styles.promoAdSub}>{t('account.adManagerSub')}</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={colors.background + 'B3'} />
            </TouchableOpacity>
          </View>
        </View>

        {/* Preferences — Display (current theme in the subtitle, swatches inside)
            and Offline share one card so they read as a pair, not two floats. */}
        <View style={styles.sectionCard}>
          <CollapsibleRow title={t('settings.section.display')} icon="color-palette-outline" subtitle={t(`display.${mode}`)} divider>
            {DISPLAY_MODES.map((m, i) => (
              <View key={m.key}>
                {i > 0 && <View style={styles.separator} />}
                <TouchableOpacity style={styles.row} activeOpacity={0.7} onPress={() => setMode(m.key)}>
                  <View style={[styles.swatch, { backgroundColor: m.swatch, borderColor: m.ring }]} />
                  <View style={styles.rowContent}>
                    <Text style={styles.rowLabel}>{t(`display.${m.key}`)}</Text>
                    <Text style={styles.rowSubtitle}>{t(`display.${m.key}Sub`)}</Text>
                  </View>
                  {mode === m.key
                    ? <Ionicons name="checkmark-circle" size={22} color={colors.primary} />
                    : <View style={styles.radioOff} />}
                </TouchableOpacity>
              </View>
            ))}
          </CollapsibleRow>
          <CollapsibleRow title={t('offline.sectionTitle')} icon="cloud-download-outline" subtitle={t('settings.group.offlineSub')} items={offlineItems} />
        </View>

        {/* Account — every account control grouped into collapsible buttons that
            share one card, so the long list tucks away without a stack of floats. */}
        <View style={styles.sectionCard}>
          <CollapsibleRow title={t('settings.group.profile')} icon="person-outline" subtitle={t('settings.group.profileSub')} items={profileItems} divider />
          <CollapsibleRow title={t('settings.group.money')} icon="wallet-outline" subtitle={t('settings.group.moneySub')} items={moneyItems} divider />
          <CollapsibleRow title={t('settings.group.content')} icon="grid-outline" subtitle={t('settings.group.contentSub')} items={contentItems} divider />
          <CollapsibleRow title={t('settings.group.creator')} icon="stats-chart-outline" subtitle={t('settings.group.creatorSub')} items={creatorItems} divider />
          <CollapsibleRow title={t('settings.group.privacy')} icon="shield-checkmark-outline" subtitle={t('settings.group.privacySub')} items={privacyItems} />
        </View>

        {/* Notifications + About — the two informational buttons share a card. */}
        <View style={styles.sectionCard}>
          <CollapsibleRow title={t('settings.section.notifications')} icon="notifications-outline" subtitle={t('settings.group.notificationsSub')} items={notifItems} divider />
          <CollapsibleRow title={t('settings.section.about')} icon="information-circle-outline" subtitle={t('settings.group.aboutSub')} items={aboutItems} />
        </View>

        <Section title="" items={dangerItems} />

        <Image
          source={require('../assets/logo-mark-white.png')}
          style={styles.footerLogo}
          resizeMode="contain"
          accessibilityRole="image"
          accessibilityLabel="Laybell"
        />
      </ScrollView>

      <LanguagePicker
        visible={langPickerVisible}
        onClose={() => setLangPickerVisible(false)}
      />

      {/* Polished confirmations (replace the default OS alerts) */}
      <ConfirmDialog
        visible={dialog === 'logout'}
        icon="log-out-outline"
        destructive
        title={t('logout.title')}
        message={t('logout.body')}
        confirmLabel={t('danger.logout')}
        onConfirm={doLogout}
        onCancel={() => setDialog(null)}
      />
      <ConfirmDialog
        visible={dialog === 'password'}
        icon="lock-closed-outline"
        title={t('account.changePassword')}
        message={t('cpw.body')}
        confirmLabel={t('cpw.send')}
        onConfirm={doSendPasswordReset}
        onCancel={() => setDialog(null)}
      />
      {/* Delete: a soft "hide for 3 months" alternative sits between the
          destructive delete and cancel. */}
      <ConfirmDialog
        visible={dialog === 'delete'}
        icon="warning"
        destructive
        title={t('danger.deleteAccount')}
        message={t('delete.body')}
        confirmLabel={t('delete.deleteNow')}
        secondaryLabel={t('delete.hide3mo')}
        onSecondary={doHide3mo}
        onConfirm={() => setDialog('deleteConfirm')}
        onCancel={() => setDialog(null)}
      />
      <ConfirmDialog
        visible={dialog === 'deleteConfirm'}
        icon="trash"
        destructive
        title={t('delete.permTitle')}
        message={t('delete.permBody')}
        confirmLabel={t('common.delete')}
        onConfirm={confirmDeleteWithBalance}
        onCancel={() => setDialog(null)}
      />
      <Toast
        visible={!!toast}
        icon="checkmark-circle"
        title={toast?.title ?? ''}
        message={toast?.message}
        onHide={() => setToast(null)}
      />
    </View>
    </SwipeBackPager>
  );
}

const makeStyles = (c: ThemePalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: c.background },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: SPACING.sm,
    paddingTop: SPACING.xxl + SPACING.sm,
    paddingBottom: SPACING.md,
    borderBottomWidth: 0.5, borderBottomColor: c.borderSubtle,
  },
  backBtn: { padding: SPACING.sm },
  headerTitle: { color: c.text, fontSize: 18, fontWeight: '800', letterSpacing: -0.3 },

  content: { padding: SPACING.md, gap: SPACING.lg, paddingBottom: SPACING.xxl },

  profileCard: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: c.surfaceLight,
    borderRadius: RADIUS.xl, padding: SPACING.md,
    borderWidth: 1, borderColor: c.border, gap: SPACING.md,
    marginBottom: SPACING.xs,
    shadowColor: '#000', shadowOpacity: 0.28, shadowRadius: 12, shadowOffset: { width: 0, height: 5 },
    elevation: 4,
  },
  profileAvatar: {
    width: 60, height: 60, borderRadius: RADIUS.full,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2, borderColor: c.border,
  },
  profileAvatarText: { color: '#FFFFFF', fontSize: 22, fontWeight: '800' },
  profileInfo: { flex: 1, gap: 1 },
  profileNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  profileName: { color: c.text, fontSize: 18, fontWeight: '800', letterSpacing: -0.3, flexShrink: 1 },
  profileUsername: { color: c.textSecondary, fontSize: 13 },
  profileEdit: { color: c.primaryLight, fontSize: 12, fontWeight: '600', marginTop: 3 },

  section: { gap: SPACING.sm },
  sectionTitle: {
    color: c.textTertiary, fontSize: 11, fontWeight: '700',
    textTransform: 'uppercase', letterSpacing: 0.8,
    paddingHorizontal: SPACING.xs,
  },
  sectionCard: {
    backgroundColor: c.surfaceLight,
    borderRadius: RADIUS.lg, borderWidth: 1, borderColor: c.border,
    overflow: 'hidden',
  },

  row: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: SPACING.sm + 6, paddingHorizontal: SPACING.md, gap: SPACING.md,
  },
  rowIcon: {
    width: 28, alignItems: 'center', justifyContent: 'center',
  },
  rowContent: { flex: 1 },
  rowLabel: { color: c.text, fontSize: 16, fontWeight: '600' },
  rowLabelDestructive: { color: c.error },
  rowSubtitle: { color: c.textSecondary, fontSize: 12, marginTop: 1 },
  // A collapsible row's expanded body sits on a faintly recessed panel (one step
  // off the card colour) so the nested rows read as contents of the button above.
  subPanel: { backgroundColor: c.surface },

  // Promotion tools — three STANDALONE cards (each owns its rounding; the
  // stack only spaces them), by visual weight: Premium is the flagship —
  // biggest, brand orange, drifting sparkle — then Spotlight (galaxy purple),
  // then Ad Manager as an inverted mono block — white with black text on the
  // dark themes, black with white text on light (bg = c.text, content =
  // c.background).
  promoStack: { gap: SPACING.sm + 2 },
  promoPremium: {
    flexDirection: 'row', alignItems: 'center', gap: SPACING.md,
    paddingHorizontal: SPACING.md + 4, paddingVertical: SPACING.lg + 6,
    borderRadius: RADIUS.lg,
    overflow: 'hidden', // clips the particle field to the card
  },
  promoPremiumLabel: { color: '#FFFFFF', fontSize: 21, fontWeight: '800', letterSpacing: -0.3 },
  promoPremiumSub: { color: 'rgba(255,255,255,0.88)', fontSize: 14.5, marginTop: 3 },
  // Shared by all three cards now — Premium keeps its lead through padding and
  // type instead of a bigger bubble, so the icons line up down the stack.
  promoIconBubbleLg: { width: 48, height: 48, borderRadius: 24 },
  // Spotlight and Ad Manager now match what Premium used to be — same padding,
  // same 48pt bubble. The stack still reads in order because Premium grew past
  // them rather than because they stayed small.
  promoSpotlight: {
    flexDirection: 'row', alignItems: 'center', gap: SPACING.md,
    paddingHorizontal: SPACING.md + 2, paddingVertical: SPACING.lg,
    borderRadius: RADIUS.lg,
    overflow: 'hidden', // keeps the star field inside the block
  },
  promoSpotlightLabel: { color: '#FFFFFF', fontSize: 18, fontWeight: '700', letterSpacing: -0.2 },
  promoSpotlightSub: { color: 'rgba(255,255,255,0.75)', fontSize: 13.5, marginTop: 2 },
  promoAd: {
    flexDirection: 'row', alignItems: 'center', gap: SPACING.md,
    paddingHorizontal: SPACING.md + 2, paddingVertical: SPACING.lg,
    backgroundColor: c.text,
    borderRadius: RADIUS.lg,
  },
  promoAdBubble: { backgroundColor: c.background + '26' },
  promoAdLabel: { color: c.background, fontSize: 18, fontWeight: '700', letterSpacing: -0.2 },
  promoAdSub: { color: c.background + 'B3', fontSize: 13.5, marginTop: 2 },
  promoIconBubble: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.22)',
    alignItems: 'center', justifyContent: 'center',
  },
  galaxyStar: { position: 'absolute', backgroundColor: '#FFFFFF' },

  // Display-mode color chip + unselected radio.
  swatch: { width: 28, height: 28, borderRadius: RADIUS.sm, borderWidth: 1 },
  radioOff: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: c.border },

  separator: { height: 0.5, backgroundColor: c.border, marginLeft: SPACING.md + 28 + SPACING.md },

  // The Laybell wordmark as a quiet footer, tinted to the theme's text color so the
  // white asset reads as a mono mark in BOTH themes (plain white would vanish on light).
  footerLogo: {
    width: 46, height: 46, alignSelf: 'center',
    marginTop: 0, marginBottom: SPACING.lg, tintColor: c.text,
  },
});
