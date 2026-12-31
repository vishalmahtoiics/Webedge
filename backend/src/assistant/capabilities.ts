import { z } from 'zod/v4';

/**
 * Everything the assistant can do, in one catalogue.
 *
 * The model is offered these as tools, the admin panel lists them as switches,
 * and the Android app implements them by name. `runsOn` says who carries it
 * out; `confirm` is whether the person must approve each use.
 *
 * `confirm: 'always'` cannot be switched off. Calling someone, or sending words
 * in someone's name, reaches another person and cannot be taken back, and the
 * request may have started from text the assistant merely read. Everything else
 * marked 'default' is asked about unless the owner decides otherwise.
 */
export type ConfirmPolicy = 'always' | 'default' | 'never';

export type Capability = {
  key: string;
  label: string;
  group: 'Apps' | 'Media' | 'Communication' | 'Device' | 'Screen' | 'Memory';
  description: string;
  runsOn: 'device' | 'server';
  confirm: ConfirmPolicy;
  /** Android access it cannot work without, shown in the panel and the app. */
  needs?: string;
  input: z.ZodObject;
  /** One line a person can approve: "Call Asha". */
  summary: (args: Record<string, unknown>) => string;
};

const str = (max: number, describe: string) => z.string().min(1).max(max).describe(describe);
const quote = (v: unknown) => `“${String(v)}”`;

export const CAPABILITIES: Capability[] = [
  {
    key: 'open_app',
    label: 'Open apps',
    group: 'Apps',
    description: 'Open an installed app by the name the person uses for it, such as YouTube, WhatsApp or Settings.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({ app_name: str(80, 'The app name as spoken') }),
    summary: (a) => `Open ${String(a.app_name)}`,
  },
  {
    key: 'web_search',
    label: 'Search in the browser',
    group: 'Apps',
    description: 'Open the web browser on the device and search for something, or open a web address. Use this when the person wants to see results on screen; answer ordinary questions yourself.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({ query: str(500, 'Search words, or a full https:// address') }),
    summary: (a) => `Search the web for ${quote(a.query)}`,
  },
  {
    key: 'open_camera',
    label: 'Open the camera',
    group: 'Apps',
    description: 'Open the camera app, ready for the person to take a photo or video. It does not take one.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({ mode: z.enum(['photo', 'video']).describe('Which camera mode') }),
    summary: () => 'Open the camera',
  },
  {
    key: 'navigate_to',
    label: 'Directions in Maps',
    group: 'Apps',
    description: 'Open the maps app with directions to a place.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({ destination: str(300, 'Place name or address') }),
    summary: (a) => `Get directions to ${String(a.destination)}`,
  },
  {
    key: 'play_media',
    label: 'Play music and videos',
    group: 'Media',
    description: 'Find and play music or a video in an app. For a request that names no app, use YouTube.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({
      query: str(300, 'What to play: a song, artist, playlist or video'),
      app_name: z.string().max(80).optional().describe('App to play it in, such as YouTube, YouTube Music or Spotify'),
    }),
    summary: (a) => `Play ${quote(a.query)}`,
  },
  {
    key: 'media_control',
    label: 'Playback controls',
    group: 'Media',
    description: 'Control whatever is playing now, in any app.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({ action: z.enum(['play', 'pause', 'next', 'previous', 'stop']) }),
    summary: (a) => `${String(a.action)} playback`,
  },
  {
    key: 'set_volume',
    label: 'Volume',
    group: 'Device',
    description: 'Change the media volume: raise or lower it a step, mute or unmute it, or set an exact percentage.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({
      action: z.enum(['up', 'down', 'mute', 'unmute', 'set']),
      percent: z.number().int().min(0).max(100).optional().describe('Required when action is set'),
    }),
    summary: (a) => (a.action === 'set' ? `Set volume to ${String(a.percent)}%` : `Volume ${String(a.action)}`),
  },
  {
    key: 'set_connectivity',
    label: 'Bluetooth, Wi-Fi and similar',
    group: 'Device',
    description: 'Turn Bluetooth, Wi-Fi, mobile data, hotspot, location, flight mode or do-not-disturb on or off. Android makes the person finish most of these themselves, so read the result and tell them truthfully whether it changed or whether a switch is waiting for them.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({
      setting: z.enum(['bluetooth', 'wifi', 'mobile_data', 'hotspot', 'location', 'flight_mode', 'do_not_disturb']),
      on: z.boolean(),
    }),
    summary: (a) => `Turn ${a.on ? 'on' : 'off'} ${String(a.setting).replace(/_/g, ' ')}`,
  },
  {
    key: 'set_flashlight',
    label: 'Flashlight',
    group: 'Device',
    description: 'Turn the flashlight on or off.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({ on: z.boolean() }),
    summary: (a) => `Turn ${a.on ? 'on' : 'off'} the flashlight`,
  },
  {
    key: 'set_alarm',
    label: 'Alarms and timers',
    group: 'Device',
    description: 'Set an alarm for a time of day, or a timer for a number of seconds. Give either hour and minute, or timer_seconds.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({
      hour: z.number().int().min(0).max(23).optional().describe('24-hour clock'),
      minute: z.number().int().min(0).max(59).optional(),
      timer_seconds: z.number().int().min(1).max(86_400).optional(),
      label: z.string().max(100).optional(),
    }),
    summary: (a) =>
      a.timer_seconds !== undefined
        ? `Set a timer for ${String(a.timer_seconds)} seconds`
        : `Set an alarm for ${String(a.hour ?? 0).padStart(2, '0')}:${String(a.minute ?? 0).padStart(2, '0')}`,
  },
  {
    key: 'device_status',
    label: 'Battery and device status',
    group: 'Device',
    description: 'Read battery level, charging, network type, volume and what is playing.',
    runsOn: 'device',
    confirm: 'never',
    input: z.object({}),
    summary: () => 'Check the device status',
  },
  {
    key: 'call_contact',
    label: 'Phone calls',
    group: 'Communication',
    description: 'Call a contact by name, or a phone number the person said. The person is asked to approve before it dials.',
    runsOn: 'device',
    confirm: 'always',
    needs: 'Contacts and Phone permissions, and a device that can make calls',
    input: z.object({ who: str(120, 'Contact name as spoken, or a phone number') }),
    summary: (a) => `Call ${String(a.who)}`,
  },
  {
    key: 'send_message',
    label: 'Send messages',
    group: 'Communication',
    description: 'Send a text to a contact by WhatsApp or SMS. Write the message as the person would say it. If they did not say what to send, ask first. The person is shown the exact text and asked to approve.',
    runsOn: 'device',
    confirm: 'always',
    needs: 'Contacts permission; SMS permission for SMS; Accessibility access to press Send in WhatsApp',
    input: z.object({
      who: str(120, 'Contact name as spoken, or a phone number'),
      text: str(2000, 'The exact message to send'),
      via: z.enum(['whatsapp', 'sms']).describe('WhatsApp unless the person says SMS or text message'),
    }),
    summary: (a) => `Send ${String(a.who)} on ${a.via === 'sms' ? 'SMS' : 'WhatsApp'}: ${quote(a.text)}`,
  },
  {
    key: 'read_notifications',
    label: 'Read notifications',
    group: 'Communication',
    description: 'Read the notifications now showing on the device. Summarize them; read one out in full only when asked.',
    runsOn: 'device',
    confirm: 'default',
    needs: 'Notification access',
    input: z.object({ app_name: z.string().max(80).optional().describe('Only this app') }),
    summary: (a) => (a.app_name ? `Read your ${String(a.app_name)} notifications` : 'Read your notifications'),
  },
  {
    key: 'read_screen',
    label: 'Read the screen',
    group: 'Screen',
    description: 'Read the text and buttons of the app now on screen, to answer a question about it or before pressing something in it.',
    runsOn: 'device',
    confirm: 'default',
    needs: 'Accessibility access',
    input: z.object({}),
    summary: () => 'Read what is on your screen',
  },
  {
    key: 'screen_action',
    label: 'Move around in apps',
    group: 'Screen',
    description: 'Go back, go home, show recent apps, open the notification shade, or scroll the current app.',
    runsOn: 'device',
    confirm: 'never',
    needs: 'Accessibility access',
    input: z.object({ action: z.enum(['back', 'home', 'recents', 'notifications', 'scroll_down', 'scroll_up']) }),
    summary: (a) => String(a.action).replace(/_/g, ' '),
  },
  {
    key: 'tap_on_screen',
    label: 'Press buttons and type in apps',
    group: 'Screen',
    description: 'Press the button or item with this visible label in the current app, or type text into its focused or named field. Read the screen first. Never use it to pay, buy, or change an account or password: tell the person to do that step themselves.',
    runsOn: 'device',
    confirm: 'always',
    needs: 'Accessibility access',
    input: z.object({
      label: str(200, 'Visible text of the button, or of the field to type into'),
      type_text: z.string().max(2000).optional().describe('Text to type; leave out to press'),
    }),
    summary: (a) => (a.type_text ? `Type ${quote(a.type_text)} into ${quote(a.label)}` : `Press ${quote(a.label)}`),
  },
  {
    key: 'remember',
    label: 'Remember things about you',
    group: 'Memory',
    description: 'Save one lasting fact the person told you about themselves, such as their name, a preference or an important date. Not for passing details, and never for passwords, card numbers or codes.',
    runsOn: 'server',
    confirm: 'never',
    input: z.object({ fact: str(500, 'One self-contained sentence') }),
    summary: (a) => `Remember: ${String(a.fact)}`,
  },
  {
    key: 'recall_conversations',
    label: 'Search past conversations',
    group: 'Memory',
    description: 'Search earlier conversations with this person for a word or phrase, when they refer to something not in this conversation.',
    runsOn: 'server',
    confirm: 'never',
    input: z.object({ query: str(200, 'One distinctive word or short phrase') }),
    summary: (a) => `Look back for ${quote(a.query)}`,
  },
];

export const CAPABILITY_BY_KEY = new Map(CAPABILITIES.map((c) => [c.key, c]));

export type CapabilityState = { enabled: boolean; confirm: boolean };
export type CapabilityOverrides = Record<string, Partial<CapabilityState>>;

/** The catalogue with the owner's choices applied, and 'always' enforced. */
export function resolveCapability(capability: Capability, overrides: CapabilityOverrides): CapabilityState {
  const own = overrides[capability.key] ?? {};
  return {
    enabled: own.enabled ?? true,
    confirm:
      capability.confirm === 'always' ? true
      : capability.confirm === 'never' ? (own.confirm ?? false)
      : (own.confirm ?? true),
  };
}

/** JSON Schema for a tool, plus the shared argument that picks a device. */
export function toolSchema(capability: Capability, otherDevices: string[]): Record<string, unknown> {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(capability.input) as Record<string, unknown>;
  if (capability.runsOn !== 'device' || otherDevices.length === 0) return schema;

  return {
    ...schema,
    properties: {
      ...(schema.properties as Record<string, unknown>),
      on_device: {
        type: 'string',
        enum: otherDevices,
        description: 'Only when the person asks for it to happen on another of their devices. Leave out for the device they are talking to.',
      },
    },
  };
}
