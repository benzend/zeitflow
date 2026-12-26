import type { AmbientRun } from './types';

export const DEMO_RUNS: AmbientRun[] = [
  {
    id: 'run-queued',
    name: 'Lead enrichment',
    status: 'queued',
    queuePosition: 1,
    steps: [
      { id: 'q1', label: 'Capture webhook', status: 'queued' },
      { id: 'q2', label: 'Enrich company', status: 'queued' },
      { id: 'q3', label: 'Notify Slack', status: 'queued' },
    ],
  },
  {
    id: 'run-running',
    name: 'Support triage',
    status: 'running',
    currentStep: 2,
    totalSteps: 3,
    steps: [
      { id: 'r1', label: 'Read ticket', status: 'completed' },
      { id: 'r2', label: 'Classify intent', status: 'running' },
      { id: 'r3', label: 'Draft reply', status: 'queued' },
    ],
  },
  {
    id: 'run-review',
    name: 'Invoice approval',
    status: 'paused_for_review',
    currentStep: 2,
    totalSteps: 3,
    steps: [
      { id: 'v1', label: 'Parse invoice', status: 'completed' },
      { id: 'v2', label: 'Human review', status: 'paused_for_review' },
      { id: 'v3', label: 'Post to ledger', status: 'queued' },
    ],
  },
  {
    id: 'run-completed',
    name: 'Weekly digest',
    status: 'completed',
    durationLabel: '3 steps · 2.4s',
    steps: [
      { id: 'c1', label: 'Collect metrics', status: 'completed' },
      { id: 'c2', label: 'Summarize', status: 'completed' },
      { id: 'c3', label: 'Email digest', status: 'completed' },
    ],
  },
  {
    id: 'run-failed',
    name: 'CRM sync',
    status: 'failed',
    failedStep: 'Push contacts',
    steps: [
      { id: 'f1', label: 'Fetch updates', status: 'completed' },
      { id: 'f2', label: 'Push contacts', status: 'failed' },
    ],
  },
];

export function reviewRun(): AmbientRun {
  return DEMO_RUNS.find((run) => run.status === 'paused_for_review') ?? DEMO_RUNS[2];
}
