import { useEffect, useState } from 'react';
import { fetchProfile } from '../assistant-setup/api';
import { fetchScenarios } from '../scenarios/api';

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
