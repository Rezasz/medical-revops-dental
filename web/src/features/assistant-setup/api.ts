import type { PersonaInput, PracticeProfile } from '@contracts';
import { api } from '../../lib/api';

// The Setup page's five calls: the persona, the practice profile and the setup score.

export const fetchSettings = () => api('GET /api/assistant/settings');

export const savePersona = (body: PersonaInput) => api('PUT /api/assistant/settings', { body });

export const fetchProfile = () => api('GET /api/practice/profile');

export const saveProfile = (body: PracticeProfile) => api('PUT /api/practice/profile', { body });

export const fetchScore = () => api('GET /api/assistant/setup-score');
