import { create } from 'zustand';
import { ACTIVITY_WS_URL, buildWebSocketProtocols } from '../lib/api';

// Activity includes room and delegated work. Only direct chats can be resumed.
export const useActivityStore = create(() => ({
  statuses: {},
  chats: {},
  jobs: {},
}));

export function applyActivityFrame(data) {
  try {
    const payload = typeof data === 'string' ? JSON.parse(data) : data;
    if (!payload || typeof payload !== 'object') return;

    if (payload.type === 'session_saved') {
      window.dispatchEvent(new CustomEvent('hive:session-saved', { detail: payload }));
      return;
    }

    if (payload.type === 'activity_snapshot') {
      const nextStatuses = {};
      for (const id of payload.active || []) {
        if (id) nextStatuses[id] = 'streaming';
      }
      const nextJobs = {};
      for (const job of payload.jobs || []) {
        if (job?.jobId) nextJobs[job.jobId] = job;
      }
      useActivityStore.setState({ statuses: nextStatuses, jobs: nextJobs, chats: payload.chats || {} });
      return;
    }

    if (payload.type === 'job_start' || payload.type === 'job_update') {
      if (!payload.job?.jobId) return;
      useActivityStore.setState(state => ({
        jobs: { ...state.jobs, [payload.job.jobId]: payload.job },
      }));
      return;
    }

    if (payload.type === 'job_end') {
      if (!payload.jobId) return;
      useActivityStore.setState(state => {
        if (!(payload.jobId in state.jobs)) return state;
        const nextJobs = { ...state.jobs };
        delete nextJobs[payload.jobId];
        return { jobs: nextJobs };
      });
      return;
    }

    const { agentId, status } = payload;
    if (!agentId) return;
    useActivityStore.setState(state => {
      const next = { ...state.statuses };
      if (status === 'streaming') next[agentId] = 'streaming';
      else delete next[agentId];
      const chats = { ...state.chats };
      if (payload.chatSessionId) chats[agentId] = payload.chatSessionId;
      else delete chats[agentId];
      return { statuses: next, chats };
    });
  } catch { /* ignore malformed frames */ }
}

// A permanent HTTP/1 stream in each tab exhausts Chrome's per-origin HTTP
// connection pool. Upgraded sockets leave those slots free for API requests.
export function startActivityStream() {
  let socket;
  let retry;

  function connect() {
    socket = new WebSocket(ACTIVITY_WS_URL, buildWebSocketProtocols());
    socket.onmessage = event => applyActivityFrame(event.data);
    socket.onclose = () => { retry = setTimeout(connect, 3000); };
  }

  connect();
  return () => {
    clearTimeout(retry);
    socket.onclose = socket.onmessage = null;
    socket.close();
  };
}
