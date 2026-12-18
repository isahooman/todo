import { clientId } from '../api/http.js';

const CHANNEL_NAME = 'pond-local';

class LocalEvents extends EventTarget {
  #channel = null;

  #open() {
    if (this.#channel || typeof BroadcastChannel === 'undefined') return this.#channel;
    this.#channel = new BroadcastChannel(CHANNEL_NAME);
    this.#channel.addEventListener('message', ({ data }) => {
      if (typeof data?.type === 'string') this.dispatchEvent(new CustomEvent(data.type, { detail: data.data ?? null }));
    });
    return this.#channel;
  }

  connect() {
    this.#open();
    this.dispatchEvent(new CustomEvent('connected'));
  }

  disconnect() {
    this.#channel?.close();
    this.#channel = null;
  }

  publish(type, event) {
    this.#open()?.postMessage({ type, data: { ...event, origin: clientId } });
  }
}

export const localEvents = new LocalEvents();
