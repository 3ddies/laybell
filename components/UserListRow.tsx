import { memo } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import StoryAvatar from './StoryAvatar';
import BadgeEmblem from './BadgeEmblem';
import FollowButton from './FollowButton';
import { SPACING, type ThemePalette } from '../constants/theme';
import { useThemedStyles } from '../contexts/ThemeContext';

// Loose on purpose: the four lists that use this row each carry a slightly
// different user shape (a liker, a follow row, a suggestion), and some have a
// nullable username. Requiring only `id` lets every one of them pass straight
// through without a cast while the optional fields cover the rest.
export type UserListRowUser = {
  id: string;
  username?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
  badge_tier?: string | null;
  badge_show?: boolean | null;
};

// The one person-row shared by every people list — followers, following, friends,
// and the likes / reposts list. A clean Instagram-style row: avatar + name/handle +
// the connection button, edge-to-edge on the page with a soft full-width press
// highlight. Deliberately NOT a card: no per-row border, fill or shadow. A long
// list of bordered boxes reads as a monotonous stack; letting the avatars and the
// spacing carry the rhythm is what makes it feel like IG rather than a settings
// screen. The connection pill (FollowButton) is unchanged — it already owns its
// four states and their depth.
function UserListRow({
  user,
  sub,
  showPresence = false,
  onPress,
}: {
  user: UserListRowUser;
  /** Optional secondary line — e.g. a suggestion reason on the Friends screen. */
  sub?: string | null;
  showPresence?: boolean;
  /** Override the default tap (open the user's profile). */
  onPress?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const open = onPress ?? (() => router.push(`/profile/${user.id}`));

  return (
    <Pressable
      onPress={open}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
      accessibilityRole="button"
      accessibilityLabel={user.display_name ?? undefined}
    >
      <StoryAvatar
        userId={user.id}
        avatarUrl={user.avatar_url}
        name={user.display_name}
        size={56}
        showPresence={showPresence}
      />
      <View style={styles.info}>
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={1}>{user.display_name}</Text>
          <BadgeEmblem profile={user} size={13} />
        </View>
        {!!user.username && <Text style={styles.handle} numberOfLines={1}>@{user.username}</Text>}
        {sub ? <Text style={styles.sub} numberOfLines={1}>{sub}</Text> : null}
      </View>
      <FollowButton userId={user.id} />
    </Pressable>
  );
}

export default memo(UserListRow);

const makeStyles = (c: ThemePalette) => StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    // Tight on purpose: a big avatar wants a row that hugs it. Loose vertical
    // padding leaves the short name/handle block floating in empty space, which
    // is what reads as "underwhelming" rather than dense and deliberate.
    paddingVertical: 8,
    paddingHorizontal: SPACING.md,
  },
  // The row's only chrome: a quiet full-width press highlight, iOS-list style.
  rowPressed: { backgroundColor: c.surface },
  info: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  // 600, not 700 — Instagram's names sit at semibold; heavier reads as shouting
  // on a borderless row where nothing else competes with it.
  name: { color: c.text, fontSize: 16, fontWeight: '600', flexShrink: 1 },
  handle: { color: c.textSecondary, fontSize: 14, marginTop: 1 },
  sub: { color: c.primaryLight, fontSize: 13, fontWeight: '600', marginTop: 2 },
});
