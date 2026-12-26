'use client';

import { useMemo, useRef } from 'react';
import Link from 'next/link';
import AmbientOrbCanvas from '@/components/ambient/AmbientOrbCanvas';
import AmbientRunCard from '@/components/ambient/AmbientRunCard';
import { useAmbientSession } from '@/hooks/useAmbientSession';
import { formatStepStatus } from '@/lib/ambient/format';
import { WHISPER_CHIPS } from '@/lib/ambient/types';
import type { AmbientState, AmbientTheme } from '@/lib/ambient/types';
import '@/components/ambient/ambient.css';

interface AmbientShellProps {
  theme: AmbientTheme;
  preview: boolean;
  forcedState: AmbientState | null;
  onThemeChange: (theme: AmbientTheme) => void;
  onForcedStateChange: (state: AmbientState) => void;
}

function StarburstMark() {
  return (
    <svg
      className="ambient-mark"
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
      <path
        d="M12 2.5v4.2M12 17.3v4.2M2.5 12h4.2M17.3 12h4.2M5.2 5.2l3 3M15.8 15.8l3 3M18.8 5.2l-3 3M8.2 15.8l-3 3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function splitPillLabel(label: string): { primary: string; extra: string } {
  const [primary, extra] = label.split(' · ');
  return { primary, extra: extra ? ` · ${extra}` : '' };
}

export default function AmbientShell({
  theme,
  preview,
  forcedState,
  onThemeChange,
  onForcedStateChange,
}: AmbientShellProps) {
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const session = useAmbientSession({ forcedState, composerRef });
  const { machine, pill } = session;
  const pillParts = splitPillLabel(pill.label);
  const previewStates: AmbientState[] = useMemo(
    () => ['idle', 'listening', 'thinking', 'speaking', 'review', 'active'],
    []
  );

  return (
    <div
      className="ambient-shell"
      data-theme={theme}
      data-ambient="true"
      data-state={machine.state}
      data-preview={preview ? 'true' : 'false'}
    >
      <AmbientOrbCanvas
        state={machine.state}
        theme={theme}
        audioLevel={session.audioLevel}
        keystrokePulse={session.keystrokePulse}
      />

      {preview ? (
        <div className="ambient-preview-bar" aria-label="Ambient preview controls">
          {previewStates.map((state) => (
            <button
              key={state}
              type="button"
              aria-pressed={machine.state === state}
              onClick={() => onForcedStateChange(state)}
            >
              {state}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={theme === 'dark'}
            onClick={() => onThemeChange('dark')}
          >
            dark
          </button>
          <button
            type="button"
            aria-pressed={theme === 'light'}
            onClick={() => onThemeChange('light')}
          >
            light
          </button>
        </div>
      ) : null}

      <header className="ambient-topbar">
        <div className="ambient-topbar-left">
          <Link href="/dashboard" aria-label="ZeitFlow dashboard">
            <StarburstMark />
          </Link>
          <span className="ambient-mode-tag mode-tag">Ambient</span>
          <nav className="ambient-nav-links nav-links" aria-label="Workspace">
            <Link href="/dashboard">Dashboard</Link>
            <Link href="/workflows">Builder</Link>
            <Link href="/dashboard?tab=workflows">Runs</Link>
          </nav>
        </div>
        <div className="ambient-topbar-right">
          {machine.state === 'active' ? (
            <button
              type="button"
              className="ambient-return-voice"
              onClick={session.returnToVoice}
            >
              Return to voice
            </button>
          ) : null}
          <button
            type="button"
            className="ambient-status-pill"
            onClick={session.toggleMute}
          >
            <span className="ambient-status-dot" data-tone={pill.tone} />
            <span>
              {pillParts.primary}
              <span className="ambient-mic-label-extra mic-label-extra">
                {pillParts.extra}
              </span>
            </span>
          </button>
        </div>
      </header>

      <div className="ambient-stage stage">
        {machine.state === 'idle' ? (
          <div className="ambient-idle-copy">
            <div className="ambient-whisper-row">
              {WHISPER_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  className="ambient-whisper"
                  onClick={() => session.whisper(chip)}
                >
                  {chip}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="ambient-whisper"
              style={{ marginTop: 12 }}
              onClick={session.startListening}
            >
              {machine.muted ? 'Mic muted' : 'Tap to speak'}
            </button>
          </div>
        ) : null}

        {machine.state === 'listening' ? (
          <div className="ambient-live-layer">
            <div className="ambient-live-card" aria-live="polite">
              <span className="ambient-kicker">Live transcript</span>
              <p>{machine.partialTranscript || 'Listening…'}</p>
            </div>
          </div>
        ) : null}

        {machine.state === 'thinking' ? (
          <div className="ambient-live-layer">
            <div className="ambient-thinking-card" aria-live="polite">
              <span className="ambient-kicker">ZeitFlow MCP</span>
              <p>Invoking workflow engine and MCP tools…</p>
            </div>
          </div>
        ) : null}

        {machine.state === 'speaking' ? (
          <div className="ambient-live-layer">
            <div
              className="ambient-speaking-card"
              aria-live="polite"
              onClick={session.bargeIn}
            >
              <span className="ambient-kicker">Speaking</span>
              <p>
                {session.messages.filter((message) => message.role === 'assistant').at(-1)
                  ?.text || 'On it. I am walking the workflow now.'}
              </p>
            </div>
          </div>
        ) : null}

        {machine.state === 'review' ? (
          <div className="ambient-review-layer">
            <div className="ambient-review-card">
              <span className="ambient-kicker">Human review</span>
              <p>Invoice approval is paused. Approve, inspect the trace, or reject.</p>
            </div>
            <div style={{ marginTop: 12, width: 'min(560px, calc(100vw - 32px))' }}>
              <AmbientRunCard
                run={
                  session.runs.find((run) => run.status === 'paused_for_review') ??
                  session.runs[2]
                }
                onApprove={session.approve}
                onReject={session.reject}
                onInspectTrace={session.inspectTrace}
              />
            </div>
          </div>
        ) : null}

        {machine.state === 'active' ? (
          <>
            <div className="ambient-thread thread" role="log" aria-label="Conversation">
              {session.messages.map((message) => (
                <div
                  key={message.id}
                  className="ambient-message"
                  data-role={message.role}
                >
                  <p>{message.text}</p>
                  {message.trace ? (
                    <ol className="ambient-trace">
                      {message.trace.map((step) => (
                        <li key={step.id}>
                          {step.label} · {formatStepStatus(step.status)}
                        </li>
                      ))}
                    </ol>
                  ) : null}
                </div>
              ))}
              {session.runs.map((run) => (
                <AmbientRunCard
                  key={run.id}
                  run={run}
                  onApprove={session.approve}
                  onReject={session.reject}
                  onInspectTrace={session.inspectTrace}
                  onRetry={session.retry}
                />
              ))}
            </div>
            <div className="ambient-composer-dock composer-dock">
              <form
                className="ambient-composer"
                onSubmit={(event) => {
                  event.preventDefault();
                  session.submitComposer();
                }}
              >
                <textarea
                  id="composer-input"
                  ref={composerRef}
                  value={machine.composer}
                  rows={2}
                  placeholder="Ask ZeitFlow to run, review, or explain a workflow"
                  onChange={(event) =>
                    session.dispatch({ type: 'setComposer', value: event.target.value })
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      session.submitComposer();
                    }
                    if (event.key.length === 1) {
                      session.dispatch({ type: 'forceState', state: 'active' });
                    }
                  }}
                />
                <div className="ambient-composer-hints">
                  <span>Enter to send · Shift+Enter for a new line</span>
                  <span>Esc returns to voice when the composer is empty</span>
                </div>
              </form>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
