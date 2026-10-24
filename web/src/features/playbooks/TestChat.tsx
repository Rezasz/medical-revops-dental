import type { Category, PlaybookInput, TestChatToolCall, TestChatTurn } from '@contracts';
import { SendHorizontal, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../lib/api';
import { Button, Card, Notice, Tag, useAction } from '../../ui';
import './playbooks.css';

function pretty(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Runs the real model against the unsaved edits (or, without them, the saved playbook); nothing is stored or sent to anyone. */
export function TestChat({ category, playbook }: { category: Category; playbook?: PlaybookInput }) {
  const [transcript, setTranscript] = useState<TestChatTurn[]>([]);
  const [collected, setCollected] = useState<Record<string, string>>({});
  const [calls, setCalls] = useState<TestChatToolCall[]>([]);
  const [qualified, setQualified] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [text, setText] = useState('');

  const send = useAction(async () => {
    const message = text.trim();
    if (!message) return;
    const outgoing: TestChatTurn[] = [...transcript, { role: 'lead', text: message }];
    setTranscript(outgoing);
    setText('');
    setAiError(null);
    const res = await api('POST /api/playbooks/:category/test', {
      params: { category },
      body: { ...(playbook ? { playbook } : {}), transcript: outgoing, collected },
    });
    setTranscript(res.transcript);
    setCollected(res.collected);
    setCalls(res.tool_calls);
    setQualified(res.qualified);
    setAiError(res.error);
  });

  const reset = () => {
    setTranscript([]);
    setCollected({});
    setCalls([]);
    setQualified(false);
    setAiError(null);
    send.setError(null);
  };

  const collectedEntries = Object.entries(collected);
  return (
    <Card title="Test chat" action={<Button small variant="ghost" onClick={reset}>Reset</Button>}>
      <div className="stack">
        <span className="muted small">Uses {playbook ? 'your unsaved edits' : 'the saved playbook'} and the real model. Nothing is sent or saved.</span>
        <div className="transcript testchat__log">
          {transcript.length === 0 && <span className="muted">Write as the lead to start.</span>}
          {transcript.map((t, i) => (
            <div key={i} className={t.role === 'lead' ? 'bubble bubble--in' : 'bubble bubble--out bubble--ai'}>
              <span dir="auto">{t.text}</span>
              <span className="bubble__meta">
                {t.role !== 'lead' && <Sparkles size={11} aria-hidden />}
                {t.role === 'lead' ? 'Lead' : 'AI'}
              </span>
            </div>
          ))}
          {send.busy && <span className="muted small">AI is thinking…</span>}
        </div>

        {aiError && <Notice tone="error">{aiError}</Notice>}
        {send.error && <Notice tone="error">{send.error}</Notice>}
        {qualified && <Notice tone="ok">The AI marked this lead as qualified.</Notice>}

        {calls.length > 0 && (
          <div className="stack">
            <strong className="small">Tool calls</strong>
            {calls.map((c, i) => (
              <details key={i} className="toolcall">
                <summary>
                  <Tag tone="navy">{c.name}</Tag>
                </summary>
                <div className="stack">
                  <span className="muted small">Arguments</span>
                  <pre>{pretty(c.arguments)}</pre>
                  <span className="muted small">Result</span>
                  <pre>{c.result}</pre>
                </div>
              </details>
            ))}
          </div>
        )}

        <div className="stack">
          <strong className="small">Collected fields</strong>
          {collectedEntries.length === 0 ? (
            <span className="muted small">Nothing collected yet.</span>
          ) : (
            <dl className="detail-grid">
              {collectedEntries.map(([k, v]) => (
                <div key={k} style={{ display: 'contents' }}>
                  <dt>{k}</dt>
                  <dd dir="auto">{v}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        <div className="composer">
          <textarea
            className="composer__input"
            rows={1}
            dir="auto"
            placeholder="Write as the lead…"
            aria-label="Lead says"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="button" className="round-btn round-btn--gold" aria-label="Send" disabled={send.busy || !text.trim()} onClick={() => void send.run()}>
            <SendHorizontal size={18} />
          </button>
        </div>
      </div>
    </Card>
  );
}
