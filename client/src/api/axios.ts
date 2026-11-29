import axios from 'axios';

/**
 * Axios instance configured to talk to the backend API.
 * - Uses the Vite dev proxy (/api → http://localhost by default)
 * - Sends cookies for session-based auth
 */
export const api = axios.create({
  baseURL: '/api/v1',
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});
