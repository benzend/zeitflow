import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AmbientRunCard from '@/components/ambient/AmbientRunCard';
import { reviewRun } from '@/lib/ambient/demo-runs';

describe('Ambient review card actions', () => {
  it('exposes native Approve, Inspect trace, and Reject buttons', async () => {
    const user = userEvent.setup();
    const onApprove = jest.fn();
    const onReject = jest.fn();
    const onInspectTrace = jest.fn();
    const run = reviewRun();

    render(
      <AmbientRunCard
        run={run}
        onApprove={onApprove}
        onReject={onReject}
        onInspectTrace={onInspectTrace}
      />
    );

    expect(screen.getByText('Needs review')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve & resume' })).toHaveAttribute(
      'type',
      'button'
    );

    await user.click(screen.getByRole('button', { name: 'Approve & resume' }));
    await user.click(screen.getByRole('button', { name: 'Inspect trace' }));
    await user.click(screen.getByRole('button', { name: 'Reject' }));

    expect(onApprove).toHaveBeenCalledWith(run.id);
    expect(onInspectTrace).toHaveBeenCalledWith(run.id);
    expect(onReject).toHaveBeenCalledWith(run.id);
  });

  it('renders queued, running, completed, and failed Rust-port badges', () => {
    const { rerender } = render(
      <AmbientRunCard
        run={{
          id: 'q',
          name: 'Lead enrichment',
          status: 'queued',
          queuePosition: 1,
          steps: [],
        }}
      />
    );
    expect(screen.getByText('Queued')).toBeInTheDocument();
    expect(screen.getByText('#1 in queue')).toBeInTheDocument();

    rerender(
      <AmbientRunCard
        run={{
          id: 'r',
          name: 'Support triage',
          status: 'running',
          currentStep: 2,
          totalSteps: 3,
          steps: [],
        }}
      />
    );
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText('Step 2/3')).toBeInTheDocument();

    rerender(
      <AmbientRunCard
        run={{
          id: 'c',
          name: 'Weekly digest',
          status: 'completed',
          durationLabel: '3 steps · 2.4s',
          steps: [],
        }}
      />
    );
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('3 steps · 2.4s')).toBeInTheDocument();

    rerender(
      <AmbientRunCard
        run={{
          id: 'f',
          name: 'CRM sync',
          status: 'failed',
          failedStep: 'Push contacts',
          steps: [],
        }}
      />
    );
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
