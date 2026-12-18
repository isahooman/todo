const RECONNECT_DELAY_MS = 3000;
const MAX_RECONNECT_DELAY_MS = 30000;

const EVENT_TYPES = ['projects:changed', 'trash:changed', 'teams:changed', 'server_shutdown'];

export class webSocket extends EventTarget {
  #ws = null;
  #reconnectTimer = null;
  #reconnectDelay = RECONNECT_DELAY_MS;
  #stopped = false;

  connect() {
    this.#stopped = false;
    this.#openSocket();
  }

  disconnect() {
    this.#stopped = true;
    clearTimeout(this.#reconnectTimer);
    this.#ws?.close(1000, 'Client disconnected');
    this.#ws = null;
  }

  #buildUrl() {
    const url = new URL('/ws', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return url.toString();
  }

  #openSocket() {
    if (this.#ws) return;

    try {
      this.#ws = new WebSocket(this.#buildUrl());
    } catch {
      this.#scheduleReconnect();
      return;
    }

    this.#ws.addEventListener('open', () => {
      this.#reconnectDelay = RECONNECT_DELAY_MS;
      this.dispatchEvent(new CustomEvent('connected'));
    });

    this.#ws.addEventListener('message', ({ data }) => {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (EVENT_TYPES.includes(msg.type)) this.dispatchEvent(new CustomEvent(msg.type, { detail: msg.data ?? null }));
    });

    this.#ws.addEventListener('close', ({ code }) => {
      this.#ws = null;
      this.dispatchEvent(new CustomEvent('disconnected', { detail: { code } }));
      if (!this.#stopped) this.#scheduleReconnect();
    });

    this.#ws.addEventListener('error', () => {
      this.#ws?.close();
    });
  }

  #scheduleReconnect() {
    clearTimeout(this.#reconnectTimer);
    const delay = this.#reconnectDelay * (0.5 + Math.random() * 0.5);
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectDelay = Math.min(this.#reconnectDelay * 2, MAX_RECONNECT_DELAY_MS);
      this.#openSocket();
    }, delay);
  }
}

export const socket = new webSocket();
