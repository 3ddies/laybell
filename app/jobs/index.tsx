import { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, FlatList, ActivityIndicator, RefreshControl } from 'react-native';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RADIUS, SPACING, type ThemePalette } from '../../constants/theme';
import { useTheme, useThemedStyles } from '../../contexts/ThemeContext';
import {
  listJobs, listMyJobs, jobSpotsLeft, formatReward, jobStatusLabel,
  JOB_CATEGORIES, type Job, type MyJob, type JobCategory,
} from '../../lib/jobs';

type Tab = 'browse' | 'mine';

// Laybell Jobs — browse open jobs or see the ones you posted. Phase A: browse +
// create (as drafts), no money (see docs/LAYBELL_JOBS_DESIGN.md). Reachable only
// while JOBS_ENABLED is true.
export default function JobsScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ tab?: string }>();

  const [tab, setTab] = useState<Tab>(params.tab === 'mine' ? 'mine' : 'browse');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [myJobs, setMyJobs] = useState<MyJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [category, setCategory] = useState<JobCategory | null>(null);

  const load = useCallback(async () => {
    if (tab === 'mine') setMyJobs(await listMyJobs());
    else setJobs(await listJobs(category ?? undefined));
    setLoading(false);
    setRefreshing(false);
  }, [tab, category]);

  useEffect(() => { setLoading(true); load(); }, [load]);
  // Refresh when returning to this screen (e.g. after creating a job).
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const data: (Job | MyJob)[] = tab === 'mine' ? myJobs : jobs;

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" style={styles.iconBtn} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Laybell Jobs</Text>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Create a job" style={styles.iconBtn} onPress={() => router.push('/jobs/create')}>
          <Ionicons name="add" size={28} color={colors.text} />
        </TouchableOpacity>
      </View>

      {/* Browse | My Jobs — plain words, active one highlighted */}
      <View style={styles.tabsRow}>
        {(['browse', 'mine'] as Tab[]).map((tk) => (
          <TouchableOpacity key={tk} style={styles.tabBtn} onPress={() => { setLoading(true); setTab(tk); }} activeOpacity={0.7}>
            <Text style={[styles.tabText, tab === tk && styles.tabTextActive]}>
              {tk === 'browse' ? 'Browse' : 'My Jobs'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Category filter — Browse only */}
      {tab === 'browse' && (
        <FlatList
          horizontal
          showsHorizontalScrollIndicator={false}
          data={[{ key: null as JobCategory | null, label: 'All' }, ...JOB_CATEGORIES]}
          keyExtractor={(c) => c.key ?? 'all'}
          contentContainerStyle={styles.chipsRow}
          style={styles.chipsWrap}
          renderItem={({ item }) => {
            const active = category === item.key;
            return (
              <TouchableOpacity style={[styles.chip, active && styles.chipActive]} onPress={() => setCategory(item.key)} activeOpacity={0.8}>
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{item.label}</Text>
              </TouchableOpacity>
            );
          }}
        />
      )}

      {loading ? (
        <View style={styles.center}><ActivityIndicator color={colors.primary} /></View>
      ) : (
        <FlatList
          data={data}
          keyExtractor={(j) => j.id}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={colors.primary} />}
          ListEmptyComponent={
            <View style={styles.center}>
              <Ionicons name="briefcase-outline" size={40} color={colors.textTertiary} />
              <Text style={styles.emptyTitle}>{tab === 'mine' ? "You haven't posted any jobs" : 'No jobs yet'}</Text>
              <Text style={styles.emptySub}>{tab === 'mine' ? 'Tap + to create one.' : 'Check back soon — new tasks drop here.'}</Text>
            </View>
          }
          renderItem={({ item }) => {
            const left = jobSpotsLeft(item);
            const status = (item as MyJob).status;
            return (
              <View style={styles.card}>
                <View style={styles.cardTop}>
                  <View style={styles.categoryTag}><Text style={styles.categoryTagText}>{item.category}</Text></View>
                  <Text style={styles.reward}>{formatReward(item.reward_cents)}</Text>
                </View>
                <Text style={styles.cardTitle}>{item.title}</Text>
                {!!item.description && <Text style={styles.cardDesc} numberOfLines={3}>{item.description}</Text>}
                <View style={styles.cardFoot}>
                  {tab === 'mine' && status ? (
                    <View style={[styles.statusBadge, status === 'pending_funding' && styles.statusPending]}>
                      <Text style={styles.statusText}>{jobStatusLabel(status)}</Text>
                    </View>
                  ) : (
                    <View style={styles.footMeta}>
                      <Ionicons name="people-outline" size={14} color={colors.textTertiary} />
                      <Text style={styles.footMetaText}>{left} {left === 1 ? 'spot' : 'spots'} left</Text>
                    </View>
                  )}
                  {tab === 'browse' && (
                    <View style={[styles.takeBtn, styles.takeBtnDisabled]}>
                      <Text style={styles.takeBtnText}>Coming soon</Text>
                    </View>
                  )}
                </View>
              </View>
            );
          }}
        />
      )}
    </View>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: SPACING.sm, paddingVertical: SPACING.sm,
  },
  iconBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { color: colors.text, fontSize: 18, fontWeight: '800' },

  tabsRow: { flexDirection: 'row', justifyContent: 'center', gap: SPACING.xl, paddingVertical: SPACING.sm },
  tabBtn: { paddingVertical: 4, paddingHorizontal: SPACING.sm },
  tabText: { color: colors.textTertiary, fontSize: 15, fontWeight: '700' },
  tabTextActive: { color: colors.text },

  chipsWrap: { flexGrow: 0 },
  chipsRow: { paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm, gap: 8 },
  chip: { paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm - 2, borderRadius: RADIUS.full, borderWidth: 1, borderColor: colors.border },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  chipTextActive: { color: colors.background },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: SPACING.xxl, gap: SPACING.sm },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  emptySub: { color: colors.textTertiary, fontSize: 13 },

  listContent: { padding: SPACING.md, gap: SPACING.md, paddingBottom: SPACING.xxl + 40 },
  card: {
    backgroundColor: colors.surface, borderRadius: RADIUS.lg, padding: SPACING.md,
    borderWidth: 0.5, borderColor: colors.border, gap: SPACING.sm,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  categoryTag: { backgroundColor: colors.primary + '1F', borderRadius: RADIUS.sm, paddingHorizontal: SPACING.sm, paddingVertical: 2 },
  categoryTagText: { color: colors.primary, fontSize: 11, fontWeight: '700', textTransform: 'capitalize' },
  reward: { color: colors.text, fontSize: 20, fontWeight: '900' },
  cardTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  cardDesc: { color: colors.textSecondary, fontSize: 13, lineHeight: 18 },
  cardFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: SPACING.xs },
  footMeta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  footMetaText: { color: colors.textTertiary, fontSize: 12, fontWeight: '600' },

  statusBadge: { backgroundColor: colors.surfaceLight, borderRadius: RADIUS.sm, paddingHorizontal: SPACING.sm, paddingVertical: 3 },
  statusPending: { backgroundColor: '#F59E0B22' },
  statusText: { color: colors.textSecondary, fontSize: 12, fontWeight: '700' },

  takeBtn: { paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm - 2, borderRadius: RADIUS.full },
  takeBtnDisabled: { backgroundColor: colors.surfaceLight },
  takeBtnText: { color: colors.textTertiary, fontSize: 13, fontWeight: '700' },
});
