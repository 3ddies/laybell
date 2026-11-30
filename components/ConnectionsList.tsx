import { View, Text, StyleSheet, FlatList, RefreshControl } from 'react-native';
import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../lib/supabase';
import { SPACING, type ThemePalette } from '../constants/theme';
import { useTheme, useThemedStyles } from '../contexts/ThemeContext';
import UserListRow, { type UserListRowUser } from './UserListRow';
import { maskHiddenProfile } from '../lib/hiddenProfile';
import { useTranslation } from '../contexts/LanguageContext';
import { ListRowsSkeleton } from './Skeleton';
import FollowerInsightsBanner from './FollowerInsightsBanner';
import { usePremium } from '../contexts/PremiumContext';
import { useProfile } from '../contexts/ProfileContext';

// One page of the swipeable Followers ⇄ Following view: a self-fetching list of
// people. `mode` picks which side of the follow edge to read — the only thing
// that differs between the two tabs. Connection state (follow / friend) is
// handled app-wide by FollowButton via FollowContext, so this only fetches the
// list itself.
export default function ConnectionsList({ userId, mode }: { userId: string; mode: 'followers' | 'following' }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const [users, setUsers] = useState<UserListRowUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // Own-list upsell: the signed-in user on their OWN list, not already Premium,
  // sees the "See unfollowers" (follower-insights) banner — same as before.
  const { profile } = useProfile();
  const { isPremium } = usePremium();
  const isOwn = !!profile?.id && profile.id === userId;

  useEffect(() => { setup(); }, [userId, mode]);

  async function setup() {
    const query = mode === 'followers'
      ? supabase.from('follows')
          .select('follower_id, profiles!follows_follower_id_fkey(id, username, display_name, avatar_url, badge_tier, badge_show, profile_theme, hidden)')
          .eq('following_id', userId)
      : supabase.from('follows')
          .select('following_id, profiles!follows_following_id_fkey(id, username, display_name, avatar_url, badge_tier, badge_show, profile_theme, hidden)')
          .eq('follower_id', userId);
    const { data } = await query;
    const { data: { user } } = await supabase.auth.getUser();
    // Hidden accounts stay in the list but read as "Hidden account" (own row stays real).
    if (data) setUsers(data.map((f: any) => maskHiddenProfile(f.profiles, f.profiles?.id === user?.id)).filter(Boolean));
    setLoading(false);
  }

  async function onRefresh() { setRefreshing(true); await setup(); setRefreshing(false); }

  if (loading) return <ListRowsSkeleton rows={8} trailing size={56} />;

  return (
    <FlatList
      data={users}
      keyExtractor={(item) => item.id}
      contentContainerStyle={styles.list}
      // Keep the sideways page-swipe at full framerate: mount fewer offscreen rows
      // (two of these lists live side by side in the pager) and render in small
      // batches so the avatars coming into view don't stall a frame.
      initialNumToRender={10}
      maxToRenderPerBatch={10}
      windowSize={9}
      ListHeaderComponent={isOwn && !isPremium ? (
        <View style={styles.bannerWrap}>
          <FollowerInsightsBanner onPress={() => router.push('/follower-insights')} />
        </View>
      ) : null}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
      ListEmptyComponent={
        <View style={styles.empty}>
          <Ionicons name="people-outline" size={40} color={colors.textTertiary} />
          <Text style={styles.emptyText}>{t(mode === 'followers' ? 'followersList.empty' : 'followingList.empty')}</Text>
        </View>
      }
      renderItem={({ item }) => <UserListRow user={item} showPresence />}
    />
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  list: { paddingTop: SPACING.xs, paddingBottom: SPACING.lg, flexGrow: 1 },
  bannerWrap: { paddingHorizontal: SPACING.md, paddingTop: SPACING.sm, paddingBottom: SPACING.xs },
  empty: { alignItems: 'center', paddingTop: SPACING.xxl, gap: SPACING.md },
  emptyText: { color: colors.textTertiary, fontSize: 14 },
});
