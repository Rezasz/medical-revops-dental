import type { AskAnswer } from '@contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { answerText, askErrorText, historyFor, readingFor, type ChatMessage } from './model';

export interface AskState {
  messages: ChatMessage[];
  /** the shimmer's text while an ask is out, else null */
  reading: string | null;
  error: string | null;
  send(question: string): Promise<void>;
  reset(): void;
}

/** One conversation with the assistant: what was said, what is out, and what went wrong. Nothing is kept past the page. */
export function useAsk(): AskState {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [reading, setReading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const epoch = useRef(0);
  const out = useRef(false);
  const said = useRef<ChatMessage[]>([]);
  const nextId = useRef(1);
  said.current = messages;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const send = useCallback(async (raw: string) => {
    const question = raw.trim();
    if (question === '' || out.current) return;
    out.current = true;
    const mine = epoch.current;
    const history = historyFor(said.current);
    setError(null);
    setReading(readingFor(question));
    setMessages((m) => [...m, { id: nextId.current++, role: 'user', text: question, answer: null }]);
    try {
      const { answer } = await api('POST /api/ask', { body: { question, ...(history.length > 0 ? { history } : {}) } });
      if (!live.current || mine !== epoch.current) return;
      const reply: AskAnswer = answer;
      setMessages((m) => [...m, { id: nextId.current++, role: 'assistant', text: answerText(reply), answer: reply }]);
    } catch (err) {
      if (live.current && mine === epoch.current) setError(askErrorText(err));
    } finally {
      out.current = false;
      if (live.current && mine === epoch.current) setReading(null);
    }
  }, []);

  const reset = useCallback(() => {
    epoch.current += 1;
    out.current = false;
    setMessages([]);
    setReading(null);
    setError(null);
  }, []);

  return { messages, reading, error, send, reset };
}
