import {
  View, Text, StyleSheet, FlatList,
  TouchableOpacity, RefreshControl,
} from 'react-native';
import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../lib/supabase';
import { useFollow } from '../contexts/FollowContext';
import { useStories } from '../contexts/StoriesContext';
import UserListRow, { type UserListRowUser } from '../components/UserListRow';
import {
  getRotatingSuggestions, loadContactHashesIfEnabled, reasonLabel, isNewSuggestion, type SuggestedAccount,
} from '../lib/suggestions';
import { maskHiddenProfile } from '../lib/hiddenProfile';
import { SPACING, type ThemePalette } from '../constants/theme';
import { useTheme, useThemedStyles } from '../contexts/ThemeContext';
import { useTranslation } from '../contexts/LanguageContext';
import { ListRowsSkeleton } from '../components/Skeleton';

type Profile = UserListRowUser;

// The current user's friends (mutual follows). Below the list — once they've
// scrolled past it — a rotating "Suggested for you" section to discover more
// accounts (see getRotatingSuggestions: highest-recommended on top, auto-rotates
// the bottom 60% every few days).
export default function FriendsScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const { following } = useFollow();
  const [friends, setFriends] = useState<Profile[]>([]);
  const [suggestions, setSuggestions] = useState<SuggestedAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => { load(); }, []);

  // Keep story rings on these avatars fresh when the screen is shown.
  const { refresh: refreshStories } = useStories();
  useFocusEffect(useCallback(() => { refreshStories(); }, [refreshStories]));

  async function load() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); setRefreshing(false); return; }

    // Friends = mutual follows: people I follow who also follow me.
    const [outRes, inRes] = await Promise.all([
      supabase.from('follows').select('following_id').eq('follower_id', user.id),
      supabase.from('follows').select('follower_id').eq('following_id', user.id),
    ]);
    const iFollow = new Set((outRes.data ?? []).map((f: any) => f.following_id));
    const friendIds = (inRes.data ?? []).map((f: any) => f.follower_id).filter((id: string) => iFollow.has(id));

    if (friendIds.length) {
      const { data } = await supabase
        .from('profiles')
        .select('id, username, display_name, avatar_url, badge_tier, badge_show, profile_theme, hidden')
        .in('id', friendIds);
      // Friends who have since hidden their account read as "Hidden account".
      setFriends((data ?? []).map((p: any) => maskHiddenProfile(p)) as Profile[]);
    } else {
      setFriends([]);
    }

    // Rotating discovery feed for the footer.
    const contactHashes = await loadContactHashesIfEnabled(user.id);
    setSuggestions(await getRotatingSuggestions(user.id, { contactHashes }));

    setLoading(false);
    setRefreshing(false);
  }

  async function onRefresh() { setRefreshing(true); await load(); }

  // Drop anyone just followed so the discovery list stays fresh as they tap.
  const liveSuggestions = suggestions.filter(s => !following.has(s.id));

  const footer = liveSuggestions.length ? (
    <View style={styles.suggestSection}>
      <Text style={styles.sectionTitle}>{t('friends.suggested')}</Text>
      {liveSuggestions.map(s => (
        <UserListRow
          key={s.id}
          user={s}
          sub={reasonLabel(isNewSuggestion(s) ? 'new' : s.reason)}
          showPresence
        />
      ))}
    </View>
  ) : null;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.back')} style={styles.backBtn} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('account.friends')}</Text>
        <View style={{ width: 40 }} />
      </View>

      {loading ? (
        <ListRowsSkeleton rows={7} trailing size={56} />
      ) : (
        <FlatList
          data={friends}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
          ListHeaderComponent={friends.length ? <Text style={styles.sectionTitle}>{t('friends.yourFriends')}</Text> : null}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Ionicons name="people-outline" size={40} color={colors.textTertiary} />
              <Text style={styles.emptyText}>{t('friends.emptyTitle')}</Text>
              <Text style={styles.emptySub}>{t('friends.emptySub')}</Text>
            </View>
          }
          renderItem={({ item }) => <UserListRow user={item} showPresence />}
          ListFooterComponent={footer}
        />
      )}
    </View>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: SPACING.sm, paddingTop: SPACING.xxl + SPACING.sm, paddingBottom: SPACING.md,
    borderBottomWidth: 0.5, borderBottomColor: colors.border,
  },
  backBtn: { padding: SPACING.sm },
  headerTitle: { color: colors.text, fontSize: 18, fontWeight: '800' },

  // Edge-to-edge rows carry their own padding; the list only breathes top/bottom.
  list: { paddingTop: SPACING.sm, paddingBottom: SPACING.lg, flexGrow: 1 },
  sectionTitle: {
    color: colors.textTertiary, fontSize: 11, fontWeight: '700',
    textTransform: 'uppercase', letterSpacing: 0.8, paddingHorizontal: SPACING.md, marginBottom: SPACING.xs,
  },

  // Discovery section below the friends list.
  suggestSection: { marginTop: SPACING.lg },

  empty: { alignItems: 'center', paddingTop: SPACING.xxl, gap: SPACING.sm, paddingHorizontal: SPACING.xl },
  emptyText: { color: colors.text, fontSize: 16, fontWeight: '700' },
  emptySub: { color: colors.textSecondary, fontSize: 13, textAlign: 'center', lineHeight: 19 },
});
