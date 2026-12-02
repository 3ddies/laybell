import { useState } from 'react';
import {
  View, Text, StyleSheet, TextInput, TouchableOpacity, ScrollView,
  KeyboardAvoidingView, Platform, ActivityIndicator, Alert,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RADIUS, SPACING, type ThemePalette } from '../../constants/theme';
import { useTheme, useThemedStyles } from '../../contexts/ThemeContext';
import { createJob, JOB_CATEGORIES, type JobCategory } from '../../lib/jobs';

// Create a job (Phase A: money-free). This saves a 'pending_funding' DRAFT — it
// does NOT charge the reward or publish the job. Funding it into escrow (so it
// goes live) is the reviewed money step, built later. See docs/LAYBELL_JOBS_DESIGN.md.
export default function CreateJobScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [category, setCategory] = useState<JobCategory>('general');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [reward, setReward] = useState(''); // dollars, as typed
  const [slots, setSlots] = useState('1');
  const [verification, setVerification] = useState('');
  const [saving, setSaving] = useState(false);

  const titleOk = title.trim().length > 0;

  async function submit() {
    if (!titleOk || saving) return;
    setSaving(true);
    const rewardCents = Math.max(0, Math.round((parseFloat(reward) || 0) * 100));
    const slotsN = Math.max(1, Math.round(parseInt(slots, 10) || 1));
    const res = await createJob({
      category, title: title.trim(), description: description.trim(),
      rewardCents, slots: slotsN, verification: verification.trim(),
    });
    setSaving(false);
    if (res.error) {
      Alert.alert('Could not create job', res.error);
      return;
    }
    Alert.alert(
      'Job saved as a draft',
      'Funding the reward into escrow — which makes it go live — is coming soon. You can see it under "My Jobs."',
      [{ text: 'OK', onPress: () => router.replace({ pathname: '/jobs', params: { tab: 'mine' } }) }],
    );
  }

  return (
    <KeyboardAvoidingView
      style={[styles.container, { paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" style={styles.backBtn} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Create a Job</Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {/* Category */}
        <Text style={styles.label}>Category</Text>
        <View style={styles.chipsRow}>
          {JOB_CATEGORIES.map((c) => {
            const active = category === c.key;
            return (
              <TouchableOpacity key={c.key} style={[styles.chip, active && styles.chipActive]} onPress={() => setCategory(c.key)} activeOpacity={0.8}>
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{c.label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Title */}
        <Text style={styles.label}>Title</Text>
        <TextInput
          style={styles.input}
          value={title}
          onChangeText={setTitle}
          placeholder="e.g. Make a 15s clip with this sound"
          placeholderTextColor={colors.textTertiary}
          maxLength={120}
        />

        {/* Description */}
        <Text style={styles.label}>Description</Text>
        <TextInput
          style={[styles.input, styles.multiline]}
          value={description}
          onChangeText={setDescription}
          placeholder="What's the task? What does a good submission look like?"
          placeholderTextColor={colors.textTertiary}
          multiline
          maxLength={2000}
        />

        {/* Reward + slots */}
        <View style={styles.row}>
          <View style={styles.half}>
            <Text style={styles.label}>Reward (each)</Text>
            <View style={styles.inputWrap}>
              <Text style={styles.prefix}>$</Text>
              <TextInput
                style={styles.inputFlex}
                value={reward}
                onChangeText={setReward}
                placeholder="0.00"
                placeholderTextColor={colors.textTertiary}
                keyboardType="decimal-pad"
              />
            </View>
          </View>
          <View style={styles.half}>
            <Text style={styles.label}>Spots</Text>
            <TextInput
              style={styles.input}
              value={slots}
              onChangeText={setSlots}
              placeholder="1"
              placeholderTextColor={colors.textTertiary}
              keyboardType="number-pad"
            />
          </View>
        </View>

        {/* Verification */}
        <Text style={styles.label}>How will you verify it's done? <Text style={styles.optional}>(optional)</Text></Text>
        <TextInput
          style={[styles.input, styles.multiline]}
          value={verification}
          onChangeText={setVerification}
          placeholder="e.g. Public post using the sound, 10s+"
          placeholderTextColor={colors.textTertiary}
          multiline
          maxLength={500}
        />

        {/* Honest funding note */}
        <View style={styles.note}>
          <Ionicons name="information-circle-outline" size={18} color={colors.textSecondary} />
          <Text style={styles.noteText}>
            Saved as a draft for now. Funding the reward into escrow — which publishes it and
            guarantees the payout — is coming soon. Nothing is charged yet.
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.submit, (!titleOk || saving) && styles.submitDisabled]}
          onPress={submit}
          disabled={!titleOk || saving}
          activeOpacity={0.85}
        >
          {saving ? <ActivityIndicator color={colors.background} /> : <Text style={styles.submitText}>Save draft</Text>}
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: SPACING.sm, paddingVertical: SPACING.sm,
  },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { color: colors.text, fontSize: 18, fontWeight: '800' },

  content: { padding: SPACING.md, paddingBottom: SPACING.xxl + 40, gap: SPACING.sm },
  label: { color: colors.text, fontSize: 14, fontWeight: '700', marginTop: SPACING.sm },
  optional: { color: colors.textTertiary, fontWeight: '500' },
  input: {
    backgroundColor: colors.surface, borderRadius: RADIUS.md, borderWidth: 0.5, borderColor: colors.border,
    paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm + 2, color: colors.text, fontSize: 15,
  },
  multiline: { minHeight: 90, textAlignVertical: 'top' },
  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm - 2, borderRadius: RADIUS.full, borderWidth: 1, borderColor: colors.border },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  chipTextActive: { color: colors.background },

  row: { flexDirection: 'row', gap: SPACING.md },
  half: { flex: 1 },
  inputWrap: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: colors.surface, borderRadius: RADIUS.md, borderWidth: 0.5, borderColor: colors.border,
    paddingHorizontal: SPACING.md,
  },
  prefix: { color: colors.textSecondary, fontSize: 15, fontWeight: '700' },
  inputFlex: { flex: 1, paddingVertical: SPACING.sm + 2, color: colors.text, fontSize: 15, marginLeft: 2 },

  note: {
    flexDirection: 'row', gap: SPACING.sm, alignItems: 'flex-start',
    backgroundColor: colors.surface, borderRadius: RADIUS.md, padding: SPACING.md, marginTop: SPACING.md,
  },
  noteText: { flex: 1, color: colors.textSecondary, fontSize: 12, lineHeight: 17 },

  submit: {
    backgroundColor: colors.primary, borderRadius: RADIUS.full,
    paddingVertical: SPACING.md, alignItems: 'center', marginTop: SPACING.lg,
  },
  submitDisabled: { opacity: 0.5 },
  submitText: { color: colors.background, fontSize: 16, fontWeight: '800' },
});
