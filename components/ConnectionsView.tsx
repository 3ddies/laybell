import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Animated } from 'react-native';
import PagerView from 'react-native-pager-view';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../lib/supabase';
import { SPACING, type ThemePalette } from '../constants/theme';
import { useTheme, useThemedStyles } from '../contexts/ThemeContext';
import { useStories } from '../contexts/StoriesContext';
import { useTranslation } from '../contexts/LanguageContext';
import ConnectionsList from './ConnectionsList';

type Tab = 'followers' | 'following';
const TABS: Tab[] = ['followers', 'following'];

// Followers ⇄ Following as two swipeable pages, using the exact same PagerView
// setup as the post-engagement screen (a PLAIN pager — wrapping it in
// Animated.createAnimatedComponent caused a whole-page re-animation glitch on tab
// change). The switcher is just the two words, same weight and colour on both,
// the active one at full opacity and the other dimmed. That opacity is
// interpolated off the live swipe position, so the highlight crossfades with the
// drag and nothing ever resizes. Both `app/followers/[id]` and
// `app/following/[id]` render this (each opening on its own tab), so every
// existing link keeps working and now swipes between them.
export default function ConnectionsView({ userId, initialTab }: { userId: string; initialTab: Tab }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();

  const initialIndex = Math.max(0, TABS.indexOf(initialTab));
  const [tab, setTab] = useState<Tab>(initialTab);
  const [title, setTitle] = useState('');

  const pagerRef = useRef<PagerView>(null);
  // Live swipe position (0 = Followers … 1 = Following), updated each frame of a
  // drag. The active word's opacity is interpolated off it for a smooth crossfade.
  const scrollX = useRef(new Animated.Value(initialIndex)).current;

  // Keep story rings fresh while this screen is shown — once, for both pages.
  const { refresh: refreshStories } = useStories();
  useFocusEffect(useCallback(() => { refreshStories(); }, [refreshStories]));

  // The account's @handle for the header title, fetched once.
  useEffect(() => {
    let alive = true;
    (async () => {
      const { data: prof } = await supabase
        .from('profiles').select('username, display_name').eq('id', userId).maybeSingle();
      if (alive) setTitle(prof?.username ? `@${prof.username}` : (prof?.display_name ?? ''));
    })();
    return () => { alive = false; };
  }, [userId]);

  function selectTab(which: Tab) { pagerRef.current?.setPage(TABS.indexOf(which)); }
  function onPageSelected(e: { nativeEvent: { position: number } }) { setTab(TABS[e.nativeEvent.position] ?? 'followers'); }
  function onPageScroll(e: { nativeEvent: { position: number; offset: number } }) {
    scrollX.setValue(e.nativeEvent.position + e.nativeEvent.offset);
  }

  return (
    <View style={styles.container}>
      <View style={styles.headerTop}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.back')} style={styles.backBtn} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>{title}</Text>
        <View style={{ width: 40 }} />
      </View>

      <View style={styles.tabBar}>
        {TABS.map((tk, i) => {
          // Full opacity on this tab, dimmed on the other — a smooth crossfade.
          const opacity = scrollX.interpolate({
            inputRange: [0, 1],
            outputRange: i === 0 ? [1, 0.38] : [0.38, 1],
            extrapolate: 'clamp',
          });
          return (
            <TouchableOpacity
              key={tk}
              style={styles.tabItem}
              onPress={() => selectTab(tk)}
              activeOpacity={0.7}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === tk }}
            >
              <Animated.Text style={[styles.tabLabel, { opacity }]}>
                {tk === 'followers' ? t('profile.followers') : t('profile.following')}
              </Animated.Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <PagerView
        ref={pagerRef}
        style={{ flex: 1 }}
        initialPage={initialIndex}
        onPageSelected={onPageSelected}
        onPageScroll={onPageScroll}
      >
        <View key="followers" style={{ flex: 1 }}><ConnectionsList userId={userId} mode="followers" /></View>
        <View key="following" style={{ flex: 1 }}><ConnectionsList userId={userId} mode="following" /></View>
      </PagerView>
    </View>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  headerTop: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: SPACING.sm, paddingTop: SPACING.xxl + SPACING.sm, paddingBottom: SPACING.sm,
  },
  backBtn: { padding: SPACING.sm },
  headerTitle: { flex: 1, textAlign: 'center', color: colors.text, fontSize: 17, fontWeight: '800' },

  tabBar: {
    flexDirection: 'row',
    borderBottomWidth: 0.5, borderBottomColor: colors.border,
  },
  tabItem: { flex: 1, alignItems: 'center', paddingVertical: SPACING.sm + 4 },
  // Same weight + colour on both tabs; only opacity differs (animated), so the
  // active word never changes size — no snap, no reflow.
  tabLabel: { color: colors.text, fontSize: 15, fontWeight: '700' },
});
