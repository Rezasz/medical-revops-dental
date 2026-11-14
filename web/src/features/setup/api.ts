import { api } from '../../lib/api';

// The checklist's one call (FD-81): admins only, computed from the configuration at the moment it is read.

export const fetchChecklist = () => api('GET /api/setup/checklist');
