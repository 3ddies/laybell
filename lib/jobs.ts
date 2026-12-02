// Laybell Jobs — client API (read-only for now; accept/submit + money come in
// later increments). See docs/LAYBELL_JOBS_DESIGN.md. Backed by supabase/sql/jobs.sql.
import { supabase } from './supabase';

export type JobCategory = 'music' | 'video' | 'promo' | 'design' | 'writing' | 'general';

export type Job = {
  id: string;
  category: JobCategory;
  title: string;
  description: string;
  reward_cents: number;
  slots: number;
  slots_filled: number;
  deadline: string | null;
  verification: string;
  created_at: string;
};

// Browse OPEN jobs, newest first. `category` is a soft filter (jobs are open to
// all). Degrades to [] if the table isn't there yet (jobs.sql not run), so the
// feed shows its empty state instead of throwing.
export async function listJobs(category?: JobCategory): Promise<Job[]> {
  let q = supabase
    .from('jobs')
    .select('id, category, title, description, reward_cents, slots, slots_filled, deadline, verification, created_at')
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(100);
  if (category) q = q.eq('category', category);
  const { data, error } = await q;
  if (error) {
    // Table missing (schema not run yet) or transient — treat as empty, don't crash.
    if (__DEV__) console.warn('[jobs] listJobs failed:', error.message);
    return [];
  }
  return (data ?? []) as Job[];
}

// Spots remaining on a job (never negative).
export function jobSpotsLeft(job: Job): number {
  return Math.max(0, job.slots - job.slots_filled);
}

// Whole dollars when it divides cleanly ($5), otherwise cents ($4.50). Display only.
export function formatReward(cents: number): string {
  const dollars = cents / 100;
  return `$${dollars % 1 === 0 ? dollars.toFixed(0) : dollars.toFixed(2)}`;
}

export const JOB_CATEGORIES: { key: JobCategory; label: string }[] = [
  { key: 'music', label: 'Music' },
  { key: 'video', label: 'Video' },
  { key: 'promo', label: 'Promo' },
  { key: 'design', label: 'Design' },
  { key: 'writing', label: 'Writing' },
  { key: 'general', label: 'General' },
];

// ─── Creating + owning jobs ──────────────────────────────────────────────────

export type JobStatus = 'draft' | 'pending_funding' | 'open' | 'closed' | 'archived';
export type MyJob = Job & { status: JobStatus };

export type CreateJobInput = {
  category: JobCategory;
  title: string;
  description?: string;
  rewardCents: number;
  slots: number;
  verification?: string;
};

// Save a NEW job as a 'pending_funding' draft (money-free). It does NOT charge
// the reward or publish the job — funding into escrow (the reviewed money step)
// is what makes it go live. Returns the new id, or an error string.
export async function createJob(input: CreateJobInput): Promise<{ id?: string; error?: string }> {
  const { data, error } = await supabase.rpc('create_job', {
    p_category: input.category,
    p_title: input.title,
    p_description: input.description ?? '',
    p_reward_cents: Math.max(0, Math.round(input.rewardCents)),
    p_slots: Math.max(1, Math.round(input.slots)),
    p_verification: input.verification ?? '',
  });
  if (error) return { error: error.message };
  return { id: data as string };
}

// The jobs YOU posted, any status, newest first. Degrades to [] if the table
// isn't there yet.
export async function listMyJobs(): Promise<MyJob[]> {
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth.user?.id;
  if (!uid) return [];
  const { data, error } = await supabase
    .from('jobs')
    .select('id, category, title, description, reward_cents, slots, slots_filled, deadline, verification, created_at, status')
    .eq('posted_by', uid)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) {
    if (__DEV__) console.warn('[jobs] listMyJobs failed:', error.message);
    return [];
  }
  return (data ?? []) as MyJob[];
}

export function jobStatusLabel(status: JobStatus): string {
  switch (status) {
    case 'pending_funding': return 'Pending funding';
    case 'open': return 'Live';
    case 'closed': return 'Closed';
    case 'draft': return 'Draft';
    case 'archived': return 'Archived';
    default: return status;
  }
}
