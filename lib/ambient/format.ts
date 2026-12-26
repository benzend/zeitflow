import type { AmbientRunStep } from './types';

export function formatStepStatus(status: AmbientRunStep['status']): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'paused_for_review':
      return 'Needs review';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    default:
      return status;
  }
}
