// The page's calls. Every write goes to a route FD-23 or FD-32 already serves, with the body its contract types.

import type { Api, CallbackHours, LabelColor, PromiseTargets } from '@contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';

type TeamList = Api['GET /api/teams']['res']['teams'];
export type TeamView = TeamList[number];
export type Board = Api['GET /api/routing']['res'];
export type StaffRow = Api['GET /api/staff']['res'][number];
export type Label = Api['GET /api/labels']['res']['labels'][number];

export const loadTeams = async (): Promise<TeamView[]> => (await api('GET /api/teams')).teams;
export const loadStaff = (): Promise<StaffRow[]> => api('GET /api/staff');
export const loadBoard = (): Promise<Board> => api('GET /api/routing');
export const loadLabels = async (): Promise<Label[]> => (await api('GET /api/labels')).labels;
export const loadPromises = async (): Promise<PromiseTargets> => (await api('GET /api/settings/promises')).targets;
export const loadCallbackHours = (): Promise<CallbackHours> => api('GET /api/callbacks/hours');

export const addTeam = (key: string, name: string) => api('POST /api/teams', { body: { key, name } });
export const renameTeam = (id: number, name: string) => api('PATCH /api/teams/:id', { params: { id: String(id) }, body: { name } });
export const saveMembers = (id: number, members: { staff_id: number; is_lead: boolean }[]) =>
  api('PUT /api/teams/:id/members', { params: { id: String(id) }, body: { members } });
export const removeTeam = (id: number) => api('DELETE /api/teams/:id', { params: { id: String(id) } });

export const addLabel = (key: string, name: string, color: LabelColor) => api('POST /api/labels', { body: { key, name, color } });
export const patchLabel = (id: number, patch: { name?: string; color?: LabelColor }) =>
  api('PATCH /api/labels/:id', { params: { id: String(id) }, body: patch });
export const removeLabel = (id: number) => api('DELETE /api/labels/:id', { params: { id: String(id) } });

export const savePromises = async (targets: PromiseTargets): Promise<PromiseTargets> => (await api('PUT /api/settings/promises', { body: { targets } })).targets;
export const saveCallbackHours = (hours: CallbackHours): Promise<CallbackHours> => api('PUT /api/callbacks/hours', { body: hours });

/** The words for the errors the team and label routes name; anything else reads as the server says it. */
export function writeErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409 && err.code === 'team_in_use') return 'This team still has open conversations.';
    if (err.status === 400 && err.code === 'unknown_staff') return 'Pick active staff only.';
    if (err.status === 409 && err.code === 'key_taken') return 'That key is already in use. Pick another.';
    if (err.status === 404 && err.code === 'not_found') return 'It is already gone. The list has been refreshed.';
  }
  return errorMessage(err);
}

/** One load, redone when `deps` change or `reload` is called. A failed load keeps the last data and says why. */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[]): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // A ref, so a fresh `load` each render does not restart the effect: only `deps` and `reload` do.
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    let live = true;
    latest.current().then(
      (next) => {
        if (!live) return;
        setData(next);
        setError(null);
      },
      (err) => {
        if (live) setError(errorMessage(err));
      },
    );
    return () => {
      live = false;
    };
  }, [...deps, tick]);
  return { data, error, reload: useCallback(() => setTick((n) => n + 1), []) };
}
