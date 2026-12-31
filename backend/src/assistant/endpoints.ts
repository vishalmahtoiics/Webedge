/**
 * Where the assistant's upstream services live.
 *
 * Injected rather than inlined so the tests can stand a real HTTP and WebSocket
 * server in their place and exercise the actual clients. Not configuration: a
 * setting that redirects these is a setting that collects API keys.
 */
export const ASSISTANT_ENDPOINTS = Symbol('ASSISTANT_ENDPOINTS');

export type AssistantEndpoints = {
  anthropic: string | undefined;
  speechHttp: string;
  speechWs: string;
};

export const DEFAULT_ENDPOINTS: AssistantEndpoints = {
  anthropic: undefined, // the SDK's own default
  speechHttp: 'https://api.elevenlabs.io',
  speechWs: 'wss://api.elevenlabs.io',
};
