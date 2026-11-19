import type { KnowledgeInput } from '@contracts';
import { api } from '../../lib/api';

// The Knowledge page's calls. Every one goes to /api/knowledge.

const id = (n: number) => ({ id: String(n) });

export const fetchDocs = () => api('GET /api/knowledge');

export const fetchDoc = (docId: number) => api('GET /api/knowledge/:id', { params: id(docId) });

export const createDoc = (body: KnowledgeInput) => api('POST /api/knowledge', { body });

export const updateDoc = (docId: number, body: KnowledgeInput) => api('PUT /api/knowledge/:id', { params: id(docId), body });

export const markReviewed = (docId: number) => api('POST /api/knowledge/:id/reviewed', { params: id(docId) });

export const deleteDoc = (docId: number) => api('DELETE /api/knowledge/:id', { params: id(docId) });

export const searchKnowledge = (q: string) => api('POST /api/knowledge/search', { body: { q } });

// FD-171: answers learned from past chats. Admins only.
export const fetchPastChats = () => api('GET /api/knowledge/past-chats');

export const scanPastChats = () => api('POST /api/knowledge/past-chats/scan');

export const approvePastChat = (answerId: number, body: { question: string; answer: string }) =>
  api('PUT /api/knowledge/past-chats/:id', { params: id(answerId), body });

export const dismissPastChat = (answerId: number) => api('DELETE /api/knowledge/past-chats/:id', { params: id(answerId) });
