import { type Category, type PlaygroundCallResponse, type PlaygroundToolsResponse, type PlaygroundTranscribeResponse } from '@contracts';
import { Mic, Play, RefreshCw, Square, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, Empty, Field, Notice, Segmented, Select, Spinner, Tag, typeIcon } from '../../ui';
import { choosable, useLeadTypes } from '../../lib/leadTypes';
import { TestChat } from '../playbooks/TestChat';
import { argsTemplate, parseArgs, prettyResult, schemaParams } from './args';
import './playground.css';

type Pane = 'chat' | 'tools';

// The real client cuts every tool result here, so the admin sees what the AI would see.
const RESULT_CAP = 8000;

export function PlaygroundPage() {
  const [pane, setPane] = useState<Pane>('chat');
  const [data, setData] = useState<PlaygroundToolsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api('GET /api/playground/tools').then(setData, (err) => setError(errorMessage(err)));
  }, []);
  useEffect(load, [load]);

  return (
    <div className="stack">
      <div className="phone-only">
        <Segmented
          label="Playground"
          value={pane}
          onChange={setPane}
          options={[
            { value: 'chat', label: 'AI chat' },
            { value: 'tools', label: 'MCP tools' },
          ]}
        />
      </div>
      {data && (
        <span className="muted small">
          Model: {data.llm_provider} · {data.llm_model}
        </span>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {/* Both panes stay mounted so switching keeps the conversation and the last tool result; the desktop shows both. */}
      <div className="playground__panes">
        <div className="stack playground__pane" hidden={pane !== 'chat'}>
          <ChatPane />
        </div>
        <div className="stack playground__pane" hidden={pane !== 'tools'}>
          {data ? <ToolsPane data={data} onRefresh={load} /> : !error && <Spinner />}
        </div>
      </div>
    </div>
  );
}

function ChatPane() {
  const [category, setCategory] = useState<Category>('offplan');
  const types = useLeadTypes();
  return (
    <>
      <div className="cat-cards" role="group" aria-label="Playbook">
        {choosable(types, [category]).map(({ category: c, label }) => {
          const Icon = typeIcon(c);
          return (
            <button key={c} type="button" aria-pressed={c === category} onClick={() => setCategory(c)}>
              <Icon size={22} aria-hidden />
              {label}
            </button>
          );
        })}
      </div>
      {/* A new category starts a fresh conversation. */}
      <TestChat key={category} category={category} />
      <VoiceCard />
    </>
  );
}

const AUDIO_MAX_BYTES = 5 * 1024 * 1024;

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('could not read the file'));
    reader.readAsDataURL(blob);
  });
}

/** Hear a voice note the way a WhatsApp one is heard: same transcriber, same 5 MB cap. */
function VoiceCard() {
  const [result, setResult] = useState<PlaygroundTranscribeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const canRecord = typeof window !== 'undefined' && 'MediaRecorder' in window && !!navigator.mediaDevices?.getUserMedia;

  const hear = async (blob: Blob) => {
    setResult(null);
    setError(null);
    if (blob.size > AUDIO_MAX_BYTES) {
      setError('The file is larger than 5 MB.');
      return;
    }
    setBusy(true);
    try {
      const mime = blob.type.startsWith('audio/') ? blob.type : 'audio/ogg';
      setResult(await api('POST /api/playground/transcribe', { body: { audio_base64: await toBase64(blob), mime } }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const record = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        void hear(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }));
      };
      rec.start();
      recorder.current = rec;
      setRecording(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const stop = () => {
    recorder.current?.stop();
    recorder.current = null;
    setRecording(false);
  };

  return (
    <Card title="Voice note">
      <div className="stack">
        <span className="muted small">
          Voice notes from leads are turned into text before the AI answers. Try it with a recording or an audio file (up to 5 MB).
        </span>
        <div className={`playground__buttons ${canRecord ? 'playground__buttons--even' : 'playground__buttons--one'}`}>
          {canRecord &&
            (recording ? (
              <Button variant="gold" onClick={stop}>
                <Square size={16} aria-hidden /> Stop
              </Button>
            ) : (
              <Button variant="secondary" busy={busy} onClick={() => void record()}>
                <Mic size={16} aria-hidden /> Record
              </Button>
            ))}
          <label className={`btn btn--secondary ${busy || recording ? 'btn--disabled' : ''}`}>
            <Upload size={16} aria-hidden /> Audio file
            <input
              type="file"
              accept="audio/*"
              className="sr-only"
              disabled={busy || recording}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void hear(file);
              }}
            />
          </label>
        </div>
        {recording && <Notice tone="info">Recording… tap Stop when you are done.</Notice>}
        {busy && !recording && <Spinner />}
        {error && <Notice tone="error">{error}</Notice>}
        {result && (
          <div className="stack">
            <Notice tone={result.ok ? 'ok' : 'error'}>
              {result.ok ? 'Heard' : 'Not heard'} in {(result.ms / 1000).toFixed(1)} s
            </Notice>
            {result.ok ? (
              <p className="playground__transcript" dir="auto">
                {result.text || '(nothing heard)'}
              </p>
            ) : (
              <pre className="playground__result">{result.error}</pre>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function ToolsPane({ data, onRefresh }: { data: PlaygroundToolsResponse; onRefresh: () => void }) {
  const [name, setName] = useState(data.tools[0]?.name ?? '');
  const tool = data.tools.find((t) => t.name === name) ?? data.tools[0];
  const [args, setArgs] = useState(() => (tool ? argsTemplate(tool.parameters) : '{}'));
  const [argsError, setArgsError] = useState<string | null>(null);
  const [result, setResult] = useState<PlaygroundCallResponse | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pick = (next: string) => {
    const t = data.tools.find((x) => x.name === next);
    setName(next);
    setArgs(t ? argsTemplate(t.parameters) : '{}');
    setArgsError(null);
    setResult(null);
    setRunError(null);
  };

  const run = async () => {
    if (!tool) return;
    const parsed = parseArgs(args);
    if (!parsed.ok) {
      setArgsError(parsed.error);
      return;
    }
    setArgsError(null);
    setRunError(null);
    setResult(null);
    setBusy(true);
    try {
      setResult(await api('POST /api/playground/tools/call', { body: { name: tool.name, arguments: parsed.value } }));
    } catch (err) {
      setRunError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const params = tool ? schemaParams(tool.parameters) : [];
  return (
    <>
      <Card
        title="Servers"
        action={
          <Button small variant="ghost" onClick={onRefresh} aria-label="Refresh">
            <RefreshCw size={16} />
          </Button>
        }
      >
        <div className="stack">
          {data.servers.length === 0 && <span className="muted small">No MCP servers configured (MCP_SERVERS).</span>}
          {data.servers.map((s) => (
            <div key={s.name} className="playground__server">
              <strong>{s.name}</strong>
              <span className="muted small">
                {s.tool_count} {s.tool_count === 1 ? 'tool' : 'tools'} offered to the AI
              </span>
              <Tag tone={s.connected ? 'green' : 'orange'}>{s.connected ? 'Connected' : 'Disconnected'}</Tag>
              {s.error && <span className="field__error">{s.error}</span>}
            </div>
          ))}
        </div>
      </Card>

      {!tool ? (
        <Empty>No tools are offered to the AI right now. Check that a server is connected and MCP_TOOLS lists its tools.</Empty>
      ) : (
        <Card title="Run a tool">
          <div className="stack">
            <span className="muted small">Exactly the tools the AI can use, called the same way. Results are not saved.</span>
            <Select label="Tool" value={tool.name} onChange={pick} options={data.tools.map((t) => ({ value: t.name, label: t.name }))} />
            {tool.description && <p className="playground__desc small">{tool.description}</p>}
            {params.length > 0 && (
              <dl className="playground__params">
                {params.map((p) => (
                  <div key={p.name}>
                    <dt>
                      <code>{p.name}</code> <span className="muted small">{p.type}</span>
                      {p.required && <Tag tone="gold">required</Tag>}
                    </dt>
                    {p.description && <dd className="muted small">{p.description}</dd>}
                  </div>
                ))}
              </dl>
            )}
            <Field
              label="Arguments (JSON)"
              multiline
              rows={6}
              dir="ltr"
              value={args}
              onChange={setArgs}
              error={argsError ?? undefined}
              hint="Prefilled with the required fields. Add optional ones from the list above."
            />
            <div className="playground__buttons">
              <Button variant="ghost" onClick={() => pick(tool.name)}>
                Reset
              </Button>
              <Button variant="gold" busy={busy} onClick={() => void run()}>
                <Play size={16} aria-hidden /> Run
              </Button>
            </div>
            {runError && <Notice tone="error">{runError}</Notice>}
            {result && (
              <div className="stack">
                <Notice tone={result.ok ? 'ok' : 'error'}>
                  {result.ok ? 'Tool answered' : 'Tool failed'} in {result.ms < 1000 ? `${result.ms} ms` : `${(result.ms / 1000).toFixed(1)} s`} (limit 30 s)
                  {result.ok && result.result.length >= RESULT_CAP && ' · cut at 8,000 characters, as the AI sees it'}
                </Notice>
                <pre className="playground__result">{result.ok ? prettyResult(result.result) || '(empty result)' : result.error}</pre>
              </div>
            )}
          </div>
        </Card>
      )}
    </>
  );
}
