import { useEffect, useState } from 'react';
import { fetchProfile } from '../assistant-setup/api';
import { fetchGuardrailCards, fetchScenarios } from '../scenarios/api';

/** The practice's name for a sample message, once; "the practice" while it loads or when it cannot be read. */
export function usePracticeName(): string {
  const [name, setName] = useState('the practice');
  useEffect(() => {
    let alive = true;
    fetchProfile().then(
      (r) => alive && r.profile.name.trim() !== '' && setName(r.profile.name),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  return name;
}

/** Each scenario's title by key, for the assistant steps' words, once. */
export function useScenarioTitles(): Record<string, string> {
  const [titles, setTitles] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    fetchScenarios().then(
      (r) => alive && setTitles(Object.fromEntries(r.scenarios.map((s) => [s.key, s.title]))),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  return titles;
}

/** The scenarios an assistant step can name, once; null while they load or when they cannot be read. */
export function useScenarioList(): { key: string; title: string }[] | null {
  const [list, setList] = useState<{ key: string; title: string }[] | null>(null);
  useEffect(() => {
    let alive = true;
    fetchScenarios().then(
      (r) => alive && setList(r.scenarios.map((s) => ({ key: s.key, title: s.title }))),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  return list;
}

/** The guardrail cards' titles by id, for "The Money guardrail would hold this text", once; empty while they load. */
export function useGuardrailTitles(): Record<string, string> {
  const [titles, setTitles] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    fetchGuardrailCards().then(
      (r) => alive && setTitles(Object.fromEntries(r.cards.map((c) => [c.id, c.title]))),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  return titles;
}
