import { formatStepStatus } from '@/lib/ambient/format';
import type { AmbientRun } from '@/lib/ambient/types';

interface AmbientRunCardProps {
  run: AmbientRun;
  showTrace?: boolean;
  onApprove?: (runId: string) => void;
  onReject?: (runId: string) => void;
  onInspectTrace?: (runId: string) => void;
  onRetry?: (runId: string) => void;
}

function statusLabel(run: AmbientRun): string {
  switch (run.status) {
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
      return run.status;
  }
}

function statusMeta(run: AmbientRun): string {
  switch (run.status) {
    case 'queued':
      return `#${run.queuePosition ?? 1} in queue`;
    case 'running':
      return `Step ${run.currentStep ?? 1}/${run.totalSteps ?? run.steps.length}`;
    case 'completed':
      return run.durationLabel ?? `${run.steps.length} steps`;
    case 'failed':
      return run.failedStep ?? 'Failed step';
    case 'paused_for_review':
      return `Step ${run.currentStep ?? 2}/${run.totalSteps ?? run.steps.length}`;
    default:
      return '';
  }
}

export default function AmbientRunCard({
  run,
  showTrace = false,
  onApprove,
  onReject,
  onInspectTrace,
  onRetry,
}: AmbientRunCardProps) {
  return (
    <article className="ambient-run-card" data-status={run.status}>
      <div className="ambient-run-head">
        <strong>
          {run.status === 'running' ? <span className="ambient-run-pulse" /> : null}
          {statusLabel(run)}
        </strong>
        <span className="ambient-run-meta">{statusMeta(run)}</span>
      </div>
      <p>{run.name}</p>
      {showTrace ? (
        <ol className="ambient-trace">
          {run.steps.map((step) => (
            <li key={step.id}>
              {step.label} · {formatStepStatus(step.status)}
            </li>
          ))}
        </ol>
      ) : null}
      {run.status === 'paused_for_review' ? (
        <div className="ambient-run-actions">
          <button
            type="button"
            data-variant="primary"
            onClick={() => onApprove?.(run.id)}
          >
            Approve & resume
          </button>
          <button type="button" onClick={() => onInspectTrace?.(run.id)}>
            Inspect trace
          </button>
          <button type="button" onClick={() => onReject?.(run.id)}>
            Reject
          </button>
        </div>
      ) : null}
      {run.status === 'failed' ? (
        <div className="ambient-run-actions">
          <button type="button" onClick={() => onRetry?.(run.id)}>
            Retry
          </button>
        </div>
      ) : null}
    </article>
  );
}
